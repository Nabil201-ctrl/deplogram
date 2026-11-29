package runtime

import (
	"log"
	"os"
	"os/exec"
	"strings"
)

// brNetfilterModulesFile / brNetfilterSysctlsFile persist the container
// isolation prerequisites across reboots (written by the agent, read by
// systemd-modules-load and systemd-sysctl before docker starts).
const (
	brNetfilterModulesFile = "/etc/modules-load.d/nairacloud-bridge-nf.conf"
	brNetfilterSysctlsFile = "/etc/sysctl.d/99-nairacloud-bridge-nf.conf"
	brNetfilterSysctl4     = "net.bridge.bridge-nf-call-iptables"
	brNetfilterSysctl6     = "net.bridge.bridge-nf-call-ip6tables"
)

// EnsureBridgeNetfilter makes bridged container traffic traverse iptables.
//
// Every managed instance shares the docker0 bridge, so cross-tenant isolation
// is a netfilter FORWARD rule (see ensureNetworkIsolation). Same-subnet frames
// are switched at L2, though, and only reach FORWARD when the br_netfilter
// module is loaded AND net.bridge.bridge-nf-call-iptables is 1.
//
// Without it the FORWARD `docker0 -> docker0 DROP` is silently inert — no
// error, no counter — and a userland TCP connection between two instances on
// the same node completes, i.e. one customer can reach another customer's
// instance. A node that never loads the module therefore loses container
// isolation entirely, so the agent:
//
//   - loads the module,
//   - persists it (modules-load.d + sysctl.d) so it is active before Docker
//     starts on the next boot,
//   - sets the live sysctls, and
//   - warns loudly in the journal if the effective value is not 1.
//
// Runs on every agent start; idempotent.
func EnsureBridgeNetfilter() {
	if err := os.WriteFile(brNetfilterModulesFile,
		[]byte("br_netfilter\n"), 0o644); err != nil {
		log.Printf("bridge-nf: persist %s: %v", brNetfilterModulesFile, err)
	}
	body := "# NairaCloud: bridged container traffic (docker0 -> docker0) must\n" +
		"# traverse iptables. Without br_netfilter the cross-tenant FORWARD DROP\n" +
		"# never fires and instances on the same bridge can reach each other.\n" +
		"# Managed by the node agent; do not remove.\n" +
		brNetfilterSysctl4 + " = 1\n" + brNetfilterSysctl6 + " = 1\n"
	if err := os.WriteFile(brNetfilterSysctlsFile, []byte(body), 0o644); err != nil {
		log.Printf("bridge-nf: persist %s: %v", brNetfilterSysctlsFile, err)
	}

	if out, err := exec.Command("modprobe", "br_netfilter").CombinedOutput(); err != nil {
		log.Printf("bridge-nf: modprobe br_netfilter: %s (%v)", strings.TrimSpace(string(out)), err)
	}
	for _, k := range []string{brNetfilterSysctl4, brNetfilterSysctl6} {
		// -q: the key does not exist on kernels built without the module.
		if out, err := exec.Command("sysctl", "-q", "-w", k+"=1").CombinedOutput(); err != nil {
			log.Printf("bridge-nf: sysctl %s: %s (%v)", k, strings.TrimSpace(string(out)), err)
			continue
		}
		if out, err := exec.Command("sysctl", "-n", k).Output(); err == nil {
			if v := strings.TrimSpace(string(out)); v != "1" {
				log.Printf("bridge-nf: WARNING %s=%s — cross-tenant isolation is INERT", k, v)
			}
		}
	}
}
