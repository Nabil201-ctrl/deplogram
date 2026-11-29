package updater

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/nairacloud/node-agent/internal/auth"
	"github.com/nairacloud/node-agent/internal/config"
)

// Paths can be overridden per-host for testing. The running binary always
// lives at BinaryPath so systemd / the nohup start script keep working.
func envPath(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

var (
	BinaryPath  = envPath("AGENT_BIN", "/usr/local/bin/nairacloud-node-agent")
	PrevBinary  = envPath("AGENT_PREV_BIN", "/opt/nairacloud/agent.prev")
	SwapMarker  = envPath("AGENT_SWAP_MARKER", "/opt/nairacloud/agent.swap")
	ReadyFile   = envPath("AGENT_READY_FILE", "/opt/nairacloud/agent.ready")
	VersionFile = envPath("AGENT_VERSION_FILE", "/opt/nairacloud/agent.version")
	SwapTimeout = swapTimeout()
)

// writeVersion stamps the running release so the agent reports the version it
// actually installed instead of the version compiled into the binary.
func writeVersion(v string) error {
	if v == "" {
		return nil
	}
	return os.WriteFile(VersionFile, []byte(v+"\n"), 0o644)
}

func swapTimeout() time.Duration {
	raw := os.Getenv("AGENT_SWAP_TIMEOUT_SECONDS")
	if raw == "" {
		return 90 * time.Second
	}
	if n, err := strconv.Atoi(raw); err == nil && n > 0 {
		return time.Duration(n) * time.Second
	}
	return 90 * time.Second
}

type InstallRequest struct {
	Version   string `json:"version"`
	ReleaseID string `json:"releaseId"`
	URL       string `json:"url"`
	SHA256    string `json:"sha256"`
}

type swapState struct {
	PID         int    `json:"pid"`
	Version     string `json:"version"`
	InstalledAt string `json:"installedAt"`
}

func writeSwapState(v string) error {
	st, _ := json.Marshal(swapState{PID: os.Getpid(), Version: v, InstalledAt: time.Now().UTC().Format(time.RFC3339)})
	return os.WriteFile(SwapMarker, st, 0o600)
}

func readSwapState() (swapState, error) {
	b, err := os.ReadFile(SwapMarker)
	if err != nil {
		return swapState{}, err
	}
	var st swapState
	if err := json.Unmarshal(b, &st); err != nil {
		return swapState{}, err
	}
	return st, nil
}

// MaybeRollback reverts the binary if a previous swap never confirmed
// readiness AND the process now running is not the process that performed the
// swap (exec keeps the PID, so the fresh-swap process skips the rollback; a
// supervisord-restarted process gets a different PID and rolls back). A
// rollback re-executes the restored previous binary.
func MaybeRollback(cfg config.Config) (bool, error) {
	if _, err := os.Stat(SwapMarker); err != nil {
		return false, nil
	}
	// A previous swap confirmed readiness; just clean the markers.
	if _, err := os.Stat(ReadyFile); err == nil {
		_ = os.Remove(SwapMarker)
		_ = os.Remove(ReadyFile)
		return false, nil
	}
	st, err := readSwapState()
	if err != nil {
		_ = os.Remove(SwapMarker)
		return false, nil
	}
	if st.PID == os.Getpid() {
		// We ARE the freshly-swapped process. Let us try to start.
		return false, nil
	}
	if _, err := os.Stat(PrevBinary); err != nil {
		_ = os.Remove(SwapMarker)
		return false, nil
	}
	log.Printf("updater: agent swap (%s) never became ready; rolling back to previous binary", st.Version)
	if err := installFile(PrevBinary, BinaryPath); err != nil {
		return false, fmt.Errorf("rollback: %w", err)
	}
	// The previous binary reports its own compiled version once the stamp for
	// the failed release is gone.
	_ = os.Remove(VersionFile)
	_ = os.Remove(SwapMarker)
	_ = os.Remove(ReadyFile)
	return true, nil
}

// ConfirmReady marks the swapped agent as successfully running. The heartbeat
// loop calls it after its first successful beat.
func ConfirmReady() {
	if _, err := os.Stat(SwapMarker); err != nil {
		return
	}
	_ = os.WriteFile(ReadyFile, []byte(time.Now().UTC().Format(time.RFC3339)), 0o600)
	_ = os.Remove(SwapMarker)
	log.Printf("updater: agent swap confirmed (ready)")
}

// Watchdog self-heals a swap that starts but never confirms readiness (e.g.
// the process wedges alive instead of crashing). It re-execs the previous
// binary once the grace period has elapsed without a heartbeat-confirmed
// ready state.
func Watchdog(cfg config.Config) {
	time.Sleep(SwapTimeout)
	if _, err := os.Stat(SwapMarker); err != nil {
		return
	}
	if _, err := os.Stat(ReadyFile); err == nil {
		return
	}
	if _, err := os.Stat(PrevBinary); err != nil {
		return
	}
	log.Printf("updater: swap did not confirm within %s; restoring previous binary", SwapTimeout)
	if err := installFile(PrevBinary, BinaryPath); err != nil {
		log.Printf("updater: watchdog rollback failed: %v", err)
		return
	}
	_ = os.Remove(VersionFile)
	_ = os.Remove(SwapMarker)
	log.Printf("updater: re-executing previous binary")
	Exec()
}

// Install downloads a new agent binary, verifies its sha256, self-checks it,
// backs up the current binary, writes the new one and records a swap marker.
// The caller decides when to re-exec (after the HTTP response has flushed).
func Install(cfg config.Config, req InstallRequest) error {
	if req.SHA256 == "" {
		return fmt.Errorf("sha256 is required")
	}
	src := strings.TrimSpace(req.URL)
	var viaControlPlane bool
	if src == "" && req.ReleaseID != "" {
		src = strings.TrimRight(cfg.ControlPlaneURL, "/") + "/internal/agent-releases/" + req.ReleaseID + "/binary"
		viaControlPlane = true
	}
	if src == "" {
		return fmt.Errorf("either url or releaseId is required")
	}

	tmp := filepath.Join(filepath.Dir(BinaryPath), fmt.Sprintf("%s.new-%s", filepath.Base(BinaryPath), sanitize(req.Version)))
	if err := downloadAndVerify(src, tmp, req.SHA256, cfg, viaControlPlane); err != nil {
		return err
	}
	if err := selfCheck(tmp); err != nil {
		return fmt.Errorf("self-check failed: %w", err)
	}
	if err := os.Chmod(tmp, 0o755); err != nil {
		return err
	}
	if _, err := os.Stat(BinaryPath); err == nil {
		// Keep the current binary as last-known-good for automatic rollback.
		if err := installFile(BinaryPath, PrevBinary); err != nil {
			return fmt.Errorf("backup current binary: %w", err)
		}
	}
	if err := os.Rename(tmp, BinaryPath); err != nil {
		return err
	}
	_ = os.Remove(ReadyFile)
	if err := writeSwapState(req.Version); err != nil {
		return fmt.Errorf("write swap marker: %w", err)
	}
	if err := writeVersion(req.Version); err != nil {
		log.Printf("updater: could not write version stamp: %v", err)
	}
	log.Printf("updater: installed %s (%s) -> %s, awaiting re-exec", req.Version, short(req.SHA256), BinaryPath)
	return nil
}

// Exec re-executes the current binary in place (same PID), preserving the
// systemd / nohup supervisor handle and open file descriptors. Runs on the
// deploy path so the swap happens with no process-supervisor change.
func Exec() {
	args := os.Args
	if len(args) == 0 {
		args = []string{BinaryPath}
	}
	log.Printf("updater: exec %s (pid %d)", BinaryPath, os.Getpid())
	if err := syscall.Exec(BinaryPath, args, os.Environ()); err != nil {
		log.Printf("updater: exec failed: %v", err)
	}
}

func sanitize(v string) string {
	v = strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == '_' {
			return r
		}
		return '_'
	}, v)
	if v == "" || v == "." || v == ".." {
		return "0.0.0"
	}
	return v
}

func short(h string) string {
	if len(h) <= 12 {
		return h
	}
	return h[:12]
}

func downloadAndVerify(src, tmp, wantSha string, cfg config.Config, sign bool) error {
	client := &http.Client{Timeout: 120 * time.Second}
	backoff := time.Second
	var lastErr error
	for attempt := 1; attempt <= 3; attempt++ {
		if attempt > 1 {
			time.Sleep(backoff)
			backoff *= 2
		}
		err := downloadOnce(client, src, tmp, wantSha, cfg, sign)
		if err == nil {
			return nil
		}
		lastErr = err
		if !retryable(err) {
			return err
		}
		log.Printf("updater: download attempt %d failed: %v", attempt, err)
	}
	return fmt.Errorf("download %s: giving up after 3 attempts: %w", src, lastErr)
}

// retryable reports whether a failure is worth another attempt: a 5xx from the
// control plane or a reset connection. A sha256 mismatch is not retryable.
func retryable(err error) bool {
	msg := err.Error()
	return strings.Contains(msg, "status 5") ||
		strings.Contains(msg, "connection reset") ||
		strings.Contains(msg, "connection refused") ||
		strings.Contains(msg, "EOF") ||
		strings.Contains(msg, "timeout") ||
		strings.Contains(msg, "no such host")
}

func downloadOnce(client *http.Client, src, tmp, wantSha string, cfg config.Config, sign bool) error {
	req, err := http.NewRequest(http.MethodGet, src, nil)
	if err != nil {
		return err
	}
	if sign {
		ts := strconv.FormatInt(time.Now().Unix(), 10)
		req.Header.Set("X-Timestamp", ts)
		req.Header.Set("X-Signature", auth.Sign(cfg.HMACSecret, ts, http.MethodGet, req.URL.Path, ""))
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("download %s: %w", src, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download %s: unexpected status %s", src, resp.Status)
	}

	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	hasher := sha256.New()
	size, err := io.Copy(io.MultiWriter(out, hasher), resp.Body)
	cerr := out.Close()
	if err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("download: %w", err)
	}
	if cerr != nil {
		_ = os.Remove(tmp)
		return cerr
	}
	got := hex.EncodeToString(hasher.Sum(nil))
	if !strings.EqualFold(got, wantSha) {
		_ = os.Remove(tmp)
		return fmt.Errorf("sha256 mismatch: got %s want %s (%d bytes)", short(got), short(wantSha), size)
	}
	log.Printf("updater: verified %d bytes, sha256 %s", size, short(got))
	return nil
}

// selfCheck runs the new binary in -check mode to prove it can start and
// reach the docker daemon on this host before it is swapped in.
func selfCheck(path string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "-check")
	cmd.Env = os.Environ()
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("new binary did not pass self-check: %s: %s", err, strings.TrimSpace(string(out)))
	}
	log.Printf("updater: self-check ok: %s", strings.TrimSpace(string(out)))
	return nil
}

func installFile(from, to string) error {
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return err
	}
	tmp := to + ".tmp"
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Chmod(tmp, 0o755); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, to)
}
