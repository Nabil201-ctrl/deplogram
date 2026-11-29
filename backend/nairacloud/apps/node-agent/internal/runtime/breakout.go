package runtime

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/nairacloud/node-agent/internal/config"
)

// BreakoutAttempt records one observed egress attempt from a managed instance
// to a destination the platform forbids. The agent logs it and forwards it to
// the control plane so the on-call admin is paged instead of discovering it
// later from a customer ticket.
type BreakoutAttempt struct {
	NodeID       string `json:"nodeId"`
	InstanceID   string `json:"instanceId"`
	ContainerIP  string `json:"containerIp"`
	DstIP        string `json:"dstIp"`
	DstPort      int    `json:"dstPort"`
	Proto        string `json:"proto"`
	DenyReason   string `json:"denyReason"`
	Timestamp    int64  `json:"timestamp"`
}

type breakoutReporter struct {
	cfg     config.Config
	client  *http.Client
	mu      sync.Mutex
	last    map[string]int64 // dedup key -> first seen unix seconds
	nodeID  *string          // registered node id, set by the heartbeat loop
}

func newBreakoutReporter(cfg config.Config, nodeID *string) *breakoutReporter {
	return &breakoutReporter{
		cfg:    cfg,
		client: newHTTPClient(),
		nodeID: nodeID,
		last:   map[string]int64{},
	}
}

// dedupKey collapses repeated attempts from the same instance+dest into one
// alert per 60s so a single misbehaving service does not page the on-call team
// 200 times a minute.
func (b *breakoutReporter) dedupKey(a BreakoutAttempt) string {
	return fmt.Sprintf("%s|%s|%d|%s", a.InstanceID, a.DstIP, a.DstPort, a.Proto)
}

// report logs the attempt and, if a webhook is configured, POSTs a signed
// notification. Failures are non-fatal: the iptables DROP still holds, and the
// next heartbeat cycle re-pushes the alert through the normal metrics path.
func (b *breakoutReporter) report(a BreakoutAttempt) {
	log.Printf("egress breakout: instance=%s %s->%s:%d %s (%s)",
		a.InstanceID, a.ContainerIP, a.DstIP, a.DstPort, a.Proto, a.DenyReason)

	// Use the registered node id when available so the webhook URL points at
	// the right /internal/nodes/:id/breakouts endpoint. Before registration
	// the node has no id yet, so fall back to the configured webhook (if any).
	url := b.cfg.AlertWebhookURL
	if b.nodeID != nil && *b.nodeID != "" {
		url = b.cfg.ControlPlaneURL + "/internal/nodes/" + *b.nodeID + "/breakouts"
	}
	if url == "" {
		return
	}
	now := time.Now().Unix()
	key := b.dedupKey(a)
	b.mu.Lock()
	if ts, ok := b.last[key]; ok && now-ts < 60 {
		b.mu.Unlock()
		return
	}
	b.last[key] = now
	b.mu.Unlock()

	body, err := json.Marshal(a)
	if err != nil {
		return
	}
	// The webhook is the control plane's HMAC-gated /internal endpoint, so it
	// signs with the same HMAC secret the control plane already trusts.
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return
	}
	ts := strconv.FormatInt(now, 10)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Timestamp", ts)
	// Sign the same way the control plane's AgentHmacGuard expects:
	// HMAC-SHA256(secret, timestamp + method + path + body), hex-encoded.
	req.Header.Set("X-Signature", signHMAC(b.cfg.HMACSecret, ts, req.Method, req.URL.Path, string(body)))
	resp, err := b.client.Do(req)
	if err != nil {
		log.Printf("egress breakout alert: %v", err)
		return
	}
	resp.Body.Close()
}

func signHMAC(secret, ts, method, path, payload string) string {
	if secret == "" {
		return ""
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(ts + method + path + payload))
	return hex.EncodeToString(mac.Sum(nil))
}

// newHTTPClient is the same dialer/tuning as the agent's control-plane client
// so alerts survive a cold path (no stale idle conns).
func newHTTPClient() *http.Client {
	return &http.Client{
		Timeout: 8 * time.Second,
		Transport: &http.Transport{
			DialContext: (&net.Dialer{Timeout: 3 * time.Second, KeepAlive: 20 * time.Second}).DialContext,
			MaxIdleConnsPerHost: 2,
			IdleConnTimeout: 60 * time.Second,
		},
	}
}