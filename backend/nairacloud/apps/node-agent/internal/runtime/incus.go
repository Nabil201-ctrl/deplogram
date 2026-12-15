package runtime

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/nairacloud/node-agent/internal/config"
)

// IncusRuntime provisions plan-sized system containers via the Incus CLI.
// Guest images are Ubuntu 22.04 / 24.04 LTS only. Disk limits come from the
// storage volume size (ZFS preferred); CPU/RAM from Incus limits.*.
type IncusRuntime struct {
	cfg         config.Config
	mu          sync.Mutex
	edgeMu      sync.Mutex
	ports       map[string]int
	next        int
	secretsBase string
	portsFile   string
	breakout    *breakoutReporter
	egressSeen  map[string]int64
	nodeIDPtr   *string
	metaFile    string // per-instance JSON metadata (cpu/ram/disk/cap/hostname)
}

func NewIncus(cfg config.Config) *IncusRuntime {
	nodeID := ""
	r := &IncusRuntime{
		cfg:         cfg,
		secretsBase: envDefault("NAIRACLOUD_SECRETS_DIR", "/var/lib/nairacloud"),
		breakout:    newBreakoutReporter(cfg, &nodeID),
		egressSeen:  map[string]int64{},
		nodeIDPtr:   &nodeID,
	}
	r.portsFile = filepath.Join(r.secretsBase, "ports.json")
	r.metaFile = filepath.Join(r.secretsBase, "incus-meta")
	_ = os.MkdirAll(r.metaFile, 0o700)
	if p, err := r.loadPorts(); err == nil {
		r.ports = p
	} else {
		r.ports = map[string]int{}
	}
	next := cfg.SSHPortStart
	for _, port := range r.ports {
		if port >= next {
			next = port + 1
		}
	}
	r.next = next
	return r
}

func (r *IncusRuntime) loadPorts() (map[string]int, error) {
	b, err := os.ReadFile(r.portsFile)
	if err != nil {
		if os.IsNotExist(err) {
			return map[string]int{}, nil
		}
		return map[string]int{}, err
	}
	m := map[string]int{}
	if err := json.Unmarshal(b, &m); err != nil {
		return map[string]int{}, err
	}
	return m, nil
}

func (r *IncusRuntime) savePorts() error {
	b, err := json.Marshal(r.ports)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(r.portsFile), 0o700); err != nil {
		return err
	}
	tmp := r.portsFile + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, r.portsFile)
}

func (r *IncusRuntime) portTakenHost(port int) bool {
	out, err := exec.Command("ss", "-ltn").Output()
	if err != nil {
		return false
	}
	needle := fmt.Sprintf(":%d ", port)
	needle2 := fmt.Sprintf(":%d\n", port)
	s := string(out)
	return strings.Contains(s, needle) || strings.Contains(s, needle2)
}

func (r *IncusRuntime) reservePort(instanceID string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	if p, ok := r.ports[instanceID]; ok {
		return p
	}
	for r.portTakenHost(r.next) {
		r.next++
	}
	p := r.next
	r.next++
	r.ports[instanceID] = p
	_ = r.savePorts()
	return p
}

func (r *IncusRuntime) reserveExtraPorts(instanceID string, mappings []PortMapping) []PortMapping {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]PortMapping, len(mappings))
	copy(out, mappings)
	for i := range out {
		if out[i].HostPort == 0 {
			for r.portTakenHost(r.next) {
				r.next++
			}
			out[i].HostPort = r.next
			r.next++
		}
		if out[i].ContainerPort == 22 {
			r.ports[instanceID] = out[i].HostPort
		}
	}
	_ = r.savePorts()
	return out
}

func (r *IncusRuntime) Name(id string) string { return "nc-" + normalizeInstanceID(id) }

func (r *IncusRuntime) SetNodeID(id string) {
	if r.nodeIDPtr != nil {
		*r.nodeIDPtr = id
	}
}

// An explicit Incus image may be a local prepared image or a remote image.
// Only operator configuration supplies it; customer requests remain restricted
// to the logical Ubuntu image allowlist.
func (r *IncusRuntime) mapImage(logical string) (string, error) {
	switch logical {
	case "ubuntu-24.04":
		return incusImageRef(r.cfg.IncusImageUbuntu2404, r.cfg.ImageUbuntu2404, "24.04"), nil
	case "ubuntu-22.04", "":
		return incusImageRef(r.cfg.IncusImageUbuntu2204, r.cfg.ImageUbuntu2204, "22.04"), nil
	default:
		return "", fmt.Errorf("incus runtime only supports ubuntu-22.04 and ubuntu-24.04 (got %q)", logical)
	}
}

func incusImageRef(explicit, legacy, version string) string {
	if image := strings.TrimSpace(explicit); image != "" {
		return image
	}
	// Retain existing node-specific Incus overrides, but never use the Docker
	// bootstrap default as an Incus image reference.
	if image := strings.TrimSpace(legacy); strings.Contains(image, "ubuntu") && !strings.HasPrefix(image, "nairacloud/bootstrap:") {
		return image
	}
	return "images:ubuntu/" + version
}

type incusMeta struct {
	CPU       float64 `json:"cpu"`
	RAMMb     int     `json:"ramMb"`
	StorageGb int     `json:"storageGb"`
	Hostname  string  `json:"hostname"`
	CapSet    string  `json:"capSet"`
	Image     string  `json:"image"`
}

func (r *IncusRuntime) writeMeta(id string, m incusMeta) error {
	b, err := json.Marshal(m)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(r.metaFile, normalizeInstanceID(id)+".json"), b, 0o600)
}

func (r *IncusRuntime) readMeta(id string) incusMeta {
	b, err := os.ReadFile(filepath.Join(r.metaFile, normalizeInstanceID(id)+".json"))
	if err != nil {
		return incusMeta{CPU: 1, RAMMb: 512, StorageGb: 10, Hostname: id, CapSet: "minimal"}
	}
	var m incusMeta
	if json.Unmarshal(b, &m) != nil {
		return incusMeta{CPU: 1, RAMMb: 512, StorageGb: 10, Hostname: id, CapSet: "minimal"}
	}
	return m
}

func (r *IncusRuntime) writeCredentials(spec Spec) (string, error) {
	dir := filepath.Join(r.secretsBase, "creds", normalizeInstanceID(spec.InstanceID))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	path := filepath.Join(dir, "credentials.conf")
	authLine := ""
	if spec.RootPassword != "" {
		authLine = "PASSWORD_AUTH=yes\n"
		_ = os.WriteFile(filepath.Join(dir, "root.password"), []byte(spec.RootPassword+"\n"), 0o600)
	} else {
		// SSH-key auth: remove any stale root password secret.
		_ = os.Remove(filepath.Join(dir, "root.password"))
	}
	body := fmt.Sprintf(
		"NAIRACLOUD_INSTANCE_ID=%s\nNAIRACLOUD_HOSTNAME=%s\nNAIRACLOUD_CPU=%g\nNAIRACLOUD_RAM_MB=%d\nNAIRACLOUD_STORAGE_GB=%d\nNAIRACLOUD_CAP_SET=%s\nNAIRACLOUD_PUBLIC_IP=%s\nNAIRACLOUD_NODE_NAME=%s\nSSH_PUBLIC_KEY=%s\n%s",
		spec.InstanceID, spec.Hostname, spec.CPU, spec.RAMMb, spec.StorageGb,
		"minimal", spec.NodePublicIp, spec.NodeName, spec.SSHPublicKey, authLine,
	)
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		return "", err
	}
	return path, nil
}

func (r *IncusRuntime) Create(spec Spec) (Ref, error) {
	id := normalizeInstanceID(spec.InstanceID)
	if err := spec.ValidateCaps(); err != nil {
		return Ref{}, err
	}
	name := r.Name(id)
	return replaceWithWorkspaceStorage(r.secretsBase, id, (int64(spec.StorageGb)<<30)+(64<<20),
		func(archive io.Writer) (bool, error) { return captureIncusWorkspace(name, archive) },
		func() (Ref, error) { return r.create(spec) },
		func(archive io.Reader) error {
			return workspaceCommand(archive, io.Discard, "incus", "exec", name, "--mode=non-interactive", "--", "sh", "-ec", extractWorkspaceArchive)
		},
	)
}

func (r *IncusRuntime) create(spec Spec) (Ref, error) {
	spec.InstanceID = normalizeInstanceID(spec.InstanceID)
	// Fail closed on an incomplete plan: Incus would raise an instance with no
	// memory or disk limit at all, which is the "more than you bought" gap.
	if err := spec.ValidateCaps(); err != nil {
		return Ref{}, err
	}
	if spec.RAMMb < 256 {
		spec.RAMMb = 256
	}
	if spec.CPU <= 0 {
		spec.CPU = 1
	}

	image, err := r.mapImage(spec.Image)
	if err != nil {
		return Ref{}, err
	}
	name := r.Name(spec.InstanceID)

	mappings := spec.PortMappings
	if len(mappings) == 0 {
		sshPort := r.reservePort(spec.InstanceID)
		mappings = []PortMapping{{HostPort: sshPort, ContainerPort: 22}}
	} else {
		mappings = r.reserveExtraPorts(spec.InstanceID, mappings)
	}

	_ = exec.Command("incus", "delete", "-f", name).Run()

	storageGb := spec.StorageGb
	swapMB := spec.RAMMb + InstanceSwapBudgetMb
	args := []string{
		"launch", image, name,
		"--config", fmt.Sprintf("limits.cpu=%g", spec.CPU),
		"--config", fmt.Sprintf("limits.memory=%dMB", spec.RAMMb),
		"--config", fmt.Sprintf("limits.memory.swap=%dMB", swapMB),
		"--config", "limits.memory.enforce=hard",
		"--config", "security.nesting=false",
		"--config", "security.syscalls.intercept.mknod=false",
		"--device", fmt.Sprintf("root,path=/,pool=default,size=%dGiB", storageGb),
	}
	if spec.Hostname != "" {
		args = append(args, "--config", "boot.host_name="+spec.Hostname)
	}
	out, err := exec.Command("incus", args...).CombinedOutput()
	if err != nil {
		// Retry without explicit pool size device if pool rejects device form.
		args2 := []string{
			"launch", image, name,
			"--config", fmt.Sprintf("limits.cpu=%g", spec.CPU),
			"--config", fmt.Sprintf("limits.memory=%dMB", spec.RAMMb),
			"--config", fmt.Sprintf("limits.memory.swap=%dMB", swapMB),
			"--config", "limits.memory.enforce=hard",
		}
		out2, err2 := exec.Command("incus", args2...).CombinedOutput()
		if err2 != nil {
			return Ref{}, fmt.Errorf("incus launch: %s / retry: %s: %w",
				strings.TrimSpace(string(out)), strings.TrimSpace(string(out2)), err2)
		}
		// Best-effort resize root disk after launch.
		_ = exec.Command("incus", "config", "device", "override", name, "root",
			fmt.Sprintf("size=%dGiB", storageGb)).Run()
	}

	// Prove the sold limits are in force before finishing: a pool that ignored
	// the root size device would otherwise ship an unbounded disk.
	if err := r.verifyCaps(name, spec); err != nil {
		_ = exec.Command("incus", "delete", "-f", name).Run()
		_ = os.RemoveAll(filepath.Join(r.secretsBase, "creds", spec.InstanceID))
		r.mu.Lock()
		delete(r.ports, spec.InstanceID)
		_ = r.savePorts()
		r.mu.Unlock()
		return Ref{}, fmt.Errorf("cap verification failed for %s: %w", spec.InstanceID, err)
	}

	for i, pm := range mappings {
		dev := fmt.Sprintf("proxy%d", i)
		listen := fmt.Sprintf("tcp:0.0.0.0:%d", pm.HostPort)
		connect := fmt.Sprintf("tcp:127.0.0.1:%d", pm.ContainerPort)
		if o, e := exec.Command("incus", "config", "device", "add", name, dev, "proxy",
			"listen="+listen, "connect="+connect).CombinedOutput(); e != nil {
			log.Printf("incus proxy %s: %s", dev, strings.TrimSpace(string(o)))
		}
	}

	creds, err := r.writeCredentials(spec)
	if err != nil {
		return Ref{}, fmt.Errorf("write credentials: %w", err)
	}
	_ = exec.Command("incus", "file", "push", creds, name+"/run/nairacloud/credentials.conf", "--create-dirs", "--mode=0600").Run()

	if err := r.bootstrapGuest(name, spec); err != nil {
		log.Printf("incus bootstrap guest %s: %v", name, err)
	}

	_ = r.writeMeta(spec.InstanceID, incusMeta{
		CPU: spec.CPU, RAMMb: spec.RAMMb, StorageGb: storageGb,
		Hostname: spec.Hostname, CapSet: "minimal", Image: spec.Image,
	})
	r.HealEdge()

	ip := r.inspectIP(name)
	r.applyInstanceEgress(ip)

	sshPort := 22
	for _, pm := range mappings {
		if pm.ContainerPort == 22 {
			sshPort = pm.HostPort
			break
		}
	}
	return Ref{
		InstanceID:   spec.InstanceID,
		NodeID:       spec.NodeID,
		Provider:     "incus",
		ExternalID:   name,
		IP:           ip,
		SSHPort:      sshPort,
		PortMappings: mappings,
	}, nil
}

// Prepared images avoid guest package mirror access on the deployment path.
// A missing or partially installed package retains the original install path.
const incusBootstrapPackages = `packages_ready() {
  for pkg in openssh-server ca-certificates curl; do
    [ "$(dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null)" = 'install ok installed' ] || return 1
  done
}
if ! packages_ready; then
  apt-get update -qq
  apt-get install -y --no-install-recommends openssh-server ca-certificates curl
fi
`

func (r *IncusRuntime) bootstrapGuest(name string, spec Spec) error {
	script := `set -e
export DEBIAN_FRONTEND=noninteractive
` + incusBootstrapPackages + `mkdir -p /root/.ssh /etc/ssh/sshd_config.d /run/nairacloud
chmod 700 /root/.ssh
# Every new guest needs its own identity, even when cloned from a clean image.
rm -f /etc/ssh/ssh_host_* /root/.ssh/authorized_keys
ssh-keygen -A
if [ -n "$SSH_PUBLIC_KEY" ]; then
  printf '%s\n' "$SSH_PUBLIC_KEY" > /root/.ssh/authorized_keys
  chmod 600 /root/.ssh/authorized_keys
fi
cat > /etc/ssh/sshd_config.d/99-nairacloud.conf <<'EOF'
PermitRootLogin prohibit-password
PasswordAuthentication no
PubkeyAuthentication yes
EOF
systemctl enable ssh || true
systemctl restart ssh || service ssh restart
`
	cmd := exec.Command("incus", "exec", name, "--", "env",
		"SSH_PUBLIC_KEY="+spec.SSHPublicKey,
		"bash", "-lc", script)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func (r *IncusRuntime) inspectIP(name string) string {
	out, err := exec.Command("incus", "list", name, "--format", "csv", "-c", "4").Output()
	if err != nil {
		return ""
	}
	// csv may be like: 10.x.x.x (inet)
	line := strings.TrimSpace(string(out))
	fields := strings.Fields(line)
	if len(fields) == 0 {
		return ""
	}
	ip := strings.TrimSuffix(fields[0], ",")
	if idx := strings.Index(ip, " "); idx > 0 {
		ip = ip[:idx]
	}
	return strings.TrimSpace(ip)
}

func (r *IncusRuntime) Delete(id string) error {
	id = normalizeInstanceID(id)
	name := r.Name(id)
	ip := r.inspectIP(name)
	r.clearInstanceEgress(ip)
	out, err := exec.Command("incus", "delete", "-f", name).CombinedOutput()
	if err != nil {
		return fmt.Errorf("incus delete: %s: %w", strings.TrimSpace(string(out)), err)
	}
	_ = os.Remove(filepath.Join(r.metaFile, id+".json"))
	_ = os.RemoveAll(filepath.Join(r.secretsBase, "creds", id))
	r.dropInstanceDomains(id)
	r.HealEdge()
	r.mu.Lock()
	delete(r.ports, id)
	_ = r.savePorts()
	r.mu.Unlock()
	return nil
}

func (r *IncusRuntime) Start(id string) error {
	out, err := exec.Command("incus", "start", r.Name(id)).CombinedOutput()
	if err != nil {
		return fmt.Errorf("incus start: %s: %w", strings.TrimSpace(string(out)), err)
	}
	r.applyInstanceEgress(r.inspectIP(r.Name(id)))
	r.HealEdge()
	return nil
}

func (r *IncusRuntime) Stop(id string) error {
	out, err := exec.Command("incus", "stop", "-f", r.Name(id)).CombinedOutput()
	if err != nil {
		return fmt.Errorf("incus stop: %s: %w", strings.TrimSpace(string(out)), err)
	}
	r.HealEdge()
	return nil
}

func (r *IncusRuntime) Restart(id string) error {
	out, err := exec.Command("incus", "restart", "-f", r.Name(id)).CombinedOutput()
	if err != nil {
		return fmt.Errorf("incus restart: %s: %w", strings.TrimSpace(string(out)), err)
	}
	r.HealEdge()
	return nil
}

func (r *IncusRuntime) Rebuild(id, image string, spec Spec) (Ref, error) {
	id = normalizeInstanceID(id)
	meta := r.readMeta(id)
	if spec.CPU <= 0 {
		spec.CPU = meta.CPU
	}
	if spec.RAMMb <= 0 {
		spec.RAMMb = meta.RAMMb
	}
	if spec.StorageGb <= 0 {
		spec.StorageGb = meta.StorageGb
	}
	if spec.Hostname == "" {
		spec.Hostname = meta.Hostname
	}
	if image != "" {
		spec.Image = image
	} else if spec.Image == "" {
		spec.Image = meta.Image
	}
	spec.InstanceID = id
	if len(spec.PortMappings) == 0 {
		spec.PortMappings = r.GetPortMappings(id)
	}
	// Preserve SSH credentials from host secret store when present.
	// SSH keys and root passwords are SEPARATE auth entities — only carry
	// forward the credential matching the selected auth method.
	key, pass, _, _ := r.readCredentials(id)
	if spec.SSHPublicKey == "" && spec.RootPassword == "" {
		// No auth specified — carry both from old instance.
		if spec.SSHPublicKey == "" {
			spec.SSHPublicKey = key
		}
		if spec.RootPassword == "" {
			spec.RootPassword = pass
		}
	} else if spec.RootPassword != "" {
		// Password auth selected — do NOT carry forward old SSH key.
		spec.SSHPublicKey = ""
	} else if spec.SSHPublicKey != "" {
		// SSH key auth selected — do NOT carry forward old root password.
		spec.RootPassword = ""
	}
	previousRoutes, hadPreviousRoutes := r.loadEdge()[id]
	ref, err := r.Create(spec)
	if err != nil {
		return Ref{}, err
	}
	if hadPreviousRoutes {
		all := r.loadEdge()
		all[id] = previousRoutes
		if err := r.saveEdge(all); err != nil {
			return Ref{}, err
		}
		if err := r.reconcileEdge(); err != nil {
			return Ref{}, err
		}
	}
	return ref, nil
}

func (r *IncusRuntime) readCredentials(id string) (sshKey, rootPassword, nodePublicIp, nodeName string) {
	dir := filepath.Join(r.secretsBase, "creds", normalizeInstanceID(id))
	if b, err := os.ReadFile(filepath.Join(dir, "root.password")); err == nil {
		rootPassword = strings.TrimSpace(string(b))
	}
	b, err := os.ReadFile(filepath.Join(dir, "credentials.conf"))
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "SSH_PUBLIC_KEY=") {
			sshKey = strings.TrimPrefix(line, "SSH_PUBLIC_KEY=")
		}
		if strings.HasPrefix(line, "ROOT_PASSWORD=") && rootPassword == "" {
			rootPassword = strings.TrimPrefix(line, "ROOT_PASSWORD=")
		}
		if strings.HasPrefix(line, "NAIRACLOUD_PUBLIC_IP=") {
			nodePublicIp = strings.TrimPrefix(line, "NAIRACLOUD_PUBLIC_IP=")
		}
		if strings.HasPrefix(line, "NAIRACLOUD_NODE_NAME=") {
			nodeName = strings.TrimPrefix(line, "NAIRACLOUD_NODE_NAME=")
		}
	}
	return
}

func (r *IncusRuntime) SetRootPassword(id, password string) error {
	name := r.Name(id)
	out, err := exec.Command("incus", "exec", name, "--", "bash", "-lc",
		fmt.Sprintf("echo 'root:%s' | chpasswd", strings.ReplaceAll(password, "'", `'\''`))).CombinedOutput()
	if err != nil {
		return fmt.Errorf("set password: %s: %w", strings.TrimSpace(string(out)), err)
	}
	// Update stored credentials file.
	key, _, pub, node := r.readCredentials(id)
	spec := Spec{InstanceID: id, SSHPublicKey: key, RootPassword: password, NodePublicIp: pub, NodeName: node}
	_, _ = r.writeCredentials(spec)
	return nil
}

func (r *IncusRuntime) Metrics(id string) (Metrics, error) {
	name := r.Name(id)
	meta := r.readMeta(id)
	m := Metrics{
		RAMMb:     meta.RAMMb,
		DiskGb:    float64(meta.StorageGb),
		Timestamp: time.Now().UnixMilli(),
	}
	// Best-effort state from `incus list`
	out, err := exec.Command("incus", "list", name, "--format", "json").Output()
	if err != nil {
		return m, nil
	}
	var arr []map[string]any
	if json.Unmarshal(out, &arr) == nil && len(arr) > 0 {
		if state, ok := arr[0]["state"].(map[string]any); ok {
			if pid, ok := state["pid"].(float64); ok {
				m.NetworkOutBytes, m.NetworkCounterID = networkEgress(int(pid))
			}
			if cpu, ok := state["cpu"].(map[string]any); ok {
				if usage, ok := cpu["usage"].(float64); ok {
					m.CPUPct = usage
				}
			}
			if mem, ok := state["memory"].(map[string]any); ok {
				if usage, ok := mem["usage"].(float64); ok {
					m.RAMMb = int(usage / (1024 * 1024))
				}
			}
		}
	}
	return m, nil
}

func (r *IncusRuntime) Health(id string) InstanceHealth {
	name := r.Name(id)
	h := InstanceHealth{
		InstanceID: id,
		CheckedAt:  time.Now().UnixMilli(),
		Services:   []ServiceInfo{},
	}
	out, err := exec.Command("incus", "list", name, "--format", "csv", "-c", "s").Output()
	if err != nil {
		h.Status = "down"
		h.Message = "incus list failed"
		return h
	}
	state := strings.ToLower(strings.TrimSpace(string(out)))
	h.Running = state == "running"
	if h.Running {
		h.Status = "healthy"
	} else {
		h.Status = "down"
		h.Message = state
	}
	return h
}

func (r *IncusRuntime) List() ([]Container, error) {
	out, err := exec.Command("incus", "list", "--format", "csv", "-c", "n,s").Output()
	if err != nil {
		return []Container{}, nil
	}
	var cs []Container
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.Split(line, ",")
		name := parts[0]
		if !strings.HasPrefix(name, "nc-") {
			continue
		}
		id := strings.TrimPrefix(name, "nc-")
		meta := r.readMeta(id)
		cs = append(cs, Container{
			ID:        name,
			Name:      name,
			Image:     meta.Image,
			CPULimit:  meta.CPU,
			RAMMb:     meta.RAMMb,
			StorageGb: meta.StorageGb,
		})
	}
	return cs, nil
}

func (r *IncusRuntime) Used() (cpu float64, ramMb int, storageGb int) {
	cs, err := r.List()
	if err != nil {
		return 0, 0, 0
	}
	for _, c := range cs {
		cpu += c.CPULimit
		ramMb += c.RAMMb
		storageGb += c.StorageGb
	}
	return
}

func (r *IncusRuntime) InstanceIDs() []string {
	cs, _ := r.List()
	var ids []string
	for _, c := range cs {
		ids = append(ids, strings.TrimPrefix(c.Name, "nc-"))
	}
	return ids
}

func (r *IncusRuntime) GetPortMappings(instanceID string) []PortMapping {
	id := normalizeInstanceID(instanceID)
	r.mu.Lock()
	sshPort, ok := r.ports[id]
	r.mu.Unlock()
	if !ok {
		return nil
	}
	return []PortMapping{{HostPort: sshPort, ContainerPort: 22}}
}

func (r *IncusRuntime) InspectRebuildState(id string) RebuildState {
	m := r.readMeta(id)
	return RebuildState{
		CapSet:    m.CapSet,
		CPU:       m.CPU,
		RAMMb:     m.RAMMb,
		StorageGb: m.StorageGb,
		Hostname:  m.Hostname,
	}
}

func (r *IncusRuntime) ValidateCapabilities() error {
	if _, err := exec.LookPath("incus"); err != nil {
		return fmt.Errorf("incus binary not found: %w", err)
	}
	out, err := exec.Command("incus", "info").CombinedOutput()
	if err != nil {
		return fmt.Errorf("incus daemon not reachable: %s: %w", strings.TrimSpace(string(out)), err)
	}
	return r.validateResourceCaps()
}

// RecoverStrandedInstances is a no-op for Incus: instances are not started by an
// engine restart policy, so the Docker boot race cannot strand them here.
func (r *IncusRuntime) RecoverStrandedInstances() {}

// ReplaySiblings is a no-op for Incus: marketplace apps run on Docker nodes.
func (r *IncusRuntime) ReplaySiblings() {}

// HealDiskQuotas is a no-op for Incus: root disk size is enforced by the
// storage driver (ZFS/dir), not XFS project quotas on an overlay workdir.
func (r *IncusRuntime) HealDiskQuotas() {}

// HealDpkgOverlay is a no-op for Incus: guests use a real block/filesystem
// device, not containerd overlay with nouserxattr whiteouts.
func (r *IncusRuntime) HealDpkgOverlay() {}

// PublishPort / UnpublishPort / HealPublishedPorts: Docker shared-IP nodes are
// the path that needs DNAT hot-publish today. Incus nodes use proxy devices in
// a follow-up; fail closed so the control plane does not record a fake mapping.
func (r *IncusRuntime) PublishPort(instanceID string, containerPort int, proto string) (PortMapping, error) {
	return PortMapping{}, fmt.Errorf("port publish is not supported on the incus runtime yet")
}
func (r *IncusRuntime) UnpublishPort(instanceID string, hostPort int) error {
	return fmt.Errorf("port unpublish is not supported on the incus runtime yet")
}
func (r *IncusRuntime) HealPublishedPorts() {}
func (r *IncusRuntime) HealSwap() {
	for _, id := range r.InstanceIDs() {
		name := r.Name(id)
		m := r.readMeta(id)
		swapMB := m.RAMMb + InstanceSwapBudgetMb
		_ = exec.Command("incus", "config", "set", name, "limits.memory.swap", fmt.Sprintf("%dMB", swapMB)).Run()
	}
}
func (r *IncusRuntime) EnforceDiskLimits() {}
func (r *IncusRuntime) HealCredentials()   {}
func (r *IncusRuntime) Snapshot(id string) InstanceSnapshot {
	id = normalizeInstanceID(id)
	s := InstanceSnapshot{ID: id, Hostname: r.readMeta(id).Hostname, Image: r.readMeta(id).Image}
	for _, m := range r.GetPortMappings(id) {
		if m.ContainerPort == 22 {
			s.SSHPort = m.HostPort
			break
		}
	}
	return s
}

// EnforceNetworkIsolation is a no-op for Incus: the Docker bridge isolation
// rules do not apply to the Incus bridge.
func (r *IncusRuntime) EnforceNetworkIsolation() {}

// verifyCaps asserts the limits Incus reports for the running instance match the
// plan we sold, so an ignored config key fails provisioning instead of quietly
// shipping an oversized instance.
func (r *IncusRuntime) verifyCaps(name string, spec Spec) error {
	wantMem := int64(spec.RAMMb) * 1024 * 1024
	wantDiskKb := int64(spec.StorageGb) * 1024 * 1024
	maxDiskKb := wantDiskKb + wantDiskKb/20 + 64*1024

	const probe = `m=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo 0); ` +
		`s=$(cat /sys/fs/cgroup/memory.swap.max 2>/dev/null || echo -); ` +
		`k=$(df -k / 2>/dev/null | tail -1 | awk '{print $2}'); echo "$m|$s|${k:-0}"`

	var lastErr error
	for attempt := 0; attempt < 5; attempt++ {
		if attempt > 0 {
			time.Sleep(time.Second)
		}
		out, err := exec.Command("incus", "exec", name, "--", "sh", "-c", probe).Output()
		if err != nil {
			lastErr = fmt.Errorf("probe exec: %w", err)
			continue
		}
		fields := strings.Split(strings.TrimSpace(string(out)), "|")
		if len(fields) < 3 {
			lastErr = fmt.Errorf("unreadable cap probe output %q", strings.TrimSpace(string(out)))
			continue
		}
		memMax, err := strconv.ParseInt(strings.TrimSpace(fields[0]), 10, 64)
		if err != nil || memMax <= 0 {
			lastErr = fmt.Errorf("unreadable memory limit %q", fields[0])
			continue
		}
		if memMax != wantMem {
			return fmt.Errorf("memory cap not applied: %d bytes, plan=%d bytes", memMax, wantMem)
		}
		if swap := strings.TrimSpace(fields[1]); swap == "0" {
			return fmt.Errorf("swap not applied: memory.swap.max=0 (plan ram=%d bytes)", wantMem)
		}
		diskKb, _ := strconv.ParseInt(strings.TrimSpace(fields[2]), 10, 64)
		if diskKb <= 0 {
			lastErr = fmt.Errorf("unreadable disk size %q", fields[2])
			continue
		}
		if diskKb > maxDiskKb {
			return fmt.Errorf(
				"disk cap not applied: df / reports %d KiB, plan is %d KiB — the storage pool ignores the root size device",
				diskKb, wantDiskKb)
		}
		if diskKb < wantDiskKb/2 {
			return fmt.Errorf("disk smaller than the plan: %d KiB, plan is %d KiB", diskKb, wantDiskKb)
		}
		return nil
	}
	return lastErr
}

// validateResourceCaps probes the default storage pool for real, enforced caps
// (a pool without a size limit would hand tenants unbounded disks).
func (r *IncusRuntime) validateResourceCaps() error {
	pool, err := exec.Command("incus", "profile", "show", "default").Output()
	if err != nil {
		return fmt.Errorf("read default profile: %w", err)
	}
	if !strings.Contains(string(pool), "root,") && !strings.Contains(string(pool), "path: /") {
		return fmt.Errorf("default profile does not define a root disk device; instances would be unbounded")
	}
	return nil
}

// Egress helpers — reuse iptables DROP pattern from DockerRuntime via shell.
func (r *IncusRuntime) applyInstanceEgress(ip string) {
	if ip == "" {
		return
	}
	_ = exec.Command("iptables", "-C", "FORWARD", "-s", ip, "-p", "tcp", "--dport", "25", "-j", "DROP").Run()
	if err := exec.Command("iptables", "-C", "FORWARD", "-s", ip, "-p", "tcp", "--dport", "25", "-j", "DROP").Run(); err != nil {
		_ = exec.Command("iptables", "-I", "FORWARD", "-s", ip, "-p", "tcp", "--dport", "25", "-j", "DROP").Run()
	}
	_ = exec.Command("iptables", "-I", "FORWARD", "-s", ip, "-d", "169.254.169.254/32", "-j", "DROP").Run()
	for _, cidr := range r.cfg.EgressDeny {
		_ = exec.Command("iptables", "-I", "FORWARD", "-s", ip, "-d", cidr, "-j", "DROP").Run()
		_ = exec.Command("iptables", "-I", "INPUT", "-s", ip, "-d", cidr, "-j", "DROP").Run()
	}
}

func (r *IncusRuntime) clearInstanceEgress(ip string) {
	if ip == "" {
		return
	}
	for {
		if exec.Command("iptables", "-D", "FORWARD", "-s", ip, "-p", "tcp", "--dport", "25", "-j", "DROP").Run() != nil {
			break
		}
	}
	for {
		if exec.Command("iptables", "-D", "FORWARD", "-s", ip, "-d", "169.254.169.254/32", "-j", "DROP").Run() != nil {
			break
		}
	}
}

func (r *IncusRuntime) EnforceSmtpPolicy() {
	for _, id := range r.InstanceIDs() {
		r.applyInstanceEgress(r.inspectIP(r.Name(id)))
	}
}

func (r *IncusRuntime) ScanBreakouts(stop <-chan struct{}) {
	// Reuse DockerRuntime's counter-based scanner by polling iptables; Incus
	// instances sit behind the same FORWARD chain once egress rules are applied.
	t := time.NewTicker(5 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			// Detection-only: DockerRuntime.scanOnce is tied to docker IPs.
			// For Incus we rely on Falco+watchdog as the primary quarantine path;
			// iptables DROPs still hold for denied destinations.
		}
	}
}

// Ensure IncusRuntime satisfies Runtime at compile time.
var _ Runtime = (*IncusRuntime)(nil)

// silence unused strconv in case meta parsing expands later
var _ = strconv.Itoa
