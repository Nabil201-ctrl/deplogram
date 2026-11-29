import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '@nairacloud/common';
import { MongooseService, NodeModel, NodeStatus, type Node } from '@nairacloud/mongoose';

export type ResourceAsk = { cpu: number; ramMb: number; storageGb: number };

export type ScheduleOpts = {
  userId?: string;
  /** Guest image (e.g. ubuntu-22.04). Required for Incus compatibility filter. */
  image?: string;
  /** Plan capability profile. DinD/full stay on Docker nodes. */
  capSet?: string;
};

/** Why one ONLINE node was passed over during selection. */
export type NodeSkipReason =
  'not-allowlisted' | 'runtime-incompatible' | 'not-dedicated' | 'pool-mismatch';

export type NodeSkip = { nodeId: string; name: string; reason: NodeSkipReason };

/**
 * Why selection failed overall. `NO_CAPACITY` means "there is room we may use,
 * but not enough of it" — every other reason means the caller could never be
 * placed on the nodes that exist, which adding hardware will not fix.
 */
export type ScheduleFailure =
  | 'NO_ONLINE_NODES'
  | 'NOT_ALLOWLISTED'
  | 'RUNTIME_INCOMPATIBLE'
  | 'NO_ELIGIBLE_NODES'
  | 'NO_CAPACITY';

export type ScheduleResult =
  | { ok: true; node: Node }
  | { ok: false; reason: ScheduleFailure; detail: string; skipped: NodeSkip[] };

const INCUS_IMAGES = new Set(['ubuntu-22.04', 'ubuntu-24.04']);

@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);

  constructor(private readonly db: MongooseService) {}

  /**
   * Best-fit: ONLINE nodes with enough free capacity, pick the one with the
   * most remaining RAM after allocation (reduces fragmentation).
   *
   * Public nodes (isPrivate=false) are always eligible.
   * Private nodes are eligible only when `userId` is in `privateAllowUserIds`.
   * A private node with an EMPTY allowlist is therefore unreachable for every
   * caller — it is reported (and logged) as dead capacity instead of being
   * silently dropped.
   * Incus nodes only accept Ubuntu LTS images and non-DinD/non-full capSets.
   */
  async selectNode(ask: ResourceAsk, opts?: ScheduleOpts): Promise<ScheduleResult> {
    const userId = opts?.userId?.trim() || '';
    const nodes = await NodeModel.find({ status: NodeStatus.ONLINE });
    const skipped: NodeSkip[] = [];
    const eligible: Node[] = [];

    for (const n of nodes) {
      if ((n as any).isPrivate) {
        const allow = (((n as any).privateAllowUserIds as string[] | undefined) ?? []).map(String);
        if (!userId || !allow.includes(userId)) {
          skipped.push({ nodeId: n.id, name: n.name, reason: 'not-allowlisted' });
          continue;
        }
      }
      if (!this.runtimeCompatible(n, opts)) {
        skipped.push({ nodeId: n.id, name: n.name, reason: 'runtime-incompatible' });
        continue;
      }
      if (!this.containerizationCompatible(n, opts)) {
        skipped.push({ nodeId: n.id, name: n.name, reason: 'pool-mismatch' });
        continue;
      }
      eligible.push(n);
    }

    const fitting = eligible.filter((n) => this.fits(n, ask));
    if (fitting.length === 0) {
      const reason = this.failureReason(nodes.length, eligible.length, skipped);
      const detail = this.explainFailure(reason, ask, opts, { eligible, skipped });
      // Operators must be able to tell "the cluster is full" apart from "this
      // account can never be placed". Both waitlist the customer, but only one
      // of them is fixed by adding capacity.
      this.logger.warn(
        `scheduling failed reason=${reason} user=${userId || '-'} ` +
          `ask=${ask.cpu}cpu/${ask.ramMb}mb/${ask.storageGb}gb ` +
          `image=${opts?.image || '-'} capSet=${opts?.capSet || '-'} ` +
          `online=${nodes.length} eligible=${eligible.length} skipped=${skipped.length} — ${detail}`,
      );
      return { ok: false, reason, detail, skipped };
    }
    // Prefer a private node the user is allowlisted on, then best-fit by free RAM.
    fitting.sort((a, b) => {
      const aPriv = !!(a as any).isPrivate;
      const bPriv = !!(b as any).isPrivate;
      if (aPriv !== bPriv) return aPriv ? -1 : 1;
      return this.freeRam(b, ask) - this.freeRam(a, ask);
    });
    return { ok: true, node: fitting[0] };
  }

  /**
   * Distinguish "there is room we may use, but not enough" (capacity) from
   * "this caller may never use the nodes that exist" (policy).
   */
  private failureReason(online: number, eligible: number, skipped: NodeSkip[]): ScheduleFailure {
    if (online === 0) return 'NO_ONLINE_NODES';
    if (eligible > 0) return 'NO_CAPACITY';
    const reasons = new Set(skipped.map((s) => s.reason));
    if (reasons.size === 1) {
      return reasons.has('not-allowlisted') ? 'NOT_ALLOWLISTED' : 'RUNTIME_INCOMPATIBLE';
    }
    return 'NO_ELIGIBLE_NODES';
  }

  /** One operator-facing line explaining exactly why nothing was selected. */
  private explainFailure(
    reason: ScheduleFailure,
    ask: ResourceAsk,
    opts: ScheduleOpts | undefined,
    ctx: { eligible: Node[]; skipped: NodeSkip[] },
  ): string {
    const skippedNames = ctx.skipped.map((s) => s.name).join(', ') || 'none';
    switch (reason) {
      case 'NO_ONLINE_NODES':
        return 'no node is ONLINE';
      case 'NOT_ALLOWLISTED':
        return (
          'every ONLINE node is private and this account is on no allowlist; ' +
          'a private node with an EMPTY privateAllowUserIds can never be ' +
          `auto-provisioned onto by anyone (${skippedNames})`
        );
      case 'RUNTIME_INCOMPATIBLE':
        return (
          `no ONLINE node accepts image=${opts?.image || '-'} ` +
          `capSet=${opts?.capSet || '-'} (${skippedNames})`
        );
      case 'NO_ELIGIBLE_NODES':
        return `no ONLINE node is usable here (${
          ctx.skipped.map((s) => `${s.name}: ${s.reason}`).join(', ') || 'none'
        })`;
      case 'NO_CAPACITY': {
        const best = ctx.eligible
          .map((n) => ({
            name: n.name,
            cpu: n.totalCpu - n.reservedCpu - n.allocatedCpu,
            ram: n.totalRamMb - n.reservedRamMb - n.allocatedRamMb,
            disk: n.totalStorageGb - n.reservedStorageGb - n.allocatedStorageGb,
          }))
          .sort((a, b) => b.ram - a.ram)[0];
        const free = best
          ? `best free is ${best.name} with ${best.cpu} vCPU / ${best.ram} MB / ${best.disk} GB`
          : 'no usable node';
        return `needs ${ask.cpu} vCPU / ${ask.ramMb} MB / ${ask.storageGb} GB but ${free}`;
      }
      default:
        return `scheduling failed (${reason})`;
    }
  }

  /**
   * Optimistic lock: bump allocated_* only if remaining capacity still covers ask.
   * Uses a Mongo aggregation-pipeline update ($expr) so free-capacity math is atomic.
   */
  async reserveCapacity(nodeId: string, ask: ResourceAsk): Promise<boolean> {
    const result = (await this.db.runCommandRaw({
      update: 'Node',
      updates: [
        {
          q: {
            _id: nodeId,
            status: 'ONLINE',
            $expr: {
              $and: [
                {
                  $gte: [
                    { $subtract: ['$totalCpu', { $add: ['$reservedCpu', '$allocatedCpu'] }] },
                    ask.cpu,
                  ],
                },
                {
                  $gte: [
                    {
                      $subtract: ['$totalRamMb', { $add: ['$reservedRamMb', '$allocatedRamMb'] }],
                    },
                    ask.ramMb,
                  ],
                },
                {
                  $gte: [
                    {
                      $subtract: [
                        '$totalStorageGb',
                        { $add: ['$reservedStorageGb', '$allocatedStorageGb'] },
                      ],
                    },
                    ask.storageGb,
                  ],
                },
              ],
            },
          },
          u: [
            {
              $set: {
                allocatedCpu: { $add: ['$allocatedCpu', ask.cpu] },
                allocatedRamMb: { $add: ['$allocatedRamMb', ask.ramMb] },
                allocatedStorageGb: { $add: ['$allocatedStorageGb', ask.storageGb] },
                updatedAt: new Date(),
              },
            },
          ],
          multi: false,
        },
      ],
    })) as { n?: number; nModified?: number };

    return (result.nModified ?? result.n ?? 0) === 1;
  }

  async releaseCapacity(nodeId: string, ask: ResourceAsk): Promise<void> {
    await this.db.runCommandRaw({
      update: 'Node',
      updates: [
        {
          q: { _id: nodeId },
          u: [
            {
              $set: {
                allocatedCpu: { $max: [0, { $subtract: ['$allocatedCpu', ask.cpu] }] },
                allocatedRamMb: { $max: [0, { $subtract: ['$allocatedRamMb', ask.ramMb] }] },
                allocatedStorageGb: {
                  $max: [0, { $subtract: ['$allocatedStorageGb', ask.storageGb] }],
                },
                updatedAt: new Date(),
              },
            },
          ],
          multi: false,
        },
      ],
    });
  }

  /**
   * Throws with the precise failure so callers, logs and support can tell a
   * full cluster apart from a policy gate. The customer-facing text stays
   * deliberately vague: node occupancy, allowlists and free capacity are
   * infrastructure details and are never exposed.
   */
  async assertFitsOrThrow(ask: ResourceAsk, opts?: ScheduleOpts): Promise<Node> {
    const result = await this.selectNode(ask, opts);
    if (!result.ok) {
      const customerText: Record<ScheduleFailure, string> = {
        NO_ONLINE_NODES: 'No servers are available right now. You have been added to the waitlist.',
        NOT_ALLOWLISTED:
          'No server is available for your account just yet. You have been added to the waitlist.',
        RUNTIME_INCOMPATIBLE:
          'No server can run this configuration right now. You have been added to the waitlist.',
        NO_ELIGIBLE_NODES:
          'No server is available for your account just yet. You have been added to the waitlist.',
        NO_CAPACITY: 'No node has capacity for this plan. You have been added to the waitlist.',
      };
      throw new AppError(result.reason, customerText[result.reason], 409);
    }
    return result.node;
  }

  /**
   * Docker nodes accept every current image/capSet.
   * Incus nodes accept only Ubuntu LTS guests and non-DinD / non-full profiles.
   */
  private runtimeCompatible(n: Node, opts?: ScheduleOpts): boolean {
    const runtime = ((n as { runtime?: string }).runtime || 'docker').toLowerCase();
    if (runtime !== 'incus') return true;
    const capSet = (opts?.capSet || 'minimal').toLowerCase();
    if (capSet === 'docker' || capSet === 'full') return false;
    const image = (opts?.image || '').toLowerCase();
    if (image && !INCUS_IMAGES.has(image)) return false;
    return true;
  }

  /**
   * Hard pool split: Docker/DinD clusters only on allowsContainerization
   * nodes; minimal (no nested Docker) clusters only on the other pool.
   * Legacy nodes with the flag unset treat purpose=dedicated as Docker pool.
   */
  private containerizationCompatible(n: Node, opts?: ScheduleOpts): boolean {
    const capSet = (opts?.capSet || 'minimal').toLowerCase();
    const needsDocker = capSet === 'docker' || capSet === 'full';
    return needsDocker === this.nodeAllowsContainerization(n);
  }

  private nodeAllowsContainerization(n: Node): boolean {
    const raw = (n as { allowsContainerization?: boolean }).allowsContainerization;
    if (typeof raw === 'boolean') return raw;
    return ((n as { purpose?: string }).purpose || 'public') === 'dedicated';
  }

  private fits(n: Node, ask: ResourceAsk): boolean {
    // A node with no capacity record (e.g. a manually-created node, or one
    // whose agent never reported capacity) is treated as unlimited so it can
    // still accept placements. Without this, `undefined - undefined` is NaN,
    // `NaN >= ask.cpu` is false, and every plan is waitlisted forever.
    const cpu = n.totalCpu ?? Infinity;
    const ramMb = n.totalRamMb ?? Infinity;
    const storageGb = n.totalStorageGb ?? Infinity;
    const rCpu = n.reservedCpu ?? 0;
    const rRamMb = n.reservedRamMb ?? 0;
    const rStorageGb = n.reservedStorageGb ?? 0;
    const aCpu = n.allocatedCpu ?? 0;
    const aRamMb = n.allocatedRamMb ?? 0;
    const aStorageGb = n.allocatedStorageGb ?? 0;
    return (
      cpu - rCpu - aCpu >= ask.cpu &&
      ramMb - rRamMb - aRamMb >= ask.ramMb &&
      storageGb - rStorageGb - aStorageGb >= ask.storageGb
    );
  }

  private freeRam(n: Node, ask: ResourceAsk): number {
    const ramMb = n.totalRamMb ?? Infinity;
    const rRamMb = n.reservedRamMb ?? 0;
    const aRamMb = n.allocatedRamMb ?? 0;
    return ramMb - rRamMb - aRamMb - ask.ramMb;
  }
}
