package runtime

import (
	"encoding/json"
	"fmt"
	"log"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/nairacloud/node-agent/internal/edge"
)

func applyRootPassword(container, password string) error {
	if password == "" {
		return nil
	}
	cmd := exec.Command("docker", "exec", "-i", container, "chpasswd")
	cmd.Stdin = strings.NewReader("root:" + password + "\n")
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("chpasswd: %v: %s", err, strings.TrimSpace(string(out)))
	}
	// Unlock the account and ensure a usable login shell; otherwise SSH
	// accepts the password and immediately drops the session.
	_ = exec.Command("docker", "exec", container, "sh", "-c", "usermod -U root 2>/dev/null; usermod -s /bin/bash root 2>/dev/null; passwd -u root 2>/dev/null").Run()
	return nil
}

func healPasswordAuth(container string) {
	// UsePAM no: some guests remount/lock /dev/pts so PAM sessions accept the
	// password then drop the shell. Password auth still works via sshd itself.
	script := `
CONF=/etc/ssh/sshd_config.d/10-nairacloud.conf
AUTH=""
for f in /run/nairacloud/credentials.conf /var/lib/nairacloud/credentials.conf; do
  if [ -f "$f" ]; then
    AUTH=$(awk -F= '/^PASSWORD_AUTH=/{print $2; exit}' "$f")
    [ -n "$AUTH" ] && break
  fi
done
[ "$AUTH" = "yes" ] || exit 0
mkdir -p /etc/ssh/sshd_config.d
printf '%s\n' \
  'Port 22' \
  'PermitRootLogin yes' \
  'PasswordAuthentication yes' \
  'PubkeyAuthentication yes' \
  'KbdInteractiveAuthentication yes' \
  'UsePAM no' \
  'ClientAliveInterval 60' \
  'ClientAliveCountMax 60' \
  > "$CONF"
if [ -f /etc/ssh/sshd_config ]; then
  sed -i -E 's/^#?PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config || true
  sed -i -E 's/^#?PermitRootLogin.*/PermitRootLogin yes/' /etc/ssh/sshd_config || true
  sed -i -E 's/^#?UsePAM.*/UsePAM no/' /etc/ssh/sshd_config || true
fi
`
	if out, err := exec.Command("docker", "exec", container, "sh", "-c", script).CombinedOutput(); err != nil {
		log.Printf("healPasswordAuth %s: %s: %v", container, strings.TrimSpace(string(out)), err)
	}
	// SIGHUP only — killing the entrypoint sshd -D restarts the container and
	// the bootstrap entrypoint rewrites 10-nairacloud.conf back to key-only.
	_ = exec.Command("docker", "exec", container, "sh", "-c", "kill -HUP $(pgrep -x sshd | head -1) 2>/dev/null; sleep 1; if ! pgrep -x sshd >/dev/null 2>&1; then (sshd 2>/dev/null || /usr/sbin/sshd) ; fi").Run()
}

func (d *DockerRuntime) applySwap(id string) {
	name := d.Name(id)
	st := d.InspectRebuildState(id)
	if st.RAMMb <= 0 {
		return
	}
	limit := fmt.Sprintf("%dm", MemorySwapLimitMb(st.RAMMb))
	if out, err := exec.Command("docker", "update",
		"--memory", fmt.Sprintf("%dm", st.RAMMb),
		"--memory-swap", limit, name).CombinedOutput(); err != nil {
		log.Printf("swap heal %s: %s: %v", id, strings.TrimSpace(string(out)), err)
		return
	}
	log.Printf("swap heal %s: memory-swap=%s", id, limit)
}

func (d *DockerRuntime) HealSwap() {
	for _, id := range d.InstanceIDs() {
		d.applySwap(id)
	}
}

func (d *DockerRuntime) HealCredentials() {
	entries, err := os.ReadDir(d.secretsBase)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		id := e.Name()
		if err := d.stripGuestRootPassword(id); err != nil && !os.IsNotExist(err) {
			log.Printf("credentials heal %s: %v", id, err)
		}
		name := d.Name(id)
		running, err := exec.Command("docker", "inspect", "-f", "{{.State.Running}}", name).Output()
		if err != nil || strings.TrimSpace(string(running)) != "true" {
			continue
		}
		healPasswordAuth(name)
	}
}

func (d *DockerRuntime) Snapshot(id string) InstanceSnapshot {
	id = normalizeInstanceID(id)
	s := InstanceSnapshot{ID: id, Hostname: inspectHostname(d.Name(id)), Image: inspectImage(d.Name(id))}
	for _, m := range d.GetPortMappings(id) {
		if m.ContainerPort == 22 {
			s.SSHPort = m.HostPort
			break
		}
	}
	return s
}

func (d *DockerRuntime) TLSAskAllowed(domain string) bool {
	if d.edge == nil {
		return false
	}
	return d.edge.Allowed(domain)
}

type edgeRecord struct {
	// Legacy single-origin shape (pre multi-route).
	Hosts      []string `json:"hosts,omitempty"`
	OriginPort int      `json:"originPort,omitempty"`
	// Routes is the multi-site shape: each entry may have its own origin port.
	Routes []edgeRouteRec `json:"routes,omitempty"`
}

type edgeRouteRec struct {
	Label      string   `json:"label"`
	OriginPort int      `json:"originPort"`
	Hosts      []string `json:"hosts"`
}

func (d *DockerRuntime) SetDomains(instanceID string, domains []string, originPort int) error {
	instanceID = normalizeInstanceID(instanceID)
	cleaned := make([]string, 0, len(domains))
	for _, h := range domains {
		h = strings.ToLower(strings.TrimSpace(h))
		h = strings.TrimSuffix(h, ".")
		if h == "" || net.ParseIP(h) != nil {
			continue
		}
		cleaned = append(cleaned, h)
	}
	port := clampOriginPort(originPort)
	if port <= 0 {
		port = 80
	}
	return d.SetRoutes(instanceID, []EdgeRoute{{
		Label:      "web",
		OriginPort: port,
		Hosts:      cleaned,
	}})
}

func (d *DockerRuntime) SetRoutes(instanceID string, routes []EdgeRoute) error {
	d.edgeMu.Lock()
	defer d.edgeMu.Unlock()
	instanceID = normalizeInstanceID(instanceID)
	if _, err := exec.LookPath("caddy"); err != nil {
		return fmt.Errorf("caddy edge proxy is not installed: %w", err)
	}
	cleaned := make([]edgeRouteRec, 0, len(routes))
	for _, r := range routes {
		label := strings.ToLower(strings.TrimSpace(r.Label))
		if label == "" {
			label = "web"
		}
		port := clampOriginPort(r.OriginPort)
		if port <= 0 {
			port = 80
		}
		hosts := make([]string, 0, len(r.Hosts))
		seen := map[string]struct{}{}
		for _, h := range r.Hosts {
			h = strings.ToLower(strings.TrimSpace(h))
			h = strings.TrimSuffix(h, ".")
			if h == "" || net.ParseIP(h) != nil {
				continue
			}
			if _, ok := seen[h]; ok {
				continue
			}
			seen[h] = struct{}{}
			hosts = append(hosts, h)
		}
		cleaned = append(cleaned, edgeRouteRec{Label: label, OriginPort: port, Hosts: hosts})
	}
	all := d.loadEdge()
	if len(cleaned) == 0 {
		delete(all, instanceID)
	} else {
		all[instanceID] = edgeRecord{Routes: cleaned}
	}
	if err := d.saveEdge(all); err != nil {
		return err
	}
	return d.reconcileEdge()
}

func (d *DockerRuntime) dropInstanceDomains(id string) {
	d.edgeMu.Lock()
	defer d.edgeMu.Unlock()
	all := d.loadEdge()
	if _, ok := all[id]; !ok {
		return
	}
	delete(all, id)
	_ = d.saveEdge(all)
}

func (d *DockerRuntime) loadEdge() map[string]edgeRecord {
	out := map[string]edgeRecord{}
	b, err := os.ReadFile(d.domainsFile)
	if err != nil {
		return out
	}
	var raw map[string]json.RawMessage
	if json.Unmarshal(b, &raw) != nil || raw == nil {
		return out
	}
	for id, blob := range raw {
		var rec edgeRecord
		if json.Unmarshal(blob, &rec) == nil &&
			(len(rec.Hosts) > 0 || rec.OriginPort > 0 || len(rec.Routes) > 0) {
			out[id] = rec
			continue
		}
		var hosts []string
		if json.Unmarshal(blob, &hosts) == nil && len(hosts) > 0 {
			out[id] = edgeRecord{Hosts: hosts}
		}
	}
	return out
}

func (d *DockerRuntime) saveEdge(m map[string]edgeRecord) error {
	if err := os.MkdirAll(filepath.Dir(d.domainsFile), 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	tmp := d.domainsFile + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, d.domainsFile)
}

func clampOriginPort(port int) int {
	switch port {
	case 0:
		return 0
	case 22, 25, 53, 137, 138, 139, 445, 1900, 5353:
		return 0
	}
	if port < 1 || port > 65535 {
		return 0
	}
	return port
}

func (d *DockerRuntime) HealEdge() {
	if err := d.reconcileEdge(); err != nil {
		log.Printf("edge heal: %v", err)
	}
}

// reconcileEdge returns Caddy validation/reload errors to explicit route
// mutations. The background HealEdge loop remains best-effort.
func (d *DockerRuntime) reconcileEdge() error {
	if _, err := exec.LookPath("caddy"); err != nil {
		return fmt.Errorf("caddy edge proxy is not installed: %w", err)
	}
	if d.edge == nil {
		d.edge = edge.NewManager()
	}
	nodeIPv4, nodeIPv6 := d.nodePublicIPs()
	sites := d.edgeSites(nodeIPv4, nodeIPv6)
	d.edge.Update(nodeIPv4, nodeIPv6, sites)
	if err := d.edge.WriteAndReload(edge.DefaultCaddyfile); err != nil {
		return err
	}
	log.Printf("edge heal: %d site(s) nodeIPv4=%s nodeIPv6=%s", len(sites), nodeIPv4, nodeIPv6)
	return nil
}

func (d *DockerRuntime) edgeSites(nodeIPv4, nodeIPv6 string) []edge.Site {
	extras := d.loadEdge()
	var sites []edge.Site
	for _, id := range d.InstanceIDs() {
		name := d.Name(id)
		ip := inspectIP(name)
		if ip == "" {
			continue
		}
		hostname := inspectHostname(name)
		rec := extras[id]
		routes := rec.Routes
		if len(routes) == 0 {
			// Legacy record or nothing pushed yet: one default web route.
			hosts := append([]string{}, rec.Hosts...)
			if len(hosts) == 0 {
				hosts = edge.DefaultHosts(hostname, nodeIPv4, nodeIPv6)
			}
			origin := rec.OriginPort
			if origin <= 0 {
				origin = 80
			}
			routes = []edgeRouteRec{{Label: "web", OriginPort: origin, Hosts: hosts}}
		}
		for _, r := range routes {
			hosts := r.Hosts
			if len(hosts) == 0 {
				hosts = edge.RouteHosts(r.Label, hostname, nodeIPv4, nodeIPv6)
			}
			origin := r.OriginPort
			if origin <= 0 {
				origin = 80
			}
			sites = append(sites, edge.Site{
				InstanceID: id,
				Upstream:   fmt.Sprintf("%s:%d", ip, origin),
				Hosts:      hosts,
			})
		}
	}
	return sites
}

func (d *DockerRuntime) nodePublicIPs() (ipv4, ipv6 string) {
	if d.cfg.NodePublicIP != "" {
		if ip := net.ParseIP(d.cfg.NodePublicIP); ip != nil {
			if ip.To4() != nil {
				ipv4 = ip.To4().String()
			} else {
				ipv6 = ip.String()
			}
		}
		return
	}
	if b, err := os.ReadFile(filepath.Join(d.secretsBase, "node-ip")); err == nil {
		if ip := net.ParseIP(strings.TrimSpace(string(b))); ip != nil {
			if ip.To4() != nil {
				ipv4 = ip.To4().String()
			} else {
				ipv6 = ip.String()
			}
		}
	}
	if ip := strings.TrimSpace(os.Getenv("NODE_PUBLIC_IP")); net.ParseIP(ip) != nil {
		parsed := net.ParseIP(ip)
		if parsed.To4() != nil {
			ipv4 = parsed.To4().String()
		} else {
			ipv6 = parsed.String()
		}
	}
	out, err := exec.Command("hostname", "-I").Output()
	if err == nil {
		for _, f := range strings.Fields(string(out)) {
			ip := net.ParseIP(f)
			if ip == nil || ip.IsLoopback() {
				continue
			}
			if ip.IsPrivate() {
				continue
			}
			if v4 := ip.To4(); v4 != nil && ipv4 == "" {
				ipv4 = v4.String()
			} else if ipv6 == "" {
				ipv6 = ip.String()
			}
		}
	}
	return
}
