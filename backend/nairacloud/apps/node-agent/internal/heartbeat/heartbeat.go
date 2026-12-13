package heartbeat

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/nairacloud/node-agent/internal/auth"
	"github.com/nairacloud/node-agent/internal/config"
	"github.com/nairacloud/node-agent/internal/runtime"
	"github.com/nairacloud/node-agent/internal/updater"
)

func Loop(cfg config.Config, nodeID string, rt runtime.Runtime, breakoutStop chan struct{}) {
	client := newClient()
	for {
		if nodeID == "" {
			id, err := register(client, cfg, rt)
			if err != nil {
				log.Printf("register: %v", err)
				time.Sleep(cfg.HeartbeatEvery)
				continue
			}
			nodeID = id
			// Tell the breakout reporter where to POST alerts now that we
			// have a registered node id (it signs with the same HMAC secret
			// the control plane already trusts).
			if rt != nil {
				rt.SetNodeID(nodeID)
			}
			log.Printf("registered as %s", nodeID)
		}
		if err := beat(client, cfg, nodeID, rt); err != nil {
			log.Printf("heartbeat: %v", err)
		} else {
			updater.ConfirmReady()
		}
		reportInstanceMetrics(client, cfg, nodeID, rt)
		time.Sleep(cfg.HeartbeatEvery)
	}
}

// newClient keeps idle connections alive so the 15s heartbeat reuses the same
// TLS connection instead of paying a handshake every cycle.
func newClient() *http.Client {
	return &http.Client{
		Timeout: 10 * time.Second,
		Transport: &http.Transport{
			DialContext: (&net.Dialer{
				Timeout:   5 * time.Second,
				KeepAlive: 30 * time.Second,
			}).DialContext,
			MaxIdleConns:          16,
			MaxIdleConnsPerHost:   8,
			IdleConnTimeout:       90 * time.Second,
			TLSHandshakeTimeout:   5 * time.Second,
			ExpectContinueTimeout: time.Second,
		},
	}
}

// reportInstanceMetrics pushes a usage sample per running managed container.
// The control plane stores these as UsageMetric rows, which feed the hourly
// rollup and the automated sustained-high-CPU abuse scan.
func reportInstanceMetrics(client *http.Client, cfg config.Config, nodeID string, rt runtime.Runtime) {
	if rt == nil {
		return
	}
	ids := rt.InstanceIDs()
	for _, instanceID := range ids {
		m, err := rt.Metrics(instanceID)
		if err != nil {
			log.Printf("metrics %s: %v", instanceID, err)
			continue
		}
		sample := map[string]any{
			"instanceId":   instanceID,
			"cpuPct":       m.CPUPct,
			"ramMb":        m.RAMMb,
			"diskGb":       m.DiskGb,
			"networkMb":    m.NetworkMb,
			"networkInMb":  m.NetworkInMb,
			"networkOutMb": m.NetworkOutMb,
			"diskIoMb":     m.DiskIoMb,
			"pids":         m.PIDs,
		}
		if m.NetworkOutBytes != nil {
			sample["networkOutBytes"] = *m.NetworkOutBytes
			sample["networkCounterId"] = nodeID + ":" + m.NetworkCounterID
		}
		body, _ := json.Marshal(sample)
		resp, err := signedWithRetry(client, cfg, http.MethodPost, "/internal/nodes/"+nodeID+"/metrics", body, 3)
		if err != nil {
			log.Printf("metrics push %s: %v", instanceID, err)
			continue
		}
		if resp.StatusCode >= 300 {
			log.Printf("metrics push %s: status %s", instanceID, resp.Status)
		}
		resp.Body.Close()
	}
}

func register(client *http.Client, cfg config.Config, rt runtime.Runtime) (string, error) {
	// Report observed usage at registration time so the control plane's
	// sellable pool reflects what is actually running on a newly-added server
	// (including pre-existing containers), instead of assuming zero.
	var usedCpu float64
	usedRamMb, usedStorageGb := 0, 0
	if rt != nil {
		uc, ur, us := rt.Used()
		usedCpu, usedRamMb, usedStorageGb = uc, ur, us
	}
	body, _ := json.Marshal(map[string]any{
		"name": cfg.NodeName, "provider": cfg.Provider, "region": cfg.Region,
		"hostname": cfg.NodeName, "agentVersion": cfg.AgentVersion,
		"totalCpu": cfg.TotalCPU, "totalRamMb": cfg.TotalRAMMb, "totalStorageGb": cfg.TotalStorageGb,
		"reservedCpu": cfg.ReservedCPU, "reservedRamMb": cfg.ReservedRAMMb, "reservedStorageGb": cfg.ReservedStorageGb,
		"usedCpu": usedCpu, "usedRamMb": usedRamMb, "usedStorageGb": usedStorageGb,
	})
	resp, err := signedWithRetry(client, cfg, http.MethodPost, "/internal/nodes/register", body, 4)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return "", fmt.Errorf("register status %s", resp.Status)
	}
	var out struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
		ID string `json:"id"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return "", err
	}
	if out.Data.ID != "" {
		return out.Data.ID, nil
	}
	if out.ID != "" {
		return out.ID, nil
	}
	return "", fmt.Errorf("register response missing id")
}

func beat(client *http.Client, cfg config.Config, id string, rt runtime.Runtime) error {
	// Report real, observed usage so the control plane reconciles its
	// sellable pool against what is actually running on the host (including
	// pre-existing containers). Falls back to zeros if Docker isn't reachable.
	var usedCpu float64
	usedRamMb, usedStorageGb, instanceCount := 0, 0, 0
	if rt != nil {
		cs, err := rt.List()
		if err == nil {
			for _, c := range cs {
				usedCpu += c.CPULimit
				usedRamMb += c.RAMMb
				usedStorageGb += c.StorageGb
			}
			instanceCount = len(cs)
		}
	}
	var snaps []runtime.InstanceSnapshot
	if rt != nil {
		for _, id := range rt.InstanceIDs() {
			snaps = append(snaps, rt.Snapshot(id))
		}
	}
	body, _ := json.Marshal(map[string]any{
		"cpuPct":        0,
		"ramUsedMb":     usedRamMb,
		"diskUsedGb":    usedStorageGb,
		"instanceCount": instanceCount,
		"usedCpu":       usedCpu,
		"usedRamMb":     usedRamMb,
		"usedStorageGb": usedStorageGb,
		"agentVersion":  cfg.AgentVersion,
		"instances":     snaps,
	})
	resp, err := signedWithRetry(client, cfg, http.MethodPost, "/internal/nodes/"+id+"/heartbeat", body, 4)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("status %s", resp.Status)
	}
	return nil
}

func signed(client *http.Client, cfg config.Config, method, path string, body []byte) (*http.Response, error) {
	req, err := http.NewRequest(method, cfg.ControlPlaneURL+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Timestamp", ts)
	req.Header.Set("X-Signature", auth.Sign(cfg.HMACSecret, ts, method, path, string(body)))
	return client.Do(req)
}

// signedWithRetry retries transient failures (connection reset/refused, 5xx)
// with exponential backoff. A single dropped heartbeat is enough for the
// control plane to age the node out as OFFLINE, so it is worth retrying inside
// the same loop iteration. 4xx responses are returned as-is: they are answers,
// not outages. The signature is recomputed per attempt because it covers the
// timestamp and the body.
func signedWithRetry(client *http.Client, cfg config.Config, method, path string, body []byte, attempts int) (*http.Response, error) {
	var lastErr error
	backoff := 500 * time.Millisecond
	for i := 0; i < attempts; i++ {
		if i > 0 {
			time.Sleep(backoff)
			backoff *= 2
			if backoff > 4*time.Second {
				backoff = 4 * time.Second
			}
		}
		resp, err := signed(client, cfg, method, path, body)
		if err != nil {
			lastErr = err
			continue
		}
		if resp.StatusCode >= 500 {
			resp.Body.Close()
			lastErr = fmt.Errorf("%s %s: status %s", method, path, resp.Status)
			continue
		}
		return resp, nil
	}
	return nil, fmt.Errorf("%s %s: giving up after %d attempts: %w", method, path, attempts, lastErr)
}
