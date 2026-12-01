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

const maxIncusEdgeRoutes = 10

func (r *IncusRuntime) edgeFile() string {
	return filepath.Join(r.secretsBase, "domains.json")
}

func (r *IncusRuntime) loadEdge() map[string]edgeRecord {
	out := map[string]edgeRecord{}
	body, err := os.ReadFile(r.edgeFile())
	if err != nil {
		return out
	}
	var raw map[string]json.RawMessage
	if json.Unmarshal(body, &raw) != nil || raw == nil {
		return out
	}
	for id, blob := range raw {
		var record edgeRecord
		if json.Unmarshal(blob, &record) == nil &&
			(len(record.Hosts) > 0 || record.OriginPort > 0 || len(record.Routes) > 0) {
			out[id] = record
			continue
		}
		var hosts []string
		if json.Unmarshal(blob, &hosts) == nil && len(hosts) > 0 {
			out[id] = edgeRecord{Hosts: hosts}
		}
	}
	return out
}

func (r *IncusRuntime) saveEdge(records map[string]edgeRecord) error {
	if err := os.MkdirAll(filepath.Dir(r.edgeFile()), 0o700); err != nil {
		return err
	}
	body, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return err
	}
	tmp := r.edgeFile() + ".tmp"
	if err := os.WriteFile(tmp, body, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, r.edgeFile())
}

// SetRoutes persists the new route set and only acknowledges success after
// the host edge has validated and reloaded its Caddy configuration.
func (r *IncusRuntime) SetRoutes(instanceID string, routes []EdgeRoute) error {
	r.edgeMu.Lock()
	defer r.edgeMu.Unlock()
	instanceID = normalizeInstanceID(instanceID)
	if _, err := os.Stat(filepath.Join(r.metaFile, instanceID+".json")); err != nil {
		return fmt.Errorf("incus instance %s is not registered on this node", instanceID)
	}
	if _, err := exec.LookPath("caddy"); err != nil {
		return fmt.Errorf("caddy edge proxy is not installed: %w", err)
	}
	if len(routes) > maxIncusEdgeRoutes {
		return fmt.Errorf("at most %d edge routes are allowed per instance", maxIncusEdgeRoutes)
	}

	cleaned := make([]edgeRouteRec, 0, len(routes))
	for _, route := range routes {
		label := strings.ToLower(strings.TrimSpace(route.Label))
		if label == "" {
			label = "web"
		}
		port := clampOriginPort(route.OriginPort)
		if port <= 0 {
			return fmt.Errorf("invalid or restricted origin port for route %q", label)
		}
		hosts := make([]string, 0, len(route.Hosts))
		seen := map[string]struct{}{}
		for _, host := range route.Hosts {
			host = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
			if host == "" || net.ParseIP(host) != nil {
				continue
			}
			if _, exists := seen[host]; exists {
				continue
			}
			seen[host] = struct{}{}
			hosts = append(hosts, host)
		}
		cleaned = append(cleaned, edgeRouteRec{Label: label, OriginPort: port, Hosts: hosts})
	}

	all := r.loadEdge()
	if len(cleaned) == 0 {
		delete(all, instanceID)
	} else {
		all[instanceID] = edgeRecord{Routes: cleaned}
	}
	if err := r.saveEdge(all); err != nil {
		return err
	}
	return r.reconcileEdge()
}

func (r *IncusRuntime) SetDomains(instanceID string, domains []string, originPort int) error {
	cleaned := make([]string, 0, len(domains))
	for _, host := range domains {
		host = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
		if host == "" || net.ParseIP(host) != nil {
			continue
		}
		cleaned = append(cleaned, host)
	}
	if originPort <= 0 {
		originPort = 80
	}
	return r.SetRoutes(instanceID, []EdgeRoute{{Label: "web", OriginPort: originPort, Hosts: cleaned}})
}

func (r *IncusRuntime) dropInstanceDomains(instanceID string) {
	r.edgeMu.Lock()
	defer r.edgeMu.Unlock()
	all := r.loadEdge()
	delete(all, normalizeInstanceID(instanceID))
	if err := r.saveEdge(all); err != nil {
		log.Printf("incus edge: remove route record %s: %v", instanceID, err)
	}
}

func (r *IncusRuntime) HealEdge() {
	if err := r.reconcileEdge(); err != nil {
		log.Printf("incus edge heal: %v", err)
	}
}

func (r *IncusRuntime) TLSAskAllowed(domain string) bool {
	manager, err := r.edgeManager()
	if err != nil {
		return false
	}
	return manager.Allowed(domain)
}

func (r *IncusRuntime) reconcileEdge() error {
	if _, err := exec.LookPath("caddy"); err != nil {
		return fmt.Errorf("caddy edge proxy is not installed: %w", err)
	}
	manager, err := r.edgeManager()
	if err != nil {
		return err
	}
	return manager.WriteAndReload(edge.DefaultCaddyfile)
}

func (r *IncusRuntime) edgeManager() (*edge.Manager, error) {
	nodeIPv4, nodeIPv6 := r.nodePublicIPs()
	extras := r.loadEdge()
	entries, err := os.ReadDir(r.metaFile)
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	var sites []edge.Site
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		instanceID := strings.TrimSuffix(entry.Name(), ".json")
		ip := r.inspectIP(r.Name(instanceID))
		if ip == "" {
			continue
		}
		hostname := r.readMeta(instanceID).Hostname
		if hostname == "" {
			hostname = instanceID
		}
		record := extras[instanceID]
		routes := record.Routes
		if len(routes) == 0 {
			hosts := append([]string{}, record.Hosts...)
			if len(hosts) == 0 {
				hosts = edge.DefaultHosts(hostname, nodeIPv4, nodeIPv6)
			}
			origin := record.OriginPort
			if origin <= 0 {
				origin = 80
			}
			routes = []edgeRouteRec{{Label: "web", OriginPort: origin, Hosts: hosts}}
		}
		for _, route := range routes {
			hosts := route.Hosts
			if len(hosts) == 0 {
				hosts = edge.RouteHosts(route.Label, hostname, nodeIPv4, nodeIPv6)
			}
			origin := route.OriginPort
			if origin <= 0 {
				origin = 80
			}
			sites = append(sites, edge.Site{
				InstanceID: instanceID,
				Upstream:   fmt.Sprintf("%s:%d", ip, origin),
				Hosts:      hosts,
			})
		}
	}
	manager := edge.NewManager()
	manager.Update(nodeIPv4, nodeIPv6, sites)
	return manager, nil
}

func (r *IncusRuntime) nodePublicIPs() (ipv4, ipv6 string) {
	if r.cfg.NodePublicIP != "" {
		if ip := net.ParseIP(r.cfg.NodePublicIP); ip != nil {
			if ip.To4() != nil {
				ipv4 = ip.To4().String()
			} else {
				ipv6 = ip.String()
			}
		}
		return
	}
	if body, err := os.ReadFile(filepath.Join(r.secretsBase, "node-ip")); err == nil {
		if ip := net.ParseIP(strings.TrimSpace(string(body))); ip != nil {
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
		for _, field := range strings.Fields(string(out)) {
			ip := net.ParseIP(field)
			if ip == nil || ip.IsLoopback() || ip.IsPrivate() {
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
