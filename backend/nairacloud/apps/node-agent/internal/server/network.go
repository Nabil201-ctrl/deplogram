package server

import (
	"encoding/json"
	"net"
	"net/http"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
)

type networkRouteBody struct {
	InstanceID string `json:"instanceId"`
	PublicIP   string `json:"publicIp"`
	PrivateIP  string `json:"privateIp"`
}

type networkUnrouteBody struct {
	InstanceID string `json:"instanceId"`
	PublicIP   string `json:"publicIp"`
}

type networkFirewallBody struct {
	InstanceID string         `json:"instanceId"`
	PublicIP   string         `json:"publicIp"`
	Rules      []firewallRule `json:"rules"`
}

type firewallRule struct {
	Action    string `json:"action"`
	Direction string `json:"direction"`
	Proto     string `json:"proto"`
	Port      int    `json:"port"`
	CIDR      string `json:"cidr"`
}

type routeError struct{ msg string }

func (e routeError) Error() string { return e.msg }

// instChain derives a stable, safe iptables chain name for an instance.
// iptables limits chain names; instance IDs are cuids, so we sanitize +
// truncate to keep names unique without shell interpolation.
func instChain(instanceID string) string {
	safe := regexp.MustCompile(`[^a-zA-Z0-9]`).ReplaceAllString(instanceID, "")
	if len(safe) > 20 {
		safe = safe[:20]
	}
	return "NAIRACLOUD-" + safe
}

// addRoute programs a /32 route so the host forwards publicIp to the
// instance's private IP (reachable on the docker bridge). Idempotent.
func (s *Server) addRoute(publicIP, privateIP string) error {
	if net.ParseIP(publicIP) == nil || net.ParseIP(privateIP) == nil {
		return routeError{msg: "invalid ip"}
	}
	if out, e := exec.Command("ip", "route", "show", publicIP+"/32").CombinedOutput(); e == nil && strings.TrimSpace(string(out)) != "" {
		return nil
	}
	out, err := exec.Command("ip", "route", "add", publicIP+"/32", "via", privateIP).CombinedOutput()
	if err != nil && !strings.Contains(string(out), "File exists") {
		return routeError{msg: "ip route " + publicIP + ": " + strings.TrimSpace(string(out))}
	}
	return nil
}

// delRoute removes a /32 route if present. Not-an-error if absent.
func (s *Server) delRoute(publicIP string) {
	if net.ParseIP(publicIP) == nil {
		return
	}
	_ = exec.Command("ip", "route", "del", publicIP+"/32").Run()
}

// applyFirewall (re)builds the per-instance FORWARD chain. Idempotent: it
// flushes then replays every rule, and ensures exactly one jump from FORWARD.
// Scoped to the instance's public IP, so other tenants are untouched.
func (s *Server) applyFirewall(instanceID, publicIP string, rules []firewallRule) error {
	if net.ParseIP(publicIP) == nil {
		return routeError{msg: "invalid publicIp"}
	}
	if len(rules) == 0 {
		rules = []firewallRule{{Action: "accept", Direction: "inbound", Proto: "tcp", Port: 22}}
	}
	chain := instChain(instanceID)

	if out, err := iptables([]string{"-N", chain}); err != nil && !strings.Contains(string(out), "already exists") {
		return routeError{msg: "iptables -N " + chain + ": " + strings.TrimSpace(string(out))}
	}
	if out, err := iptables([]string{"-F", chain}); err != nil {
		return routeError{msg: "iptables -F " + chain + ": " + strings.TrimSpace(string(out))}
	}

	for _, r := range rules {
		if out, err := iptables(append([]string{"-A", chain}, ruleArgs(publicIP, r)...)); err != nil {
			return routeError{msg: "iptables -A " + chain + ": " + strings.TrimSpace(string(out))}
		}
	}

	// Ensure a single FORWARD -> chain jump, scoped to the public IP.
	jump := []string{"FORWARD", "-d", publicIP, "-j", chain}
	if _, err := iptables(append([]string{"-C"}, jump...)); err != nil {
		if out, err := iptables(append([]string{"-I"}, jump...)); err != nil {
			return routeError{msg: "iptables jump " + chain + ": " + strings.TrimSpace(string(out))}
		}
	}
	return nil
}

// iptables wraps "iptables <args...>" for readability and consistent logging.
func iptables(args []string) ([]byte, error) {
	return exec.Command("iptables", args...).CombinedOutput()
}

func ruleArgs(publicIP string, r firewallRule) []string {
	proto := r.Proto
	if proto == "" {
		proto = "all"
	}
	args := []string{"-d", publicIP, "-p", proto}
	if r.CIDR != "" {
		args = append(args, "-s", r.CIDR)
	}
	if r.Port != 0 && (proto == "tcp" || proto == "udp") {
		args = append(args, "--dport", strconv.Itoa(r.Port))
	}
	action := "ACCEPT"
	if r.Action == "drop" {
		action = "DROP"
	}
	return append(args, "-j", action)
}

// dropFirewall removes the per-instance chain and its FORWARD jump.
func (s *Server) dropFirewall(instanceID, publicIP string) {
	if publicIP == "" {
		return
	}
	chain := instChain(instanceID)
	_ = exec.Command("iptables", "-D", "FORWARD", "-d", publicIP, "-j", chain).Run()
	_ = exec.Command("iptables", "-F", chain).Run()
	_ = exec.Command("iptables", "-X", chain).Run()
}

func (s *Server) networkRoute(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	var body networkRouteBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if body.InstanceID == "" || body.PublicIP == "" || body.PrivateIP == "" {
		http.Error(w, "instanceId, publicIp and privateIp are required", http.StatusBadRequest)
		return
	}
	if err := s.addRoute(body.PublicIP, body.PrivateIP); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"publicIp":  body.PublicIP,
		"privateIp": body.PrivateIP,
	})
}

func (s *Server) networkUnroute(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	var body networkUnrouteBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if body.InstanceID == "" || body.PublicIP == "" {
		http.Error(w, "instanceId and publicIp are required", http.StatusBadRequest)
		return
	}
	s.delRoute(body.PublicIP)
	s.dropFirewall(body.InstanceID, body.PublicIP)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "publicIp": body.PublicIP})
}

func (s *Server) networkFirewall(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	var body networkFirewallBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if body.InstanceID == "" || body.PublicIP == "" {
		http.Error(w, "instanceId and publicIp are required", http.StatusBadRequest)
		return
	}
	if err := s.applyFirewall(body.InstanceID, body.PublicIP, body.Rules); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"publicIp": body.PublicIP,
		"rules":    len(body.Rules),
	})
}
