import { NodeStatus } from './enums';

/**
 * Heartbeat thresholds shared by the watchdog, capacity checks and instance
 * status mapping. Keep these in one place so "is this node usable?" has a
 * single answer across the control plane.
 */
export const HEARTBEAT_STALE_MS = 60_000;
export const HEARTBEAT_DEAD_MS = 5 * 60_000;

export type NodeHealthInput = {
  status?: string | null;
  lastHeartbeatAt?: Date | string | number | null;
};

/**
 * The status a node should be treated as right now. The stored DB status is
 * authoritative until its heartbeat goes stale: 60s of silence makes an ONLINE
 * node DEGRADED, 5 minutes makes it OFFLINE. Nodes that never reported a
 * heartbeat keep their stored status (legacy records are left to the watchdog).
 */
export function effectiveNodeStatus(node: NodeHealthInput | null | undefined): NodeStatus {
  const stored = String(node?.status ?? '').toUpperCase();
  const raw = node?.lastHeartbeatAt;
  const ts = raw === null || raw === undefined ? NaN : new Date(raw).getTime();
  const age = Number.isFinite(ts) ? Date.now() - ts : null;

  if (age !== null && age >= HEARTBEAT_DEAD_MS) return NodeStatus.OFFLINE;
  if (age !== null && age >= HEARTBEAT_STALE_MS && stored === NodeStatus.ONLINE) {
    return NodeStatus.DEGRADED;
  }
  return (stored || NodeStatus.OFFLINE) as NodeStatus;
}

/** Only ONLINE nodes take new placements. */
export function isNodePlaceable(node: NodeHealthInput | null | undefined): boolean {
  return effectiveNodeStatus(node) === NodeStatus.ONLINE;
}
