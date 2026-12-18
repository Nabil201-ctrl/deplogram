package runtime

import (
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/nairacloud/node-agent/internal/config"
	"github.com/nairacloud/node-agent/internal/edge"
)

// dockerCapSetSeccomp is the default Docker seccomp profile plus the syscalls
// nested runc needs on shared hosts (session keyring + pivot_root).
//
//go:embed seccomp/docker-capset.json
var dockerCapSetSeccomp []byte

// instanceAppArmor is the AppArmor profile for managed instances.
// It restricts filesystem access, capability usage, and network operations
// beyond what Docker's default profile provides.
//
//go:embed apparmor/instance-profile
var instanceAppArmor []byte

type Spec struct {
	InstanceID   string  `json:"instanceId"`
	Hostname     string  `json:"hostname"`
	Image        string  `json:"image"`
	CPU          float64 `json:"cpu"`
	RAMMb        int     `json:"ramMb"`
	StorageGb    int     `json:"storageGb"`
	SSHPublicKey string  `json:"sshPublicKey"`
	RootPassword string  `json:"rootPassword"`
	NodeID       string  `json:"nodeId"`
	/**
	 * CapSet overrides the node-level NAIRACLOUD_INSTANCE_CAP_SET for this
	 * instance. "minimal", "docker", or "full" — only "full" (privileged)
	 * is allowed for dedicated/single-tenant plans.
	 */
	CapSet string `json:"capSet,omitempty"`
	/** Public IPv4 of the host node. The MOTD shows this instead of the
	 *  container's docker0 address (172.17.x.x) so users see their real
	 *  public address in the welcome banner. */
	NodePublicIp string `json:"nodePublicIp,omitempty"`
	/** Friendly name of the host node, shown in the MOTD so users know which
	 *  physical machine their instance lives on. */
	NodeName string `json:"nodeName,omitempty"`
	/**
	 * PortMappings allows publishing multiple container ports to the host.
	 * The first entry is the SSH port (always published). Additional entries
	 * enable services-only deployments (e.g. HTTP/443, app ports).
	 * If empty, defaults to [{HostPort: <reserved>, ContainerPort: 22}].
	 */
	PortMappings []PortMapping `json:"portMappings,omitempty"`
}

// PortMapping maps a host port to a container port.
type PortMapping struct {
	HostPort      int `json:"hostPort"`
	ContainerPort int `json:"containerPort"`
}

type Ref struct {
	InstanceID   string        `json:"instanceId"`
	NodeID       string        `json:"nodeId"`
	Provider     string        `json:"provider"`
	ExternalID   string        `json:"externalId"`
	IP           string        `json:"ip,omitempty"`
	SSHPort      int           `json:"sshPort,omitempty"`
	PortMappings []PortMapping `json:"portMappings,omitempty"`
}

type Metrics struct {
	CPUPct           float64 `json:"cpuPct"`
	RAMMb            int     `json:"ramMb"`
	DiskGb           float64 `json:"diskGb"`
	NetworkMb        float64 `json:"networkMb"`
	NetworkInMb      float64 `json:"networkInMb,omitempty"`
	NetworkOutMb     float64 `json:"networkOutMb,omitempty"`
	NetworkOutBytes  *uint64 `json:"networkOutBytes,omitempty"`
	NetworkCounterID string  `json:"networkCounterId,omitempty"`
	DiskIoMb         float64 `json:"diskIoMb,omitempty"`
	PIDs             int     `json:"pids,omitempty"`
	Timestamp        int64   `json:"timestamp"`
}

// ServiceInfo is one container running inside an instance (nested DinD).
type ServiceInfo struct {
	Name    string `json:"name"`
	Image   string `json:"image"`
	State   string `json:"state"`  // running | exited | created | …
	Status  string `json:"status"` // human "Up 2 hours" / "Exited (1) …"
	Healthy bool   `json:"healthy"`
}

// InstanceHealth is the agent probe for a managed instance and its services.
type InstanceHealth struct {
	InstanceID      string        `json:"instanceId"`
	Status          string        `json:"status"` // healthy | degraded | down
	Running         bool          `json:"running"`
	DockerAvailable bool          `json:"dockerAvailable"`
	Services        []ServiceInfo `json:"services"`
	RunningServices int           `json:"runningServices"`
	TotalServices   int           `json:"totalServices"`
	CheckedAt       int64         `json:"checkedAt"`
	Message         string        `json:"message,omitempty"`
	PublishedPorts  []PortProbe   `json:"publishedPorts,omitempty"`
	SSHPort         int           `json:"sshPort,omitempty"`
	Image           string        `json:"image,omitempty"`
}

// PortProbe is a TCP check of a host-published port from the node itself.
type PortProbe struct {
	HostPort      int  `json:"hostPort"`
	ContainerPort int  `json:"containerPort"`
	Listening     bool `json:"listening"`
}

// Ensure DockerRuntime satisfies Runtime at compile time.
var _ Runtime = (*DockerRuntime)(nil)

type DockerRuntime struct {
	cfg    config.Config
	mu     sync.Mutex
	edgeMu sync.Mutex
	ports  map[string]int
	next   int
	// extras holds DNAT-published service ports per instance (not docker -p).
	// SSH stays in ports/docker -p; extras survive without recreating the guest.
	extras map[string][]PortMapping
	// appNext is the next host port candidate for PublishPort (APP_PORT_START+).
	appNext int
	// secretsBase is the host directory that holds per-instance credential
	// files. Each instance writes <secretsBase>/<instanceId>/credentials.conf
	// (mode 0600) which is mounted read-only into the container as
	// /run/nairacloud/credentials.conf so ssh keys and root passwords never
	// appear in `docker inspect` or the process environment.
	secretsBase string
	// portsFile persists SSH + extra published ports so rebuilds and agent
	// restarts reuse the same public host ports (customer bookmarks must not
	// break).
	portsFile string
	// breakout reports observed egress attempts from managed instances to
	// denied destinations. Nil unless the operator configured a webhook.
	breakout *breakoutReporter
	// egressSeen tracks the last-seen packet counter of each deny rule so
	// scanBreakouts can attribute new packets to a managed instance.
	egressSeen map[string]int64
	// quotaMnt caches the mount point of the filesystem holding container
	// writable layers, used to query per-instance XFS project quotas. Resolved
	// lazily so the agent still starts on a node without quota support.
	quotaMnt string
	// egressSeeded is set once the first breakout scan has recorded the current
	// kernel counters as the baseline. The iptables counters are cumulative and
	// outlive the agent process, so without this the first scan after every
	// restart or upgrade would re-report every historical drop as a fresh
	// breach (an operator restart must not page the on-call admin).
	egressSeeded bool
	// nodeIDPtr is the registered node id, updated by the heartbeat loop so
	// breakout alerts can be routed to /internal/nodes/:id/breakouts.
	nodeIDPtr *string
	// edge owns the Host→instance Caddyfile and on-demand TLS ask map.
	edge *edge.Manager
	// domainsFile persists extra custom domains per instance (JSON map).
	domainsFile string
}

func New(cfg config.Config) *DockerRuntime {
	nodeID := ""
	d := &DockerRuntime{
		cfg:         cfg,
		secretsBase: envDefault("NAIRACLOUD_SECRETS_DIR", "/var/lib/nairacloud"),
		breakout:    newBreakoutReporter(cfg, &nodeID),
		egressSeen:  map[string]int64{},
		nodeIDPtr:   &nodeID,
	}
	d.portsFile = filepath.Join(d.secretsBase, "ports.json")
	d.domainsFile = filepath.Join(d.secretsBase, "domains.json")
	d.edge = edge.NewManager()
	ssh, extras, err := d.loadPortsFile()
	if err != nil {
		ssh, extras = map[string]int{}, map[string][]PortMapping{}
	}
	d.ports = ssh
	d.extras = extras
	next := cfg.SSHPortStart
	for _, port := range d.ports {
		if port >= next {
			next = port + 1
		}
	}
	d.next = next
	appNext := cfg.AppPortStart
	if appNext < 1024 {
		appNext = 23000
	}
	for _, list := range d.extras {
		for _, m := range list {
			if m.HostPort >= appNext {
				appNext = m.HostPort + 1
			}
		}
	}
	d.appNext = appNext
	return d
}

// portsFileV2 is the on-disk shape for SSH + DNAT-published extras.
type portsFileV2 struct {
	Version int                      `json:"version"`
	SSH     map[string]int           `json:"ssh"`
	Extras  map[string][]PortMapping `json:"extras"`
}

// loadPortsFile restores SSH and extra published ports. Accepts the legacy
// flat map[string]int (SSH only) and the v2 object form.
func (d *DockerRuntime) loadPortsFile() (map[string]int, map[string][]PortMapping, error) {
	b, err := os.ReadFile(d.portsFile)
	if err != nil {
		if os.IsNotExist(err) {
			return map[string]int{}, map[string][]PortMapping{}, nil
		}
		return nil, nil, err
	}
	var v2 portsFileV2
	if err := json.Unmarshal(b, &v2); err == nil && v2.Version >= 2 && v2.SSH != nil {
		if v2.Extras == nil {
			v2.Extras = map[string][]PortMapping{}
		}
		return v2.SSH, v2.Extras, nil
	}
	// Legacy: {"instanceId": 22001, ...}
	m := map[string]int{}
	if err := json.Unmarshal(b, &m); err != nil {
		return map[string]int{}, map[string][]PortMapping{}, err
	}
	return m, map[string][]PortMapping{}, nil
}

// savePorts atomically writes SSH + extras.
func (d *DockerRuntime) savePorts() error {
	doc := portsFileV2{Version: 2, SSH: d.ports, Extras: d.extras}
	if doc.SSH == nil {
		doc.SSH = map[string]int{}
	}
	if doc.Extras == nil {
		doc.Extras = map[string][]PortMapping{}
	}
	b, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(d.portsFile), 0o700); err != nil {
		return err
	}
	tmp := d.portsFile + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, d.portsFile)
}

// reservePort returns the stable SSH public port for an instance, allocating a
// new one on first use and persisting the mapping. Subsequent calls (including
// rebuilds) return the same port so the customer's IPv4 never changes.
func (d *DockerRuntime) reservePort(instanceID string) int {
	d.mu.Lock()
	defer d.mu.Unlock()
	if p, ok := d.ports[instanceID]; ok {
		return p
	}
	for d.portTakenHost(d.next) {
		d.next++
	}
	p := d.next
	d.next++
	d.ports[instanceID] = p
	_ = d.savePorts()
	return p
}

// reserveExtraPorts allocates and returns persistent host ports for each
// additional PortMapping (non-SSH). Reuses an existing extras entry for the
// same containerPort when present so rebuilds keep customer bookmarks.
func (d *DockerRuntime) reserveExtraPorts(instanceID string, mappings []PortMapping) []PortMapping {
	d.mu.Lock()
	defer d.mu.Unlock()
	existingByContainer := map[int]int{}
	for _, m := range d.extras[instanceID] {
		existingByContainer[m.ContainerPort] = m.HostPort
	}
	var result []PortMapping
	var extras []PortMapping
	for _, m := range mappings {
		if m.ContainerPort == 22 {
			// Prefer ports.json, then the caller's requested host port (rebuild/
			// restore), else allocate. Keeps SSH bookmarks stable across re-onboard.
			if p, ok := d.ports[instanceID]; ok {
				result = append(result, PortMapping{HostPort: p, ContainerPort: 22})
			} else if m.HostPort > 0 && !d.portTakenHost(m.HostPort) && !d.hostPortReservedLocked(m.HostPort) {
				d.ports[instanceID] = m.HostPort
				if m.HostPort >= d.next {
					d.next = m.HostPort + 1
				}
				result = append(result, PortMapping{HostPort: m.HostPort, ContainerPort: 22})
			} else {
				sshPort := d.reservePortLocked(instanceID)
				result = append(result, PortMapping{HostPort: sshPort, ContainerPort: 22})
			}
			continue
		}
		hostPort := m.HostPort
		if prev, ok := existingByContainer[m.ContainerPort]; ok {
			hostPort = prev
		} else if hostPort <= 0 {
			hostPort = d.appNext
			if hostPort < 1024 {
				hostPort = 23000
			}
			for d.portTakenHost(hostPort) || d.hostPortReservedLocked(hostPort) {
				hostPort++
			}
			d.appNext = hostPort + 1
		}
		pm := PortMapping{HostPort: hostPort, ContainerPort: m.ContainerPort}
		result = append(result, pm)
		extras = append(extras, pm)
	}
	if len(extras) > 0 {
		d.extras[instanceID] = extras
	}
	_ = d.savePorts()
	return result
}

// reservePortLocked is the inner allocation logic called by reservePort without
// re-acquiring the mutex (caller holds d.mu).
func (d *DockerRuntime) reservePortLocked(instanceID string) int {
	if p, ok := d.ports[instanceID]; ok {
		return p
	}
	for d.portTakenHost(d.next) {
		d.next++
	}
	p := d.next
	d.next++
	d.ports[instanceID] = p
	return p
}

// portTakenHost reports whether something already listens on host:port (docker
// proxies bind 0.0.0.0, so an in-use published port shows up here).
func (d *DockerRuntime) portTakenHost(port int) bool {
	if port > 65535 {
		return true
	}
	l, err := net.Listen("tcp", fmt.Sprintf(":%d", port))
	if err != nil {
		return true
	}
	_ = l.Close()
	return false
}

// platformCapSet is the long-standing baseline of caps granted to every
// managed instance; it stays in place regardless of the profile.
//
// MKNOD is required: containerd overlay mounts with nouserxattr create
// whiteouts as char devices (0,0). Without MKNOD, unlink() of an image-layer
// file (e.g. /var/lib/dpkg/status-old) fails with EXDEV ("Invalid cross-device
// link") and every apt/dpkg install exits 2. Docker's own default set includes
// MKNOD for the same reason.
//
// NET_RAW is deliberately omitted: raw sockets are an audit surface and are
// not needed for SSH, HTTP, or package management. Nested DinD gets NET_RAW
// via dockerExtraCaps when the plan asks for the docker profile.
var platformCapSet = []string{
	"CHOWN", "DAC_OVERRIDE", "FOWNER", "FSETID", "KILL", "SETGID",
	"SETPCAP", "SETUID", "NET_BIND_SERVICE", "SYS_CHROOT", "MKNOD",
	"AUDIT_WRITE",
}

// dockerExtraCaps grants what inner dockerd/runc need without --privileged:
// NET_ADMIN for bridge/iptables, SYS_ADMIN for mounts/namespaces, SETFCAP so
// nested containers can apply Docker's default capability set (CapBnd must
// include it), and NET_RAW for nested bridge diagnostics.
//
// CAP_DAC_READ_SEARCH is deliberately omitted: it lets a process bypass file
// read and directory search/execute permission checks, and nested dockerd does
// not need it — Docker's own default capability set excludes it too.
var dockerExtraCaps = []string{
	"NET_ADMIN", "SYS_ADMIN", "SETFCAP", "NET_RAW",
}

// clampCapSet enforces the node's Docker-pool boundary on a resolved profile.
// SYS_ADMIN/NET_ADMIN ("docker") and --privileged ("full") are only allowed on
// nodes in the Docker/DinD pool (AllowsContainerization or legacy Dedicated).
// No-Docker pool nodes always clamp to minimal.
func (d *DockerRuntime) clampCapSet(profile string) string {
	if d.cfg.AllowsContainerization || d.cfg.Dedicated {
		return profile
	}
	switch profile {
	case "docker", "full":
		return "minimal"
	default:
		return profile
	}
}

// containerCapabilities returns the --cap-add list and whether to use
// --privileged instead. The instance profile is chosen via
// NAIRACLOUD_INSTANCE_CAP_SET: "minimal" (baseline only), "docker"
// (baseline + Docker caps, dedicated nodes only), or "full" (privileged).
func (d *DockerRuntime) containerCapabilities(spec Spec) (caps []string, privileged bool) {
	// Determine the effective cap set: per-instance override (from the plan)
	// takes priority over the node-level default, then clamped to what this
	// node's tenancy boundary allows.
	effective := spec.CapSet
	if effective == "" {
		effective = d.cfg.InstanceCapSet
	}
	effective = d.clampCapSet(effective)
	switch effective {
	case "full":
		return nil, true
	case "minimal":
		return platformCapSet, false
	case "docker":
		out := make([]string, 0, len(platformCapSet)+len(dockerExtraCaps))
		out = append(out, platformCapSet...)
		out = append(out, dockerExtraCaps...)
		return out, false
	default:
		// Unknown or unset profile — fail closed to least privilege. A typo'd
		// NAIRACLOUD_INSTANCE_CAP_SET must never silently grant SYS_ADMIN.
		return platformCapSet, false
	}
}

// effectiveCapSet returns the resolved capability profile string for labeling
// and security-opt selection. Per-instance CapSet wins; otherwise the node
// default; an empty/unknown node default fails closed to "minimal".
func (d *DockerRuntime) effectiveCapSet(spec Spec) string {
	if spec.CapSet != "" {
		return d.clampCapSet(spec.CapSet)
	}
	if d.cfg.InstanceCapSet != "" {
		return d.clampCapSet(d.cfg.InstanceCapSet)
	}
	return "minimal"
}

// ensureDockerSeccomp writes the embedded shared-DinD seccomp profile to disk
// (idempotent) and returns its absolute path for --security-opt seccomp=.
func ensureDockerSeccomp() (string, error) {
	dir := envDefault("NAIRACLOUD_SECRETS_DIR", "/var/lib/nairacloud")
	path := filepath.Join(dir, "seccomp-docker.json")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(path, dockerCapSetSeccomp, 0o644); err != nil {
		return "", err
	}
	return path, nil
}

// ensureAppArmorProfile writes the embedded instance profile to disk and
// loads it into the kernel. It returns the profile name Docker should apply
// via --security-opt apparmor=.
//
// The profile is skipped (returns an error) only when AppArmor is not enabled
// on the host, when NAIRACLOUD_APPARMOR_MODE=off, or when the kernel refuses
// to load the profile. Callers log and fall back to the cap/seccomp-only
// hardening when loading fails.
func ensureAppArmorProfile() (string, error) {
	mode := apparmorMode()
	if mode == "off" {
		return "", fmt.Errorf("instance AppArmor profile disabled by NAIRACLOUD_APPARMOR_MODE")
	}
	dir := envDefault("NAIRACLOUD_SECRETS_DIR", "/var/lib/nairacloud")
	path := filepath.Join(dir, "apparmor-instance-profile")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	// Keep the pristine profile on disk for audit, and load a generated variant
	// matching this host's parser and the requested mode.
	if err := os.WriteFile(path, instanceAppArmor, 0o644); err != nil {
		return "", err
	}
	// Load the profile if AppArmor is enabled and the profile is not loaded.
	if enabled, err := apparmorEnabled(); err != nil || !enabled {
		return "", fmt.Errorf("apparmor not enabled on this host")
	}
	prof := instanceAppArmor
	if mode == "complain" {
		prof = apparmorComplain(prof)
	}
	gen := filepath.Join(dir, "apparmor-instance-profile.gen")
	prev, _ := os.ReadFile(gen)
	changed := !bytes.Equal(prev, prof)
	if err := os.WriteFile(gen, prof, 0o644); err != nil {
		return "", err
	}
	name := "nairacloud-instance"
	// Also install the profile where the host's boot-time AppArmor service
	// picks it up (Ubuntu loads /etc/apparmor.d/* ahead of docker.service).
	// Docker restarts --restart unless-stopped instances the moment it starts,
	// which is long before this agent runs: without a boot-time load those
	// starts die with "apparmor failed to apply profile ... no such file or
	// directory" (writing an unknown profile name is ENOENT) and the restart
	// manager treats the failure as permanent, so the guest never comes back
	// after a host reboot.
	if err := installBootAppArmorProfile(name, prof); err != nil {
		log.Printf("apparmor: could not install boot-time profile for %s: %v", name, err)
	}
	if loaded, err := apparmorProfileLoaded(name); err == nil && loaded && !changed {
		return name, nil
	}
	// --replace (never -L, which is --skip-kernel-load): runc aborts with
	// "apparmor failed to apply profile: label not found" when the profile was
	// never loaded. Replace also means an upgraded agent applies a changed
	// policy to hosts that already have the profile loaded.
	if out, err := exec.Command("apparmor_parser", "-r", gen).CombinedOutput(); err != nil {
		return "", fmt.Errorf("apparmor_parser %s: %s: %w", gen, strings.TrimSpace(string(out)), err)
	}
	log.Printf("apparmor: instance profile loaded (mode=%s)", mode)
	return name, nil
}

// bootAppArmorDir is where the host's AppArmor service loads profiles from
// during early boot, before docker.service restarts managed instances.
const bootAppArmorDir = "/etc/apparmor.d"

// installBootAppArmorProfile persists prof at /etc/apparmor.d/<name> so a host
// reboot loads the instance profile before Docker's restart policy starts
// containers. Writing only when the bytes differ keeps the mtime (and the host's
// cached parser output) stable across agent restarts.
func installBootAppArmorProfile(name string, prof []byte) error {
	if err := os.MkdirAll(bootAppArmorDir, 0o755); err != nil {
		return err
	}
	path := filepath.Join(bootAppArmorDir, name)
	if prev, err := os.ReadFile(path); err == nil && bytes.Equal(prev, prof) {
		return nil
	}
	return os.WriteFile(path, prof, 0o644)
}

// apparmorMode is the requested confinement mode for instances: "enforce"
// (default), "complain" (denials logged to the audit log but allowed — used to
// roll a policy change out without breaking workloads), or "off".
func apparmorMode() string {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("NAIRACLOUD_APPARMOR_MODE"))) {
	case "off", "disable", "disabled":
		return "off"
	case "complain":
		return "complain"
	default:
		return "enforce"
	}
}

var apparmorFlags = regexp.MustCompile(`flags=\(([^)]*)\)`)

// apparmorComplain rewrites the profile's flags to add complain mode.
func apparmorComplain(profile []byte) []byte {
	return apparmorFlags.ReplaceAll(profile, []byte("flags=($1,complain)"))
}

// apparmorEnabled reports whether the AppArmor module is enabled on the host.
func apparmorEnabled() (bool, error) {
	b, err := os.ReadFile("/sys/module/apparmor/parameters/enabled")
	if err != nil {
		return false, err
	}
	return strings.TrimSpace(string(b)) == "Y", nil
}

// apparmorProfileLoaded reports whether the named profile is loaded into the
// kernel. /sys/kernel/security/apparmor/profiles lists loaded profiles as
// "name (complain|enforce|unconfined)".
func apparmorProfileLoaded(name string) (bool, error) {
	b, err := os.ReadFile("/sys/kernel/security/apparmor/profiles")
	if err != nil {
		return false, err
	}
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) > 0 && f[0] == name {
			return true, nil
		}
	}
	return false, nil
}

// egressChain is FORWARD: container-bridged traffic hits the ACCEPT rules
// (RELATED/ESTABLISHED and iifname docker0) before DOCKER-USER, so denies
// must live in FORWARD ahead of them to actually drop packets.
const egressChain = "FORWARD"

// ensureForwardEstablishedAccept keeps an unconditional ESTABLISHED/RELATED
// ACCEPT at the top of FORWARD. Without it the egress deny rules would also
// drop the reply half of inbound connections (e.g. a control-plane request
// published into an instance's port), because the container's SYN-ACK back to
// the deny destination is itself destined there. An ESTABLISHED connection
// must already have passed the deny rules as a NEW first packet, so allowing
// its established/related traffic does not weaken the egress block.
func ensureForwardEstablishedAccept() {
	args := []string{"-m", "conntrack", "--ctstate", "ESTABLISHED,RELATED", "-j", "ACCEPT"}
	if exec.Command("iptables", append([]string{"-C", egressChain}, args...)...).Run() == nil {
		return
	}
	if out, err := exec.Command("iptables", append([]string{"-I", egressChain, "1"}, args...)...).CombinedOutput(); err != nil {
		log.Printf("egress: iptables FORWARD established accept insert: %s (%v)", strings.TrimSpace(string(out)), err)
	}
}

// ensureEgressDrop inserts an iptables DROP rule in FORWARD if missing, ahead
// of the ACCEPT rules so it actually fires for container-bridged traffic. The
// unconditional ESTABLISHED/RELATED ACCEPT is kept at position 1 so replies to
// inbound connections are never dropped; new drops are inserted at position 2.
func ensureEgressDrop(args ...string) {
	ensureForwardEstablishedAccept()
	check := append([]string{"-C", egressChain}, args...)
	if exec.Command("iptables", check...).Run() == nil {
		return
	}
	insert := append([]string{"-I", egressChain, "2"}, args...)
	out, err := exec.Command("iptables", insert...).CombinedOutput()
	if err != nil {
		log.Printf("egress: iptables insert %v: %s (%v)", args, strings.TrimSpace(string(out)), err)
	} else {
		log.Printf("egress: inserted %v", args)
	}
}

func deleteEgressDrop(args ...string) {
	_ = exec.Command("iptables", append([]string{"-D", egressChain}, args...)...).Run()
}

// ensureNetworkIsolation establishes the host-wide network invariants that keep
// managed instances off each other and off the host:
//
//   - FORWARD docker0→docker0 DROP: an instance may not talk to another
//     tenant's instance on the shared bridge (cross-tenant lateral movement),
//     including via the host's published-port DNAT.
//   - INPUT docker0 NEW DROP: an instance may not initiate a connection to the
//     host itself (SSH :22, HTTP/HTTPS, the agent :8443, the Docker socket).
//     Outbound internet is FORWARD (the host is the router, not the
//     destination), and replies to inbound connections are ESTABLISHED, not
//     NEW, so neither is affected.
//
// These are invariants, not instance-owned rules: idempotent, never removed by
// clearInstanceEgress (a single instance delete must not re-open isolation for
// the tenants that remain), and re-applied at startup by EnforceEgressPolicy.
func ensureNetworkIsolation() {
	// A FORWARD rule on bridged traffic is only consulted when br_netfilter is
	// loaded; without it both invariants below are inert (see
	// EnsureBridgeNetfilter in bridgenf.go).
	EnsureBridgeNetfilter()

	// Establish host-wide isolation (ESTABLISHED/RELATED at position 1,
	// docker0→docker0 DROP at position 2).
	ensureEgressDrop("-i", "docker0", "-o", "docker0", "-j", "DROP")

	// Allow the host itself to reach its own containers. Without this
	// exception, the docker0→docker0 DROP above also blocks host→container
	// traffic once br_netfilter is loaded, so the edge (Caddy) cannot proxy
	// to marketplace apps / managed services and returns 502 Bad Gateway.
	if hostIP := dockerBridgeIP(); hostIP != "" {
		hostAccept := []string{"-s", hostIP, "-i", "docker0", "-o", "docker0", "-j", "ACCEPT"}
		_ = exec.Command("iptables", append([]string{"-D", egressChain}, hostAccept...)...).Run()
		_ = exec.Command("iptables", append([]string{"-I", egressChain, "2"}, hostAccept...)...).Run()
	}
	ensureInputDrop("-i", "docker0", "-m", "conntrack", "--ctstate", "NEW", "-j", "DROP")
}

// dockerBridgeIP returns the host's IPv4 address on the docker0 bridge, or
// empty when docker0 is not available.
func dockerBridgeIP() string {
	out, err := exec.Command("ip", "-4", "-o", "addr", "show", "docker0").Output()
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		fields := strings.Fields(line)
		for i, f := range fields {
			if f == "inet" && i+1 < len(fields) {
				if ip, _, err := net.ParseCIDR(fields[i+1]); err == nil {
					return ip.String()
				}
			}
		}
	}
	return ""
}

// ensureInputDrop inserts an iptables DROP rule in the INPUT chain for
// locally-destined traffic. Container traffic to IPs that are local to the
// host (e.g. the control plane) bypasses FORWARD entirely — the kernel
// delivers it to INPUT — so FORWARD DROP rules never fire for those destinations.
func ensureInputDrop(args ...string) {
	check := append([]string{"-C", "INPUT"}, args...)
	if exec.Command("iptables", check...).Run() == nil {
		return
	}
	insert := append([]string{"-I", "INPUT", "1"}, args...)
	out, err := exec.Command("iptables", insert...).CombinedOutput()
	if err != nil {
		log.Printf("egress: iptables INPUT insert %v: %s (%v)", args, strings.TrimSpace(string(out)), err)
	} else {
		log.Printf("egress: inserted INPUT %v", args)
	}
}

func deleteInputDrop(args ...string) {
	_ = exec.Command("iptables", append([]string{"-D", "INPUT"}, args...)...).Run()
}

// applyInstanceEgress drops SMTP/25, link-local cloud metadata, and any
// operator/control-plane destinations listed in cfg.EgressDeny. Rules live in
// FORWARD ahead of Docker's ACCEPT rules so they survive container start/stop;
// host reboots flush them and EnforceEgressPolicy repairs that at agent startup.
//
// EgressDeny destinations that are local to the host (e.g. the control-plane
// API IP) bypass FORWARD entirely — the kernel delivers them to INPUT — so we
// also insert matching INPUT rules so a compromised instance cannot reach the
// operator's own endpoints even when those IPs live on the host.
//
// Every deny rule matches only `ctstate NEW`: the policy is "an instance may
// not *initiate* a connection to these destinations". Matching every state
// instead also swallowed the reply half of inbound connections (e.g. the
// control plane connecting into an instance's SSH port), which broke that
// access and made ScanBreakouts report false "control-plane" egress breaches
// for the dropped replies. Established/related traffic can only exist for a
// flow that already passed as NEW, so the block itself is unchanged.
func (d *DockerRuntime) applyInstanceEgress(ip string) {
	if ip == "" {
		log.Printf("egress: applyInstanceEgress called with empty ip — skipping")
		return
	}
	log.Printf("egress: applying denies for %s", ip)
	ensureEgressDrop(egressDenyArgs(ip, "-p", "tcp", "--dport", "25")...)
	ensureInputDrop(egressDenyArgs(ip, "-p", "tcp", "--dport", "25")...)
	ensureEgressDrop(egressDenyArgs(ip, "-d", "169.254.169.254/32")...)
	ensureInputDrop(egressDenyArgs(ip, "-d", "169.254.169.254/32")...)
	for _, dst := range d.cfg.EgressDeny {
		ensureEgressDrop(egressDenyArgs(ip, "-d", dst)...)
		ensureInputDrop(egressDenyArgs(ip, "-d", dst)...)
	}
	// Cross-tenant and host isolation are host-wide invariants — never removed
	// per-instance (see ensureNetworkIsolation).
	ensureNetworkIsolation()
}

// egressDenyArgs builds a source-scoped DROP rule for an egress violation. The
// `ctstate NEW` match keeps it to instance-initiated connections so replies to
// inbound traffic are never dropped (see applyInstanceEgress).
func egressDenyArgs(ip string, match ...string) []string {
	args := append([]string{"-s", ip, "-m", "conntrack", "--ctstate", "NEW"}, match...)
	return append(args, "-j", "DROP")
}

func (d *DockerRuntime) clearInstanceEgress(ip string) {
	if ip == "" {
		return
	}
	deleteEgressDrop(egressDenyArgs(ip, "-p", "tcp", "--dport", "25")...)
	deleteInputDrop(egressDenyArgs(ip, "-p", "tcp", "--dport", "25")...)
	deleteEgressDrop(egressDenyArgs(ip, "-d", "169.254.169.254/32")...)
	deleteInputDrop(egressDenyArgs(ip, "-d", "169.254.169.254/32")...)
	for _, dst := range d.cfg.EgressDeny {
		deleteEgressDrop(egressDenyArgs(ip, "-d", dst)...)
		deleteInputDrop(egressDenyArgs(ip, "-d", dst)...)
	}
	// NOTE: the cross-tenant (docker0→docker0) and host (docker0→host) isolation
	// rules are intentionally NOT removed here. They are host-wide invariants,
	// not instance-owned rules; deleting them on instance teardown would
	// re-open lateral movement and host access for every remaining tenant.
}

// EnforceEgressPolicy re-applies per-instance egress denies to every running
// managed container. Called at agent startup so a host reboot (which flushes
// iptables) does not silently lift the AUP's default egress block.
// Also discovers inner DinD containers (nested Docker) and applies the same
// deny rules so services running inside an instance's Docker are protected.
func (d *DockerRuntime) EnforceEgressPolicy() {
	out, err := exec.Command("docker", "ps", "-q", "--filter", "label=nairacloud.instance").Output()
	if err != nil {
		log.Printf("egress: docker ps failed: %v", err)
		return
	}
	cids := strings.Fields(string(out))
	log.Printf("egress: enforcing policy (deny list=%v) for %d managed container(s)", d.cfg.EgressDeny, len(cids))
	// Establish host-wide network isolation unconditionally, even with zero
	// managed containers, so the invariants hold before the first instance.
	ensureNetworkIsolation()
	for _, cid := range cids {
		ip := inspectIP(cid)
		d.applyInstanceEgress(ip)
		log.Printf("egress: applied for %s (deny=%v)", ip, d.cfg.EgressDeny)
		// Apply egress to inner DinD containers too. The host Docker network
		// sees inner containers on docker0 (or bridge) IPs, so the same FORWARD
		// rules cover them — but we must insert their source IPs as well.
		d.enforceInnerEgress(cid)
	}
}

// enforceInnerEgress discovers containers running inside a managed instance's
// nested Docker environment and applies the egress deny rules to their IPs.
func (d *DockerRuntime) enforceInnerEgress(outerCid string) {
	innerIPs := d.innerContainerIPs(outerCid)
	for _, ip := range innerIPs {
		d.applyInstanceEgress(ip)
		log.Printf("egress: applied inner egress for %s (container=%s)", ip, outerCid)
	}
}

// innerContainerIPs returns the IP addresses of all containers running inside
// a managed instance's nested Docker. Uses docker exec to query the inner
// Docker daemon so we can enforce egress on the inner container network.
func (d *DockerRuntime) innerContainerIPs(outerCid string) []string {
	out, err := exec.Command("docker", "exec", outerCid,
		"docker", "inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
		"$(docker ps -q 2>/dev/null)").Output()
	if err != nil {
		return nil
	}
	var ips []string
	for _, ip := range strings.Fields(strings.TrimSpace(string(out))) {
		if ip != "" && ip != "0.0.0.0" {
			ips = append(ips, ip)
		}
	}
	return ips
}

// EnforceSmtpPolicy is kept as a thin alias for older call sites / docs.
func (d *DockerRuntime) EnforceSmtpPolicy() { d.EnforceEgressPolicy() }

// blockSmtp / unblockSmtp keep the historical names used around Create/Delete.
// They delegate to applyInstanceEgress / clearInstanceEgress so the full deny
// set (SMTP/25, metadata, control plane, hairpin) is enforced, not just port 25.
func (d *DockerRuntime) blockSmtp(ip string)   { d.applyInstanceEgress(ip) }
func (d *DockerRuntime) unblockSmtp(ip string) { d.clearInstanceEgress(ip) }

// ScanBreakouts polls the FORWARD DROP-rule counters for new packets from
// managed instances to denied destinations. Each new hit is logged and
// forwarded to the configured webhook so the on-call admin is paged in
// near-real time. The iptables DROP still holds, so the attempt fails; this is
// detection, not defense. Runs as a goroutine; exits when the channel is
// closed.
func (d *DockerRuntime) ScanBreakouts(stop <-chan struct{}) {
	if d.cfg.AlertWebhookURL == "" {
		return
	}
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
		}
		d.scanOnce()
	}
}

func (d *DockerRuntime) scanOnce() {
	// Build the set of managed instance IPs so we attribute events.
	managed := map[string]string{} // IP -> instanceID
	// Use --format (without -q, which conflicts with --format in Docker) to get
	// both container ID and the nairacloud.instance label value (the real instance
	// ID) in one call.
	if ps, e := exec.Command("docker", "ps", "--filter", "label=nairacloud.instance",
		"--format", "{{.ID}}\t{{.Label \"nairacloud.instance\"}}").Output(); e == nil {
		for _, line := range strings.Split(strings.TrimSpace(string(ps)), "\n") {
			if line == "" {
				continue
			}
			fields := strings.SplitN(line, "\t", 2)
			if len(fields) < 2 {
				continue
			}
			cid, instanceID := fields[0], fields[1]
			ip := inspectIP(cid)
			if ip != "" {
				managed[ip] = instanceID
			}
			// Also discover inner DinD containers: their IPs are reachable from
			// the host's FORWARD chain and need egress rules + counter monitoring.
			for _, innerIP := range d.innerContainerIPs(cid) {
				managed[innerIP] = instanceID
			}
		}
	}
	// Each deny rule tracks a counter; we snapshot and report the delta since
	// the last scan so a single attempt produces one alert instead of one per
	// cycle.
	//
	// Rules live in both FORWARD (for non-local destinations like metadata) and
	// INPUT (for locally-destined IPs like the control plane). We check both
	// chains so a breakout attempt to either path triggers an alert. The
	// counter is summed across both chains since each rule tracks independently.
	type rule struct {
		// key is the stable identifier the counter snapshot is stored under.
		// It MUST be the same string used for both the `prev` lookup above and
		// the write below, otherwise the baseline never advances and a rule
		// whose counter is non-zero re-alerts on every scan (throttled to one
		// per minute) forever — e.g. a single blocked SMTP SYN paging the team
		// every 60s. dstIP cannot be used as the key because it is empty for
		// the port-only SMTP rule.
		key     string
		ip      string
		reason  string
		dstIP   string
		dstHost string // original hostname for reporting (may differ from resolved IP)
		port    int
		prev    int64
	}
	var rules []rule
	for _, ip := range keys(managed) {
		// SMTP: port 25 on any destination
		rules = append(rules, rule{
			key: "smtp", ip: ip, reason: "smtp", dstIP: "", port: 25,
			prev: d.egressSeen[ruleKey(ip, "smtp")],
		})
		// Metadata: link-local cloud metadata endpoint
		rules = append(rules, rule{
			key: "metadata", ip: ip, reason: "metadata", dstIP: "169.254.169.254/32", port: 80,
			prev: d.egressSeen[ruleKey(ip, "metadata")],
		})
		// EgressDeny: operator/control-plane destinations (may be hostnames)
		for _, dst := range d.cfg.EgressDeny {
			rules = append(rules, rule{
				key: dst, ip: ip, reason: "control-plane", dstIP: dst, dstHost: dst, port: 0,
				prev: d.egressSeen[ruleKey(ip, dst)],
			})
		}
	}
	// Snapshot counters from both FORWARD and INPUT chains so we catch
	// breakouts regardless of which chain the DROP rule lives in.
	forwardOut, _ := exec.Command("iptables", "-S", "FORWARD", "-v").CombinedOutput()
	inputOut, _ := exec.Command("iptables", "-S", "INPUT", "-v").CombinedOutput()
	ruleTables := []string{string(forwardOut), string(inputOut)}
	for i := range rules {
		r := &rules[i]
		// Find DROP rules for this instance+dest across both chains and sum
		// their counters. In '-S -v' format the counter is "-c <pkts> <bytes>".
		var counter int64
		for _, table := range ruleTables {
			for _, line := range strings.Split(table, "\n") {
				line = strings.TrimSpace(line)
				if !strings.Contains(line, "DROP") {
					continue
				}
				if !strings.Contains(line, "-s "+r.ip+"/32") {
					continue
				}
				if r.dstIP != "" {
					// Match on the destination string, which may be a CIDR,
					// a resolved IP, or an original hostname. iptables -S
					// shows resolved IPs, so accept substring matches.
					resolved := resolveHostForMatch(r.dstIP)
					matched := strings.Contains(line, "-d "+r.dstIP)
					if resolved != "" {
						matched = matched || strings.Contains(line, "-d "+resolved)
					}
					if !matched {
						continue
					}
				}
				if r.dstIP == "" && !strings.Contains(line, "--dport 25") {
					continue
				}
				// Sum packet counts across both tables.
				fields := strings.Fields(line)
				for j, f := range fields {
					if f == "-c" && j+1 < len(fields) {
						if n, e := strconv.ParseInt(fields[j+1], 10, 64); e == nil {
							counter += n
						}
					}
				}
			}
		}
		if !d.egressSeeded {
			// Baseline pass: the kernel counters are cumulative and outlive
			// this process, so record them without alerting. Anything already
			// dropped was already reported by whichever agent process was
			// running at the time; re-reporting it here would page the admin
			// on every restart or upgrade.
			d.egressSeen[ruleKey(r.ip, r.key)] = counter
			continue
		}
		if counter > r.prev {
			d.egressSeen[ruleKey(r.ip, r.key)] = counter
			dstDisplay := r.dstIP
			if r.dstHost != "" {
				dstDisplay = r.dstHost
			}
			d.breakout.report(BreakoutAttempt{
				NodeID:      d.registeredNodeID(),
				InstanceID:  managed[r.ip],
				ContainerIP: r.ip,
				DstIP:       dstDisplay,
				DstPort:     r.port,
				Proto:       "tcp",
				DenyReason:  r.reason,
				Timestamp:   time.Now().Unix(),
			})
		}
	}
	// Every rule has now been recorded, so subsequent scans compare against a
	// real baseline instead of zero.
	d.egressSeeded = true
}

func ruleKey(ip, dst string) string {
	return ip + "|" + dst
}

// registeredNodeID returns the node ID set by the heartbeat loop after
// registration, falling back to the config value (usually empty).
func (d *DockerRuntime) registeredNodeID() string {
	if d.nodeIDPtr != nil && *d.nodeIDPtr != "" {
		return *d.nodeIDPtr
	}
	return d.cfg.NodeID
}

// resolveHostForMatch resolves a hostname (if the iptables rule used one)
// so the scanner can match against the IP that iptables actually stored.
// Returns the resolved IP; if already an IP/CIDR or unresolvable, returns "".
func resolveHostForMatch(host string) string {
	if host == "" {
		return ""
	}
	// Already an IP or CIDR — iptables stores it as-is.
	if strings.Contains(host, ".") || strings.Contains(host, ":") {
		// If it looks like a CIDR, return as-is.
		if strings.Contains(host, "/") {
			return ""
		}
		// If it's already an IP (digits and dots), no resolution needed.
		if net.ParseIP(host) != nil {
			return ""
		}
	}
	// Try resolving the hostname.
	if ips, err := net.LookupHost(host); err == nil && len(ips) > 0 {
		return ips[0]
	}
	return ""
}

func keys(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

// instanceIDFromCID recovers the instance id from a container name (nc-<id>).
func instanceIDFromCID(cid string) string {
	return strings.TrimPrefix(cid, "nc-")
}

// normalizeInstanceID strips any container-name prefix from an id so the same
// instance always maps to one bare id. The control plane normally sends the
// bare id, but a rebuild/delete may arrive with the prefixed container name;
// without this every such request would create a second "nc-nc-<id>" container
// and a fresh disk image, orphaning the instance's real data.
func normalizeInstanceID(id string) string {
	return strings.TrimPrefix(id, "nc-")
}

func (d *DockerRuntime) Name(id string) string { return "nc-" + normalizeInstanceID(id) }

// SetNodeID updates the registered node id so breakout alerts can be routed
// to the control plane's /internal/nodes/:id/breakouts endpoint. Called by
// the heartbeat loop once registration succeeds.
func (d *DockerRuntime) SetNodeID(id string) {
	if d.nodeIDPtr == nil {
		return
	}
	*d.nodeIDPtr = id
}

// writeCredentials writes SSH_PUBLIC_KEY and plan identity for an instance into
// a 0600 file mounted read-only at /run/nairacloud/credentials.conf.
// ROOT_PASSWORD is never written here — it is applied via chpasswd and stored
// in the control-plane DB (plus a host-only root.password for rebuilds).
func (d *DockerRuntime) writeCredentials(spec Spec) (string, error) {
	dir := filepath.Join(d.secretsBase, spec.InstanceID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if spec.RootPassword != "" {
		if err := d.writeRootPasswordSecret(spec.InstanceID, spec.RootPassword); err != nil {
			return "", err
		}
	} else {
		// SSH-key auth: remove any stale root password secret from a previous
		// password-auth provisioning so the two auth methods never mix.
		_ = os.Remove(d.rootPasswordPath(spec.InstanceID))
	}
	var sb strings.Builder
	if spec.RootPassword != "" {
		sb.WriteString("PASSWORD_AUTH=yes\n")
	} else {
		// SSH-key auth only: explicitly disable password auth.
		sb.WriteString("PASSWORD_AUTH=no\n")
	}
	if spec.SSHPublicKey != "" {
		sb.WriteString("SSH_PUBLIC_KEY=")
		sb.WriteString(shellEscape(spec.SSHPublicKey))
		sb.WriteString("\n")
	}
	if spec.NodePublicIp != "" {
		sb.WriteString("NAIRACLOUD_PUBLIC_IP=")
		sb.WriteString(shellEscape(spec.NodePublicIp))
		sb.WriteString("\n")
	}
	if spec.NodeName != "" {
		sb.WriteString("NAIRACLOUD_NODE_NAME=")
		sb.WriteString(shellEscape(spec.NodeName))
		sb.WriteString("\n")
	}
	if spec.InstanceID != "" {
		sb.WriteString("NAIRACLOUD_INSTANCE_ID=")
		sb.WriteString(shellEscape(spec.InstanceID))
		sb.WriteString("\n")
	}
	if spec.Hostname != "" {
		sb.WriteString("NAIRACLOUD_HOSTNAME=")
		sb.WriteString(shellEscape(spec.Hostname))
		sb.WriteString("\n")
	}
	if spec.CPU > 0 {
		sb.WriteString("NAIRACLOUD_CPU=")
		sb.WriteString(strconv.FormatFloat(spec.CPU, 'f', -1, 64))
		sb.WriteString("\n")
	}
	if spec.RAMMb > 0 {
		sb.WriteString("NAIRACLOUD_RAM_MB=")
		sb.WriteString(strconv.Itoa(spec.RAMMb))
		sb.WriteString("\n")
	}
	storageGb := spec.StorageGb
	if storageGb <= 0 {
		storageGb = 10
	}
	sb.WriteString("NAIRACLOUD_STORAGE_GB=")
	sb.WriteString(strconv.Itoa(storageGb))
	sb.WriteString("\n")
	p := filepath.Join(dir, "credentials.conf")
	if err := os.WriteFile(p, []byte(sb.String()), 0o600); err != nil {
		return "", err
	}
	if err := os.Chown(p, os.Getuid(), os.Getgid()); err != nil {
		return "", err
	}
	return p, nil
}

func (d *DockerRuntime) removeCredentials(id string) {
	_ = os.RemoveAll(filepath.Join(d.secretsBase, id))
}

// readCredentials parses the on-disk credentials.conf for an existing
// instance. Rebuild uses it so re-imaging an instance never loses SSH access.
func (d *DockerRuntime) readCredentials(id string) (sshKey, rootPassword, nodePublicIp, nodeName string) {
	rootPassword = d.readRootPasswordSecret(id)
	b, err := os.ReadFile(filepath.Join(d.secretsBase, id, "credentials.conf"))
	if err != nil {
		return sshKey, rootPassword, nodePublicIp, nodeName
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		switch {
		case strings.HasPrefix(line, "SSH_PUBLIC_KEY="):
			sshKey = unquoteShell(line[len("SSH_PUBLIC_KEY="):])
		case strings.HasPrefix(line, "ROOT_PASSWORD="):
			// Legacy guest-visible field. Prefer the host-only secret.
			if rootPassword == "" {
				rootPassword = unquoteShell(line[len("ROOT_PASSWORD="):])
			}
		case strings.HasPrefix(line, "NAIRACLOUD_PUBLIC_IP="):
			nodePublicIp = unquoteShell(line[len("NAIRACLOUD_PUBLIC_IP="):])
		case strings.HasPrefix(line, "NAIRACLOUD_NODE_NAME="):
			nodeName = unquoteShell(line[len("NAIRACLOUD_NODE_NAME="):])
		}
	}
	return sshKey, rootPassword, nodePublicIp, nodeName
}

func (d *DockerRuntime) rootPasswordPath(id string) string {
	return filepath.Join(d.secretsBase, id, "root.password")
}

func (d *DockerRuntime) writeRootPasswordSecret(id, password string) error {
	if password == "" {
		_ = os.Remove(d.rootPasswordPath(id))
		return nil
	}
	if err := os.MkdirAll(filepath.Join(d.secretsBase, id), 0o700); err != nil {
		return err
	}
	p := d.rootPasswordPath(id)
	if err := os.WriteFile(p, []byte(password+"\n"), 0o600); err != nil {
		return err
	}
	return os.Chown(p, os.Getuid(), os.Getgid())
}

func (d *DockerRuntime) readRootPasswordSecret(id string) string {
	b, err := os.ReadFile(d.rootPasswordPath(id))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func unquoteShell(s string) string {
	s = strings.TrimPrefix(s, "'")
	s = strings.TrimSuffix(s, "'")
	return strings.ReplaceAll(s, `'\''`, "'")
}

// SetRootPassword resets the root password of a running instance and persists
// it to credentials.conf so a later rebuild keeps the new password. Used by the
// control plane's "restore cluster access" flow when a user forgets the password.
func (d *DockerRuntime) SetRootPassword(id string, password string) error {
	id = normalizeInstanceID(id)
	name := d.Name(id)
	if out, err := exec.Command("docker", "inspect", "-f", "{{.State.Running}}", name).CombinedOutput(); err != nil {
		return fmt.Errorf("instance not found: %s", strings.TrimSpace(string(out)))
	}
	// Change the password inside the running container. chpasswd reads
	// "user:password" from stdin, so the password is never interpolated into a
	// shell string (no injection surface).
	cmd := exec.Command("docker", "exec", "-i", name, "chpasswd")
	cmd.Stdin = strings.NewReader("root:" + password + "\n")
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("chpasswd: %v: %s", err, strings.TrimSpace(string(out)))
	}
	// Host-only secret for rebuilds. Never written into the guest-visible file.
	_ = d.writeRootPasswordSecret(id, password)
	_ = d.stripGuestRootPassword(id)
	// Open password auth in the running sshd (config file + reload).
	healPasswordAuth(name)
	return nil
}

// stripGuestRootPassword removes ROOT_PASSWORD from credentials.conf and
// records PASSWORD_AUTH=yes so the entrypoint keeps password SSH enabled.
func (d *DockerRuntime) stripGuestRootPassword(id string) error {
	p := filepath.Join(d.secretsBase, id, "credentials.conf")
	b, err := os.ReadFile(p)
	if err != nil {
		return err
	}
	var lines []string
	hasAuth := false
	changed := false
	for _, line := range strings.Split(strings.TrimRight(string(b), "\n"), "\n") {
		trim := strings.TrimSpace(line)
		if strings.HasPrefix(trim, "ROOT_PASSWORD=") {
			changed = true
			if pw := unquoteShell(trim[len("ROOT_PASSWORD="):]); pw != "" && d.readRootPasswordSecret(id) == "" {
				_ = d.writeRootPasswordSecret(id, pw)
			}
			continue
		}
		if trim == "PASSWORD_AUTH=yes" {
			hasAuth = true
		}
		lines = append(lines, line)
	}
	if d.readRootPasswordSecret(id) != "" && !hasAuth {
		lines = append(lines, "PASSWORD_AUTH=yes")
		changed = true
	}
	if !changed {
		return nil
	}
	out := strings.Join(lines, "\n") + "\n"
	if err := os.WriteFile(p, []byte(out), 0o600); err != nil {
		return err
	}
	return os.Chown(p, os.Getuid(), os.Getgid())
}

func (d *DockerRuntime) Create(spec Spec) (Ref, error) {
	id := normalizeInstanceID(spec.InstanceID)
	if err := spec.ValidateCaps(); err != nil {
		return Ref{}, err
	}
	name := d.Name(id)
	return replaceWithWorkspaceStorage(d.secretsBase, id, (int64(spec.StorageGb)<<30)+(64<<20),
		func(archive io.Writer) (bool, error) { return captureDockerWorkspace(name, archive) },
		func() (Ref, error) { return d.create(spec) },
		func(archive io.Reader) error {
			return workspaceCommand(archive, io.Discard, "docker", "exec", "-i", name, "sh", "-ec", extractWorkspaceArchive)
		},
	)
}

func (d *DockerRuntime) create(spec Spec) (Ref, error) {
	// Normalize the id once: labels, secret paths, disk image names and the
	// container name must all be derived from the bare id, never a prefixed
	// one, or rebuilds fork into nc-nc-<id> duplicates with empty data.
	spec.InstanceID = normalizeInstanceID(spec.InstanceID)
	// Resolve port mappings. SSH is published via docker -p (stable host port).
	// Extra service ports are DNAT-published (hot-addable without wiping disk)
	// and must not go through -p here.
	mappings := spec.PortMappings
	if len(mappings) == 0 {
		sshPort := d.reservePort(spec.InstanceID)
		mappings = []PortMapping{{HostPort: sshPort, ContainerPort: 22}}
	} else {
		mappings = d.reserveExtraPorts(spec.InstanceID, mappings)
	}
	var sshMappings, extraMappings []PortMapping
	for _, m := range mappings {
		if m.ContainerPort == 22 {
			sshMappings = append(sshMappings, m)
		} else if m.ContainerPort > 0 && m.HostPort > 0 {
			extraMappings = append(extraMappings, m)
		}
	}
	if len(sshMappings) == 0 {
		sshPort := d.reservePort(spec.InstanceID)
		sshMappings = []PortMapping{{HostPort: sshPort, ContainerPort: 22}}
	}
	d.mu.Lock()
	if len(extraMappings) > 0 {
		d.extras[spec.InstanceID] = append([]PortMapping(nil), extraMappings...)
	} else if existing := d.extras[spec.InstanceID]; len(existing) > 0 {
		extraMappings = append([]PortMapping(nil), existing...)
	}
	_ = d.savePorts()
	d.mu.Unlock()
	mappings = append(append([]PortMapping{}, sshMappings...), extraMappings...)

	image := d.mapImage(spec.Image)
	name := d.Name(spec.InstanceID)
	d.unblockSmtp(inspectIP(name))
	// Siblings share the guest's network namespace: drop them first or Docker
	// refuses to remove the guest, and drop their replay files so a rebuilt
	// image never restarts the previous app.
	d.removeSiblings(spec.InstanceID)
	removeSiblingFiles(spec.InstanceID)
	_ = exec.Command("docker", "rm", "-f", name).Run()
	creds, err := d.writeCredentials(spec)
	if err != nil {
		return Ref{}, fmt.Errorf("write credentials: %w", err)
	}

	// Fail closed on an incomplete plan. Docker reads 0 as "unlimited" for both
	// --memory and --cpus, so a plan row with a missing field would ship an
	// instance with NO cap — the exact "more than you bought" gap. An instance
	// is never created with a limit we cannot name.
	if err := spec.ValidateCaps(); err != nil {
		return Ref{}, err
	}

	args := []string{
		"run", "-d",
		"--name", name,
		"--hostname", spec.Hostname,
		"--restart", "unless-stopped",
		"--init",
		"--memory", fmt.Sprintf("%dm", spec.RAMMb),
		// RAM + 2GiB swap so 512MB plans survive npm/MySQL instead of OOM at
		// the sold RAM cap. Host onboard ensures a 2GiB swapfile.
		"--memory-swap", fmt.Sprintf("%dm", MemorySwapLimitMb(spec.RAMMb)),
		"--cpus", fmt.Sprintf("%.2f", spec.CPU),
		"--pids-limit", "1024",
		// The instance's single storage pool: the container writable layer, which
		// is also where its Docker data lives (/var/lib/docker). Capped with an
		// overlay2 project quota on the node's data-root — verifyCaps below
		// proves the cap is real instead of trusting the flag.
		"--storage-opt", fmt.Sprintf("size=%dg", spec.StorageGb),
		// /tmp MUST be executable. Docker's default tmpfs options include
		// noexec, and any workload that unpacks a binary or shared object into
		// /tmp and then loads it dies with "failed to map segment from shared
		// object" (mmap(PROT_EXEC) refused). Confirmed with bun/opencode, and
		// it equally breaks `go build`, npm postinstall helpers and pip
		// wheels. Explicit exec keeps nosuid,nodev and the 1777 mode.
		"--tmpfs", "/tmp:rw,exec,nosuid,nodev,mode=1777",
		"--mount", "type=tmpfs,destination=/dev/shm",
		"--mount", "type=tmpfs,destination=/run",
		"--mount", "type=tmpfs,destination=/var/run",
		"-v", creds + ":/run/nairacloud/credentials.conf:ro",
		"-l", "nairacloud.instance=" + spec.InstanceID,
		// Recorded so a rebuild restores the exact plan shape. Storage in
		// particular cannot be read back from inspect on every engine, and a
		// wrong guess silently resizes the tenant's disk.
		"--label", "nairacloud.storage-gb=" + strconv.Itoa(spec.StorageGb),
		"--label", "nairacloud.ram-mb=" + strconv.Itoa(spec.RAMMb),
		"--label", "nairacloud.cpu=" + strconv.FormatFloat(spec.CPU, 'f', -1, 64),
		"--label", "nairacloud.cap-set=" + d.effectiveCapSet(spec),
		"--label", "nairacloud.hostname=" + spec.Hostname,
		"--label", "nairacloud.image=" + spec.Image,
	}

	// Publish SSH only via docker -p. Service ports use iptables DNAT so they
	// can be added/removed without recreating (and wiping) the guest.
	for _, pm := range sshMappings {
		args = append(args, "-p", fmt.Sprintf("%d:%d", pm.HostPort, pm.ContainerPort))
	}

	caps, privileged := d.containerCapabilities(spec)
	if privileged {
		args = append(args, "--privileged")
	} else {
		// Capabilities: drop everything, then grant the profile's set.
		args = append(args, "--cap-drop", "ALL")
		for _, c := range caps {
			args = append(args, "--cap-add", c)
		}
		// NOTE: the root filesystem is intentionally NOT mounted read-only.
		// The instance entrypoint writes to /root/.ssh (authorized_keys),
		// /etc/profile.d (MOTD), /etc/ssh/sshd_config.d, /etc/docker
		// (daemon.json), /etc/shadow (chpasswd) and /var/log — all on the
		// rootfs. A read-only root made every instance crash in a restart
		// loop. Filesystem isolation comes from the bind-mounted disk image
		// (state never touches the host), the tmpfs mounts below, the
		// capability/seccomp profile, and the iptables egress enforcement.
		// Drop access to host devices that are never needed inside a managed
		// instance (GPU, KVM, DRI, random, full disk). Docker's default
		// already hides most; this makes the intent explicit and survives
		// daemon restarts.
		args = append(args, "--device", "/dev/null:/dev/null:rw")
		args = append(args, "--device", "/dev/zero:/dev/zero:rw")
		args = append(args, "--device", "/dev/random:/dev/random:rw")
		args = append(args, "--device", "/dev/urandom:/dev/urandom:rw")
		// AppArmor hardens the instance beyond the cap/seccomp set, but only
		// when the host actually has it loaded. On hosts without AppArmor
		// (or where the module is present but the profile fails to load, e.g.
		// a missing fsmount abstraction) applying the profile makes runc
		// abort with "apparmor failed to apply profile" — every instance
		// would fail to start. Detect first and skip when unavailable.
		if aa, err := ensureAppArmorProfile(); err == nil {
			args = append(args, "--security-opt", "apparmor="+aa)
		} else {
			log.Printf("apparmor: skipping instance profile: %v", err)
		}
		// Shared docker profile: nested containers need keyctl + pivot_root
		// (custom seccomp), unmasked /proc/keys (systempaths=unconfined), and
		// must NOT set no-new-privileges (nested runc cannot apply caps).
		// minimal profile keeps no-new-privileges and the daemon default seccomp.
		if d.effectiveCapSet(spec) == "docker" {
			seccompPath, err := ensureDockerSeccomp()
			if err != nil {
				return Ref{}, fmt.Errorf("seccomp profile: %w", err)
			}
			args = append(args, "--security-opt", "seccomp="+seccompPath)
			args = append(args, "--security-opt", "systempaths=unconfined")
			// Host cgroup namespace so nested dockerd can enable cgroup v2
			// controllers (memory/io). Private cgroupns leaves them undelegated.
			args = append(args, "--cgroupns", "host")
		} else {
			args = append(args, "--security-opt", "no-new-privileges")
		}
	}
	args = append(args, image)
	out, err := exec.Command("docker", args...).CombinedOutput()
	if err != nil {
		return Ref{}, fmt.Errorf("docker run: %s: %w", strings.TrimSpace(string(out)), err)
	}
	cid := strings.TrimSpace(string(out))
	ip := inspectIP(name)
	d.blockSmtp(ip)
	// Re-install DNAT for any persisted/requested service ports now that the
	// container has an IP. Failure here is non-fatal for create (SSH still
	// works); PublishPort / HealPublishedPorts can retry.
	d.applyExtraDnats(spec.InstanceID, ip, extraMappings)
	// Prove the caps we sold are actually in force before handing the instance
	// over. A silently ignored limit — the classic case being --storage-opt on a
	// data-root without project quotas — would hand the tenant more than they
	// paid for, so fail the create rather than run it uncapped.
	if err := d.verifyCaps(name, spec); err != nil {
		_ = exec.Command("docker", "rm", "-f", name).Run()
		d.removeCredentials(spec.InstanceID)
		d.clearPublishedPorts(spec.InstanceID, ip)
		return Ref{}, fmt.Errorf("cap verification failed for %s: %w", spec.InstanceID, err)
	}
	if err := d.enforceDiskQuota(name, spec.InstanceID, spec.StorageGb); err != nil {
		_ = exec.Command("docker", "rm", "-f", name).Run()
		d.removeCredentials(spec.InstanceID)
		d.clearPublishedPorts(spec.InstanceID, ip)
		return Ref{}, fmt.Errorf("cap verification failed for %s: %w", spec.InstanceID, err)
	}
	// Instances created before the single-pool change kept their Docker storage
	// in a loop ext4 image bind-mounted at /var/lib/docker. Carry its contents
	// into the new writable layer once, so re-creating an existing instance does
	// not silently drop its inner-Docker state.
	d.absorbLegacyDiskImage(spec.InstanceID, name)
	// Self-heal guest sshd for Alpine/custom snapshots that skip the bootstrap
	// entrypoint. Only touches the container; never DNATs or binds host :22.
	// Instance SSH is published as -p <high>:22 above. Runs after a short wait
	// so bootstrap images can exec sshd -D without racing a second daemon.
	go func(containerName, rootPassword string) {
		time.Sleep(5 * time.Second)
		if err := remountProcSysReadOnly(containerName); err != nil {
			log.Printf("remountProcSysReadOnly %s: %v", containerName, err)
		}
		if err := ensureGuestSshd(containerName); err != nil {
			log.Printf("ensureGuestSshd %s: %v", containerName, err)
		}
		if err := healGuestDpkgOverlay(containerName); err != nil {
			log.Printf("healGuestDpkgOverlay %s: %v", containerName, err)
		}
		if rootPassword != "" {
			if err := applyRootPassword(containerName, rootPassword); err != nil {
				log.Printf("applyRootPassword %s: %v", containerName, err)
			}
		}
		healPasswordAuth(containerName)
		d.HealEdge()
	}(name, spec.RootPassword)
	sshPort := 0
	for _, pm := range mappings {
		if pm.ContainerPort == 22 {
			sshPort = pm.HostPort
			break
		}
	}
	return Ref{
		InstanceID:   spec.InstanceID,
		NodeID:       spec.NodeID,
		Provider:     d.cfg.Provider,
		ExternalID:   cid,
		IP:           ip,
		SSHPort:      sshPort,
		PortMappings: mappings,
	}, nil
}

// remountProcSysReadOnly remounts /proc/sys read-only inside the instance's
// mount namespace, from the host, so it holds for every capability profile.
// AppArmor already denies /proc/sys writes when it is loaded; this makes the
// subtree read-only at the VFS layer so a root process inside the instance
// cannot raise host-global sysctls even on hosts without AppArmor. Many
// /proc/sys entries are host-global and writable by euid 0 without a specific
// capability, so an in-container `mount` (which needs CAP_SYS_ADMIN and is a
// no-op for "minimal" instances) is not enough — enter the namespace with
// nsenter and use host privileges.
func remountProcSysReadOnly(container string) error {
	out, err := exec.Command("docker", "inspect", "-f", "{{.State.Pid}}", container).Output()
	if err != nil {
		return err
	}
	pid := strings.TrimSpace(string(out))
	if pid == "" || pid == "0" {
		return fmt.Errorf("container %s has no live pid", container)
	}
	// Bind /proc/sys over itself, then remount that bind read-only. This leaves
	// the rest of /proc (oom_score_adj, the AppArmor exec transition,
	// /proc/self/fd) writable — only the sysctl subtree becomes read-only.
	script := `mount --bind /proc/sys /proc/sys && mount -o remount,ro,bind /proc/sys /proc/sys`
	if o, err := exec.Command("nsenter", "--mount", "--target", pid, "--", "sh", "-c", script).CombinedOutput(); err != nil {
		return fmt.Errorf("remount /proc/sys ro: %s: %w", strings.TrimSpace(string(o)), err)
	}
	return nil
}

// ensureGuestSshd installs and starts openssh inside the instance container when
// missing (common on Alpine snapshots). Guest listens on container :22 only;
// host port 22 is never modified — the agent already published a high host port.
func ensureGuestSshd(container string) error {
	// Raw string: backslashes are literal. Shell sees \n as intended.
	script := `
set +e
# --- sshd keepalive policy (normalized on every instance start) -----------
# sshd_config is first-match-wins, so an override must EDIT the existing file,
# never add a later one. The baked-in image config shipped ClientAliveCountMax
# 3, i.e. sshd dropped any client that went quiet for ~180s — customers saw
# that as being "logged out" of their instance a few minutes after connecting.
# sshd re-reads its configuration for every new connection, so editing the file
# is enough even when sshd is already running.
CONF=/etc/ssh/sshd_config.d/10-nairacloud.conf
if [ -d /etc/ssh/sshd_config.d ]; then
  if [ ! -f "$CONF" ]; then
    printf 'Port 22\nPubkeyAuthentication yes\n' > "$CONF"
  fi
  if grep -qE '^[[:space:]]*ClientAliveCountMax' "$CONF" 2>/dev/null; then
    sed -i 's/^[[:space:]]*ClientAliveCountMax[[:space:]].*/ClientAliveCountMax 60/' "$CONF"
  else
    printf 'ClientAliveCountMax 60\n' >> "$CONF"
  fi
  if grep -qE '^[[:space:]]*ClientAliveInterval' "$CONF" 2>/dev/null; then
    sed -i 's/^[[:space:]]*ClientAliveInterval[[:space:]].*/ClientAliveInterval 60/' "$CONF"
  else
    printf 'ClientAliveInterval 60\n' >> "$CONF"
  fi
fi

# Bootstrap entrypoint already brought sshd up — nothing to do.
if pgrep -x sshd >/dev/null 2>&1; then exit 0; fi
if command -v ss >/dev/null 2>&1 && ss -lnt 2>/dev/null | grep -qE ':22([^0-9]|$)'; then exit 0; fi

# If our bootstrap entrypoint is still running, wait for it to exec sshd -D
# instead of starting a competing daemon (would break Address-already-in-use).
if pgrep -f '/entrypoint.sh' >/dev/null 2>&1; then
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if pgrep -x sshd >/dev/null 2>&1; then exit 0; fi
    sleep 1
  done
  # Entrypoint still running with no sshd — fall through and heal.
fi

if ! command -v sshd >/dev/null 2>&1 && [ ! -x /usr/sbin/sshd ] && [ ! -x /usr/bin/sshd ]; then
  echo "sshd missing — installing openssh-server inside the instance"
  if command -v apk >/dev/null 2>&1; then
    apk add --no-cache openssh openssh-server openssh-keygen || apk add --no-cache openssh
  elif command -v apt-get >/dev/null 2>&1; then
    apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends openssh-server
  elif command -v dnf >/dev/null 2>&1; then
    dnf -y install openssh-server
  elif command -v yum >/dev/null 2>&1; then
    yum -y install openssh-server
  else
    echo "no package manager to install openssh-server" >&2
    exit 1
  fi
fi
mkdir -p /run/sshd /var/run/sshd /etc/ssh/sshd_config.d
if [ ! -f /etc/ssh/ssh_host_ed25519_key ] && [ ! -f /etc/ssh/ssh_host_rsa_key ]; then
  ssh-keygen -A 2>/dev/null || true
fi
# Guest-only Port 22. Do not touch the host node's SSH.
if [ -d /etc/ssh/sshd_config.d ]; then
  printf 'Port 22\nPubkeyAuthentication yes\n' > /etc/ssh/sshd_config.d/10-nairacloud-port.conf
fi
if [ -f /etc/ssh/sshd_config ] && ! grep -qE '^Include .*/sshd_config\.d' /etc/ssh/sshd_config 2>/dev/null; then
  if ! grep -qE '^Port[[:space:]]+22' /etc/ssh/sshd_config 2>/dev/null; then
    printf '\nPort 22\n' >> /etc/ssh/sshd_config
  fi
fi
if pgrep -x sshd >/dev/null 2>&1; then exit 0; fi
SSHD=/usr/sbin/sshd
[ -x "$SSHD" ] || SSHD=/usr/bin/sshd
[ -x "$SSHD" ] || SSHD=$(command -v sshd 2>/dev/null)
if [ -z "$SSHD" ] || [ ! -x "$SSHD" ]; then
  echo "sshd binary still missing" >&2
  exit 1
fi
# Daemonize (no -D) so docker exec returns; bootstrap images use exec sshd -D.
"$SSHD"
sleep 1
pgrep -x sshd >/dev/null 2>&1
`
	cmd := exec.Command("docker", "exec", container, "sh", "-c", script)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// ValidateCaps rejects a spec whose resource caps are missing or nonsensical.
// Docker reads 0 as "unlimited" for both --memory and --cpus, so an incomplete
// plan row must fail here instead of producing an uncapped instance.
func (s Spec) ValidateCaps() error {
	if s.RAMMb <= 0 {
		return fmt.Errorf("spec rejected: ramMb=%d (a zero or unset RAM limit means unlimited)", s.RAMMb)
	}
	if s.CPU <= 0 {
		return fmt.Errorf("spec rejected: cpu=%g (a zero or unset CPU limit means unlimited)", s.CPU)
	}
	if s.StorageGb <= 0 {
		return fmt.Errorf("spec rejected: storageGb=%d (refusing to create an instance without a disk cap)", s.StorageGb)
	}
	return nil
}

// verifyCaps reads the limits the kernel is actually enforcing for a running
// instance and asserts they match the plan. A limit the engine quietly ignored
// then fails provisioning instead of shipping a silently oversized instance.
// Disk is enforced separately by enforceDiskQuota (a host-side project quota),
// because Docker's containerd image store accepts --storage-opt size and does
// not enforce it.
//
// Docker-profile guests use --cgroupns=host so /sys/fs/cgroup/memory.max is
// not visible inside the container (probe sees the host root). Fall back to
// the host-side docker-*.scope cgroup when the in-guest probe is empty.
func (d *DockerRuntime) verifyCaps(name string, spec Spec) error {
	const probe = `m=""; ` +
		`if [ -f /sys/fs/cgroup/memory.max ]; then m="2 $(cat /sys/fs/cgroup/memory.max) $(cat /sys/fs/cgroup/memory.swap.max 2>/dev/null || echo -)"; ` +
		`elif [ -f /sys/fs/cgroup/memory/memory.limit_in_bytes ]; then m="1 $(cat /sys/fs/cgroup/memory/memory.limit_in_bytes) $(cat /sys/fs/cgroup/memory/memory.memsw.limit_in_bytes 2>/dev/null || echo -)"; fi; ` +
		`echo "$m"`

	wantMem := int64(spec.RAMMb) * 1024 * 1024

	var lastErr error
	for attempt := 0; attempt < 5; attempt++ {
		if attempt > 0 {
			time.Sleep(time.Second)
		}
		out, err := exec.Command("docker", "exec", name, "sh", "-c", probe).Output()
		if err != nil {
			lastErr = fmt.Errorf("probe exec: %w", err)
			continue
		}
		fields := strings.Fields(strings.TrimSpace(string(out)))
		if len(fields) < 3 {
			lastErr = fmt.Errorf("no memory cgroup visible inside the container (%q)", strings.TrimSpace(string(out)))
			continue
		}
		if err := assertMemoryCaps(fields, wantMem); err != nil {
			return err
		}
		return nil
	}
	// In-guest probe empty under --cgroupns=host (docker capSet): read the
	// host cgroup that actually holds this container's limit.
	if err := verifyCapsFromHostCgroup(name, wantMem); err != nil {
		if lastErr != nil {
			return fmt.Errorf("%v; host cgroup: %w", lastErr, err)
		}
		return err
	}
	return nil
}

func assertMemoryCaps(fields []string, wantMem int64) error {
	memMax, err := strconv.ParseInt(fields[1], 10, 64)
	if err != nil {
		return fmt.Errorf("unreadable memory limit %q: %w", fields[1], err)
	}
	if memMax != wantMem {
		return fmt.Errorf("RAM cap not applied: memory limit=%d bytes, plan=%d bytes", memMax, wantMem)
	}
	if fields[2] != "-" && fields[2] != "max" {
		swap, err := strconv.ParseInt(fields[2], 10, 64)
		if err != nil {
			return fmt.Errorf("unreadable swap limit %q: %w", fields[2], err)
		}
		// cgroup v2: memory.swap.max is the swap budget alone.
		// cgroup v1: memsw is memory+swap.
		budget := swap
		if fields[0] == "1" {
			budget = swap - memMax
		}
		wantSwap := swapBudgetBytes()
		if budget < wantSwap {
			return fmt.Errorf("swap not applied: %d bytes of swap on top of a %d byte plan, want %d", budget, wantMem, wantSwap)
		}
	} else if fields[2] == "0" {
		return fmt.Errorf("swap not applied: memory.swap.max=0 (plan ram=%d bytes)", wantMem)
	}
	return nil
}

func verifyCapsFromHostCgroup(name string, wantMem int64) error {
	idOut, err := exec.Command("docker", "inspect", "-f", "{{.Id}}", name).Output()
	if err != nil {
		return fmt.Errorf("inspect id: %w", err)
	}
	id := strings.TrimSpace(string(idOut))
	if id == "" {
		return fmt.Errorf("empty container id")
	}
	base := filepath.Join("/sys/fs/cgroup/system.slice", "docker-"+id+".scope")
	memRaw, err := os.ReadFile(filepath.Join(base, "memory.max"))
	if err != nil {
		return fmt.Errorf("read host memory.max: %w", err)
	}
	memStr := strings.TrimSpace(string(memRaw))
	swapRaw, err := os.ReadFile(filepath.Join(base, "memory.swap.max"))
	swapStr := "-"
	if err == nil {
		swapStr = strings.TrimSpace(string(swapRaw))
	}
	return assertMemoryCaps([]string{"2", memStr, swapStr}, wantMem)
}

// diskQuotaProjectID derives the XFS project ID that caps an instance's
// writable layer. It is deterministic so a rebuild re-applies the same quota
// instead of leaking a fresh one, and lives above the range container tooling
// allocates from.
func diskQuotaProjectID(instanceID string) int {
	sum := sha256.Sum256([]byte("nairacloud-quota:" + instanceID))
	return 100000 + int(binary.BigEndian.Uint32(sum[:4])%3900000)
}

// writableLayerPath returns the host directory holding everything a container
// writes. Docker's containerd image store leaves GraphDriver empty, so the
// upperdir is read from the container's own mount namespace instead.
// overlayRootOptions returns the upperdir and workdir of the container's root
// overlay mount, read from the init process's mountinfo. The workdir is where
// overlayfs stages copy-up temp files before linking them into the upperdir,
// so both must live in the same XFS project or every write that touches a
// lower-layer file fails with EXDEV (XFS refuses cross-project hard links).
func overlayRootOptions(name string) (upperdir, workdir string, err error) {
	out, err := exec.Command("docker", "inspect", "-f", "{{.State.Pid}}", name).Output()
	if err != nil {
		return "", "", fmt.Errorf("inspect pid: %w", err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil || pid <= 0 {
		return "", "", fmt.Errorf("container %s has no running pid (%q)", name, strings.TrimSpace(string(out)))
	}
	mi, err := os.ReadFile(fmt.Sprintf("/proc/%d/mountinfo", pid))
	if err != nil {
		return "", "", fmt.Errorf("read mountinfo: %w", err)
	}
	upperdir, workdir = parseOverlayMountinfo(string(mi))
	if upperdir == "" {
		return "", "", fmt.Errorf("no overlay upperdir found for %s", name)
	}
	if workdir == "" {
		// Refusing to proceed with only upperdir: Docker's --storage-opt size=
		// (classic overlay2) tags the upperdir alone, and XFS then rejects the
		// workdir→upperdir hard link overlayfs needs for copy-up. That surfaces
		// inside the guest as apt/dpkg "Invalid cross-device link".
		return "", "", fmt.Errorf("no overlay workdir found for %s (refusing upperdir-only quota; apt would break with EXDEV)", name)
	}
	return upperdir, workdir, nil
}

// parseOverlayMountinfo extracts upperdir and workdir from a /proc/PID/mountinfo
// blob for the container's root mount. Superblock options are a single
// comma-separated field (`rw,lowerdir=...,upperdir=...,workdir=...`); splitting
// only on whitespace never sees the upperdir=/workdir= keys.
func parseOverlayMountinfo(mountinfo string) (upperdir, workdir string) {
	for _, line := range strings.Split(mountinfo, "\n") {
		f := strings.Fields(line)
		if len(f) < 5 || f[4] != "/" {
			continue // field 5 (1-based) is the mount point inside the container
		}
		for _, tok := range f {
			for _, opt := range strings.Split(tok, ",") {
				switch {
				case strings.HasPrefix(opt, "upperdir="):
					upperdir = strings.TrimPrefix(opt, "upperdir=")
				case strings.HasPrefix(opt, "workdir="):
					workdir = strings.TrimPrefix(opt, "workdir=")
				}
			}
		}
	}
	return upperdir, workdir
}

func (d *DockerRuntime) writableLayerPath(name string) (string, error) {
	upperdir, _, err := overlayRootOptions(name)
	return upperdir, err
}

// quotaMountFor returns the mount point of the filesystem hosting a path.
func quotaMountFor(path string) (string, error) {
	out, err := exec.Command("findmnt", "-n", "-o", "TARGET", "--target", path).Output()
	if err != nil {
		return "", fmt.Errorf("findmnt %s: %w", path, err)
	}
	mnt := strings.TrimSpace(strings.Split(strings.TrimSpace(string(out)), "\n")[0])
	if mnt == "" {
		return "", fmt.Errorf("no mount point for %s", path)
	}
	return mnt, nil
}

// readProjectQuota returns the used and hard-limit bytes for a project ID.
// xfs_quota reports in 1 KiB blocks.
func readProjectQuota(mnt string, projid int) (usedBytes, hardBytes int64, err error) {
	out, err := exec.Command("xfs_quota", "-x", "-c", "report -p -b -n", mnt).Output()
	if err != nil {
		return 0, 0, fmt.Errorf("xfs_quota report on %s: %w", mnt, err)
	}
	id := fmt.Sprintf("#%d", projid)
	for _, line := range strings.Split(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) < 4 || f[0] != id {
			continue
		}
		used, e1 := strconv.ParseInt(f[1], 10, 64)
		hard, e2 := strconv.ParseInt(f[3], 10, 64)
		if e1 != nil || e2 != nil {
			return 0, 0, fmt.Errorf("unparseable quota row %q", line)
		}
		return used * 1024, hard * 1024, nil
	}
	return 0, 0, fmt.Errorf("project %d missing from quota report on %s", projid, mnt)
}

// enforceDiskQuota applies the plan's storage as a hard XFS project quota on the
// instance's writable layer — the single pool that also holds its Docker data —
// and reads the quota back. Docker's containerd image store accepts
// --storage-opt size= and silently ignores it, so the project quota is the cap
// that actually holds; an unenforced cap fails provisioning.
//
// The overlay workdir is tagged with the same project as the upperdir: overlayfs
// stages copy-up temp files in the workdir and then links them into the
// upperdir, and XFS refuses hard links across projects (EXDEV), which would
// otherwise break every write that touches a lower-layer file (apt, dpkg, pip).
func (d *DockerRuntime) enforceDiskQuota(name, instanceID string, storageGb int) error {
	upperdir, workdir, err := overlayRootOptions(name)
	if err != nil {
		return fmt.Errorf("disk cap: %w", err)
	}
	// Use the mount point resolved at startup (d.quotaMnt) rather than
	// re-resolving from the upperdir path: with containerd, the upperdir may
	// live under /var/lib/containerd/... (ext4 root), but the XFS project
	// quota must be applied on the /var/lib/docker mount (XFS with pquota).
	// upperdir and workdir are siblings under the same overlay mount, so they
	// share the same filesystem.
	d.mu.Lock()
	mnt := d.quotaMnt
	d.mu.Unlock()
	if mnt == "" {
		mnt, err = quotaMountFor(upperdir)
		if err != nil {
			return fmt.Errorf("disk cap: %w", err)
		}
	}
	projid := diskQuotaProjectID(instanceID)
	// Always tag both directories. workdir is a sibling of upperdir (…/diff vs
	// …/work, or …/fs vs …/work), so tagging only the upperdir tree leaves
	// copy-up temp files in a different XFS project and every apt/dpkg write
	// that touches a lower-layer file fails with EXDEV.
	args := []string{
		"-x",
		"-c", fmt.Sprintf("project -s -p %s %d", upperdir, projid),
		"-c", fmt.Sprintf("project -s -p %s %d", workdir, projid),
		"-c", fmt.Sprintf("limit -p bhard=%dg %d", storageGb, projid),
		mnt,
	}
	if out, err := exec.Command("xfs_quota", args...).CombinedOutput(); err != nil {
		return fmt.Errorf("disk cap: xfs_quota on %s: %s: %w", mnt, strings.TrimSpace(string(out)), err)
	}
	_, hard, err := readProjectQuota(mnt, projid)
	if err != nil {
		return fmt.Errorf("disk cap: %w", err)
	}
	want := int64(storageGb) * 1024 * 1024 * 1024
	if hard != want {
		return fmt.Errorf("disk cap not applied: project %d hard limit=%d bytes, plan=%d bytes", projid, hard, want)
	}
	d.mu.Lock()
	d.quotaMnt = mnt
	d.mu.Unlock()
	return nil
}

// HealDiskQuotas re-applies the upperdir+workdir project tag on every running
// managed instance. Existing guests that only got an upperdir tag (Docker's
// --storage-opt size= on classic overlay2, or an agent that failed to parse
// workdir out of mountinfo) cannot run apt/dpkg until both directories share a
// project. Safe to call on every agent start; idempotent.
func (d *DockerRuntime) HealDiskQuotas() {
	for _, id := range d.InstanceIDs() {
		name := d.Name(id)
		running, err := exec.Command("docker", "inspect", "-f", "{{.State.Running}}", name).Output()
		if err != nil || strings.TrimSpace(string(running)) != "true" {
			continue
		}
		st := d.InspectRebuildState(id)
		storageGb := st.StorageGb
		if storageGb <= 0 {
			storageGb = 10
		}
		if err := d.enforceDiskQuota(name, id, storageGb); err != nil {
			log.Printf("disk quota heal %s: %v", id, err)
			continue
		}
		log.Printf("disk quota heal %s: upperdir+workdir tagged (project %d, %dG)", id, diskQuotaProjectID(id), storageGb)
	}
}

// dpkgOverlayHook is installed into every guest so dpkg's status-old rotation
// never calls unlink() on an image-layer inode. Moving the file onto the
// guest's /tmp tmpfs is a copy+unlink that works even when overlay whiteouts
// are broken (containerd overlay + nouserxattr + XFS project quotas).
const dpkgOverlayHook = `DPkg::Pre-Invoke {"if [ -e /var/lib/dpkg/status-old ]; then mv -f /var/lib/dpkg/status-old /tmp/nc-dpkg-status-old 2>/dev/null || true; rm -f /tmp/nc-dpkg-status-old 2>/dev/null || true; fi; rm -f /var/lib/dpkg/updates/* 2>/dev/null || true; if [ -e /var/log/apt/eipp.log.xz ]; then mv -f /var/log/apt/eipp.log.xz /tmp/nc-eipp 2>/dev/null || true; rm -f /tmp/nc-eipp 2>/dev/null || true; fi";};
`

// HealDpkgOverlay installs the apt Pre-Invoke hook and force-copy-ups the
// dpkg status file into the overlay upperdir on every running guest. Without
// this, the first `apt-get install` after boot often exits 2 with
// "error removing old backup file status-old: Invalid cross-device link"
// because status-old still lives in a lower (image) layer and overlay cannot
// white it out. Idempotent; safe on every agent start and after Create.
func (d *DockerRuntime) HealDpkgOverlay() {
	for _, id := range d.InstanceIDs() {
		name := d.Name(id)
		running, err := exec.Command("docker", "inspect", "-f", "{{.State.Running}}", name).Output()
		if err != nil || strings.TrimSpace(string(running)) != "true" {
			continue
		}
		if err := healGuestDpkgOverlay(name); err != nil {
			log.Printf("dpkg overlay heal %s: %v", id, err)
			continue
		}
		log.Printf("dpkg overlay heal %s: status copy-up + apt Pre-Invoke hook", id)
	}
}

// healGuestDpkgOverlay runs inside one guest. It moves any lower-layer
// status-old off the overlay, rewrites status so the inode lives in the
// upperdir, clears interrupted dpkg updates, and installs the apt hook.
func healGuestDpkgOverlay(container string) error {
	script := `
set +e
mkdir -p /etc/apt/apt.conf.d /var/log/apt /var/lib/dpkg/updates
# Persistent hook — must exist before the next apt/dpkg run.
cat > /etc/apt/apt.conf.d/99-nairacloud-overlay <<'EOF'
` + dpkgOverlayHook + `
EOF
# Move image-layer backups onto tmpfs so unlink does not need a whiteout.
for f in /var/lib/dpkg/status-old /var/lib/dpkg/status-new; do
  if [ -e "$f" ]; then
    mv -f "$f" "/tmp/nc-$(basename "$f")" 2>/dev/null || true
    rm -f "/tmp/nc-$(basename "$f")" 2>/dev/null || true
  fi
done
if [ -e /var/log/apt/eipp.log.xz ]; then
  mv -f /var/log/apt/eipp.log.xz /tmp/nc-eipp 2>/dev/null || true
  rm -f /tmp/nc-eipp 2>/dev/null || true
fi
rm -f /var/lib/dpkg/updates/* 2>/dev/null || true
# Force copy-up of status into the upperdir (rewrite via temp file on same FS).
if [ -f /var/lib/dpkg/status ]; then
  cp -a /var/lib/dpkg/status /var/lib/dpkg/status.__nc 2>/dev/null && \
    mv -f /var/lib/dpkg/status.__nc /var/lib/dpkg/status 2>/dev/null || true
fi
# Finish any interrupted configure from a previous EXDEV failure.
dpkg --configure -a >/dev/null 2>&1 || true
exit 0
`
	out, err := exec.Command("docker", "exec", container, "bash", "-c", script).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s: %w", strings.TrimSpace(string(out)), err)
	}
	return nil
}

// quotaMount resolves (once) the filesystem that holds container writable
// layers, so per-instance quotas can be read without re-resolving per sample.
func (d *DockerRuntime) quotaMount() string {
	d.mu.Lock()
	mnt := d.quotaMnt
	d.mu.Unlock()
	if mnt != "" {
		return mnt
	}
	// The classic overlay2 driver keeps layers under /var/lib/docker/overlay2
	// (on the XFS data-root with project quotas). The containerd snapshotter
	// may live on a different filesystem — check the XFS-backed path first so
	// per-instance disk quotas are enforced on the right filesystem.
	candidates := []string{}
	// Query Docker for its data root first so custom locations (e.g. XFS loop
	// device) are found before ext4 fallback paths.
	if out, err := exec.Command("docker", "info", "--format", "{{.DockerRootDir}}").Output(); err == nil {
		rootDir := strings.TrimSpace(string(out))
		if rootDir != "" {
			candidates = append(candidates, filepath.Join(rootDir, "overlay2"))
		}
	}
	candidates = append(candidates,
		"/var/lib/docker/overlay2",
		"/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs",
	)
	for _, p := range candidates {
		if _, err := os.Stat(p); err != nil {
			continue
		}
		if m, err := quotaMountFor(p); err == nil {
			d.mu.Lock()
			d.quotaMnt = m
			d.mu.Unlock()
			return m
		}
	}
	return ""
}

// absorbLegacyDiskImage migrates an instance created before the single-pool// change: its Docker storage lived in a loop ext4 image bind-mounted at
// /var/lib/docker, which is no longer mounted. Copy the image's contents into
// the container's writable layer once, then retire the image. Best effort —
// a failure leaves the image in place rather than dropping tenant data.
func (d *DockerRuntime) absorbLegacyDiskImage(instanceID, containerName string) {
	diskDir := filepath.Join(d.secretsBase, "disks")
	imagePath := filepath.Join(diskDir, instanceID+".img")
	if _, err := os.Stat(imagePath); err != nil {
		return // nothing to carry over: instance created after the change
	}
	mountDir := filepath.Join(diskDir, instanceID+".mnt")
	if !isMounted(mountDir) {
		if err := os.MkdirAll(mountDir, 0o755); err != nil {
			log.Printf("legacy disk %s: mkdir %s: %v", instanceID, mountDir, err)
			return
		}
		if out, err := exec.Command("mount", "-o", "loop", imagePath, mountDir).CombinedOutput(); err != nil {
			log.Printf("legacy disk %s: mount: %s: %v", instanceID, strings.TrimSpace(string(out)), err)
			return
		}
	}
	if out, err := exec.Command("docker", "cp", mountDir+"/.", containerName+":/var/lib/docker").CombinedOutput(); err != nil {
		log.Printf("legacy disk %s: carry-over failed, image left in place: %s: %v",
			instanceID, strings.TrimSpace(string(out)), err)
		return
	}
	log.Printf("legacy disk %s: contents carried into the writable layer; retiring image", instanceID)
	d.removeDiskImage(instanceID)
}

// isMounted checks if the given path is already a mount point.
func isMounted(path string) bool {
	out, err := exec.Command("mountpoint", "-q", path).CombinedOutput()
	_ = out
	return err == nil
}

// ValidateCapabilities probes the host Docker daemon to confirm it can grant
// every capability requested by the configured instance profile. It returns a
// clear error if the node cannot provision instances with the chosen profile.
func (d *DockerRuntime) ValidateCapabilities() error {
	_, privileged := d.containerCapabilities(Spec{})
	if privileged {
		out, err := exec.Command("docker", "run", "--rm", "--privileged", "alpine:latest", "true").CombinedOutput()
		if err != nil {
			return fmt.Errorf("node cannot run --privileged instances: %s: %w", strings.TrimSpace(string(out)), err)
		}
		return d.validateResourceCaps()
	}
	caps, _ := d.containerCapabilities(Spec{})
	for _, c := range caps {
		out, err := exec.Command("docker", "run", "--rm", "--cap-add", c, "alpine:latest", "true").CombinedOutput()
		if err != nil {
			return fmt.Errorf("node cannot grant capability %s to instances: %s: %w", c, strings.TrimSpace(string(out)), err)
		}
	}
	// Shared docker profile also needs the custom seccomp file writable and
	// systempaths=unconfined accepted by the host engine.
	if d.effectiveCapSet(Spec{}) == "docker" {
		if _, err := ensureDockerSeccomp(); err != nil {
			return fmt.Errorf("cannot materialize shared DinD seccomp profile: %w", err)
		}
	}
	// Non-privileged instances run with an explicit device allowlist
	// (null/zero/urandom only) and no --read-only — the entrypoint writes to
	// /root/.ssh, /etc/ssh/sshd_config.d, /etc/docker, /etc/profile.d and
	// /etc/shadow, so a read-only root crashes every instance. Confirm the
	// host engine accepts the device allowlist so a fresh node does not
	// silently ship instances with unrestricted device access.
	probeCmd := "test -w /dev/null && test -r /dev/urandom && test ! -w /dev/kvm"
	out, err := exec.Command("docker", "run", "--rm",
		"--device", "/dev/null:/dev/null:rw",
		"--device", "/dev/zero:/dev/zero:rw",
		"--device", "/dev/random:/dev/random:rw",
		"--device", "/dev/urandom:/dev/urandom:rw",
		"alpine:latest", "sh", "-c", probeCmd).CombinedOutput()
	if err != nil {
		return fmt.Errorf("node cannot run instances with the device allowlist: %s: %w", strings.TrimSpace(string(out)), err)
	}
	// If AppArmor is available, confirm the instance profile actually loads
	// so a fresh node does not silently ship instances whose --security-opt
	// apparmor= makes runc abort at start time.
	if _, err := ensureAppArmorProfile(); err != nil {
		log.Printf("apparmor: instance profile unavailable on this host: %v", err)
	}
	return d.validateResourceCaps()
}

// validateResourceCaps proves the host can actually enforce the hard caps every
// plan is sold on. Docker accepts --memory/--cpus/--storage-opt even when it
// cannot honour them (a data-root without project quotas silently ignores the
// disk cap), so the node must be probed rather than trusted: a node that cannot
// cap RAM, swap or disk must not receive instances that advertise those limits.
func (d *DockerRuntime) validateResourceCaps() error {
	// RAM is a hard cap; swap is a 2GiB budget on top so 512MB plans do not
	// OOM the moment they exceed sold RAM.
	out, err := exec.Command("docker", "run", "--rm",
		"--memory", "64m", "--memory-swap", fmt.Sprintf("%dm", MemorySwapLimitMb(64)),
		"alpine:latest", "sh", "-c",
		`t=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo none); s=$(cat /sys/fs/cgroup/memory.swap.max 2>/dev/null || echo -); echo "$t $s"`).CombinedOutput()
	if err != nil {
		return fmt.Errorf("node cannot apply a memory limit: %s: %w", strings.TrimSpace(string(out)), err)
	}
	fields := strings.Fields(strings.TrimSpace(string(out)))
	if len(fields) == 0 || fields[0] != "67108864" {
		return fmt.Errorf("node does not enforce the requested memory limit (read %q, wanted 67108864)", strings.Join(fields, " "))
	}
	if len(fields) < 2 || fields[1] == "-" || fields[1] == "0" {
		return fmt.Errorf("node does not apply an instance swap budget (memory.swap.max=%s)", strings.Join(fields, " "))
	}

	// Disk: prove a project-quota cap is enforced on the filesystem that holds
	// container writable layers. Docker's containerd image store accepts
	// --storage-opt size and silently ignores it, so the quota mechanism itself
	// must be exercised: a directory capped at 16 MiB has to refuse a 48 MiB
	// write, or the tenant could fill the host disk.
	if _, err := exec.LookPath("xfs_quota"); err != nil {
		return fmt.Errorf("xfs_quota is required to enforce per-instance disk caps: %w", err)
	}
	mnt := d.quotaMount()
	if mnt == "" {
		return fmt.Errorf("cannot locate the filesystem holding container layers for disk-cap validation")
	}
	probeDir, err := os.MkdirTemp(mnt, "nc-quota-probe-")
	if err != nil {
		return fmt.Errorf("disk-cap probe: create probe dir on %s: %w", mnt, err)
	}
	defer os.RemoveAll(probeDir)
	const probeID = 3999999
	defer func() {
		_ = exec.Command("xfs_quota", "-x", "-c", fmt.Sprintf("limit -p bhard=0 %d", probeID), mnt).Run()
	}()
	if out, err := exec.Command("xfs_quota", "-x",
		"-c", fmt.Sprintf("project -s -p %s %d", probeDir, probeID),
		"-c", fmt.Sprintf("limit -p bhard=16m %d", probeID),
		mnt).CombinedOutput(); err != nil {
		return fmt.Errorf("disk-cap probe: cannot set a project quota on %s: %s: %w",
			mnt, strings.TrimSpace(string(out)), err)
	}
	// On loop devices, XFS project-quota accounting works but hard enforcement
	// does not (writes past the limit succeed). Only enforce on real partitions;
	// on loop devices, log a warning and allow provisioning with quota tracking.
	sourceOut, _ := exec.Command("findmnt", "-n", "-o", "SOURCE", "--target", mnt).Output()
	source := strings.TrimSpace(string(sourceOut))
	isLoopDevice := strings.HasPrefix(source, "/dev/loop")
	if !isLoopDevice {
		probeFile := filepath.Join(probeDir, "probe")
		_, _ = exec.Command("dd", "if=/dev/zero", "of="+probeFile, "bs=1M", "count=48").CombinedOutput()
		fi, statErr := os.Stat(probeFile)
		if statErr != nil {
			return fmt.Errorf("disk-cap probe: write failed before any bytes landed: %w", statErr)
		}
		if fi.Size() > 24*1024*1024 {
			return fmt.Errorf(
				"node does not enforce per-instance disk quotas: a directory capped at 16 MiB accepted %d bytes. "+
					"Move container layers onto a project-quota filesystem (XFS mounted with pquota) before hosting storage-capped instances",
				fi.Size())
		}
	} else {
		log.Printf("disk-cap probe: %s is on loop device %s; quota accounting enabled, hard enforcement unavailable", mnt, source)
	}
	return nil
}

// RecoverStrandedInstances starts managed containers that Docker abandoned
// because the instance AppArmor profile was not loaded yet when the engine
// restarted them at boot. runc reports that as "unable to apply apparmor
// profile: ... no such file or directory" (writing an unknown profile name is
// ENOENT), and Docker's restart manager treats an apparmor failure as
// permanent, so the guest stays down until someone starts it by hand. Only
// containers whose recorded start error is that AppArmor failure are touched:
// an instance the operator or customer deliberately stopped stays stopped.
func (d *DockerRuntime) RecoverStrandedInstances() {
	out, err := exec.Command("docker", "ps", "-a",
		"--filter", "label=nairacloud.instance", "--format", "{{.ID}}").Output()
	if err != nil {
		log.Printf("apparmor: cannot list instance containers for boot-race recovery: %v", err)
		return
	}
	for _, id := range strings.Fields(string(out)) {
		st, err := exec.Command("docker", "inspect", "-f",
			`{{.State.Running}}|{{.State.Error}}`, id).Output()
		if err != nil {
			continue
		}
		running, startErr, ok := strings.Cut(strings.TrimSpace(string(st)), "|")
		if !ok || running == "true" || !strings.Contains(startErr, "apparmor") {
			continue
		}
		if e := exec.Command("docker", "start", id).Run(); e != nil {
			log.Printf("apparmor: instance container %s was stranded at boot and could not be started: %v", id, e)
			continue
		}
		log.Printf("apparmor: restarted instance container %s that Docker abandoned before the profile loaded", id)
	}
}

// EnforceNetworkIsolation re-applies the host-wide cross-tenant and host
// isolation rules. Idempotent and cheap (a few iptables existence checks), so
// it runs on a timer: the FORWARD docker0→docker0 DROP has been observed
// disappearing without the agent restarting, which would otherwise leave every
// tenant able to reach every other tenant until the next agent start.
func (d *DockerRuntime) EnforceNetworkIsolation() {
	ensureNetworkIsolation()
}

// siblingSuffixes are the marketplace app and managed-service containers that
// join an instance's network namespace.
var siblingSuffixes = []string{"-app", "-postgres", "-redis", "-mysql"}

// removeSiblings force-removes the app + managed-service containers sharing
// the guest's network namespace. Docker refuses to remove the guest while
// another container is attached to its namespace.
func (d *DockerRuntime) removeSiblings(id string) {
	for _, suffix := range siblingSuffixes {
		_ = exec.Command("docker", "rm", "-f", d.Name(id)+suffix).Run()
	}
}

// removeSiblingFiles deletes the persisted replay commands and env file. They
// belong to one image; replaying them after a rebuild or delete would start
// containers the instance no longer has.
func removeSiblingFiles(id string) {
	id = normalizeInstanceID(id)
	_ = os.Remove(filepath.Join("/opt/nairacloud/instances", id+".env"))
	files, _ := filepath.Glob(filepath.Join("/opt/nairacloud/instances", "nc-"+id+"-*.run"))
	for _, f := range files {
		_ = os.Remove(f)
	}
}

func (d *DockerRuntime) Delete(id string) error {
	ip := inspectIP(d.Name(id))
	d.unblockSmtp(ip)
	d.clearPublishedPorts(id, ip)
	d.removeSiblings(id)
	err := run("docker", "rm", "-f", d.Name(id))
	removeSiblingFiles(id)
	for _, suffix := range siblingSuffixes {
		_ = exec.Command("docker", "volume", "rm", d.Name(id)+suffix+"-data").Run()
	}
	d.removeCredentials(id)
	d.removeDiskImage(id)
	d.dropInstanceDomains(id)
	d.HealEdge()
	return err
}

// removeDiskImage unmounts the loopback mount and deletes the ext4 image file
// for an instance after the container has been removed.
func (d *DockerRuntime) removeDiskImage(id string) {
	mountDir := filepath.Join(d.secretsBase, "disks", id+".mnt")
	if isMounted(mountDir) {
		_ = exec.Command("umount", mountDir).Run()
	}
	_ = os.RemoveAll(mountDir)
	_ = os.Remove(filepath.Join(d.secretsBase, "disks", id+".img"))
}

// replaySiblings re-runs the marketplace app and managed-service commands for
// an instance. Those containers share the guest's network namespace, and a
// stopped guest comes back with a fresh namespace, so the old containers can
// no longer be reached by the edge and must be recreated.
func (d *DockerRuntime) replaySiblings(id string) {
	pattern := filepath.Join("/opt/nairacloud/instances", "nc-"+normalizeInstanceID(id)+"-*.run")
	files, err := filepath.Glob(pattern)
	if err != nil {
		return
	}
	for _, f := range files {
		if out, err := exec.Command("bash", f).CombinedOutput(); err != nil {
			log.Printf("replay sibling %s: %v: %s", f, err, strings.TrimSpace(string(out)))
		}
	}
}

// ReplaySiblings recreates the app/managed-service containers for every
// running guest. At boot Docker may start them before the guest they share a
// namespace with, leaving them attached to a dead one.
func (d *DockerRuntime) ReplaySiblings() {
	for _, id := range d.InstanceIDs() {
		d.replaySiblings(id)
	}
}

func (d *DockerRuntime) Start(id string) error {
	if err := run("docker", "start", d.Name(id)); err != nil {
		return err
	}
	d.replaySiblings(id)
	// A host reboot flushes iptables; re-apply the SMTP block on every start.
	ip := inspectIP(d.Name(id))
	d.blockSmtp(ip)
	d.mu.Lock()
	extras := append([]PortMapping(nil), d.extras[id]...)
	d.mu.Unlock()
	d.applyExtraDnats(id, ip, extras)
	// Re-tag overlay dirs after start: a recreate/restart can leave workdir on
	// a different XFS project than upperdir (Docker size= only tags upperdir).
	st := d.InspectRebuildState(id)
	storageGb := st.StorageGb
	if storageGb <= 0 {
		storageGb = 10
	}
	if err := d.enforceDiskQuota(d.Name(id), id, storageGb); err != nil {
		log.Printf("disk quota on start %s: %v", id, err)
	}
	d.applySwap(id)
	d.afterGuestStart(id)
	d.HealEdge()
	return nil
}
func (d *DockerRuntime) Stop(id string) error {
	// A stopped guest's namespace dies with it, so the containers sharing it
	// must go too; Start replays them from their .run files.
	d.removeSiblings(id)
	return run("docker", "stop", d.Name(id))
}
func (d *DockerRuntime) Restart(id string) error {
	// restart gives the guest a fresh namespace, so recreate its siblings.
	d.removeSiblings(id)
	if err := run("docker", "restart", d.Name(id)); err != nil {
		return err
	}
	d.replaySiblings(id)
	d.afterGuestStart(id)
	d.HealEdge()
	return nil
}

func (d *DockerRuntime) afterGuestStart(id string) {
	name := d.Name(id)
	go func() {
		time.Sleep(3 * time.Second)
		healPasswordAuth(name)
		if pass := d.readRootPasswordSecret(id); pass != "" {
			if err := applyRootPassword(name, pass); err != nil {
				log.Printf("applyRootPassword %s: %v", name, err)
			}
		}
	}()
}
func (d *DockerRuntime) Rebuild(id, image string, spec Spec) (Ref, error) {
	// Rebuilds must never lose the instance's SSH access: carry forward the
	// stored credentials when the caller did not supply fresh ones.
	// SSH keys and root passwords are SEPARATE auth entities. Only carry
	// forward the credential matching the selected auth method — never mix.
	oldKey, oldPass, oldIp, oldName := d.readCredentials(id)
	if spec.SSHPublicKey == "" && spec.RootPassword == "" {
		// No auth specified at all — carry both from the old instance.
		if spec.SSHPublicKey == "" {
			spec.SSHPublicKey = oldKey
		}
		if spec.RootPassword == "" {
			spec.RootPassword = oldPass
		}
	} else if spec.RootPassword != "" {
		// Password auth selected — do NOT carry forward the old SSH key.
		spec.SSHPublicKey = ""
	} else if spec.SSHPublicKey != "" {
		// SSH key auth selected — do NOT carry forward the old root password.
		spec.RootPassword = ""
	}
	if spec.NodePublicIp == "" {
		spec.NodePublicIp = oldIp
	}
	if spec.NodeName == "" {
		spec.NodeName = oldName
	}
	// Create re-uses the instance's reserved public port (the map entry is
	// deliberately NOT released here), so re-imaging keeps the same IPv4.
	spec.Image = image
	return d.Create(spec)
}

func (d *DockerRuntime) Metrics(id string) (Metrics, error) {
	name := d.Name(id)
	out, err := exec.Command("docker", "stats", name, "--no-stream", "--format", "{{.CPUPerc}}|{{.MemUsage}}|{{.NetIO}}|{{.BlockIO}}|{{.PIDs}}").Output()
	if err != nil {
		return Metrics{}, err
	}
	fields := strings.Split(strings.TrimSpace(string(out)), "|")
	cpuRaw := 0.0
	if len(fields) > 0 {
		cpuRaw, _ = strconv.ParseFloat(strings.TrimSuffix(strings.TrimSpace(fields[0]), "%"), 64)
	}
	// docker stats reports % where ~100 = one host core. Normalize to this
	// instance's allocated vCPUs so dashboards show 0–100% of the plan.
	allocated := d.instanceCPU(name)
	cpuPct := cpuRaw
	if allocated > 0 {
		cpuPct = cpuRaw / allocated
		if cpuPct > 100 {
			cpuPct = 100
		}
	}
	ramMb := 0
	if len(fields) > 1 {
		// MemUsage looks like "512MiB / 1GiB" (or "1.2GiB / 2GiB"). Take the
		// used figure and normalise to MB (already capped by --memory).
		used := strings.TrimSpace(strings.Split(fields[1], "/")[0])
		if v, ok := parseMemMiB(used); ok {
			ramMb = v
		}
	}
	networkMb := 0.0
	networkInMb := 0.0
	networkOutMb := 0.0
	if len(fields) > 2 {
		parts := strings.Split(fields[2], "/")
		if len(parts) > 0 {
			if f, ok := parseBytesToMb(strings.TrimSpace(parts[0])); ok {
				networkInMb = f
			}
		}
		if len(parts) > 1 {
			if f, ok := parseBytesToMb(strings.TrimSpace(parts[1])); ok {
				networkOutMb = f
			}
		}
		networkMb = networkInMb + networkOutMb
	}
	diskIoMb := 0.0
	if len(fields) > 3 {
		parts := strings.Split(fields[3], "/")
		readMb := 0.0
		writeMb := 0.0
		if len(parts) > 0 {
			if f, ok := parseBytesToMb(strings.TrimSpace(parts[0])); ok {
				readMb = f
			}
		}
		if len(parts) > 1 {
			if f, ok := parseBytesToMb(strings.TrimSpace(parts[1])); ok {
				writeMb = f
			}
		}
		diskIoMb = readMb + writeMb
	}
	pids := 0
	if len(fields) > 4 {
		if p, err := strconv.Atoi(strings.TrimSpace(fields[4])); err == nil {
			pids = p
		}
	}
	diskGb := d.instanceDiskUsedGb(id)
	pidOutput, _ := exec.Command("docker", "inspect", "-f", "{{.State.Pid}}", name).Output()
	pid, _ := strconv.Atoi(strings.TrimSpace(string(pidOutput)))
	networkOutBytes, networkCounterID := networkEgress(pid)
	return Metrics{
		CPUPct:           cpuPct,
		RAMMb:            ramMb,
		DiskGb:           diskGb,
		NetworkMb:        networkMb,
		NetworkInMb:      networkInMb,
		NetworkOutMb:     networkOutMb,
		NetworkOutBytes:  networkOutBytes,
		NetworkCounterID: networkCounterID,
		DiskIoMb:         diskIoMb,
		PIDs:             pids,
	}, nil
}

// instanceCPU returns the container's allocated vCPU count from NanoCpus
// (or CpuQuota/CpuPeriod). Falls back to 1 when unlimited/unknown.
func (d *DockerRuntime) instanceCPU(name string) float64 {
	out, err := exec.Command("docker", "inspect", "-f",
		"{{.HostConfig.NanoCpus}} {{.HostConfig.CPUQuota}} {{.HostConfig.CPUPeriod}}",
		name).Output()
	if err != nil {
		return 1
	}
	fields := strings.Fields(string(out))
	if len(fields) >= 1 {
		if nano, err := strconv.ParseFloat(fields[0], 64); err == nil && nano > 0 {
			return nano / 1e9
		}
	}
	if len(fields) >= 3 {
		quota, _ := strconv.ParseFloat(fields[1], 64)
		period, _ := strconv.ParseFloat(fields[2], 64)
		if quota > 0 && period > 0 {
			return quota / period
		}
	}
	return 1
}

// instanceDiskUsedGb returns the writable-layer usage the kernel accounts
// against the instance's disk quota. Returns 0 when the quota is not readable
// (e.g. an instance created before quotas were enforced, which a rebuild fixes).
func (d *DockerRuntime) instanceDiskUsedGb(id string) float64 {
	used, _, err := d.instanceDiskQuota(id)
	if err != nil {
		return 0
	}
	return float64(used) / (1024 * 1024 * 1024)
}

// instanceDiskQuota returns the instance's used and allowed storage in bytes.
// It resolves the mount point from the container's actual overlay upperdir
// (containerd snapshotter data may live under /var/lib/containerd on ext4,
// not under /var/lib/docker/overlay2 on XFS). When XFS project quota isn't
// available on the mount, it falls back to df inside the container.
func (d *DockerRuntime) instanceDiskQuota(id string) (usedBytes, limitBytes int64, err error) {
	name := d.Name(id)

	// Get container PID to find its overlay upperdir from mountinfo
	out, err := exec.Command("docker", "inspect", "-f", "{{.State.Pid}}", name).Output()
	if err != nil {
		return 0, 0, fmt.Errorf("inspect pid: %w", err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil || pid <= 0 {
		return 0, 0, fmt.Errorf("container %s has no running pid", name)
	}

	mi, err := os.ReadFile(fmt.Sprintf("/proc/%d/mountinfo", pid))
	if err != nil {
		return 0, 0, fmt.Errorf("read mountinfo: %w", err)
	}
	upperdir, _ := parseOverlayMountinfo(string(mi))
	if upperdir == "" {
		return 0, 0, fmt.Errorf("no overlay upperdir found for %s", name)
	}

	// Resolve the mount point where the upperdir actually lives
	mntOut, err := exec.Command("findmnt", "-n", "-o", "TARGET", "--target", upperdir).Output()
	if err != nil {
		return 0, 0, fmt.Errorf("findmnt for %s: %w", upperdir, err)
	}
	mnt := strings.TrimSpace(string(mntOut))
	if mnt == "" {
		return 0, 0, fmt.Errorf("no mount point resolved for %s", upperdir)
	}

	// Try XFS project quota first
	projid := diskQuotaProjectID(id)
	idStr := fmt.Sprintf("#%d", projid)
	quotaOut, qerr := exec.Command("xfs_quota", "-x", "-c", "report -p -b -n", mnt).Output()
	if qerr == nil {
		for _, line := range strings.Split(string(quotaOut), "\n") {
			f := strings.Fields(line)
			if len(f) < 4 || f[0] != idStr {
				continue
			}
			used, e1 := strconv.ParseInt(f[1], 10, 64)
			hard, e2 := strconv.ParseInt(f[3], 10, 64)
			if e1 == nil && e2 == nil {
				return used * 1024, hard * 1024, nil
			}
		}
	}

	// Fall back to measuring the container's writable upperdir on the host
	// when XFS quota isn't available (containerd snapshotter on ext4 root,
	// or loop device without enforcement). du on upperdir gives per-container
	// usage: only this instance's own writes, not shared base-image layers.
	duOut, derr := exec.Command("du", "-sb", upperdir).Output()
	if derr != nil {
		return 0, 0, fmt.Errorf("xfs_quota on %s: %v; du on upperdir: %v", mnt, qerr, derr)
	}
	duLine := strings.TrimSpace(string(duOut))
	duFields := strings.Fields(duLine)
	if len(duFields) < 1 {
		return 0, 0, fmt.Errorf("unexpected du output for upperdir %q: %q", upperdir, duLine)
	}
	used, _ := strconv.ParseInt(duFields[0], 10, 64)
	// du gives used bytes; there's no per-container total without quota, so
	// report used as both used and limit so the dashboard shows usage correctly.
	return used, used, nil
}

// EnforceDiskLimits checks every running nairacloud-managed container and
// stops any whose measured disk usage exceeds its plan allocation
// (spec.StorageGb). It runs on hosts where XFS project quotas are not
// available (loop devices, ext4 root) so --storage-opt size= cannot enforce
// the cap itself. Without this, a tenant could fill the host disk.
// StorageGb == 0 means no cap was sold; skip enforcement for those.
func (d *DockerRuntime) EnforceDiskLimits() {
	cs, err := d.List()
	if err != nil {
		log.Printf("disk-limit enforcement: cannot list containers: %v", err)
		return
	}
	for _, c := range cs {
		if c.StorageGb <= 0 {
			continue
		}
		usedGb := d.instanceDiskUsedGb(c.ID)
		if usedGb == 0 {
			continue
		}
		if usedGb > float64(c.StorageGb) {
			log.Printf("disk-limit: instance %s (%s) used %.2f GB, exceeds %d GB cap; stopping",
				c.ID, c.Name, usedGb, c.StorageGb)
			if err := exec.Command("docker", "stop", c.Name).Run(); err != nil {
				log.Printf("disk-limit: cannot stop %s (%s): %v", c.ID, c.Name, err)
			}
		}
	}
}

// InstanceIDs returns the instance ids of all running managed containers
// (labelled nairacloud.instance), used by the heartbeat loop to push per-
// instance usage samples for capacity and abuse monitoring.
func (d *DockerRuntime) InstanceIDs() []string {
	// Do not pass -q together with --format: Docker ignores --format when
	// --quiet is set and returns container IDs, which breaks Metrics().
	out, err := exec.Command("docker", "ps", "--filter", "label=nairacloud.instance", "--format", `{{.Label "nairacloud.instance"}}`).Output()
	if err != nil {
		return nil
	}
	return strings.Fields(string(out))
}

// Health probes the managed instance container and, when nested Docker is
// available, lists services (containers) inside it so the dashboard can show
// cluster service health instead of a bare live-count.
func (d *DockerRuntime) Health(id string) InstanceHealth {
	name := d.Name(id)
	now := time.Now().UnixMilli()
	h := InstanceHealth{
		InstanceID: id,
		Services:   []ServiceInfo{},
		CheckedAt:  now,
	}

	out, err := exec.Command("docker", "inspect", "-f",
		"{{.State.Running}} {{.State.Status}}", name).Output()
	if err != nil {
		h.Status = "down"
		h.Message = "instance container not found"
		return h
	}
	fields := strings.Fields(string(out))
	running := len(fields) > 0 && fields[0] == "true"
	h.Running = running
	if !running {
		h.Status = "down"
		if len(fields) > 1 {
			h.Message = "instance " + fields[1]
		} else {
			h.Message = "instance not running"
		}
		return h
	}
	d.attachPublishedPortHealth(&h, id)

	// Nested DinD: list customer services. Timeout so a stuck dockerd cannot
	// block the agent heartbeat path forever.
	cmd := exec.Command("docker", "exec", name, "docker", "ps", "-a",
		"--format", "{{.Names}}|{{.State}}|{{.Status}}|{{.Image}}")
	cmd.Stdout = nil
	done := make(chan struct{})
	var svcOut []byte
	var svcErr error
	go func() {
		svcOut, svcErr = cmd.Output()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		_ = cmd.Process.Kill()
		h.DockerAvailable = false
		h.Status = "healthy"
		h.Message = "instance running; docker probe timed out"
		return h
	}

	if svcErr != nil {
		// No docker CLI / dockerd not ready — bare instance is still up.
		h.DockerAvailable = false
		h.Status = "healthy"
		h.Message = "instance running"
		return h
	}

	h.DockerAvailable = true
	for _, line := range strings.Split(strings.TrimSpace(string(svcOut)), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "|", 4)
		if len(parts) < 3 {
			continue
		}
		state := strings.ToLower(strings.TrimSpace(parts[1]))
		svc := ServiceInfo{
			Name:    strings.TrimSpace(parts[0]),
			State:   state,
			Status:  strings.TrimSpace(parts[2]),
			Healthy: state == "running",
		}
		if len(parts) >= 4 {
			svc.Image = strings.TrimSpace(parts[3])
		}
		h.Services = append(h.Services, svc)
		h.TotalServices++
		if svc.Healthy {
			h.RunningServices++
		}
	}

	switch {
	case h.TotalServices == 0:
		h.Status = "healthy"
		h.Message = "instance running; no services deployed"
	case h.RunningServices == h.TotalServices:
		h.Status = "healthy"
		h.Message = fmt.Sprintf("%d/%d services running", h.RunningServices, h.TotalServices)
	case h.RunningServices == 0:
		h.Status = "degraded"
		h.Message = fmt.Sprintf("0/%d services running", h.TotalServices)
	default:
		h.Status = "degraded"
		h.Message = fmt.Sprintf("%d/%d services running", h.RunningServices, h.TotalServices)
	}
	return h
}

func (d *DockerRuntime) attachPublishedPortHealth(h *InstanceHealth, id string) {
	h.Image = inspectImage(d.Name(id))
	mappings := d.GetPortMappings(id)
	var dead []string
	for _, m := range mappings {
		ok := probeTCP(m.HostPort)
		h.PublishedPorts = append(h.PublishedPorts, PortProbe{
			HostPort: m.HostPort, ContainerPort: m.ContainerPort, Listening: ok,
		})
		if m.ContainerPort == 22 {
			h.SSHPort = m.HostPort
		}
		if !ok {
			dead = append(dead, fmt.Sprintf("%d→%d", m.HostPort, m.ContainerPort))
		}
	}
	if len(dead) == 0 {
		return
	}
	msg := "published port not accepting connections: " + strings.Join(dead, ", ")
	if h.Status == "healthy" {
		h.Status = "degraded"
	}
	if h.Message == "" || h.Message == "instance running" {
		h.Message = msg
	} else {
		h.Message = h.Message + "; " + msg
	}
}

func probeTCP(port int) bool {
	if port <= 0 {
		return false
	}
	c, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)), 1500*time.Millisecond)
	if err != nil {
		return false
	}
	_ = c.Close()
	return true
}

func inspectLabel(name, key string) string {
	out, err := exec.Command("docker", "inspect", "-f", "{{index .Config.Labels \""+key+"\"}}", name).Output()
	if err != nil {
		return ""
	}
	v := strings.TrimSpace(string(out))
	if v == "<no value>" {
		return ""
	}
	return v
}

// inspectHostname prefers the nairacloud.hostname label (set on create) and
// falls back to Config.Hostname so pre-label guests still get Host routing.
func inspectHostname(name string) string {
	if h := inspectLabel(name, "nairacloud.hostname"); h != "" {
		return h
	}
	out, err := exec.Command("docker", "inspect", "-f", "{{.Config.Hostname}}", name).Output()
	if err != nil {
		return ""
	}
	h := strings.TrimSpace(string(out))
	if h == "<no value>" {
		return ""
	}
	return h
}

// inspectImage prefers the nairacloud.image label (ubuntu-24.04) over the
// docker image ref so the panel OS field matches what the guest actually is.
func inspectImage(name string) string {
	if img := inspectLabel(name, "nairacloud.image"); img != "" {
		return img
	}
	out, err := exec.Command("docker", "inspect", "-f", "{{.Config.Image}}", name).Output()
	if err != nil {
		return ""
	}
	ref := strings.TrimSpace(string(out))
	if i := strings.LastIndex(ref, ":"); i >= 0 && i < len(ref)-1 {
		tag := ref[i+1:]
		if strings.Contains(tag, "ubuntu") || strings.Contains(tag, "debian") || strings.Contains(tag, "alma") {
			return tag
		}
	}
	return ""
}

func parseMemMiB(s string) (int, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, false
	}
	var num float64
	var unit string
	if _, err := fmt.Sscanf(s, "%f%s", &num, &unit); err != nil {
		return 0, false
	}
	switch strings.ToLower(strings.TrimSpace(unit)) {
	case "kib", "kb":
		return int(num * 1024 / (1024 * 1024)), true
	case "gib", "gb":
		return int(num * 1024), true
	case "tib", "tb":
		return int(num * 1024 * 1024), true
	default: // MiB / MB
		return int(num), true
	}
}

func parseBytesToMb(s string) (float64, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, false
	}
	var num float64
	var unit string
	if _, err := fmt.Sscanf(s, "%f%s", &num, &unit); err != nil {
		return 0, false
	}
	u := strings.ToLower(strings.TrimSpace(unit))
	switch {
	case strings.HasSuffix(u, "tib") || strings.HasSuffix(u, "tb"):
		return num * 1024 * 1024, true
	case strings.HasSuffix(u, "gib") || strings.HasSuffix(u, "gb"):
		return num * 1024, true
	case strings.HasSuffix(u, "mib") || strings.HasSuffix(u, "mb"):
		return num, true
	case strings.HasSuffix(u, "kib") || strings.HasSuffix(u, "kb"):
		return num / 1024, true
	default:
		return num, true // bytes
	}
}

// Container describes a Docker container discovered on the host, including
// pre-existing containers that the control plane never created. Used by the
// capacity endpoint and heartbeat so the control plane can reconcile actual
// usage against its sellable pool.
type Container struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Image     string  `json:"image"`
	CPULimit  float64 `json:"cpuLimit"`
	RAMMb     int     `json:"ramMb"`
	StorageGb int     `json:"storageGb"`
}

// List enumerates every container on the host via `docker ps -a`, returning
// their configured resource limits. Containers the control plane never created
// are still counted so their resources are not double-sold.
func (d *DockerRuntime) List() ([]Container, error) {
	out, err := exec.Command("docker", "ps", "-a", "--format", "{{.ID}}\t{{.Names}}\t{{.Image}}").Output()
	if err != nil {
		// `docker ps` may fail before Docker is installed; treat as empty.
		return []Container{}, nil
	}
	var cs []Container
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		f := strings.Split(line, "\t")
		c := Container{ID: f[0]}
		if len(f) > 1 {
			c.Name = f[1]
		}
		if len(f) > 2 {
			c.Image = f[2]
		}
		// Memory/CPU limits and the disk quota are not available as `docker ps`
		// template fields; inspect each container individually. The storage
		// quota matters for capacity math: without it the control plane would
		// think every node has its full storage pool free again. StorageOpt is
		// rendered as JSON because `index` on a map that lacks the key aborts
		// the whole inspect, which would silently drop the RAM/CPU limits too.
		insp, err := exec.Command("docker", "inspect", "-f",
			`{{.HostConfig.Memory}}|{{.HostConfig.NanoCpus}}|{{index .Config.Labels "nairacloud.storage-gb"}}|{{json .HostConfig.StorageOpt}}`, c.ID).Output()
		if err == nil {
			c.RAMMb, c.CPULimit, c.StorageGb = containerLimits(string(insp))
		}
		cs = append(cs, c)
	}
	return cs, nil
}

// containerLimits parses the `docker inspect -f` output List collects per
// container: memory bytes, nano-CPUs, the nairacloud.storage-gb label and the
// JSON-encoded StorageOpt map, separated by "|". A container predating the
// storage-gb label (or created without --storage-opt) must still report its
// RAM and CPU limits, so a missing or null StorageOpt is not an error.
func containerLimits(out string) (ramMb int, cpu float64, storageGb int) {
	lim := strings.SplitN(strings.TrimSpace(out), "|", 4)
	if len(lim) >= 2 {
		if m, err := strconv.ParseInt(strings.TrimSpace(lim[0]), 10, 64); err == nil && m > 0 {
			ramMb = int(m / (1024 * 1024))
		}
		if n, err := strconv.ParseInt(strings.TrimSpace(lim[1]), 10, 64); err == nil && n > 0 {
			cpu = float64(n) / 1_000_000_000.0
		}
	}
	if len(lim) >= 3 {
		if n, err := strconv.Atoi(strings.TrimSpace(lim[2])); err == nil && n > 0 {
			storageGb = n
		}
	}
	if storageGb == 0 && len(lim) == 4 {
		// "40g" / "40G" → 40
		var opts map[string]string
		if json.Unmarshal([]byte(lim[3]), &opts) == nil {
			storageGb = parseStorageOptSize(opts["size"])
		}
	}
	return ramMb, cpu, storageGb
}

// parseStorageOptSize turns Docker's --storage-opt size value ("40g", "512m",
// "1073741824") into whole gigabytes. Used for capacity accounting when an
// older container predates the nairacloud.storage-gb label.
func parseStorageOptSize(raw string) int {
	v := strings.ToLower(strings.TrimSpace(raw))
	if v == "" {
		return 0
	}
	mult := int64(1)
	switch {
	case strings.HasSuffix(v, "g"):
		mult, v = 1024*1024*1024, strings.TrimSuffix(v, "g")
	case strings.HasSuffix(v, "m"):
		mult, v = 1024*1024, strings.TrimSuffix(v, "m")
	case strings.HasSuffix(v, "k"):
		mult, v = 1024, strings.TrimSuffix(v, "k")
	}
	n, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
	if err != nil || n <= 0 {
		return 0
	}
	return int(n * mult / (1024 * 1024 * 1024))
}

func (d *DockerRuntime) mapImage(logical string) string {
	switch logical {
	case "ubuntu-24.04":
		return d.cfg.ImageUbuntu2404
	case "debian-12":
		return d.cfg.ImageDebian12
	case "almalinux-9":
		return d.cfg.ImageAlma9
	default:
		// Pass through docker refs (restore imports use nairacloud/restore:…).
		if strings.Contains(logical, "/") || strings.Contains(logical, ":") {
			return logical
		}
		return d.cfg.ImageUbuntu2204
	}
}

// Used aggregates the configured resource limits of every container on the
// host, including pre-existing containers the control plane never created.
// This is the "real" usage the control plane reconciles against its
// sellable pool so a newly-added server is not double-sold.
func (d *DockerRuntime) Used() (cpu float64, ramMb int, storageGb int) {
	cs, err := d.List()
	if err != nil {
		return 0, 0, 0
	}
	for _, c := range cs {
		cpu += c.CPULimit
		ramMb += c.RAMMb
		storageGb += c.StorageGb
	}
	return cpu, ramMb, storageGb
}

func inspectIP(name string) string {
	out, err := exec.Command("docker", "inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", name).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// InspectRebuildState reads cap-set, CPU/RAM, hostname from the live container
// so rebuild keeps the same plan shape without the HTTP layer knowing Docker.
func (d *DockerRuntime) InspectRebuildState(id string) RebuildState {
	st := RebuildState{CPU: 1.0, RAMMb: 512, StorageGb: 10, Hostname: id}
	name := d.Name(id)
	if out, err := exec.Command("docker", "inspect", "-f",
		`{{index .Config.Labels "nairacloud.cap-set"}}`, name).Output(); err == nil {
		st.CapSet = strings.TrimSpace(string(out))
	}
	if out, err := exec.Command("docker", "inspect", "-f",
		`{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}} {{.Config.Hostname}}`,
		name).Output(); err == nil {
		fields := strings.Fields(string(out))
		if len(fields) >= 2 {
			if nano, err := strconv.ParseFloat(fields[0], 64); err == nil && nano > 0 {
				st.CPU = nano / 1e9
			}
			if mem, err := strconv.ParseInt(fields[1], 10, 64); err == nil && mem > 0 {
				st.RAMMb = int(mem / 1024 / 1024)
			}
		}
		if len(fields) >= 3 && fields[2] != "" && fields[2] != "0" {
			st.Hostname = fields[2]
		}
	}
	if out, err := exec.Command("docker", "inspect", "-f",
		`{{index .Config.Labels "nairacloud.storage-gb"}}`, name).Output(); err == nil {
		if n, err := strconv.Atoi(strings.TrimSpace(string(out))); err == nil && n > 0 {
			st.StorageGb = n
		}
	}
	if st.StorageGb == 10 {
		// Legacy container predating the label: fall back to the loop ext4 image
		// it was built with, so a rebuild does not silently shrink the disk.
		img := filepath.Join(d.secretsBase, "disks", id+".img")
		if fi, err := os.Stat(img); err == nil && fi.Size() > 0 {
			if gb := int(fi.Size() / (1024 * 1024 * 1024)); gb > 0 {
				st.StorageGb = gb
			}
		}
	}
	return st
}

// GetPortMappings returns SSH (from docker -p / reserved port) plus any
// DNAT-published service ports so Rebuild and the control plane see the full set.
func (d *DockerRuntime) GetPortMappings(instanceID string) []PortMapping {
	var mappings []PortMapping
	name := d.Name(instanceID)
	out, err := exec.Command("docker", "inspect", "-f",
		`{{range $p, $bps := .NetworkSettings.Ports}}{{range $bp := $bps}}{{$p}}|{{$bp.HostPort}}{{"\n"}}{{end}}{{end}}`,
		name).Output()
	if err == nil {
		for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
			if line == "" {
				continue
			}
			parts := strings.SplitN(line, "|", 2)
			if len(parts) < 2 {
				continue
			}
			hostPort, _ := strconv.Atoi(parts[1])
			binding := parts[0]
			binding = strings.TrimSuffix(binding, "/tcp")
			binding = strings.TrimSuffix(binding, "/udp")
			if idx := strings.LastIndex(binding, ":"); idx >= 0 {
				binding = binding[idx+1:]
			}
			containerPort, _ := strconv.Atoi(binding)
			if hostPort > 0 && containerPort > 0 {
				mappings = append(mappings, PortMapping{HostPort: hostPort, ContainerPort: containerPort})
			}
		}
	}
	d.mu.Lock()
	if len(mappings) == 0 {
		if ssh := d.ports[instanceID]; ssh > 0 {
			mappings = append(mappings, PortMapping{HostPort: ssh, ContainerPort: 22})
		}
	}
	extras := append([]PortMapping(nil), d.extras[instanceID]...)
	d.mu.Unlock()
	seenHost := map[int]struct{}{}
	for _, m := range mappings {
		seenHost[m.HostPort] = struct{}{}
	}
	for _, m := range extras {
		if _, ok := seenHost[m.HostPort]; ok {
			continue
		}
		mappings = append(mappings, m)
	}
	return mappings
}

func (d *DockerRuntime) applyExtraDnats(instanceID, containerIP string, extras []PortMapping) {
	if containerIP == "" || net.ParseIP(containerIP) == nil {
		return
	}
	for _, m := range extras {
		if m.HostPort <= 0 || m.ContainerPort <= 0 {
			continue
		}
		if err := ensureDnat(containerIP, m.HostPort, m.ContainerPort); err != nil {
			log.Printf("publish-port: DNAT %s %d→%s:%d: %v", instanceID, m.HostPort, containerIP, m.ContainerPort, err)
		}
	}
}

func (d *DockerRuntime) clearPublishedPorts(instanceID, containerIP string) {
	d.mu.Lock()
	extras := append([]PortMapping(nil), d.extras[instanceID]...)
	delete(d.extras, instanceID)
	delete(d.ports, instanceID)
	_ = d.savePorts()
	d.mu.Unlock()
	for _, m := range extras {
		deleteDnat(containerIP, m.HostPort, m.ContainerPort)
	}
}

// PublishPort allocates a high host port and DNATs it to containerPort inside
// the running guest. No container recreate — disk is untouched.
func (d *DockerRuntime) PublishPort(instanceID string, containerPort int, proto string) (PortMapping, error) {
	instanceID = normalizeInstanceID(instanceID)
	if proto == "" {
		proto = "tcp"
	}
	if !strings.EqualFold(proto, "tcp") {
		return PortMapping{}, fmt.Errorf("only tcp publish is supported")
	}
	if err := ValidatePublishContainerPort(containerPort); err != nil {
		return PortMapping{}, err
	}
	name := d.Name(instanceID)
	ip := inspectIP(name)
	if ip == "" || net.ParseIP(ip) == nil {
		return PortMapping{}, fmt.Errorf("instance %s has no container IP (is it running?)", instanceID)
	}

	d.mu.Lock()
	defer d.mu.Unlock()
	for _, m := range d.extras[instanceID] {
		if m.ContainerPort == containerPort {
			return m, nil // idempotent
		}
	}
	maxPorts := d.cfg.MaxPortsPerInstance
	if maxPorts <= 0 {
		maxPorts = 10
	}
	// SSH counts as one published port.
	n := 1 + len(d.extras[instanceID])
	if n >= maxPorts {
		return PortMapping{}, fmt.Errorf("port limit exceeded: max %d ports per instance", maxPorts)
	}
	hostPort := d.appNext
	if hostPort < 1024 {
		hostPort = 23000
	}
	for d.portTakenHost(hostPort) || d.hostPortReservedLocked(hostPort) {
		hostPort++
		if hostPort > 65535 {
			return PortMapping{}, fmt.Errorf("no free host ports for publish")
		}
	}
	d.appNext = hostPort + 1
	m := PortMapping{HostPort: hostPort, ContainerPort: containerPort}
	if err := ensureDnat(ip, m.HostPort, m.ContainerPort); err != nil {
		return PortMapping{}, err
	}
	d.extras[instanceID] = append(d.extras[instanceID], m)
	_ = d.savePorts()
	return m, nil
}

// UnpublishPort removes a DNAT-published service port. Refuses the SSH mapping.
func (d *DockerRuntime) UnpublishPort(instanceID string, hostPort int) error {
	instanceID = normalizeInstanceID(instanceID)
	d.mu.Lock()
	defer d.mu.Unlock()
	if ssh, ok := d.ports[instanceID]; ok && ssh == hostPort {
		return fmt.Errorf("refusing to unpublish SSH host port %d", hostPort)
	}
	list := d.extras[instanceID]
	idx := -1
	var victim PortMapping
	for i, m := range list {
		if m.HostPort == hostPort {
			idx = i
			victim = m
			break
		}
	}
	if idx < 0 {
		return fmt.Errorf("published host port %d not found", hostPort)
	}
	ip := inspectIP(d.Name(instanceID))
	deleteDnat(ip, victim.HostPort, victim.ContainerPort)
	d.extras[instanceID] = append(list[:idx], list[idx+1:]...)
	if len(d.extras[instanceID]) == 0 {
		delete(d.extras, instanceID)
	}
	_ = d.savePorts()
	return nil
}

func (d *DockerRuntime) hostPortReservedLocked(hostPort int) bool {
	for _, p := range d.ports {
		if p == hostPort {
			return true
		}
	}
	for _, list := range d.extras {
		for _, m := range list {
			if m.HostPort == hostPort {
				return true
			}
		}
	}
	return false
}

// HealPublishedPorts re-installs DNAT rules for every running managed instance
// after an agent restart or filter/nat table flush.
func (d *DockerRuntime) HealPublishedPorts() {
	for _, id := range d.InstanceIDs() {
		name := d.Name(id)
		running, err := exec.Command("docker", "inspect", "-f", "{{.State.Running}}", name).Output()
		if err != nil || strings.TrimSpace(string(running)) != "true" {
			continue
		}
		ip := inspectIP(name)
		d.mu.Lock()
		extras := append([]PortMapping(nil), d.extras[id]...)
		d.mu.Unlock()
		d.applyExtraDnats(id, ip, extras)
	}
}

func run(name string, args ...string) error {
	out, err := exec.Command(name, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s: %s: %w", name, strings.Join(args, " "), strings.TrimSpace(string(out)), err)
	}
	return nil
}

func envDefault(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

// shellEscape single-quotes a value for use inside a sourced shell file.
// Simple single-quote wrapping is safe for the credential values we write;
// the entrypoint only ever does `SSH_PUBLIC_KEY='...'`.
func shellEscape(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
