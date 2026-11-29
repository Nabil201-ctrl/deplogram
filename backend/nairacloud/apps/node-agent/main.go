package main

import (
	"crypto/tls"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/getsentry/sentry-go"
	"github.com/nairacloud/node-agent/internal/config"
	"github.com/nairacloud/node-agent/internal/edge"
	"github.com/nairacloud/node-agent/internal/heartbeat"
	"github.com/nairacloud/node-agent/internal/runtime"
	"github.com/nairacloud/node-agent/internal/server"
	"github.com/nairacloud/node-agent/internal/updater"
)

func main() {
	checkMode := flag.Bool("check", false, "self-check mode: verify the agent can reach the docker daemon, then exit")
	flag.Parse()

	if sentryDsn := os.Getenv("SENTRY_DSN"); sentryDsn != "" {
		err := sentry.Init(sentry.ClientOptions{
			Dsn:         sentryDsn,
			Environment: os.Getenv("NODE_ENV"),
			Release:     os.Getenv("SENTRY_RELEASE"),
		})
		if err != nil {
			log.Printf("sentry: init failed: %v", err)
		}
		defer sentry.Flush(2 * time.Second)
	}

	cfg := config.Load()

	if *checkMode {
		fmt.Println("runtime-check")
		rt := runtime.NewFromConfig(cfg)
		if err := rt.ValidateCapabilities(); err != nil {
			fmt.Printf("capabilities-check-failed: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("capabilities-ok")
		return
	}

	// If a previous agent swap never confirmed readiness and we are not the
	// process that performed it, restore the last-known-good binary and
	// re-exec it in place before starting anything else.
	rolledBack, err := updater.MaybeRollback(cfg)
	if err != nil {
		log.Printf("updater: rollback check failed (continuing with current binary): %v", err)
	}
	if rolledBack {
		log.Printf("updater: re-executing previous agent binary")
		updater.Exec()
		return
	}

	rt := runtime.NewFromConfig(cfg)
	if err := rt.ValidateCapabilities(); err != nil {
		log.Fatalf(
			"node cannot provision instances with NAIRACLOUD_RUNTIME=%s NAIRACLOUD_INSTANCE_CAP_SET=%s: %v",
			cfg.Runtime, cfg.InstanceCapSet, err,
		)
	}
	// Container network isolation depends on bridged frames reaching iptables;
	// load/persist br_netfilter before any instance can be created.
	runtime.EnsureBridgeNetfilter()
	rt.EnforceSmtpPolicy()

	// Docker restarts managed instances the moment it starts, which is before
	// this agent loads the instance confinement profile. Anything the engine
	// abandoned during that window is started again now that the profile (and
	// with it the caps) is in place.
	rt.RecoverStrandedInstances()

	// Re-tag overlay upperdir+workdir with the same XFS project on every
	// running guest. Guests that only got an upperdir tag (Docker size=, or a
	// prior agent that missed workdir in mountinfo) cannot run apt until both
	// directories share a project — this is the day-one "Invalid cross-device
	// link" failure customers hit on apt install.
	rt.HealDiskQuotas()
	rt.HealDpkgOverlay()
	rt.HealPublishedPorts()
	rt.HealSwap()
	rt.HealCredentials()
	rt.HealEdge()
	rt.ReplaySiblings()
	// Docker's restart policy may not have started the guests yet at boot;
	// replay once more after they settle.
	go func() {
		time.Sleep(20 * time.Second)
		rt.ReplaySiblings()
	}()

	// The cross-tenant/host isolation rules live in the kernel's filter table,
	// which a daemon restart or firewall reload can flush without restarting
	// this agent. Re-apply them on a timer so a flushed rule set heals itself
	// instead of leaving tenants able to reach each other until we next start.
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for range ticker.C {
			rt.EnforceNetworkIsolation()
			// Same for published service ports: iptables nat flushes remove
			// the DNAT rules that map host:port → container:port. Re-applying
			// them on the same timer keeps services reachable without an agent
			// restart (Docker -p SSH mappings survive nat flushes; DNAT rules
			// do not).
			rt.HealPublishedPorts()
			rt.HealEdge()
		}
	}()

	go func() {
		if err := edge.ListenAsk(edge.AskAddr, rt.TLSAskAllowed); err != nil {
			log.Printf("tls-ask: %v", err)
		}
	}()

	// Live breakout detection: watch FORWARD DROP-rule counters for
	// managed-instance egress to denied destinations and page the on-call
	// admin via the control plane's HMAC-gated /internal endpoint.
	breakoutStop := make(chan struct{})
	go rt.ScanBreakouts(breakoutStop)

	srv := server.New(cfg, rt)

	go heartbeat.Loop(cfg, cfg.NodeID, rt, breakoutStop)

	// A freshly-swapped agent that never confirms readiness (crashed, wedged,
	// or unreachable) is rolled back to the previous binary automatically.
	go updater.Watchdog(cfg)

	httpServer := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	cert := os.Getenv("AGENT_TLS_CERT")
	key := os.Getenv("AGENT_TLS_KEY")
	if cert != "" && key != "" {
		httpServer.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12}
		log.Printf("node-agent mTLS listen %s name=%s", cfg.ListenAddr, cfg.NodeName)
		log.Fatal(httpServer.ListenAndServeTLS(cert, key))
	}
	log.Printf("node-agent listen %s name=%s (HMAC, set AGENT_TLS_* for mTLS)", cfg.ListenAddr, cfg.NodeName)
	log.Fatal(httpServer.ListenAndServe())
}
