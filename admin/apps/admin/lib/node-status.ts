import type { Tone } from "@/components/ui";

/** Fields needed to explain node status on cards and detail. */
export type NodeStatusInput = {
  status: string;
  onboardError?: string | null;
  lastHeartbeatAt?: string | null;
  agentVersion?: string | null;
  updatedAt?: string | null;
  createdAt?: string | null;
};

const STALL_MS = 5 * 60_000;

function statusUpper(status: string): string {
  return (status || "").toUpperCase();
}

function ageMs(node: NodeStatusInput): number {
  const raw = node.updatedAt || node.createdAt;
  if (!raw) return Number.POSITIVE_INFINITY;
  const t = new Date(raw).getTime();
  if (Number.isNaN(t)) return Number.POSITIVE_INFINITY;
  return Math.max(0, Date.now() - t);
}

/** True when PROVISIONING has had no DB progress for 5+ minutes. */
export function isOnboardStalled(node: NodeStatusInput, liveWorking = false): boolean {
  if (statusUpper(node.status) !== "PROVISIONING") return false;
  if (liveWorking) return false;
  return ageMs(node) >= STALL_MS;
}

export function canRetryOnboard(node: NodeStatusInput, liveWorking = false): boolean {
  const s = statusUpper(node.status);
  if (liveWorking) return false;
  // Online + heartbeating: a stale onboardError from an earlier attempt is not
  // actionable — hide Retry highlight and do not treat as failed.
  if (s === "ONLINE") return false;
  if (node.onboardError) return true;
  if (s === "FAILED") return true;
  if (isOnboardStalled(node, liveWorking)) return true;
  // Fresh PROVISIONING: allow retry after the stall window only (handled above).
  return false;
}

export function statusTone(status: string, stalled = false): Tone {
  if (stalled) return "warn";
  switch (statusUpper(status)) {
    case "ONLINE":
      return "accent";
    case "PROVISIONING":
      return "info";
    case "DEGRADED":
    case "DRAINING":
    case "MAINTENANCE":
      return "warn";
    case "FAILED":
    case "OFFLINE":
      return "danger";
    default:
      return "muted";
  }
}

export function statusLabel(status: string, stalled = false): string {
  if (stalled) return "Onboard stalled";
  switch (statusUpper(status)) {
    case "ONLINE":
      return "Online";
    case "PROVISIONING":
      return "Installing agent";
    case "DEGRADED":
      return "Degraded";
    case "DRAINING":
      return "Draining";
    case "MAINTENANCE":
      return "Maintenance";
    case "FAILED":
      return "Onboard failed";
    case "OFFLINE":
      return "Offline";
    default:
      return status || "Unknown";
  }
}

export function statusHint(node: NodeStatusInput, stalled = false): string {
  const s = statusUpper(node.status);
  if (node.onboardError && s !== "ONLINE") {
    return "Last onboard attempt failed. Retry onboard or check the setup transcript.";
  }
  if (stalled) {
    return "No worker progress for 5+ minutes. The install job may have been lost — retry onboard.";
  }
  switch (s) {
    case "PROVISIONING":
      return "Control plane is installing Docker and the node agent over SSH. Live feed updates while it runs.";
    case "ONLINE":
      return node.lastHeartbeatAt
        ? "Agent connected and heartbeating."
        : "Marked online; waiting for the next heartbeat.";
    case "DEGRADED":
      return "Heartbeats are late. Check the host and agent.";
    case "DRAINING":
      return "No new VMs will be scheduled on this host.";
    case "MAINTENANCE":
      return "Host is in maintenance; scheduling is paused.";
    case "FAILED":
      return "Onboard failed. Retry after fixing the host, or read the error below.";
    case "OFFLINE":
      return "No recent heartbeat from the agent.";
    default:
      return "";
  }
}

export function regionLabel(region?: string | null): string | null {
  if (!region) return null;
  if (region.toLowerCase() === "probed") return "Probed host";
  return region;
}
