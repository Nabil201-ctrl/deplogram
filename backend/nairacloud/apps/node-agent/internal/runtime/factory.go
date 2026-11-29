package runtime

import (
	"log"
	"os"
	"strings"

	"github.com/nairacloud/node-agent/internal/config"
)

// NewFromConfig selects Docker or Incus from NAIRACLOUD_RUNTIME (default docker).
// Also accepts /var/lib/nairacloud/runtime written by onboarding.
func NewFromConfig(cfg config.Config) Runtime {
	kind := strings.ToLower(strings.TrimSpace(cfg.Runtime))
	if kind == "" {
		kind = readRuntimeStamp()
	}
	switch kind {
	case "incus":
		log.Printf("runtime: using Incus (secure controlled)")
		return NewIncus(cfg)
	default:
		log.Printf("runtime: using Docker")
		return New(cfg)
	}
}

func readRuntimeStamp() string {
	b, err := os.ReadFile("/var/lib/nairacloud/runtime")
	if err != nil {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(string(b)))
}
