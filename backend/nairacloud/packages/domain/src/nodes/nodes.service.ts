import { Injectable, Logger } from '@nestjs/common';
import {
  InstanceModel,
  InstanceStatus,
  MongooseService,
  NodeModel,
  NodeStatus,
  SecurityEventModel,
} from '@nairacloud/mongoose';
import { paginationMeta } from '@nairacloud/common';
import { injectRedis } from '../redis/redis.module';
import { Redis } from 'ioredis';
import { RealtimePublisher } from '../realtime/realtime.publisher';
import { AlertsService } from '../alerts/alerts.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NodeExportService, NodeExportResult } from '../node-export.service';

/** Normalize an event timestamp (epoch seconds/ms or ISO string) to a Date. */
function parseEventTime(v: unknown): Date {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return new Date(v < 1e12 ? v * 1000 : v);
  }
  if (typeof v === 'string' && v) {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

/**
 * Observed resource usage reported by the node agent. The agent measures
 * real Docker usage (including pre-existing containers the control plane never
 * created), so the control plane can reconcile its sellable pool against what
 * is actually running instead of assuming zero.
 */
type ObservedUsage = {
  usedCpu?: number;
  usedRamMb?: number;
  usedStorageGb?: number;
  instanceCount?: number;
};

/**
 * A container discovered on a node, as reported by the agent.
 */
export type ContainerReport = {
  id: string;
  name: string;
  image: string;
  cpuLimit: number;
  ramMb: number;
  storageGb: number;
};

@Injectable()
export class NodesService {
  private readonly logger = new Logger(NodesService.name);

  constructor(
    private readonly db: MongooseService,
    private readonly realtime: RealtimePublisher,
    private readonly alerts: AlertsService,
    private readonly notifications: NotificationsService,
    private readonly exportService: NodeExportService,
    @injectRedis() private readonly redis: Redis,
  ) {}

  /**
   * Whether falco quarantine events should actually suspend the instance.
   * Defaults to `false` (dry-run/alert-only) so false positives can't take
   * paying customers offline before the ruleset has proven itself.
   * Flip to enforce with SECURITY_QUARANTINE_MODE=enforce.
   */
  private get quarantineEnforce(): boolean {
    return (process.env.SECURITY_QUARANTINE_MODE ?? 'dry-run') === 'enforce';
  }

  /**
   * Enforcement mode for the node falco watchdog. The watchdog asks for this
   * before it contains anything, so the control plane's `dry-run` really is
   * dry: unless this says `enforce`, the node records + alerts but never stops
   * an instance.
   */
  get quarantineMode(): 'dry-run' | 'enforce' {
    return this.quarantineEnforce ? 'enforce' : 'dry-run';
  }

  async register(dto: {
    name: string;
    provider: string;
    region: string;
    hostname?: string;
    agentVersion?: string;
    totalCpu: number;
    totalRamMb: number;
    totalStorageGb: number;
    reservedCpu: number;
    reservedRamMb: number;
    reservedStorageGb: number;
    usedCpu?: number;
    usedRamMb?: number;
    usedStorageGb?: number;
    instanceCount?: number;
  }) {
    const set = {
      provider: dto.provider,
      region: dto.region,
      hostname: dto.hostname ?? null,
      agentVersion: dto.agentVersion ?? null,
      totalCpu: dto.totalCpu,
      totalRamMb: dto.totalRamMb,
      totalStorageGb: dto.totalStorageGb,
      reservedCpu: dto.reservedCpu,
      reservedRamMb: dto.reservedRamMb,
      reservedStorageGb: dto.reservedStorageGb,
      lastHeartbeatAt: new Date(),
      status: NodeStatus.ONLINE,
    };
    const node = await NodeModel.findOneAndUpdate(
      { name: dto.name },
      { $set: set },
      { upsert: true, new: true },
    );
    // Newly-added server: raise allocated_* to observed usage so the
    // scheduler never sells capacity that is already consumed by live
    // instances (including pre-existing containers).
    await this.reconcileCapacity(node.id, dto);
    // Strip SSH/HMAC secrets — the agent only needs id (+ capacity fields).
    return this.toSafe(node);
  }

  async heartbeat(
    id: string,
    snapshot: {
      cpuPct?: number;
      ramUsedMb?: number;
      diskUsedGb?: number;
      networkMbps?: number;
      instanceCount?: number;
      usedCpu?: number;
      usedRamMb?: number;
      usedStorageGb?: number;
      agentVersion?: string;
      instances?: Array<{ id: string; sshPort?: number; image?: string; hostname?: string }>;
    },
  ) {
    const node = await NodeModel.findOne({ _id: id });
    if (!node) return null;
    const keep = node.status === NodeStatus.DRAINING || node.status === NodeStatus.MAINTENANCE;
    const next = keep ? node.status : NodeStatus.ONLINE;
    // Agent List() can still see leftover nc-* containers after a control-plane
    // wipe. Platform count is source of truth for capacity UI; orphans are
    // surfaced separately so admins can clean the host.
    const platformCount = await InstanceModel.countDocuments({
      nodeId: id,
      deletedAt: null,
      status: {
        $nin: [InstanceStatus.DELETED, InstanceStatus.WAITLISTED],
      },
    });
    const agentCount = snapshot.instanceCount ?? snapshot.instances?.length ?? 0;
    const orphanCount = Math.max(0, agentCount - platformCount);
    const meta: Record<string, unknown> = {
      ...snapshot,
      agentInstanceCount: agentCount,
      orphanInstanceCount: orphanCount,
      instanceCount: platformCount,
    };
    if (platformCount === 0) {
      meta.ramUsedMb = 0;
      meta.diskUsedGb = 0;
      meta.cpuPct = 0;
      meta.usedCpu = 0;
      meta.usedRamMb = 0;
      meta.usedStorageGb = 0;
    }
    const set: Record<string, unknown> = {
      lastHeartbeatAt: new Date(),
      lastHeartbeatMeta: meta,
      status: next,
    };
    if (snapshot.agentVersion) {
      set.agentVersion = snapshot.agentVersion;
    }
    // A successful heartbeat means the agent is enrolled — drop a stale
    // onboardError left by an earlier failed attempt / retry race.
    if (next === NodeStatus.ONLINE && node.onboardError) {
      set.onboardError = null;
    }
    await NodeModel.updateOne({ _id: id }, { $set: set });
    const updated = await NodeModel.findOne({ _id: id });
    if (next === NodeStatus.ONLINE) {
      await this.alerts.resolved('node.offline', { nodeId: id });
      await this.alerts.resolved('node.degraded', { nodeId: id });
      // Push lifecycle refresh so customer UIs drop ERROR/DEGRADED when the
      // host recovers (display status is derived on the next GET).
      if (node.status !== NodeStatus.ONLINE) {
        await this.notifyNodeInstanceOwners(id, InstanceStatus.RUNNING);
      }
    }
    // Reconcile allocated_* from DB plans only (not orphan host containers).
    await this.reconcileCapacity(id, snapshot);
    await this.reconcileInstanceIdentity(id, snapshot.instances);
    const ramOver85 = !!(
      platformCount > 0 &&
      snapshot.ramUsedMb &&
      node.totalRamMb &&
      snapshot.ramUsedMb / node.totalRamMb > 0.85
    );
    if (ramOver85) {
      // Node RAM above 85% is an infrastructure concern; alert the admin
      // team. Per-user near-limit alerts are handled separately by the
      // usage-threshold check on each instance's own quota, not by node load.
      await this.alerts.admin('node.ram_high', `Node ${node.name} RAM > 85%`, {
        nodeId: id,
        snapshot: {
          cpuPct: snapshot.cpuPct,
          ramUsedMb: snapshot.ramUsedMb,
          diskUsedGb: snapshot.diskUsedGb,
          networkMbps: snapshot.networkMbps,
          instanceCount: snapshot.instanceCount,
          usedCpu: snapshot.usedCpu,
          usedRamMb: snapshot.usedRamMb,
          usedStorageGb: snapshot.usedStorageGb,
          agentVersion: snapshot.agentVersion,
        },
        node: {
          name: node.name,
          ip: node.ip,
          status: node.status,
          totalCpu: node.totalCpu,
          totalRamMb: node.totalRamMb,
          totalStorageGb: node.totalStorageGb,
        },
      });
    } else {
      await this.alerts.resolved('node.ram_high', { nodeId: id });
    }
    return this.toSafe(updated);
  }

  /**
   * Ingest breakout attempts reported by the node's security daemons.
   *
   * Two producers post here:
   *  - the falco watchdog (quarantine): payload carries `rule`/`priority`/`output`.
   *  - the node-agent egress monitor: payload carries `dstIp`/`dstPort`/`denyReason`.
   *
   * Every attempt is recorded as a SecurityEvent (surfaced on the admin
   * Security/Quarantine dashboard) and raised as an admin alert. Alerts are
   * deduped by AlertsService (one email per episode per instance), so a single
   * misbehaving service does not page the team 200 times a minute.
   */
  async ingestBreakouts(nodeId: string, breakouts: Array<Record<string, unknown>>): Promise<void> {
    const node = await NodeModel.findOne({ _id: nodeId });
    if (!node) return;
    for (const b of breakouts) {
      const instanceId = String(b.instanceId ?? b.instanceID ?? '');
      const dstIp = String(b.dstIp ?? b.dstIP ?? '');
      const dstPort = String(b.dstPort ?? '');
      const rule = String(b.rule ?? '');
      const priority = String(b.priority ?? '').toUpperCase();
      const containerIp = String(b.containerIp ?? b.containerIP ?? '');
      const reason = rule || String(b.denyReason ?? b.reason ?? 'egress');
      const kind: 'quarantine' | 'egress_breach' = rule ? 'quarantine' : 'egress_breach';
      const occurredAt = parseEventTime(b.timestamp);

      // Resolve the instance (payload may carry either the cuid or the
      // hostname / container suffix) so the dashboard can show + link it.
      let instanceHostname = '';
      let userId = '';
      if (instanceId) {
        const inst = await InstanceModel.findOne({
          $or: [{ _id: instanceId }, { hostname: instanceId }],
        }).select('id hostname userId');
        if (inst) {
          instanceHostname = inst.hostname ?? '';
          userId = inst.userId ?? '';
        }
      }

      // Enforcement is gated so a falco false-positive cannot suspend a paying
      // customer until the rule set has proven itself. Default is `dry-run`
      // (record + alert only); set SECURITY_QUARANTINE_MODE=enforce to suspend.
      const enforce = kind === 'quarantine' && this.quarantineEnforce;

      // Enforced quarantines get a 2-day appeal window; after that the case is
      // closed with no refunds. Dry-run events need no appeal window.
      const appealDeadline = enforce ? new Date(Date.now() + 2 * 86400_000) : undefined;

      const event = await SecurityEventModel.create({
        nodeId,
        nodeName: node.name,
        instanceId,
        instanceHostname,
        userId,
        kind,
        rule,
        priority,
        reason,
        output: String(b.output ?? ''),
        containerIp,
        dstIp,
        dstPort,
        occurredAt,
        appealDeadline,
        dryRun: kind === 'quarantine' && !enforce,
        enforcedAt: enforce ? new Date() : undefined,
        status: 'OPEN',
      });

      const label = instanceHostname || instanceId || 'unknown';

      if (enforce) {
        // Mirror the node-side containment on the control plane so the user
        // dashboard shows the instance as suspended (and reconciliers don't
        // try to restart a quarantined container). The quarantine block is the
        // structured source of truth the dashboard banner reads; `errorMessage`
        // is kept for back-compat with existing admin surfaces.
        await InstanceModel.updateOne(
          { $or: [{ _id: instanceId }, { hostname: instanceId }] },
          {
            status: InstanceStatus.SUSPENDED,
            errorMessage: `Security quarantine: ${rule || reason}`,
            quarantine: {
              active: true,
              reason: rule || reason,
              quarantinedAt: new Date(),
              appealDeadline: appealDeadline ?? null,
              source: 'security',
              securityEventId: event.id,
            },
          },
        );
        if (userId) {
          try {
            await this.notifications.securityQuarantined({
              userId,
              instanceHostname: label,
              reason: rule || reason,
              appealDeadline: appealDeadline ?? null,
            });
          } catch (err) {
            this.logger.error(`quarantine notification failed for ${userId}: ${err}`);
          }
        }
      }

      // The egress monitor reports port 0 for deny rules that match any port
      // (e.g. the control-plane destination), so never render a bogus ":0".
      const dstLabel = dstPort && dstPort !== '0' ? `${dstIp}:${dstPort}` : dstIp;
      const title =
        kind === 'quarantine'
          ? `Instance ${label} ${
              enforce ? 'quarantined' : 'quarantine detected (dry-run, NOT enforced)'
            } on ${node.name}: ${rule || reason}`
          : `Instance ${label} egress breakout: ${reason} -> ${dstLabel}`;
      // eslint-disable-next-line no-console
      this.logger.warn(`security event on node ${node.name}: ${title}`);
      await this.alerts.admin('instance.egress_breach', title, {
        nodeId,
        instanceId,
        instanceHostname,
        kind,
        rule,
        priority,
        dstIp,
        dstPort,
        denyReason: reason,
        containerIp,
        timestamp: b.timestamp,
        node: { name: node.name, ip: node.ip, status: node.status },
      });
    }
  }

  /** Admin feed of security events (quarantine + egress breaches). */
  async listSecurityEvents(opts: {
    page: number;
    limit: number;
    status?: string;
    kind?: string;
    nodeId?: string;
    instanceId?: string;
  }) {
    const where: Record<string, unknown> = {};
    if (opts.status) where.status = opts.status.toUpperCase();
    if (opts.kind) where.kind = opts.kind;
    if (opts.nodeId) where.nodeId = opts.nodeId;
    if (opts.instanceId) where.instanceId = opts.instanceId;

    const [total, docs, open, quarantined, dryRun] = await Promise.all([
      SecurityEventModel.countDocuments(where),
      SecurityEventModel.find(where)
        .sort({ occurredAt: -1, createdAt: -1 })
        .skip((opts.page - 1) * opts.limit)
        .limit(opts.limit),
      SecurityEventModel.countDocuments({ status: 'OPEN' }),
      SecurityEventModel.countDocuments({ kind: 'quarantine', status: 'OPEN' }),
      SecurityEventModel.countDocuments({ kind: 'quarantine', status: 'OPEN', dryRun: true }),
    ]);
    return {
      items: docs.map((d) => d.toJSON()),
      meta: paginationMeta(opts.page, opts.limit, total),
      summary: { open, quarantined, dryRun },
    };
  }

  /** Acknowledge/resolve a security event (operator action). */
  async resolveSecurityEvent(id: string, resolvedBy: string) {
    const ev = await SecurityEventModel.findOne({ _id: id });
    if (!ev) return null;
    await SecurityEventModel.updateOne(
      { _id: id },
      { status: 'RESOLVED', resolvedAt: new Date(), resolvedBy },
    );
    // Resolving an enforced quarantine releases the instance: clear its
    // quarantine block and return it to STOPPED so the owner can start it again.
    if (ev.kind === 'quarantine' && ev.enforcedAt && ev.instanceId) {
      await InstanceModel.updateOne(
        { $or: [{ _id: ev.instanceId }, { hostname: ev.instanceId }] },
        { $set: { status: InstanceStatus.STOPPED, quarantine: { active: false } } },
      );
    }
    return SecurityEventModel.findOne({ _id: id });
  }

  /**
   * Close quarantined-instance cases whose 2-day appeal window has elapsed
   * without an appeal. It is a hard deadline: the case is closed and, per the
   * suspension notice, no refunds are issued. Runs on a repeatable job.
   */
  async sweepExpiredQuarantines(): Promise<number> {
    const now = new Date();
    const expired = await SecurityEventModel.find({
      kind: 'quarantine',
      status: 'OPEN',
      appealDeadline: { $lt: now },
    }).select('id instanceId instanceHostname');
    if (expired.length === 0) return 0;
    const ids = expired.map((e) => e.id);
    await SecurityEventModel.updateMany(
      { _id: { $in: ids } },
      { status: 'RESOLVED', resolvedAt: now, resolvedBy: 'system' },
    );
    this.logger.warn(
      `quarantine sweep: closed ${expired.length} case(s) after appeal deadline (${expired
        .map((e) => e.instanceHostname || e.instanceId)
        .join(', ')})`,
    );
    return expired.length;
  }

  async watchdog(): Promise<{ degraded: number; offline: number }> {
    const now = Date.now();
    const nodes = await NodeModel.find({
      status: { $in: [NodeStatus.ONLINE, NodeStatus.DEGRADED] },
    });
    let degraded = 0;
    let offline = 0;
    for (const node of nodes) {
      if (!node.lastHeartbeatAt) continue;
      const age = now - node.lastHeartbeatAt.getTime();
      if (age > 5 * 60_000 && node.status !== NodeStatus.OFFLINE) {
        await NodeModel.updateOne({ _id: node.id }, { status: NodeStatus.OFFLINE });
        await this.realtime.nodeStatus(node.id, NodeStatus.OFFLINE);
        await this.notifyNodeInstanceOwners(node.id, InstanceStatus.ERROR);
        // Snapshot the node: export its instances + tied users + node metadata,
        // zip it, and ship it to S3 so the admin has a triage backup even though
        // the agent itself is unreachable. Fired async so it cannot block the
        // watchdog loop.
        void this.exportNodeOfflineBackup(node);
        await this.alerts.admin('node.offline', `Node ${node.name} is OFFLINE`, {
          nodeId: node.id,
          ip: node.ip,
          status: node.status,
          lastHeartbeatAt: node.lastHeartbeatAt,
          lastHeartbeatMeta: node.lastHeartbeatMeta,
          totalCpu: node.totalCpu,
          totalRamMb: node.totalRamMb,
          totalStorageGb: node.totalStorageGb,
        });
        offline++;
      } else if (age > 60_000 && node.status === NodeStatus.ONLINE) {
        await NodeModel.updateOne({ _id: node.id }, { status: NodeStatus.DEGRADED });
        await this.realtime.nodeStatus(node.id, NodeStatus.DEGRADED);
        await this.notifyNodeInstanceOwners(node.id, InstanceStatus.DEGRADED);
        await this.alerts.admin('node.degraded', `Node ${node.name} is DEGRADED`, {
          nodeId: node.id,
          ip: node.ip,
          status: node.status,
          lastHeartbeatAt: node.lastHeartbeatAt,
          lastHeartbeatMeta: node.lastHeartbeatMeta,
          totalCpu: node.totalCpu,
          totalRamMb: node.totalRamMb,
          totalStorageGb: node.totalStorageGb,
        });
        degraded++;
      }
    }
    return { degraded, offline };
  }

  /** Async non-blocking backup of a node that went offline. */
  private async exportNodeOfflineBackup(node: any): Promise<void> {
    try {
      const result = await this.exportService.exportNodeForSupport(node.id);
      await this.alerts.nodeStatusAdmin(
        'node.offline.backup',
        `Node ${node.name} — backup snapshot uploaded`,
        {
          nodeId: node.id,
          nodeName: node.name,
          nodeIp: node.ip,
          nodeStatus: node.status,
          lastHeartbeatAt: node.lastHeartbeatAt,
          totalCpu: node.totalCpu,
          totalRamMb: node.totalRamMb,
          totalStorageGb: node.totalStorageGb,
          instanceCount: result.instanceCount,
          userCount: result.userCount,
          nodeBackupUrl: result.zipUrl,
          nodeBackupZip: result.zipKey,
        },
      );
    } catch (err) {
      // A failed backup must never stop the watchdog; log and carry on.
      this.logger.error(`Node export backup failed for ${node.name}: ${(err as Error).message}`);
    }
  }

  private readonly safeSelect = [
    'id',
    'name',
    'provider',
    'region',
    'hostname',
    'agentVersion',
    'agentTargetVersion',
    'ip',
    'agentUrl',
    'onboardError',
    'onboardedAt',
    'totalCpu',
    'totalRamMb',
    'totalStorageGb',
    'reservedCpu',
    'reservedRamMb',
    'reservedStorageGb',
    'allocatedCpu',
    'allocatedRamMb',
    'allocatedStorageGb',
    'sellPlan',
    'status',
    'isPrivate',
    'privateAllowUserIds',
    'purpose',
    'allowsContainerization',
    'runtime',
    'lastHeartbeatAt',
    'lastHeartbeatMeta',
    'commandLog',
    'createdAt',
    'updatedAt',
  ] as const;

  async list() {
    const nodes = await NodeModel.find().sort({ name: 1 });
    const nodeIds = nodes.map((n) => n.id);
    const counts = await InstanceModel.aggregate([
      { $match: { nodeId: { $in: nodeIds }, deletedAt: null } },
      { $group: { _id: '$nodeId', n: { $sum: 1 } } },
    ]);
    const countByNode = new Map(counts.map((c) => [c._id, c.n]));
    return nodes.map((n) => ({
      ...this.toSafe(n),
      _count: { instances: countByNode.get(n.id) ?? 0 },
    }));
  }

  async get(id: string) {
    const node = await NodeModel.findOne({ _id: id });
    if (!node) return null;
    const instances = await InstanceModel.find({ nodeId: id }).sort({ id: 1 });
    return {
      ...this.toSafe(node),
      instances: instances.map((i) => ({
        id: i.id,
        hostname: i.hostname,
        image: i.image,
        status: i.status,
        ip: i.ip,
      })),
    };
  }

  async drain(id: string) {
    await NodeModel.updateOne({ _id: id }, { status: NodeStatus.DRAINING });
    const updated = await NodeModel.findOne({ _id: id });
    return this.toSafe(updated);
  }

  async maintenance(id: string) {
    await NodeModel.updateOne({ _id: id }, { status: NodeStatus.MAINTENANCE });
    const updated = await NodeModel.findOne({ _id: id });
    return this.toSafe(updated);
  }

  /**
   * Manual reconcile for already-onboarded nodes: the admin asks the agent to
   * enumerate containers, and we raise allocated_* to cover what is running
   * (including pre-existing containers the control plane never created).
   */
  async reconcileContainers(nodeId: string, containers: ContainerReport[]) {
    const cpu = containers.reduce((s, c) => s + (c.cpuLimit ?? 0), 0);
    const ram = containers.reduce((s, c) => s + (c.ramMb ?? 0), 0);
    const storage = containers.reduce((s, c) => s + (c.storageGb ?? 0), 0);
    await this.reconcileCapacity(nodeId, { usedCpu: cpu, usedRamMb: ram, usedStorageGb: storage });
    return { nodeId, containers: containers.length, cpu, ramMb: ram, storageGb: storage };
  }

  /** Fan out a status event to every customer with a live guest on this node. */
  private async notifyNodeInstanceOwners(nodeId: string, status: string): Promise<void> {
    const rows = await InstanceModel.find({
      nodeId,
      deletedAt: null,
      status: {
        $in: [
          InstanceStatus.RUNNING,
          InstanceStatus.RESTARTING,
          InstanceStatus.BOOTING,
          InstanceStatus.CREATING,
        ],
      },
    }).select({ _id: 1, userId: 1 });
    await Promise.all(
      rows.map((i) => this.realtime.instanceStatus(String(i._id), i.userId, status)),
    );
  }

  private toSafe(node: { id: string; [k: string]: unknown }) {
    const out: Record<string, unknown> = {};
    for (const key of this.safeSelect) out[key] = node[key];
    // Derived here so the admin UI can never disagree with the scheduler. The
    // scheduler keys off `isPrivate`, and a private node with an EMPTY
    // allowlist is unreachable by every caller: dead capacity, not reserved
    // capacity. `allowsContainerization` splits Docker vs no-Docker pools
    // (legacy: unset + purpose=dedicated counts as Docker pool).
    const isPrivate = node.isPrivate === true;
    const allowlist = Array.isArray(node.privateAllowUserIds)
      ? (node.privateAllowUserIds as unknown[])
      : [];
    const allowsRaw = node.allowsContainerization;
    const allowsContainerization =
      typeof allowsRaw === 'boolean' ? allowsRaw : node.purpose === 'dedicated';
    out.isPrivate = isPrivate;
    out.allowlistSize = allowlist.length;
    out.deadCapacity = isPrivate && allowlist.length === 0;
    out.allowsContainerization = allowsContainerization;
    return out;
  }

  /**
   * Delete (unboard) a node and all its associated data.
   * Optionally accepts private admin notes for the audit log.
   */
  async unboard(id: string, notes?: string) {
    const node = await NodeModel.findOne({ _id: id });
    if (!node) return null;

    // Check if node has running instances
    const instanceCount = await InstanceModel.countDocuments({
      nodeId: id,
      deletedAt: null,
      status: { $nin: [InstanceStatus.DELETED, InstanceStatus.WAITLISTED] },
    });

    if (instanceCount > 0) {
      throw new Error(`Node has ${instanceCount} active instance(s). Drain or migrate them first.`);
    }

    // Export node data for backup before deletion
    try {
      await this.exportService.exportNodeForSupport(id);
    } catch (err) {
      this.logger.warn(`Node export backup failed for ${node.name}: ${(err as Error).message}`);
    }

    // Delete the node
    await NodeModel.deleteOne({ _id: id });

    // Log the unboard action with notes
    this.logger.warn(`Node ${node.name} (${id}) unboarded by admin${notes ? `: ${notes}` : ''}`);

    return { deleted: true, id, name: node.name };
  }

  /**
   * Reconcile allocated_* to the platform's own managed footprint on the
   * node: the sum of all non-terminal instances placed here. This tracks
   * reserve/release exactly and self-heals against drift, growing when
   * instances provision and shrinking when they are destroyed — so the
   * sellable pool is never stuck at a stale high-water mark. Foreign or
   * stopped containers owned by the operator are their own responsibility and
   * are not counted as platform demand; they remain visible in
   * lastHeartbeatMeta for reporting.
   */
  /**
   * After a rebuild the agent may allocate a new SSH host port or boot a new
   * image while the panel still shows the previous values. Heartbeat snapshots
   * are the live inspect, so copy sshPort/image onto the Instance row.
   */
  private async reconcileInstanceIdentity(
    nodeId: string,
    snaps?: Array<{ id: string; sshPort?: number; image?: string; hostname?: string }>,
  ): Promise<void> {
    if (!snaps?.length) return;
    await Promise.all(
      snaps.map(async (s) => {
        if (!s?.id) return;
        const set: Record<string, unknown> = {};
        if (typeof s.sshPort === 'number' && s.sshPort > 0) {
          set.sshPort = s.sshPort;
        }
        if (s.image) set.image = s.image;
        if (Object.keys(set).length === 0) return;
        const inst = await InstanceModel.findOne({ _id: s.id, nodeId });
        if (!inst) return;
        if (typeof s.sshPort === 'number' && s.sshPort > 0) {
          const mappings = Array.isArray((inst as any).portMappings)
            ? ([...(inst as any).portMappings] as Array<{
                hostPort: number;
                containerPort: number;
              }>)
            : [];
          const sshIdx = mappings.findIndex((m) => m.containerPort === 22);
          if (sshIdx >= 0) mappings[sshIdx] = { hostPort: s.sshPort, containerPort: 22 };
          else mappings.unshift({ hostPort: s.sshPort, containerPort: 22 });
          set.portMappings = mappings;
        }
        await InstanceModel.updateOne({ _id: s.id, nodeId }, { $set: set });
      }),
    );
  }

  private async reconcileCapacity(nodeId: string, _usage: ObservedUsage): Promise<void> {
    const rows = await InstanceModel.aggregate([
      {
        $match: {
          nodeId,
          status: {
            $nin: [InstanceStatus.DELETED, InstanceStatus.WAITLISTED, InstanceStatus.ERROR],
          },
        },
      },
      {
        $lookup: {
          from: 'Plan',
          localField: 'planId',
          foreignField: '_id',
          as: 'plan',
        },
      },
      { $unwind: '$plan' },
      {
        $group: {
          _id: null,
          cpu: { $sum: '$plan.cpu' },
          ramMb: { $sum: '$plan.ramMb' },
          storageGb: { $sum: '$plan.storageGb' },
        },
      },
    ]).limit(1);
    const totals = rows[0] ?? { cpu: 0, ramMb: 0, storageGb: 0 };
    await this.db.runCommandRaw({
      update: 'Node',
      updates: [
        {
          q: { _id: nodeId },
          u: [
            {
              $set: {
                allocatedCpu: totals.cpu,
                allocatedRamMb: totals.ramMb,
                allocatedStorageGb: totals.storageGb,
                updatedAt: new Date(),
              },
            },
          ],
          multi: false,
        },
      ],
    });
  }
}
