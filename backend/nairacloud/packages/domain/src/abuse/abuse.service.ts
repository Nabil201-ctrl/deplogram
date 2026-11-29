import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError, aes256GcmDecrypt, paginationMeta } from '@nairacloud/common';
import {
  AbuseCaseModel,
  AbuseStatus,
  InstanceModel,
  InstanceStatus,
  NodeModel,
  UserModel,
  UserStatus,
  UsageMetricModel,
} from '@nairacloud/mongoose';
import { AdapterRegistry } from '@nairacloud/provider-adapter';
import { AlertsService } from '../alerts/alerts.service';
import { NotificationsService } from '../notifications/notifications.service';

// Automated detection: an instance pegging ≥90% CPU on average over a 10-minute
// window (with a minimum sample count) is the signature of mining / sustained
// max-CPU workloads. It is flagged for human review, never auto-suspended.
const HIGH_CPU_THRESHOLD_PCT = 90;
const HIGH_CPU_WINDOW_MS = 10 * 60_000;
const HIGH_CPU_MIN_SAMPLES = 3;
const REASON_SUSTAINED_MAX_CPU = 'sustained_max_cpu';

export type ResolveAction = 'none' | 'suspendInstance' | 'suspendAccount' | 'terminateAccount';

@Injectable()
export class AbuseService {
  private readonly logger = new Logger(AbuseService.name);

  constructor(
    private readonly alerts: AlertsService,
    private readonly notifications: NotificationsService,
    private readonly adapters: AdapterRegistry,
    private readonly config: ConfigService,
  ) {}

  async flag(dto: { instanceId?: string; userId?: string; reason: string; evidence?: object }) {
    return AbuseCaseModel.create(dto);
  }

  async list(page: number, limit: number) {
    const where = { status: AbuseStatus.OPEN };
    const [total, items] = await Promise.all([
      AbuseCaseModel.countDocuments(where),
      AbuseCaseModel.find(where)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
    ]);
    const instanceIds = items.map((i) => i.instanceId).filter(Boolean) as string[];
    const userIds = items.map((i) => i.userId).filter(Boolean) as string[];
    const [instances, users] = await Promise.all([
      InstanceModel.find({ _id: { $in: instanceIds } }),
      UserModel.find({ _id: { $in: userIds } }),
    ]);
    const instanceById = new Map(instances.map((i) => [i.id, i]));
    const userById = new Map(users.map((u) => [u.id, u]));
    const rows = items.map((c) => {
      const row = c.toJSON() as any;
      row.instance = c.instanceId ? (instanceById.get(c.instanceId) ?? null) : null;
      const u = c.userId ? userById.get(c.userId) : null;
      row.user = u ? { id: u.id, email: u.email } : null;
      return row;
    });
    return { items: rows, meta: paginationMeta(page, limit, total) };
  }

  /**
   * Automated scan over recent per-instance usage metrics. Instances with a
   * sustained ≥90% average CPU across the window get an AbuseCase + an
   * admin alert. Already-open cases for the same instance are not re-flagged.
   */
  async scan(): Promise<number> {
    const since = new Date(Date.now() - HIGH_CPU_WINDOW_MS);
    const instances = await InstanceModel.find({
      status: InstanceStatus.RUNNING,
      deletedAt: null,
    }).select('id userId hostname');
    if (instances.length === 0) return 0;

    const ids = instances.map((i) => i.id);
    const rows = await UsageMetricModel.aggregate<{
      _id: string;
      samples: number;
      avgCpuPct: number;
    }>([
      { $match: { instanceId: { $in: ids }, timestamp: { $gte: since } } },
      { $group: { _id: '$instanceId', samples: { $sum: 1 }, avgCpuPct: { $avg: '$cpuPct' } } },
    ]);

    const hot = new Map(rows.map((r) => [r._id, r]));
    let flagged = 0;
    for (const instance of instances) {
      const stat = hot.get(instance.id);
      if (!stat) continue;
      if (stat.avgCpuPct < HIGH_CPU_THRESHOLD_PCT || stat.samples < HIGH_CPU_MIN_SAMPLES) continue;
      const open = await AbuseCaseModel.findOne({
        instanceId: instance.id,
        status: AbuseStatus.OPEN,
        reason: REASON_SUSTAINED_MAX_CPU,
      });
      if (open) continue;
      await AbuseCaseModel.create({
        instanceId: instance.id,
        userId: instance.userId,
        reason: REASON_SUSTAINED_MAX_CPU,
        evidence: {
          avgCpuPct: stat.avgCpuPct,
          samples: stat.samples,
          windowSeconds: HIGH_CPU_WINDOW_MS / 1000,
          detectedAt: new Date().toISOString(),
        },
      });
      await this.alerts.admin(
        'abuse.sustained_max_cpu',
        `Sustained high CPU on ${instance.hostname} — review in abuse queue`,
        {
          instanceId: instance.id,
          hostname: instance.hostname,
          avgCpuPct: stat.avgCpuPct,
          samples: stat.samples,
        },
      );
      flagged++;
    }
    if (flagged) this.logger.warn(`abuse scan flagged ${flagged} instance(s)`);
    return flagged;
  }

  /**
   * Resolve an abuse case. When an admin confirms abuse, the corresponding
   * enforcement action executes immediately:
   *  - suspendInstance   → the flagged instance is stopped and SUSPENDED
   *  - suspendAccount    → the account (and all its instances) is SUSPENDED
   *  - terminateAccount  → TERMINATED; instances are destroyed after 14 days
   * The customer always receives an AUP notice so they can reply to appeal.
   */
  async resolve(
    id: string,
    resolvedBy: string,
    status: 'RESOLVED' | 'DISMISSED',
    action: ResolveAction = 'none',
  ) {
    const row = await AbuseCaseModel.findById(id);
    if (!row) throw new AppError('NOT_FOUND', 'Abuse case not found', 404);

    if (status === 'RESOLVED' && action !== 'none') {
      if (action === 'suspendInstance' && row.instanceId) {
        await this.suspendInstance(row.instanceId);
      } else if ((action === 'suspendAccount' || action === 'terminateAccount') && row.userId) {
        await this.suspendAccount(row.userId, action === 'terminateAccount');
      }
    }

    await AbuseCaseModel.updateOne({ _id: id }, { status, resolvedAt: new Date(), resolvedBy });
    return AbuseCaseModel.findById(id);
  }

  /** Sweep terminated accounts whose 14-day grace has elapsed: delete all
   *  of their instances and mark the account DELETED. */
  async sweepTerminations(days = 14): Promise<number> {
    const cutoff = new Date(Date.now() - days * 86400_000);
    const doomed = await UserModel.find({
      status: UserStatus.TERMINATED,
      terminatedAt: { $lt: cutoff },
    }).select('id email');
    let deleted = 0;
    for (const user of doomed) {
      const instances = await InstanceModel.find({ userId: user.id, deletedAt: null });
      for (const instance of instances) {
        await this.destroyInstance(instance.id);
      }
      await UserModel.updateOne(
        { _id: user.id },
        { $set: { status: UserStatus.DELETED, deletedAt: new Date() } },
      );
      this.logger.warn(`account ${user.id} terminated: data removed`);
      deleted++;
    }
    return deleted;
  }

  private async suspendInstance(instanceId: string) {
    const instance = await InstanceModel.findOne({ _id: instanceId });
    if (!instance) return;
    await InstanceModel.updateOne(
      { _id: instance.id },
      { $set: { status: InstanceStatus.SUSPENDED } },
    );
    await this.stopContainer(instance as any);
    await this.notifications.abuseSuspended(instance.userId, instance.hostname);
    this.logger.warn(`instance ${instance.id} suspended for abuse`);
  }

  private async suspendAccount(userId: string, terminate: boolean) {
    const instances = await InstanceModel.find({ userId, deletedAt: null });
    for (const instance of instances) {
      await InstanceModel.updateOne(
        { _id: instance.id },
        { $set: { status: InstanceStatus.SUSPENDED } },
      );
      await this.stopContainer(instance as any);
    }
    await UserModel.updateOne(
      { _id: userId },
      {
        $set: {
          status: terminate ? UserStatus.TERMINATED : UserStatus.SUSPENDED,
          terminatedAt: terminate ? new Date() : undefined,
        },
      },
    );
    await this.notifications.abuseSuspended(userId, null);
    this.logger.warn(`account ${userId} ${terminate ? 'terminated' : 'suspended'} for abuse`);
  }

  private async stopContainer(instance: {
    id: string;
    nodeId?: string | null;
    providerRef?: string | null;
  }) {
    if (!instance.nodeId || !instance.providerRef) return;
    const node = await NodeModel.findOne({ _id: instance.nodeId });
    if (!node) return;
    try {
      const adapter = this.adapterFor(node as any);
      await adapter.stopInstance({
        instanceId: instance.id,
        nodeId: node.id,
        provider: node.provider,
        externalId: instance.providerRef,
      });
    } catch (err) {
      this.logger.warn(`stop on abuse suspension failed for ${instance.id}: ${err}`);
    }
  }

  private async destroyInstance(instanceId: string) {
    const instance = await InstanceModel.findOne({ _id: instanceId });
    if (!instance || !instance.nodeId || !instance.providerRef) return;
    const node = await NodeModel.findOne({ _id: instance.nodeId });
    if (!node) return;
    try {
      const adapter = this.adapterFor(node as any);
      await adapter.deleteInstance({
        instanceId,
        nodeId: node.id,
        provider: node.provider,
        externalId: instance.providerRef,
      });
    } catch (err) {
      this.logger.warn(`delete on termination failed for ${instanceId}: ${err}`);
    }
    await InstanceModel.updateOne(
      { _id: instanceId },
      {
        $set: {
          status: InstanceStatus.DELETED,
          deletedAt: new Date(),
          errorMessage: 'Removed after account termination',
        },
      },
    );
  }

  /** Resolve a ProviderAdapter for a node, honoring agentUrl/agentHmacSecret. */
  private adapterFor(node: {
    id: string;
    provider: string;
    agentUrl?: string | null;
    agentHmacSecret?: string | null;
  }) {
    let hmacSecret: string | undefined;
    if (node.agentHmacSecret) {
      hmacSecret = aes256GcmDecrypt(
        node.agentHmacSecret,
        this.config.get<string>('ONBOARD_ENC_KEY', ''),
      );
    }
    return this.adapters.forNode({
      id: node.id,
      provider: node.provider,
      agentUrl: node.agentUrl ?? undefined,
      hmacSecret,
    });
  }
}
