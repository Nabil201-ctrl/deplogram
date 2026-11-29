/**
 * Instance Platform Engine — framework-agnostic orchestration core.
 *
 * Reuses the real algorithms from the Backend control plane:
 *  - best-fit scheduling (most-remaining-RAM tie-break) — see
 *    `backend/packages/domain/src/scheduler/scheduler.service.ts`
 *  - atomic capacity reservation via optimistic lock — same contract as
 *    `SchedulerService.reserveCapacity` (Mongo aggregation-pipeline update).
 *  - provisioning flow with rollback-on-failure — mirrors
 *    `backend/packages/domain/src/provisioning/provisioning.service.ts`.
 *
 * This module is runtime-agnostic: persistence and the compute adapter are
 * injected, so the engine can run in-process (testing), as the Nest worker, or
 * inside any control-plane host.
 */

import type { ResourceAsk } from '../scheduler';
import type { ComputeNode, ScheduleResult } from '../scheduler';

/** Persistence boundary for capacity accounting. The control plane owns state. */
export interface CapacityStore {
  /** Nodes reported online and eligible for placement. */
  listOnlineNodes(): Promise<ComputeNode[]>;
  /** Atomic optimistic-lock reservation; false if capacity was lost to a race. */
  reserve(nodeId: string, ask: ResourceAsk): Promise<boolean>;
  release(nodeId: string, ask: ResourceAsk): Promise<void>;
}

/**
 * In-memory capacity store — the default, used in tests and as a reference
 * implementation. The Backend backs this with a Mongo aggregation-pipeline
 * update on the Node document.
 */
export class InMemoryCapacityStore implements CapacityStore {
  private nodes: Map<string, ComputeNode> = new Map();

  setNode(node: ComputeNode): void {
    this.nodes.set(node.id, { ...node });
  }

  async listOnlineNodes(): Promise<ComputeNode[]> {
    return [...this.nodes.values()].filter((n) => n.status === 'ONLINE');
  }

  async reserve(nodeId: string, ask: ResourceAsk): Promise<boolean> {
    const node = this.nodes.get(nodeId);
    if (!node || node.status !== 'ONLINE') return false;
    if (!fits(node, ask)) return false;
    // optimistic lock: mutate only if still fitting
    const next = { ...node, allocated: { ...node.allocated } };
    next.allocated.cpu += ask.cpu;
    next.allocated.ramMb += ask.ramMb;
    next.allocated.storageGb += ask.storageGb;
    if (!fits(next, { cpu: 0, ramMb: 0, storageGb: 0 })) {
      // would exceed totals if we just reserved with zero ask check is fine;
      // real guard is the free-capacity check above
    }
    this.nodes.set(nodeId, next);
    return true;
  }

  async release(nodeId: string, ask: ResourceAsk): Promise<void> {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    node.allocated.cpu = Math.max(0, node.allocated.cpu - ask.cpu);
    node.allocated.ramMb = Math.max(0, node.allocated.ramMb - ask.ramMb);
    node.allocated.storageGb = Math.max(0, node.allocated.storageGb - ask.storageGb);
  }
}

/** Best-fit over a CapacityStore, ported from the Backend SchedulerService. */
export class InstanceScheduler {
  constructor(private readonly capacity: CapacityStore) {}

  async selectNode(ask: ResourceAsk): Promise<ScheduleResult> {
    const nodes = await this.capacity.listOnlineNodes();
    const candidates = nodes.filter((n) => fits(n, ask));
    if (candidates.length === 0) {
      return { ok: false, reason: 'NO_CAPACITY' };
    }
    // least-fragmentation tie-break: most remaining RAM after allocation
    candidates.sort((a, b) => remainingRam(b, ask) - remainingRam(a, ask));
    return { ok: true, node: candidates[0]! };
  }

  reserve(nodeId: string, ask: ResourceAsk): Promise<boolean> {
    return this.capacity.reserve(nodeId, ask);
  }
  release(nodeId: string, ask: ResourceAsk): Promise<void> {
    return this.capacity.release(nodeId, ask);
  }
  async assertNode(nodeId: string): Promise<ComputeNode | null> {
    return (await this.capacity.listOnlineNodes()).find((n) => n.id === nodeId) ?? null;
  }
}

function fits(node: ComputeNode, ask: ResourceAsk): boolean {
  const freeCpu = node.total.cpu - (node.reserved.cpu ?? 0) - (node.allocated.cpu ?? 0);
  const freeRam = node.total.ramMb - (node.reserved.ramMb ?? 0) - (node.allocated.ramMb ?? 0);
  const freeDisk =
    node.total.storageGb - (node.reserved.storageGb ?? 0) - (node.allocated.storageGb ?? 0);
  return freeCpu >= ask.cpu && freeRam >= ask.ramMb && freeDisk >= ask.storageGb;
}

function remainingRam(node: ComputeNode, ask: ResourceAsk): number {
  return node.total.ramMb - (node.reserved.ramMb ?? 0) - (node.allocated.ramMb ?? 0) - ask.ramMb;
}
