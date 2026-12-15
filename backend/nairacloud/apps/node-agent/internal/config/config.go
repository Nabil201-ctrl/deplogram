package config

import (
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// defaultAgentVersion is the fallback when no env override or install stamp exists.
const defaultAgentVersion = "0.2.13"

type Config struct {
	ListenAddr        string
	ControlPlaneURL   string
	NodeName          string
	NodeID            string
	Provider          string
	Region            string
	HMACSecret        string
	HeartbeatEvery    time.Duration
	TotalCPU          float64
	TotalRAMMb        int
	TotalStorageGb    int
	ReservedCPU       float64
	ReservedRAMMb     int
	ReservedStorageGb int
	ImageUbuntu2204   string
	ImageUbuntu2404   string
	// Dedicated operator-controlled Incus image references, distinct from Docker tags.
	IncusImageUbuntu2204 string
	IncusImageUbuntu2404 string
	ImageDebian12     string
	ImageAlma9        string
	SSHPortStart      int
	// AppPortStart is the first host port allocated for customer-published
	// service ports (HTTP apps etc.). Kept above the SSH range so the two
	// pools never collide. Customers never choose the host port.
	AppPortStart int
	// MaxPortsPerInstance caps SSH + published service ports on one guest.
	MaxPortsPerInstance int
	AgentVersion        string
	// InstanceCapSet controls how restrictive created instances are.
	//   "minimal"  = strict baseline caps only.
	//   "docker"   = baseline + Docker-in-Docker caps (DinD nodes only).
	//   "full"     = --privileged instances (unrestricted, like a normal VPS).
	InstanceCapSet string
	// Dedicated marks this node as single-tenant. Only dedicated nodes may
	// grant the "docker" (SYS_ADMIN/NET_ADMIN) or "full" (--privileged)
	// profiles; on a shared node those are clamped to "minimal" so a tenant is
	// never handed kernel-level capabilities alongside other tenants.
	Dedicated bool
	// AllowsContainerization marks a Docker/DinD pool node. When true (or when
	// Dedicated is true), docker/full profiles are not clamped to minimal.
	AllowsContainerization bool
	// Runtime selects the compute backend: "docker" (default) or "incus"
	// (secure controlled system containers on Ubuntu LTS hosts).
	Runtime string
	// EgressDeny is a list of destination IPs/CIDRs that managed instances
	// must not reach (in addition to SMTP/25 and link-local metadata).
	// Populated from NAIRACLOUD_EGRESS_DENY and the CONTROL_PLANE_URL host.
	EgressDeny []string
	// AlertWebhookURL, when set, receives a signed breakout/egress attempt
	// notification so the control plane can page the on-call admin.
	AlertWebhookURL string
	// NodePublicIP is the address clients use (Caddy IP cert + Host routing).
	NodePublicIP string
}

func Load() Config {
	cpURL := env("CONTROL_PLANE_URL", "http://localhost:3000")
	nodeID := env("NODE_ID", "")
	cfg := Config{
		ListenAddr:          env("AGENT_LISTEN", ":8443"),
		ControlPlaneURL:     cpURL,
		NodeName:            env("NODE_NAME", "NODE-01"),
		NodeID:              nodeID,
		Provider:            env("NODE_PROVIDER", "interserver"),
		Region:              env("NODE_REGION", "us-east"),
		HMACSecret:          env("AGENT_HMAC_SECRET", "change-me-agent-hmac-secret-min-32"),
		HeartbeatEvery:      time.Duration(envInt("HEARTBEAT_SECONDS", 15)) * time.Second,
		TotalCPU:            envFloat("TOTAL_CPU", 8),
		TotalRAMMb:          envInt("TOTAL_RAM_MB", 32768),
		TotalStorageGb:      envInt("TOTAL_STORAGE_GB", 500),
		ReservedCPU:         envFloat("RESERVED_CPU", 1),
		ReservedRAMMb:       envInt("RESERVED_RAM_MB", 4096),
		ReservedStorageGb:   envInt("RESERVED_STORAGE_GB", 50),
		ImageUbuntu2204:     env("IMAGE_UBUNTU_2204", "nairacloud/bootstrap:ubuntu-22.04"),
		ImageUbuntu2404:     env("IMAGE_UBUNTU_2404", "nairacloud/bootstrap:ubuntu-24.04"),
		IncusImageUbuntu2204: env("INCUS_IMAGE_UBUNTU_2204", ""),
		IncusImageUbuntu2404: env("INCUS_IMAGE_UBUNTU_2404", ""),
		ImageDebian12:       env("IMAGE_DEBIAN_12", "nairacloud/bootstrap:debian-12"),
		ImageAlma9:          env("IMAGE_ALMALINUX_9", "nairacloud/bootstrap:almalinux-9"),
		SSHPortStart:        envInt("SSH_PORT_START", 22000),
		AppPortStart:        envInt("APP_PORT_START", 23000),
		MaxPortsPerInstance: envInt("NAIRACLOUD_MAX_PORTS_PER_INSTANCE", 10),
		AgentVersion:        agentVersion(),
		// Shared clusters default to minimal; DinD nodes set NAIRACLOUD_INSTANCE_CAP_SET=docker.
		InstanceCapSet: env("NAIRACLOUD_INSTANCE_CAP_SET", "minimal"),
		Dedicated:      envBool("NAIRACLOUD_DEDICATED", false),
		Runtime:        env("NAIRACLOUD_RUNTIME", "docker"),
		// The breakout webhook defaults to the control plane's own
		// HMAC-gated /internal endpoint, signed with the same secret the
		// control plane already trusts — no separate webhook infrastructure.
		AlertWebhookURL: env("NAIRACLOUD_ALERT_WEBHOOK_URL", cpURL+"/internal/nodes/"+nodeID+"/breakouts"),
		NodePublicIP:    env("NODE_PUBLIC_IP", ""),
	}
	cfg.AllowsContainerization = envBool("NAIRACLOUD_ALLOWS_CONTAINERIZATION", false) || cfg.Dedicated
	cfg.EgressDeny = egressDenyList(cfg.ControlPlaneURL)
	return cfg
}

// egressDenyList merges NAIRACLOUD_EGRESS_DENY with the control-plane host so a
// compromised instance cannot reach the API or other operator-listed targets.
func egressDenyList(controlPlaneURL string) []string {
	seen := map[string]struct{}{}
	var out []string
	add := func(s string) {
		s = strings.TrimSpace(s)
		if s == "" {
			return
		}
		if _, ok := seen[s]; ok {
			return
		}
		seen[s] = struct{}{}
		out = append(out, s)
	}
	for _, p := range strings.Split(os.Getenv("NAIRACLOUD_EGRESS_DENY"), ",") {
		add(p)
	}
	if controlPlaneURL != "" {
		if host, err := parseHost(controlPlaneURL); err == nil {
			add(host)
		}
	}
	return out
}

func parseHost(raw string) (string, error) {
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	if u.Hostname() == "" {
		return "", strconv.ErrSyntax
	}
	return u.Hostname(), nil
}

// agentVersion prefers the explicit AGENT_VERSION env, then the version stamp
// written by the self-updater when a release is installed, then the compiled
// default. This keeps the control plane's reported version equal to the release
// that is actually running after an in-place swap.
func agentVersion() string {
	if v := os.Getenv("AGENT_VERSION"); v != "" {
		return v
	}
	path := os.Getenv("AGENT_VERSION_FILE")
	if path == "" {
		path = "/opt/nairacloud/agent.version"
	}
	if b, err := os.ReadFile(path); err == nil {
		if v := strings.TrimSpace(string(b)); v != "" {
			return v
		}
	}
	return defaultAgentVersion
}

func env(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

func envInt(k string, d int) int {
	if v := os.Getenv(k); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return d
}

func envFloat(k string, d float64) float64 {
	if v := os.Getenv(k); v != "" {
		if n, err := strconv.ParseFloat(v, 64); err == nil {
			return n
		}
	}
	return d
}

func envBool(k string, d bool) bool {
	v := strings.TrimSpace(os.Getenv(k))
	if v == "" {
		return d
	}
	return v == "1" || strings.EqualFold(v, "true") || strings.EqualFold(v, "yes") || strings.EqualFold(v, "on")
}
