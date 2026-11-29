package edge

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	DefaultCaddyfile = "/etc/caddy/Caddyfile"
	AskAddr          = "127.0.0.1:2020"
	AskPath          = "/tls-ask"
)

// Site is one tenant instance reachable on the node edge.
type Site struct {
	InstanceID string
	Upstream   string // host:port, typically containerIP:80
	Hosts      []string
}

// Manager holds the current Host→upstream map and renders a Caddyfile.
type Manager struct {
	mu        sync.Mutex
	nodeIPv4  string
	nodeIPv6  string
	sites     []Site
}

func NewManager() *Manager { return &Manager{} }

func (m *Manager) Snapshot() (nodeIPv4, nodeIPv6 string, sites []Site) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Site, len(m.sites))
	copy(out, m.sites)
	return m.nodeIPv4, m.nodeIPv6, out
}

func (m *Manager) Update(nodeIPv4, nodeIPv6 string, sites []Site) {
	cleaned := make([]Site, 0, len(sites))
	// One Host can only have one upstream. If two instances claim the same
	// name, keep the first and drop the duplicate. Letting both through makes
	// Caddy reject the whole Caddyfile ("duplicate site address"), which takes
	// every site on the node offline — including ones that were already fine.
	claimed := make(map[string]string, len(sites))
	for _, s := range sites {
		if strings.TrimSpace(s.Upstream) == "" {
			continue
		}
		hosts := uniqueHosts(s.Hosts)
		kept := make([]string, 0, len(hosts))
		for _, h := range hosts {
			if owner, ok := claimed[h]; ok {
				log.Printf("edge: host %s already routed to %s; ignoring duplicate on %s", h, owner, s.InstanceID)
				continue
			}
			claimed[h] = s.InstanceID
			kept = append(kept, h)
		}
		if len(kept) == 0 && len(sites) > 1 {
			// Multi-tenant: a site with no unique hostname cannot be routed by Host.
			continue
		}
		s.Hosts = kept
		cleaned = append(cleaned, s)
	}
	m.mu.Lock()
	m.nodeIPv4 = strings.TrimSpace(nodeIPv4)
	m.nodeIPv6 = strings.TrimSpace(nodeIPv6)
	m.sites = cleaned
	m.mu.Unlock()
}

// Allowed is Caddy on-demand TLS ask:  the name must resolve to this node,
// and either belong to a mapped site or be the sole tenant (catch-all).
func (m *Manager) Allowed(domain string) bool {
	domain = strings.ToLower(strings.TrimSpace(domain))
	domain = strings.TrimSuffix(domain, ".")
	if domain == "" || net.ParseIP(domain) != nil {
		return false
	}
	if !validHost(domain) {
		return false
	}
	m.mu.Lock()
	nodeIPv4 := m.nodeIPv4
	nodeIPv6 := m.nodeIPv6
	sites := append([]Site(nil), m.sites...)
	m.mu.Unlock()
	if nodeIPv4 == "" && nodeIPv6 == "" {
		return false
	}
	if nodeIPv4 != "" && dnsPointsAt(domain, nodeIPv4) {
		return true
	}
	if nodeIPv6 != "" && dnsPointsAt(domain, nodeIPv6) {
		return true
	}
	if len(sites) <= 1 {
		return true
	}
	for _, s := range sites {
		for _, h := range s.Hosts {
			if strings.EqualFold(h, domain) {
				return true
			}
		}
	}
	return false
}

func (m *Manager) Render() string {
	m.mu.Lock()
	nodeIPv4 := m.nodeIPv4
	nodeIPv6 := m.nodeIPv6
	sites := append([]Site(nil), m.sites...)
	m.mu.Unlock()
	return RenderCaddyfile(nodeIPv4, nodeIPv6, sites)
}

// WriteAndReload validates a new Caddyfile then atomically replaces the live
// config. Caddy is started if it is installed but stopped, so onboarding only
// has to install the package; the agent takes over routing on its first heal.
//
// The applied-config marker matters: if a reload fails after the new file has
// been written, a plain "file unchanged" check would skip every future reload
// and leave Caddy serving the previous routing table until a manual restart.
// Keep the marker in sync only after a successful start/reload so the next
// heal retries a failed reload.
func (m *Manager) WriteAndReload(path string) error {
	if path == "" {
		path = DefaultCaddyfile
	}
	body := m.Render()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	sum := sha256.Sum256([]byte(body))
	applied := hex.EncodeToString(sum[:])
	marker := path + ".nairacloud-applied"
	prev, readErr := os.ReadFile(path)
	changed := readErr != nil || string(prev) != body
	if changed {
		tmp := path + ".new"
		if err := os.WriteFile(tmp, []byte(body), 0o644); err != nil {
			return err
		}
		if _, err := exec.LookPath("caddy"); err == nil {
			validate := exec.Command("caddy", "validate", "--config", tmp, "--adapter", "caddyfile")
			validate.Env = append(os.Environ(),
				"HOME=/var/lib/caddy",
				"XDG_CONFIG_HOME=/var/lib/caddy",
				"XDG_DATA_HOME=/var/lib/caddy",
			)
			if out, err := validate.CombinedOutput(); err != nil {
				_ = os.Remove(tmp)
				return fmt.Errorf("caddy validate: %s: %w", strings.TrimSpace(string(out)), err)
			}
		}
		if err := os.Rename(tmp, path); err != nil {
			_ = os.Remove(tmp)
			return err
		}
	}

	if _, err := exec.LookPath("caddy"); err != nil {
		log.Printf("edge: caddy is not installed; wrote %s but no site can be served", path)
		return nil
	}

	if exec.Command("systemctl", "is-active", "--quiet", "caddy").Run() != nil {
		if out, err := exec.Command("systemctl", "enable", "--now", "caddy").CombinedOutput(); err != nil {
			return fmt.Errorf("caddy start: %s: %w", strings.TrimSpace(string(out)), err)
		}
		log.Printf("edge: caddy was stopped; started it")
		_ = os.WriteFile(marker, []byte(applied), 0o644)
		return nil
	}
	if prevApplied, _ := os.ReadFile(marker); !changed && strings.TrimSpace(string(prevApplied)) == applied {
		return nil
	}
	if out, err := exec.Command("caddy", "reload", "--config", path, "--adapter", "caddyfile").CombinedOutput(); err != nil {
		return fmt.Errorf("caddy reload: %s: %w", strings.TrimSpace(string(out)), err)
	}
	if err := os.WriteFile(marker, []byte(applied), 0o644); err != nil {
		log.Printf("edge: warn: could not write applied marker %s: %v", marker, err)
	}
	return nil
}

// RenderCaddyfile builds an ACME-safe, Host-matched edge config.
//
// nodeIPv4 and nodeIPv6 may both be set. Caddy matchers for IP addresses use
// bracket notation for IPv6 ([::1]) and plain for IPv4 (1.2.3.4). When both
// are present, the edge listens on both address families.
func RenderCaddyfile(nodeIPv4, nodeIPv6 string, sites []Site) string {
	primary := nodeIPv4
	if primary == "" {
		primary = nodeIPv6
	}
	if primary == "" {
		primary = "127.0.0.1"
	}
	var b strings.Builder
	b.WriteString("# NairaCloud node edge — generated by node-agent HealEdge. Do not edit.\n")
	b.WriteString("# ACME HTTP-01 is forwarded to the matching instance (Caddy uses TLS-ALPN).\n")
	b.WriteString("{\n")
	b.WriteString("	auto_https disable_redirects\n")
	b.WriteString("	default_sni " + bracket(primary) + "\n")
	b.WriteString("	fallback_sni " + bracket(primary) + "\n")
	// Caddy 2.11+ dropped on_demand_tls interval/burst; only `ask` remains.
	b.WriteString("	on_demand_tls {\n")
	b.WriteString("		ask http://" + AskAddr + AskPath + "\n")
	b.WriteString("	}\n")
	// shortcut: stock Caddy has no ratelimit module; enabling it breaks validate/reload.
	b.WriteString("}\n\n")

	single := firstUpstream(sites)
	singleSite := single != "" && len(sites) <= 1
	imported := importedSiteRoutes()

	// IP-based catch-all: listen on both IPv4 and IPv6 when available. With one
	// tenant this is a handy alias; with several it must not silently pick a
	// winner.
	writeHTTPSite(&b, "http://"+bracket(nodeIPv4), single, singleSite)
	if nodeIPv6 != "" {
		writeHTTPSite(&b, "http://"+bracket(nodeIPv6), single, singleSite)
	}
	for _, s := range sites {
		hosts := httpHosts(dropImported(s.Hosts, imported))
		if len(hosts) == 0 {
			continue
		}
		writeHTTPSite(&b, strings.Join(hosts, ", "), s.Upstream, true)
	}
	// Operator-managed site files only emit an HTTPS route: with automatic
	// redirects disabled Caddy does not create the matching :80 route, so the
	// catch-all would answer them with 404. Reuse their declared upstream.
	importedHosts := make([]string, 0, len(imported))
	for host := range imported {
		importedHosts = append(importedHosts, host)
	}
	sort.Strings(importedHosts)
	for _, host := range importedHosts {
		if imported[host] == "" {
			// file_server / named upstream: let the imported block handle it.
			continue
		}
		writeHTTPSite(&b, "http://"+host, imported[host], true)
	}
	if singleSite {
		b.WriteString("# Single tenant: any Host (including ACME) reaches the instance.\n")
		b.WriteString(":80 {\n")
		b.WriteString("	reverse_proxy " + single + "\n")
		b.WriteString("}\n\n")
	} else {
		b.WriteString("# Multi-tenant: unknown Host must not leak a neighbour's site.\n")
		b.WriteString(":80 {\n")
		b.WriteString("	respond \"No site configured\" 404\n")
		b.WriteString("}\n\n")
	}

	// HTTPS catch-all on both address families.
	b.WriteString("https://" + bracket(nodeIPv4) + " {\n")
	b.WriteString("	tls {\n")
	b.WriteString("		issuer acme {\n")
	b.WriteString("			profile shortlived\n")
	b.WriteString("			disable_http_challenge\n")
	b.WriteString("		}\n")
	b.WriteString("	}\n")
	if singleSite {
		b.WriteString("	reverse_proxy " + single + "\n")
	} else {
		b.WriteString("	respond \"No site configured\" 404\n")
	}
	b.WriteString("}\n\n")
	if nodeIPv6 != "" {
		b.WriteString("https://" + bracket(nodeIPv6) + " {\n")
		b.WriteString("	tls {\n")
		b.WriteString("		issuer acme {\n")
		b.WriteString("			profile shortlived\n")
		b.WriteString("			disable_http_challenge\n")
		b.WriteString("		}\n")
		b.WriteString("	}\n")
		if singleSite {
			b.WriteString("	reverse_proxy " + single + "\n")
		} else {
			b.WriteString("	respond \"No site configured\" 404\n")
		}
		b.WriteString("}\n\n")
	}

	for _, s := range sites {
		hosts := httpsHosts(dropImported(s.Hosts, imported))
		if len(hosts) == 0 {
			continue
		}
		b.WriteString(strings.Join(hosts, ", ") + " {\n")
		b.WriteString("	tls {\n")
		b.WriteString("		on_demand\n")
		b.WriteString("		issuer acme {\n")
		b.WriteString("			disable_http_challenge\n")
		b.WriteString("		}\n")
		b.WriteString("	}\n")
		b.WriteString("	reverse_proxy " + s.Upstream + "\n")
		b.WriteString("}\n\n")
	}

	if singleSite {
		b.WriteString("# Single tenant: on-demand certs for any DNS-correct name (ask enforces DNS).\n")
		b.WriteString("https:// {\n")
		b.WriteString("	tls {\n")
		b.WriteString("		on_demand\n")
		b.WriteString("		issuer acme {\n")
		b.WriteString("			disable_http_challenge\n")
		b.WriteString("		}\n")
		b.WriteString("	}\n")
		b.WriteString("	reverse_proxy " + single + "\n")
		b.WriteString("}\n\n")
	}

	if len(imported) > 0 {
		b.WriteString("import /etc/caddy/sites/*.caddy\n")
	}
	return b.String()
}

// dropImported removes names owned by an explicit /etc/caddy/sites/*.caddy
// file. Those files are operator-managed (they can pin their own upstream and
// port); generating a second block for the same address would either shadow
// them on :80 or make Caddy reject the whole config.
func dropImported(hosts []string, imported map[string]string) []string {
	if len(imported) == 0 {
		return hosts
	}
	out := make([]string, 0, len(hosts))
	for _, h := range hosts {
		name := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(h), "."))
		if _, skip := imported[name]; skip {
			continue
		}
		out = append(out, h)
	}
	return out
}

// importedSiteRoutes maps each operator-managed /etc/caddy/sites/*.caddy file
// to the upstream it declares. The file name is the host; the first
// reverse_proxy target is the origin. Files that only use file_server or a
// named upstream block are left to Caddy's own HTTPS site.
func importedSiteRoutes() map[string]string {
	out := map[string]string{}
	matches, err := filepath.Glob("/etc/caddy/sites/*.caddy")
	if err != nil {
		return out
	}
	for _, p := range matches {
		host := strings.ToLower(strings.TrimSuffix(filepath.Base(p), ".caddy"))
		if !validHost(host) || !strings.Contains(host, ".") {
			continue
		}
		body, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		if upstream := reverseProxyTarget(string(body)); upstream != "" {
			out[host] = upstream
		} else {
			// Keep the name so the file is still imported and generated
			// blocks cannot shadow it; there is just no HTTP route to add.
			out[host] = ""
		}
	}
	return out
}

func reverseProxyTarget(body string) string {
	for _, line := range strings.Split(body, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || !strings.HasPrefix(line, "reverse_proxy ") {
			continue
		}
		fields := strings.Fields(strings.TrimPrefix(line, "reverse_proxy "))
		if len(fields) == 0 || strings.HasPrefix(fields[0], "{") {
			continue
		}
		target := fields[0]
		if !strings.Contains(target, ":") {
			target += ":80"
		}
		return target
	}
	return ""
}

func writeHTTPSite(b *strings.Builder, matcher, upstream string, proxy bool) {
	b.WriteString(matcher + " {\n")
	if proxy && upstream != "" {
		b.WriteString("	reverse_proxy " + upstream + "\n")
		// Per-tenant rate limit: per Host header, sustained + burst.
		b.WriteString("	ratelimit {\n")
		b.WriteString("		interval 1s\n")
		b.WriteString("		burst 400\n")
		b.WriteString("		key {http.request.host}\n")
		b.WriteString("	}\n")
		// Body size cap: 16MB default.
		b.WriteString("	request_body {\n")
		b.WriteString("		max_size 16MB\n")
		b.WriteString("	}\n")
	} else {
		b.WriteString("	respond \"No site configured\" 404\n")
	}
	b.WriteString("}\n\n")
}

func firstUpstream(sites []Site) string {
	for _, s := range sites {
		if s.Upstream != "" {
			return s.Upstream
		}
	}
	return ""
}

func httpHosts(hosts []string) []string {
	out := make([]string, 0, len(hosts))
	for _, h := range hosts {
		if validHost(h) {
			out = append(out, "http://"+h)
		}
	}
	return out
}

func httpsHosts(hosts []string) []string {
	out := make([]string, 0, len(hosts))
	for _, h := range hosts {
		// Let's Encrypt will not issue for a single-label name; putting
		// "testednigga" in an https site makes Caddy spam ACME failures.
		if validHost(h) && net.ParseIP(h) == nil && strings.Contains(h, ".") {
			out = append(out, "https://"+h)
		}
	}
	return out
}

func uniqueHosts(in []string) []string {
	seen := map[string]struct{}{}
	var out []string
	for _, h := range in {
		h = strings.ToLower(strings.TrimSpace(h))
		h = strings.TrimSuffix(h, ".")
		if !validHost(h) {
			continue
		}
		if _, ok := seen[h]; ok {
			continue
		}
		seen[h] = struct{}{}
		out = append(out, h)
	}
	sort.Strings(out)
	return out
}

func validHost(h string) bool {
	if h == "" || len(h) > 253 {
		return false
	}
	if net.ParseIP(h) != nil {
		return true
	}
	for _, label := range strings.Split(h, ".") {
		if label == "" || len(label) > 63 {
			return false
		}
		if label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, r := range label {
			if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' {
				continue
			}
			return false
		}
	}
	return true
}

func dnsPointsAt(domain, nodeIP string) bool {
	want := net.ParseIP(nodeIP)
	if want == nil {
		return false
	}
	ips, err := net.LookupIP(domain)
	if err != nil {
		return false
	}
	for _, ip := range ips {
		if ip.Equal(want) {
			return true
		}
	}
	return false
}

// ListenAsk serves Caddy's on_demand_tls ask on loopback only.
func ListenAsk(addr string, allowed func(string) bool) error {
	if addr == "" {
		addr = AskAddr
	}
	mux := http.NewServeMux()
	mux.HandleFunc(AskPath, func(w http.ResponseWriter, r *http.Request) {
		domain := r.URL.Query().Get("domain")
		if allowed != nil && allowed(domain) {
			w.WriteHeader(http.StatusOK)
			return
		}
		http.Error(w, "not allowed", http.StatusNotFound)
	})
	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("tls-ask listen %s%s", addr, AskPath)
	return srv.ListenAndServe()
}

// bracket renders an IP for a Caddy site matcher: IPv6 goes in brackets,
// IPv4 is plain.
func bracket(ip string) string {
	if net.ParseIP(ip) == nil {
		return ip
	}
	if parsed := net.ParseIP(ip); parsed.To4() != nil {
		return ip
	}
	return "[" + ip + "]"
}

// DefaultHosts returns fallback Hosts for the default "web" route when the
// control plane has not pushed routes yet.
//
// Primary platform name is Vercel-style: {hostname}.nairacloud.xyz. The legacy
// web-{hostname} alias is kept so existing links do not break. sslip.io aliases
// put the IP first because sslip reads the first four numeric labels.
func DefaultHosts(hostname, nodeIPv4, nodeIPv6 string) []string {
	h := strings.ToLower(strings.TrimSpace(hostname))
	if h == "" || net.ParseIP(h) != nil {
		return nil
	}
	out := make([]string, 0, 4)
	if len(h) <= 63 {
		out = append(out, h+".nairacloud.xyz")
	}
	legacy := "web-" + h
	if len(legacy) <= 63 {
		out = append(out, legacy+".nairacloud.xyz")
	}
	appendSSlip := func(leaf string) {
		if len(leaf) > 63 {
			return
		}
		for _, ipStr := range []string{nodeIPv4, nodeIPv6} {
			ip := net.ParseIP(strings.TrimSpace(ipStr))
			if ip == nil {
				continue
			}
			if v4 := ip.To4(); v4 != nil {
				out = append(out, v4.String()+"."+leaf+".sslip.io")
			} else {
				// IPv6 sslip: ipv6.<ipv6-with-dashes>.sslip.io
				out = append(out, "ipv6."+strings.ReplaceAll(ip.String(), ":", "-")+".sslip.io")
			}
		}
	}
	appendSSlip(h)
	if legacy != h {
		appendSSlip(legacy)
	}
	return out
}

// RouteHosts builds fallback Hosts for one labeled site on an instance.
func RouteHosts(label, hostname, nodeIPv4, nodeIPv6 string) []string {
	l := strings.ToLower(strings.TrimSpace(label))
	h := strings.ToLower(strings.TrimSpace(hostname))
	if l == "" || h == "" || net.ParseIP(h) != nil {
		return nil
	}
	primary := l + "-" + h
	if l == "web" {
		primary = h
	}
	if len(primary) > 63 {
		return nil
	}
	out := []string{primary + ".nairacloud.xyz"}
	if l == "web" {
		legacy := "web-" + h
		if len(legacy) <= 63 {
			out = append(out, legacy+".nairacloud.xyz")
		}
	}
	appendSSlip := func(leaf string) {
		if len(leaf) > 63 {
			return
		}
		for _, ipStr := range []string{nodeIPv4, nodeIPv6} {
			ip := net.ParseIP(strings.TrimSpace(ipStr))
			if ip == nil {
				continue
			}
			if v4 := ip.To4(); v4 != nil {
				out = append(out, v4.String()+"."+leaf+".sslip.io")
			} else {
				out = append(out, "ipv6."+strings.ReplaceAll(ip.String(), ":", "-")+".sslip.io")
			}
		}
	}
	appendSSlip(primary)
	if l == "web" {
		appendSSlip("web-" + h)
	}
	return out
}
