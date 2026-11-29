package runtime

import (
	"fmt"
	"log"
	"net"
	"os/exec"
	"strconv"
	"strings"
)

// deniedPublishContainerPorts are inbound container ports we refuse to publish
// to the public internet (abuse / noise surfaces). Customers can still bind
// them inside the guest; they just cannot map them through the node IP.
var deniedPublishContainerPorts = map[int]string{
	25:   "SMTP",
	137:  "NetBIOS",
	138:  "NetBIOS",
	139:  "NetBIOS",
	445:  "SMB",
	1900: "SSDP",
	5353: "mDNS",
}

// ValidatePublishContainerPort rejects ports outside 1–65535, SSH (always
// published by the platform), and the abuse deny list.
func ValidatePublishContainerPort(containerPort int) error {
	if containerPort < 1 || containerPort > 65535 {
		return fmt.Errorf("container port %d out of range", containerPort)
	}
	if containerPort == 22 {
		return fmt.Errorf("SSH is published by the platform; refuse remapping port 22")
	}
	if why, ok := deniedPublishContainerPorts[containerPort]; ok {
		return fmt.Errorf("publishing container port %d (%s) is not allowed", containerPort, why)
	}
	return nil
}

// dnatRuleArgs builds the iptables argument vectors for a published service
// port. OUTPUT is scoped to locally-destined traffic so we never hijack the
// node's own outbound connections to that port (control-plane TLS, etc.).
func dnatRuleArgs(containerIP string, hostPort, containerPort int) (prerouting, output []string) {
	to := fmt.Sprintf("%s:%d", containerIP, containerPort)
	prerouting = []string{
		"PREROUTING", "-p", "tcp", "--dport", strconv.Itoa(hostPort),
		"-j", "DNAT", "--to-destination", to,
	}
	output = []string{
		"OUTPUT", "-m", "addrtype", "--dst-type", "LOCAL",
		"-p", "tcp", "--dport", strconv.Itoa(hostPort),
		"-j", "DNAT", "--to-destination", to,
	}
	return prerouting, output
}

func ensureDnat(containerIP string, hostPort, containerPort int) error {
	if net.ParseIP(containerIP) == nil {
		return fmt.Errorf("invalid container IP %q", containerIP)
	}
	pre, out := dnatRuleArgs(containerIP, hostPort, containerPort)
	if err := ensureIptablesNat(pre...); err != nil {
		return err
	}
	if err := ensureIptablesNat(out...); err != nil {
		_ = deleteIptablesNat(pre...)
		return err
	}
	// docker-proxy / bridge forwarding usually accepts DNATed traffic; add an
	// explicit DOCKER-USER accept so a flushed filter table does not black-hole
	// published ports. Never touch INPUT on docker0 (cross-tenant isolation).
	_ = ensureDockerUserAccept(containerIP, containerPort)
	return nil
}

func deleteDnat(containerIP string, hostPort, containerPort int) {
	pre, out := dnatRuleArgs(containerIP, hostPort, containerPort)
	_ = deleteIptablesNat(pre...)
	_ = deleteIptablesNat(out...)
	_ = deleteDockerUserAccept(containerIP, containerPort)
}

func ensureIptablesNat(args ...string) error {
	check := append([]string{"-t", "nat", "-C"}, args...)
	if exec.Command("iptables", check...).Run() == nil {
		return nil
	}
	add := append([]string{"-t", "nat", "-A"}, args...)
	if out, err := exec.Command("iptables", add...).CombinedOutput(); err != nil {
		return fmt.Errorf("iptables nat add: %s: %w", strings.TrimSpace(string(out)), err)
	}
	return nil
}

func deleteIptablesNat(args ...string) error {
	del := append([]string{"-t", "nat", "-D"}, args...)
	// Loop: duplicate rules from repeated heals should all go.
	for i := 0; i < 8; i++ {
		if exec.Command("iptables", del...).Run() != nil {
			return nil
		}
	}
	return nil
}

func dockerUserAcceptArgs(containerIP string, containerPort int) []string {
	return []string{
		"DOCKER-USER", "-d", containerIP, "-p", "tcp",
		"--dport", strconv.Itoa(containerPort), "-j", "ACCEPT",
	}
}

func ensureDockerUserAccept(containerIP string, containerPort int) error {
	args := dockerUserAcceptArgs(containerIP, containerPort)
	check := append([]string{"-C"}, args...)
	if exec.Command("iptables", check...).Run() == nil {
		return nil
	}
	// Insert at head so it wins over a later DROP in DOCKER-USER.
	add := append([]string{"-I"}, args...)
	if out, err := exec.Command("iptables", add...).CombinedOutput(); err != nil {
		// Chain may not exist on non-Docker hosts; log and continue — FORWARD
		// policy on many nodes already accepts bridge traffic.
		log.Printf("publish-port: DOCKER-USER accept skipped: %s", strings.TrimSpace(string(out)))
		return nil
	}
	return nil
}

func deleteDockerUserAccept(containerIP string, containerPort int) error {
	args := dockerUserAcceptArgs(containerIP, containerPort)
	del := append([]string{"-D"}, args...)
	for i := 0; i < 8; i++ {
		if exec.Command("iptables", del...).Run() != nil {
			return nil
		}
	}
	return nil
}
