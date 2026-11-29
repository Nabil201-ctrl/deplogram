/**
 * Scheduler & placement types. Placement is computed, never random.
 *
 * See docs/SCHEDULER.md.
 */

import type { Instance, Resources } from './instance';

/** The resource ask derived from a plan. */
export type ResourceAsk = {
  cpu: Resources['cpu'];
  ramMb: Resources['ramMb'];
  storageGb: Resources['storageGb'];
};

/** A compute node known to the control plane, with its live capacity. */
export type ComputeNode = {
  id: string;
  name: string;
  /** Provider-visible public IPv4, surfaced in instance MOTD. */
  ip?: string;
  /** A node is only a placement candidate when online. */
  status: 'ONLINE' | 'DEGRADED' | 'OFFLINE';
  provider: string;
  region: string;
  /** Total provisioned capacity of the node. */
  total: ResourceAsk & { ramMb: number };
  /** Headroom buffer reserved so a node is never fully committed. */
  reserved: ResourceAsk & { ramMb: number };
  /** Currently allocated to running instances. */
  allocated: ResourceAsk & { ramMb: number };
};

/** True when `node` has enough free capacity for `ask`. */
export function fits(node: ComputeNode, ask: ResourceAsk): boolean {
  const free = (a: keyof ResourceAsk) =>
    node.total[a] - (node.reserved[a] ?? 0) - (node.allocated[a] ?? 0);
  return free('cpu') >= ask.cpu && free('ramMb') >= ask.ramMb && free('storageGb') >= ask.storageGb;
}

/** Remaining RAM after placing `ask` on `node` (lower = worse fit). */
export function remainingRam(node: ComputeNode, ask: ResourceAsk): number {
  return node.total.ramMb - (node.reserved.ramMb ?? 0) - (node.allocated.ramMb ?? 0) - ask.ramMb;
}

export type ScheduleResult = { ok: true; node: ComputeNode } | { ok: false; reason: 'NO_CAPACITY' };

/**
 * Best-fit placement.
 *
 * 1. candidate nodes: status === ONLINE and fits(ask).
 * 2. if none → NO_CAPACITY (the instance is WAITLISTED, never queued forever).
 * 3. else pick the candidate with the most remaining RAM (least fragmentation).
 */
export function selectNode(nodes: ComputeNode[], ask: ResourceAsk): ScheduleResult {
  const candidates = nodes.filter((n) => n.status === 'ONLINE' && fits(n, ask));
  if (candidates.length === 0) {
    return { ok: false, reason: 'NO_CAPACITY' };
  }
  candidates.sort((a, b) => remainingRam(b, ask) - remainingRam(a, ask));
  return { ok: true, node: candidates[0]! };
}
