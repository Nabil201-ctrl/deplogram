import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn } from 'child_process';
import { aes256GcmDecrypt, AppError, AUTO_BACKUP_PRICE_NGN } from '@nairacloud/common';
import {
  InstanceModel,
  InstanceStatus,
  NodeModel,
  PlanModel,
  PartnerProgramModel,
  PartnerUsageModel,
  SubscriptionModel,
  UsageMetricModel,
  UsageRollupModel,
} from '@nairacloud/mongoose';
import { NotificationsService } from '../notifications/notifications.service';
import { InstancesService } from '../instances/instances.service';
import { subMonth } from '../billing/billing-dates';
import { quotePlan, roundMoney } from '../pricing/pricing.calculator';
import type { PricingLine, PlanQuote } from '../pricing/pricing.types';
import { billableResources, peaksFromSamples } from './resources';
import { paygRatesFromEnv } from './payg-rates';
import { trafficGbFromCumulativeMb } from './traffic';
import { injectRedis } from '../redis/redis.module';
import { Redis } from 'ioredis';

@Injectable()
export class UsageService {
  private readonly logger = new Logger(UsageService.name);

  private static readonly USAGE_THRESHOLD_PCT = 85; // % of plan quota
  private static readonly METRICS_WINDOW_MS = 5 * 60 * 1000; // rolling window avg of recent samples
  private static readonly ALERT_COOLDOWN_MS = 60 * 60 * 1000; // one alert per instance per hour

  constructor(
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    @injectRedis() private readonly redis: Redis,
    @Inject(forwardRef(() => InstancesService))
    private readonly instances: InstancesService,
  ) {}

  /** Public platform PAYG rates (NGN) from .env for the dashboard. */
  paygRates() {
    return paygRatesFromEnv(this.config);
  }

  /** Fleet + nested service health for the usage dashboard panel. */
  health(userId: string) {
    return this.instances.fleetHealth(userId);
  }

  /**
   * Time-bucketed usage series for the dashboard charts.
   * realtime → 1-minute points over last 2m (agent samples ~15s),
   * 24h → hourly, 7d/30d → daily, from raw UsageMetric samples.
   */
  async series(userId: string, range: 'realtime' | '24h' | '7d' | '30d') {
    const instances = await InstanceModel.find({
      userId,
      deletedAt: null,
      status: { $ne: 'DELETED' },
    }).select({ id: 1 });
    const ids = instances.map((i) => i.id);

    const windowMs =
      range === 'realtime'
        ? 2 * 60 * 1000
        : range === '24h'
          ? 24 * 3600 * 1000
          : range === '7d'
            ? 7 * 24 * 3600 * 1000
            : 30 * 24 * 3600 * 1000;
    const since = new Date(Date.now() - windowMs);
    const granularity: 'minute' | 'hour' | 'day' =
      range === 'realtime' ? 'minute' : range === '24h' ? 'hour' : 'day';

    if (ids.length === 0) {
      return {
        range,
        granularity,
        averages: {
          cpuPct: 0,
          ramMb: 0,
          diskGb: 0,
          networkMb: 0,
          networkInMb: 0,
          networkOutMb: 0,
          diskIoMb: 0,
          pids: 0,
        },
        points: [] as Array<{
          label: string;
          periodStart: string;
          instanceId: string;
          cpuPct: number;
          ramMb: number;
          diskGb: number;
          networkMb: number;
          networkInMb?: number;
          networkOutMb?: number;
          diskIoMb?: number;
          pids?: number;
          samples: number;
        }>,
      };
    }

    const dateTrunc = {
      $dateTrunc: { date: '$timestamp', unit: granularity },
    };

    const buckets = await UsageMetricModel.aggregate<{
      _id: { periodStart: Date; instanceId: string };
      cpuPct: number;
      ramMb: number;
      diskGb: number;
      networkMb: number;
      networkInMb?: number;
      networkOutMb?: number;
      diskIoMb?: number;
      pids?: number;
      samples: number;
    }>([
      { $match: { instanceId: { $in: ids }, timestamp: { $gte: since } } },
      {
        $group: {
          _id: { periodStart: dateTrunc, instanceId: '$instanceId' },
          cpuPct: { $avg: '$cpuPct' },
          ramMb: { $avg: '$ramMb' },
          diskGb: { $avg: '$diskGb' },
          networkMb: { $avg: '$networkMb' },
          networkInMb: { $avg: '$networkInMb' },
          networkOutMb: { $avg: '$networkOutMb' },
          diskIoMb: { $avg: '$diskIoMb' },
          pids: { $avg: '$pids' },
          samples: { $sum: 1 },
        },
      },
      { $sort: { '_id.periodStart': 1 } },
    ]);

    // Build a flat timeline with per-instance buckets so the UI can switch
    // between "all instances" and per-instance breakdown without a second call.
    const byInstance = new Map<string, Map<string, (typeof buckets)[0]>>();
    for (const b of buckets) {
      const iid = b._id.instanceId;
      const iso = new Date(b._id.periodStart).toISOString();
      if (!byInstance.has(iid)) byInstance.set(iid, new Map());
      byInstance.get(iid)!.set(iso, b);
    }

    // Emit a full timeline so switching ranges always changes the number of
    // bars even when samples only cover part of the window.
    const points: Array<{
      label: string;
      periodStart: string;
      instanceId: string;
      cpuPct: number;
      ramMb: number;
      diskGb: number;
      networkMb: number;
      networkInMb?: number;
      networkOutMb?: number;
      diskIoMb?: number;
      pids?: number;
      samples: number;
    }> = [];
    const stepMs =
      granularity === 'minute'
        ? 60 * 1000
        : granularity === 'hour'
          ? 3600 * 1000
          : 24 * 3600 * 1000;
    const cursor = new Date(since);
    if (granularity === 'minute') {
      cursor.setUTCSeconds(0, 0);
    } else if (granularity === 'hour') {
      cursor.setUTCMinutes(0, 0, 0);
    } else {
      cursor.setUTCHours(0, 0, 0, 0);
    }
    const end = Date.now();
    while (cursor.getTime() <= end) {
      const iso = cursor.toISOString();
      const hh = String(cursor.getUTCHours()).padStart(2, '0');
      const mm = String(cursor.getUTCMinutes()).padStart(2, '0');
      const mon = cursor.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
      const day = cursor.getUTCDate();
      const label =
        granularity === 'minute' || granularity === 'hour' ? `${hh}:${mm} UTC` : `${mon} ${day}`;
      for (const iid of ids) {
        const b = byInstance.get(iid)?.get(iso);
        points.push({
          label,
          periodStart: iso,
          instanceId: iid,
          cpuPct: Math.round((b?.cpuPct ?? 0) * 100) / 100,
          ramMb: Math.round(b?.ramMb ?? 0),
          diskGb: Math.round((b?.diskGb ?? 0) * 100) / 100,
          networkMb: Math.round((b?.networkMb ?? 0) * 100) / 100,
          networkInMb: Math.round((b?.networkInMb ?? 0) * 100) / 100,
          networkOutMb: Math.round((b?.networkOutMb ?? 0) * 100) / 100,
          diskIoMb: Math.round((b?.diskIoMb ?? 0) * 100) / 100,
          pids: Math.round(b?.pids ?? 0),
          samples: b?.samples ?? 0,
        });
      }
      cursor.setTime(cursor.getTime() + stepMs);
    }

    const sampled = points.filter((p) => p.samples > 0);
    const uniqSampled = new Set(sampled.map((p) => `${p.instanceId}|${p.periodStart}`));
    const uniqSampleCount = uniqSampled.size;
    const avgOf = (sel: (p: (typeof points)[0]) => number) =>
      uniqSampleCount === 0 ? 0 : sampled.reduce((a, p) => a + sel(p), 0) / uniqSampleCount;

    return {
      range,
      granularity,
      averages: {
        cpuPct: Math.round(avgOf((p) => p.cpuPct) * 100) / 100,
        ramMb: Math.round(avgOf((p) => p.ramMb)),
        diskGb: Math.round(avgOf((p) => p.diskGb) * 1000) / 1000,
        networkMb: Math.round(avgOf((p) => p.networkMb) * 100) / 100,
        networkInMb: Math.round(avgOf((p) => p.networkInMb ?? 0) * 100) / 100,
        networkOutMb: Math.round(avgOf((p) => p.networkOutMb ?? 0) * 100) / 100,
        diskIoMb: Math.round(avgOf((p) => p.diskIoMb ?? 0) * 100) / 100,
        pids: Math.round(avgOf((p) => p.pids ?? 0)),
      },
      points,
    };
  }


  /**
   * Reconcile a Deplogram workspace against the single platform partner
   * billing principal. The monthly row is an idempotent snapshot keyed by
   * partner + workspace + month; it is a chargeback record, not a payment.
   */
  async reconcilePlatformWorkspace(input: {
    workspaceId: string;
    organizationId: string;
    partnerId: string;
  }) {
    const periodStart = new Date();
    periodStart.setUTCDate(1);
    periodStart.setUTCHours(0, 0, 0, 0);

    const instances = await InstanceModel.find({
      platformWorkspaceId: input.workspaceId,
      platformLegacyOrganizationId: input.organizationId,
      partnerId: input.partnerId,
      deletedAt: null,
      status: { $ne: InstanceStatus.DELETED },
    }).select('_id planId status');

    const ids = instances.map((instance) => String(instance.id));
    const [plans, metrics, partner] = await Promise.all([
      instances.length
        ? PlanModel.find({ _id: { $in: [...new Set(instances.map((item) => item.planId))] } })
        : [],
      ids.length
        ? UsageMetricModel.aggregate([
            { $match: { instanceId: { $in: ids }, timestamp: { $gte: periodStart } } },
            {
              $group: {
                _id: '$instanceId',
                cpuPct: { $avg: '$cpuPct' },
                ramMb: { $max: '$ramMb' },
                diskGb: { $max: '$diskGb' },
                networkMb: { $max: '$networkMb' },
                samples: { $sum: 1 },
              },
            },
          ])
        : [],
      PartnerProgramModel.findOne({ _id: input.partnerId, isActive: true }),
    ]);
    if (!partner) throw new AppError('PLATFORM_BILLING_UNAVAILABLE', 'Deplogram billing principal is not active.', 503);

    const planById = new Map(plans.map((plan) => [String(plan.id), plan]));
    const metricById = new Map(metrics.map((metric: any) => [String(metric._id), metric]));
    const items = instances.map((instance) => {
      const plan = planById.get(String(instance.planId));
      const metric = metricById.get(String(instance.id));
      const rateCard = partner.rateCard as unknown as Map<string, number> | undefined;
      const unitPriceNgn = plan
        ? (rateCard?.get?.(String(plan.slug)) ?? Math.round(plan.priceNgn * (1 - partner.wholesaleDiscount)))
        : 0;
      return {
        instanceId: String(instance.id),
        status: instance.status,
        planId: String(instance.planId),
        plan: plan?.name ?? plan?.slug ?? 'Unknown plan',
        unitPriceNgn,
        usage: metric ? {
          averageCpuPct: Math.round((metric.cpuPct ?? 0) * 100) / 100,
          peakRamMb: Math.round(metric.ramMb ?? 0),
          peakDiskGb: Math.round((metric.diskGb ?? 0) * 100) / 100,
          latestNetworkMb: Math.round((metric.networkMb ?? 0) * 100) / 100,
          samples: metric.samples ?? 0,
        } : { averageCpuPct: 0, peakRamMb: 0, peakDiskGb: 0, latestNetworkMb: 0, samples: 0 },
      };
    });
    const totals = {
      instances: items.length,
      running: items.filter((item) => item.status === InstanceStatus.RUNNING).length,
      samples: items.reduce((sum, item) => sum + item.usage.samples, 0),
      estimatedMonthlyNgn: items.reduce((sum, item) => sum + item.unitPriceNgn, 0),
    };
    await PartnerUsageModel.findOneAndUpdate(
      {
        partnerId: input.partnerId,
        workspaceId: input.workspaceId,
        period: 'monthly',
        periodStart,
      },
      {
        $set: {
          instanceCount: totals.instances,
          instancesBilled: totals.instances,
          cpuPct: items.length ? items.reduce((sum, item) => sum + item.usage.averageCpuPct, 0) / items.length : 0,
          ramMb: items.reduce((max, item) => Math.max(max, item.usage.peakRamMb), 0),
          diskGb: items.reduce((max, item) => Math.max(max, item.usage.peakDiskGb), 0),
          networkMb: items.reduce((max, item) => Math.max(max, item.usage.latestNetworkMb), 0),
          samples: totals.samples,
          totalNgn: totals.estimatedMonthlyNgn,
          platformLegacyOrganizationId: input.organizationId,
          currency: 'NGN',
          // Store the exact plan/rate-card snapshot used for this estimate so
          // Deplogram can explain and audit the wholesale amount later.
          lineItems: items.map((item) => ({
            instanceId: item.instanceId,
            planId: item.planId,
            plan: item.plan,
            status: item.status,
            unitPriceNgn: item.unitPriceNgn,
            usage: item.usage,
          })),
          updatedAt: new Date(),
        },
        $setOnInsert: { partnerId: input.partnerId, workspaceId: input.workspaceId, period: 'monthly', periodStart },
      },
      { upsert: true, new: true },
    );
    return {
      workspaceId: input.workspaceId,
      billingPrincipalId: input.partnerId,
      period: { start: periodStart.toISOString(), asOf: new Date().toISOString() },
      totals,
      items,
    };
  }

  async summary(userId: string) {
    const instances = await InstanceModel.find({
      userId,
      deletedAt: null,
      status: { $ne: 'DELETED' },
    });
    const planIds = [...new Set(instances.map((i) => i.planId).filter(Boolean))];
    const plans = planIds.length ? await PlanModel.find({ _id: { $in: planIds } }) : [];
    const planById = new Map<string, any>(plans.map((p) => [p.id, p]));

    const nodeIds = [...new Set(instances.map((i) => i.nodeId).filter(Boolean))];
    const nodes = nodeIds.length ? await NodeModel.find({ _id: { $in: nodeIds } }) : [];
    const nodeById = new Map<string, any>(nodes.map((n) => [n.id, n]));

    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const avgRows = await UsageMetricModel.aggregate([
      { $match: { instanceId: { $in: instances.map((i) => i.id) }, timestamp: { $gte: since } } },
      {
        $group: {
          _id: '$instanceId',
          cpuPct: { $avg: '$cpuPct' },
          ramMb: { $avg: '$ramMb' },
          diskGb: { $avg: '$diskGb' },
          networkMb: { $avg: '$networkMb' },
          networkInMb: { $avg: '$networkInMb' },
          networkOutMb: { $avg: '$networkOutMb' },
          diskIoMb: { $avg: '$diskIoMb' },
          pids: { $avg: '$pids' },
        },
      },
    ]);
    const rollup = avgRows.map((r) => ({
      instanceId: r._id,
      _avg: {
        cpuPct: r.cpuPct,
        ramMb: r.ramMb,
        diskGb: r.diskGb,
        networkMb: r.networkMb,
        networkInMb: r.networkInMb,
        networkOutMb: r.networkOutMb,
        diskIoMb: r.diskIoMb,
        pids: r.pids,
      },
    }));
    return {
      instanceCount: instances.length,
      last24h: rollup,
      instances: instances.map((i) => {
        const p = planById.get(i.planId);
        const node = i.nodeId ? nodeById.get(i.nodeId) : null;
        return {
          id: i.id,
          hostname: i.hostname,
          plan: p?.name ?? '',
          planDetails: p
            ? {
                cpu: p.cpu,
                ramMb: p.ramMb,
                storageGb: p.storageGb,
                priceNgn: p.priceNgn,
                includedActiveUsers: p.includedActiveUsers ?? 0,
                includedTrafficGb: p.includedTrafficGb ?? 0,
                perActiveUserNgn: p.perActiveUserNgn ?? 0,
                perTrafficGbNgn: p.perTrafficGbNgn ?? 0,
              }
            : null,
          status: i.status,
          ip: i.ip ?? '',
          sshPort: i.sshPort ?? 22,
          image: i.image ?? '',
          region: node?.region || 'Lagos (LOS-1)',
          activeUsersCount: i.activeUsersCount ?? 0,
          activeUsersUpdatedAt: i.activeUsersUpdatedAt ?? null,
          createdAt: i.createdAt,
          updatedAt: i.updatedAt,
        };
      }),
    };
  }

  async history(userId: string, months: number) {
    const since = new Date();
    since.setMonth(since.getMonth() - months);
    const instances = await InstanceModel.find({ userId }).select({ id: 1 });
    const ids = instances.map((i) => i.id);

    const daily = await UsageRollupModel.find({
      instanceId: { $in: ids },
      period: 'daily',
      periodStart: { $gte: since },
    }).sort({ periodStart: 1 });
    if (daily.length > 0) return daily;

    // Rollup job currently writes hourly buckets. Aggregate those into daily
    // rows so /dashboard/usage charts have data without waiting for a separate
    // daily job. Same shape as UsageRollup daily documents.
    const hourly = await UsageRollupModel.find({
      instanceId: { $in: ids },
      period: 'hourly',
      periodStart: { $gte: since },
    }).sort({ periodStart: 1 });
    if (hourly.length > 0) {
      return this.aggregateHourlyToDaily(hourly);
    }

    // Cold start: derive daily points straight from raw samples so a freshly
    // instrumented account still sees charts before the first hourly rollup.
    const raw = await UsageMetricModel.find({
      instanceId: { $in: ids },
      timestamp: { $gte: since },
    }).sort({ timestamp: 1 });
    return this.aggregateMetricsToDaily(raw);
  }

  private aggregateHourlyToDaily(
    rows: Array<{
      instanceId: string;
      periodStart: Date;
      avgCpuPct: number;
      avgRamMb: number;
      avgDiskGb: number;
      avgNetworkMb: number;
      samples: number;
    }>,
  ) {
    type Acc = {
      instanceId: string;
      periodStart: Date;
      cpu: number[];
      ram: number[];
      disk: number[];
      network: number[];
      samples: number;
    };
    const buckets = new Map<string, Acc>();
    for (const r of rows) {
      const day = new Date(r.periodStart);
      day.setUTCHours(0, 0, 0, 0);
      const key = `${r.instanceId}|${day.toISOString()}`;
      const acc = buckets.get(key) ?? {
        instanceId: r.instanceId,
        periodStart: day,
        cpu: [],
        ram: [],
        disk: [],
        network: [],
        samples: 0,
      };
      acc.cpu.push(r.avgCpuPct ?? 0);
      acc.ram.push(r.avgRamMb ?? 0);
      acc.disk.push(r.avgDiskGb ?? 0);
      acc.network.push(r.avgNetworkMb ?? 0);
      acc.samples += r.samples ?? 0;
      buckets.set(key, acc);
    }
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    return [...buckets.values()]
      .map((b) => ({
        id: `${b.instanceId}-${b.periodStart.toISOString()}`,
        instanceId: b.instanceId,
        period: 'daily',
        periodStart: b.periodStart,
        avgCpuPct: mean(b.cpu),
        avgRamMb: mean(b.ram),
        avgDiskGb: mean(b.disk),
        avgNetworkMb: mean(b.network),
        samples: b.samples,
      }))
      .sort((a, b) => a.periodStart.getTime() - b.periodStart.getTime());
  }

  private aggregateMetricsToDaily(
    rows: Array<{
      instanceId: string;
      timestamp: Date;
      cpuPct: number;
      ramMb: number;
      diskGb: number;
      networkMb: number;
    }>,
  ) {
    type Acc = {
      instanceId: string;
      periodStart: Date;
      cpu: number[];
      ram: number[];
      disk: number[];
      network: number[];
    };
    const buckets = new Map<string, Acc>();
    for (const r of rows) {
      const day = new Date(r.timestamp);
      day.setUTCHours(0, 0, 0, 0);
      const key = `${r.instanceId}|${day.toISOString()}`;
      const acc = buckets.get(key) ?? {
        instanceId: r.instanceId,
        periodStart: day,
        cpu: [],
        ram: [],
        disk: [],
        network: [],
      };
      acc.cpu.push(r.cpuPct ?? 0);
      acc.ram.push(r.ramMb ?? 0);
      acc.disk.push(r.diskGb ?? 0);
      acc.network.push(r.networkMb ?? 0);
      buckets.set(key, acc);
    }
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    return [...buckets.values()]
      .map((b) => ({
        id: `${b.instanceId}-${b.periodStart.toISOString()}`,
        instanceId: b.instanceId,
        period: 'daily',
        periodStart: b.periodStart,
        avgCpuPct: mean(b.cpu),
        avgRamMb: mean(b.ram),
        avgDiskGb: mean(b.disk),
        avgNetworkMb: mean(b.network),
        samples: b.cpu.length,
      }))
      .sort((a, b) => a.periodStart.getTime() - b.periodStart.getTime());
  }

  async ingest(
    instanceId: string,
    sample: {
      cpuPct: number;
      ramMb: number;
      diskGb: number;
      networkMb: number;
      networkInMb?: number;
      networkOutMb?: number;
      diskIoMb?: number;
      pids?: number;
    },
  ) {
    await UsageMetricModel.create({ instanceId, ...sample });
    void this.checkUsageThresholds();
  }

  /**
   * Per-instance usage check against the plan quota. Runs after every metric
   * push (metrics come in every ~15s from the agent) so a user near their own
   * instance limit is warned promptly. Only concerns the user's own instance —
   * never node- or cluster-level capacity. One alert per instance per hour.
   */
  async checkUsageThresholds(): Promise<void> {
    const now = Date.now();
    const since = new Date(now - UsageService.METRICS_WINDOW_MS);

    const instances = await InstanceModel.find({
      status: { $in: [InstanceStatus.RUNNING, InstanceStatus.BOOTING] },
      deletedAt: null,
      planId: { $ne: null, $exists: true },
    })
      .select('_id planId hostname userId')
      .lean();

    for (const inst of instances) {
      try {
        const plan = (await PlanModel.findById(inst.planId)
          .select('cpu ramMb storageGb')
          .lean()) as unknown as { cpu?: number; ramMb?: number; storageGb?: number } | null;
        if (!plan) continue;

        if (!plan.cpu || !plan.ramMb || !plan.storageGb) continue;

        // `inst` is a lean doc, so the `id` virtual is absent — use the raw _id.
        const instId = String((inst as { _id?: unknown })._id ?? (inst as { id?: unknown }).id);
        const m = await UsageMetricModel.aggregate([
          { $match: { instanceId: instId, timestamp: { $gte: since } } },
          { $sort: { timestamp: 1 } },
          { $limit: 3 },
          {
            $group: {
              _id: null,
              cpuPct: { $avg: '$cpuPct' },
              ramMb: { $avg: '$ramMb' },
              diskGb: { $avg: '$diskGb' },
            },
          },
        ]).limit(1);

        const agg = m[0];
        if (!agg) continue;

        // Agent already normalizes cpuPct to 0–100% of the instance's allocated
        // vCPUs. RAM/disk are absolute used units against the plan quota.
        const cpuPct = agg.cpuPct ? Math.min(100, agg.cpuPct) : 0;
        const ramPct = plan.ramMb && agg.ramMb ? (agg.ramMb / plan.ramMb) * 100 : 0;
        const diskPct = plan.storageGb && agg.diskGb ? (agg.diskGb / plan.storageGb) * 100 : 0;

        const hot =
          cpuPct >= UsageService.USAGE_THRESHOLD_PCT
            ? { resource: 'cpu' as const, pct: cpuPct, used: agg.cpuPct, quota: plan.cpu }
            : ramPct >= UsageService.USAGE_THRESHOLD_PCT
              ? { resource: 'ram' as const, pct: ramPct, used: agg.ramMb, quota: plan.ramMb }
              : diskPct >= UsageService.USAGE_THRESHOLD_PCT
                ? {
                    resource: 'disk' as const,
                    pct: diskPct,
                    used: agg.diskGb,
                    quota: plan.storageGb,
                  }
                : null;

        if (!hot) continue;

        // Detect a noisy-neighbor effect: the node sharing this instance is
        // itself under heavy load, or the agent observes usage on the node that
        // we did not allocate to our own instances — meaning another workload
        // may be competing for CPU / disk I/O / network with this one.
        let noisyNeighbor = false;
        if (inst.nodeId) {
          try {
            const node = (await NodeModel.findById(inst.nodeId)
              .select('totalRamMb allocatedRamMb')
              .lean()) as unknown as any;
            if (node) {
              const meta: any = node.lastHeartbeatMeta || {};
              const observed = meta.usedRamMb ?? meta.ramUsedMb ?? 0;
              const allocated = node.allocatedRamMb ?? 0;
              const nodeRamPct = node.totalRamMb ? (observed / node.totalRamMb) * 100 : 0;
              const unattributed = observed - allocated;
              noisyNeighbor = nodeRamPct > 85 || unattributed > 0.15 * node.totalRamMb;
            }
          } catch (err) {
            this.logger.error(
              `noisy-neighbor check failed for instance ${inst.id}: ${(err as Error).message}`,
            );
          }
        }

        const key = `usage:threshold:alert:${inst.id}`;
        const cooldown = (await this.redis.get(key)) as string | null;
        if (cooldown && now - parseInt(cooldown, 10) < UsageService.ALERT_COOLDOWN_MS) continue;
        await this.redis.set(
          key,
          String(now),
          'EX',
          Math.ceil(UsageService.ALERT_COOLDOWN_MS / 1000),
        );

        await this.notifications.usageThresholdExceeded({
          userId: inst.userId,
          instanceHostname: inst.hostname ?? '—',
          resource: hot.resource,
          usagePct: Math.round(hot.pct),
          used: hot.used,
          quota: hot.quota,
          noisyNeighbor,
        });
      } catch (err) {
        this.logger.error(
          `usage threshold check failed for instance ${inst.id}: ${(err as Error).message}`,
        );
      }
    }
  }

  /**
   * Period network traffic in GB from raw docker Net I/O samples.
   * Docker counters are cumulative since container start and reset on restart;
   * we sum positive deltas (and the post-reset value) over [from, to).
   */
  async periodTrafficGb(instanceId: string, from: Date, to: Date): Promise<number> {
    const samples = await UsageMetricModel.find({
      instanceId,
      timestamp: { $gte: from, $lt: to },
    })
      .select({ networkMb: 1, timestamp: 1 })
      .sort({ timestamp: 1 })
      .lean();

    return trafficGbFromCumulativeMb(samples as { networkMb?: number | null }[]);
  }

  /**
   * Peak CPU / RAM / disk observed in [from, to).
   * cpuPct is relative to the instance's allocated vCPUs.
   */
  async periodResourcePeaks(instanceId: string, from: Date, to: Date, allocatedCpu: number) {
    const samples = await UsageMetricModel.find({
      instanceId,
      timestamp: { $gte: from, $lt: to },
    })
      .select({ cpuPct: 1, ramMb: 1, diskGb: 1 })
      .lean();
    return peaksFromSamples(
      samples as { cpuPct?: number | null; ramMb?: number | null; diskGb?: number | null }[],
      allocatedCpu,
    );
  }

  /**
   * Rank up billed allocation above the plan without changing planId.
   * Values are totals (not deltas) and must be ≥ the plan size.
   */
  async rankUpResources(
    userId: string,
    instanceId: string,
    input: { cpu?: number; ramMb?: number; storageGb?: number },
  ) {
    const instance = await InstanceModel.findOne({
      _id: instanceId,
      userId,
      deletedAt: null,
    });
    if (!instance) throw new AppError('NOT_FOUND', 'Instance not found', 404);
    const plan = await PlanModel.findOne({ _id: instance.planId });
    if (!plan) throw new AppError('NOT_FOUND', 'Plan not found', 404);

    if (input.cpu == null && input.ramMb == null && input.storageGb == null) {
      throw new AppError('BAD_REQUEST', 'Provide cpu, ramMb, and/or storageGb', 400);
    }

    const nextCpu = input.cpu != null ? input.cpu : (instance.allocatedCpu ?? plan.cpu);
    const nextRamMb = input.ramMb != null ? input.ramMb : (instance.allocatedRamMb ?? plan.ramMb);
    const nextStorageGb =
      input.storageGb != null ? input.storageGb : (instance.allocatedStorageGb ?? plan.storageGb);

    if (nextCpu < plan.cpu) {
      throw new AppError('BAD_REQUEST', `cpu must be ≥ plan size (${plan.cpu} vCPU)`, 400);
    }
    if (nextRamMb < plan.ramMb) {
      throw new AppError('BAD_REQUEST', `ramMb must be ≥ plan size (${plan.ramMb} MB)`, 400);
    }
    if (nextStorageGb < plan.storageGb) {
      throw new AppError(
        'BAD_REQUEST',
        `storageGb must be ≥ plan size (${plan.storageGb} GB)`,
        400,
      );
    }

    const updatedAt = new Date();
    await InstanceModel.updateOne(
      { _id: instanceId },
      {
        $set: {
          allocatedCpu: nextCpu,
          allocatedRamMb: nextRamMb,
          allocatedStorageGb: nextStorageGb,
          updatedAt,
        },
      },
    );

    const billable = billableResources({
      planCpu: plan.cpu,
      planRamGb: plan.ramMb / 1024,
      planStorageGb: plan.storageGb,
      peak: { cpu: 0, ramGb: 0, storageGb: 0, samples: 0 },
      allocatedCpu: nextCpu,
      allocatedRamMb: nextRamMb,
      allocatedStorageGb: nextStorageGb,
    });
    const quote = quotePlan(plan.toJSON() as Parameters<typeof quotePlan>[0], {
      cpu: billable.cpu,
      ramGb: billable.ramGb,
      storageGb: billable.storageGb,
    });

    return {
      instanceId,
      allocatedCpu: nextCpu,
      allocatedRamMb: nextRamMb,
      allocatedStorageGb: nextStorageGb,
      updatedAt: updatedAt.toISOString(),
      estimate: {
        lines: quote.lines,
        totalNgn: quote.totalNgn,
        overage: quote.overage,
      },
    };
  }

  /**
   * Customer-reported monthly active users for metered billing.
   * Accepts session auth (dashboard) or API key via CombinedAuthGuard.
   */
  async reportActiveUsers(userId: string, instanceId: string, activeUsers: number) {
    if (!Number.isFinite(activeUsers) || activeUsers < 0 || activeUsers > 10_000_000) {
      throw new AppError('BAD_REQUEST', 'activeUsers must be between 0 and 10,000,000', 400);
    }
    const count = Math.floor(activeUsers);
    const instance = await InstanceModel.findOne({
      _id: instanceId,
      userId,
      deletedAt: null,
    });
    if (!instance) throw new AppError('NOT_FOUND', 'Instance not found', 404);

    const updatedAt = new Date();
    await InstanceModel.updateOne(
      { _id: instanceId },
      { $set: { activeUsersCount: count, activeUsersUpdatedAt: updatedAt, updatedAt } },
    );
    return {
      instanceId,
      activeUsersCount: count,
      activeUsersUpdatedAt: updatedAt.toISOString(),
    };
  }

  /**
   * Daily estimated NGN cost for PAYG instances over the last `days`.
   * Resource-only: plan base prorated + peak CPU/RAM + egress overages.
   * Active-user counts are ignored.
   */
  async paygCostSeries(userId: string, days = 30) {
    const rates = paygRatesFromEnv(this.config);
    const dayCount = Math.min(90, Math.max(7, Math.floor(days) || 30));
    const instances = await InstanceModel.find({
      userId,
      payAsYouGoEnabled: true,
      deletedAt: null,
      status: { $ne: 'DELETED' },
    });

    if (instances.length === 0) {
      return {
        enabled: false,
        days: dayCount,
        rates,
        points: [] as Array<{
          date: string;
          totalNgn: number;
          baseNgn: number;
          overageNgn: number;
        }>,
      };
    }

    const plans = await PlanModel.find({
      _id: { $in: instances.map((i) => i.planId) },
    });
    const planById = new Map(plans.map((p) => [p.id, p]));

    const end = new Date();
    end.setUTCHours(0, 0, 0, 0);
    end.setUTCDate(end.getUTCDate() + 1); // exclusive end = start of tomorrow
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - dayCount);

    const ids = instances.map((i) => i.id);
    const samples = await UsageMetricModel.find({
      instanceId: { $in: ids },
      timestamp: { $gte: start, $lt: end },
    })
      .select({ instanceId: 1, timestamp: 1, cpuPct: 1, ramMb: 1, diskGb: 1, networkMb: 1 })
      .sort({ timestamp: 1 })
      .lean();

    type DayBucket = {
      samples: Array<{ cpuPct?: number | null; ramMb?: number | null; diskGb?: number | null }>;
      network: Array<{ networkMb?: number | null }>;
    };
    const byInstanceDay = new Map<string, DayBucket>();
    for (const row of samples) {
      const day = new Date(row.timestamp as Date);
      day.setUTCHours(0, 0, 0, 0);
      const key = `${row.instanceId}|${day.toISOString().slice(0, 10)}`;
      const bucket = byInstanceDay.get(key) ?? { samples: [], network: [] };
      bucket.samples.push(row as { cpuPct?: number | null; ramMb?: number | null; diskGb?: number | null });
      bucket.network.push(row as { networkMb?: number | null });
      byInstanceDay.set(key, bucket);
    }

    // Per-instance daily traffic and the set of days the instance was alive
    // (created at or before the day, and not yet deleted). Days outside the
    // alive window contribute zero so the chart never charges for time before
    // creation or after deletion.
    const instanceDailyTraffic = new Map<string, Map<string, number>>();
    const instanceAliveDays = new Map<string, number>();
    for (const instance of instances) {
      const plan = planById.get(instance.planId);
      if (!plan || !(plan.priceNgn > 0)) continue;
      const created = instance.createdAt ? new Date(instance.createdAt) : start;
      const deleted = instance.deletedAt ? new Date(instance.deletedAt) : null;
      const trafficByDay = new Map<string, number>();
      let aliveDays = 0;
      for (let i = 0; i < dayCount; i++) {
        const day = new Date(start);
        day.setUTCDate(start.getUTCDate() + i);
        const dayStart = day.getTime();
        const dayEnd = dayStart + 24 * 3600 * 1000;
        const alive = created.getTime() < dayEnd && (!deleted || deleted.getTime() > dayStart);
        if (!alive) continue;
        aliveDays += 1;
        const dateKey = day.toISOString().slice(0, 10);
        const bucket = byInstanceDay.get(`${instance.id}|${dateKey}`);
        trafficByDay.set(dateKey, bucket ? trafficGbFromCumulativeMb(bucket.network) : 0);
      }
      if (aliveDays > 0) {
        instanceDailyTraffic.set(instance.id, trafficByDay);
        instanceAliveDays.set(instance.id, aliveDays);
      }
    }

    // Monthly egress overage per instance using the same formula as the
    // renewal (max(0, total traffic - prorated included allowance)), then
    // allocate that overage across alive days proportional to daily traffic so
    // the daily chart sums to exactly what the renewal would charge.
    const instanceEgressShare = new Map<string, Map<string, number>>();
    for (const [instanceId, trafficByDay] of instanceDailyTraffic) {
      const totalTraffic = [...trafficByDay.values()].reduce((a, b) => a + b, 0);
      const aliveDays = instanceAliveDays.get(instanceId) ?? 1;
      const proratedIncluded = (rates.includedTrafficGb * aliveDays) / dayCount;
      const overage = Math.max(0, totalTraffic - proratedIncluded);
      const share = new Map<string, number>();
      if (totalTraffic > 0 && overage > 0) {
        for (const [dateKey, traffic] of trafficByDay) {
          share.set(dateKey, roundMoney((overage * traffic) / totalTraffic));
        }
      }
      instanceEgressShare.set(instanceId, share);
    }

    const points: Array<{
      date: string;
      totalNgn: number;
      baseNgn: number;
      overageNgn: number;
    }> = [];

    for (let i = 0; i < dayCount; i++) {
      const day = new Date(start);
      day.setUTCDate(start.getUTCDate() + i);
      const dateKey = day.toISOString().slice(0, 10);
      let baseNgn = 0;
      let overageNgn = 0;

      for (const instance of instances) {
        const plan = planById.get(instance.planId);
        if (!plan || !(plan.priceNgn > 0)) continue;
        const trafficByDay = instanceDailyTraffic.get(instance.id);
        if (!trafficByDay || !trafficByDay.has(dateKey)) continue; // not alive this day

        const planCpu = plan.cpu > 0 ? plan.cpu : 1;
        const planRamGb = plan.ramMb / 1024;
        const allocCpu =
          typeof instance.allocatedCpu === 'number' && instance.allocatedCpu > 0
            ? instance.allocatedCpu
            : planCpu;

        baseNgn += plan.priceNgn / 30;

        const bucket = byInstanceDay.get(`${instance.id}|${dateKey}`);
        const peak = bucket ? peaksFromSamples(bucket.samples, allocCpu) : { cpu: 0, ramGb: 0, storageGb: 0, samples: 0 };
        const billable = billableResources({
          planCpu,
          planRamGb,
          planStorageGb: plan.storageGb,
          peak,
          peakOnly: true,
        });
        const extraCpu = Math.max(0, billable.cpu - planCpu);
        const extraRamGb = Math.max(0, billable.ramGb - planRamGb);

        overageNgn += extraCpu * rates.perExtraCpuNgn + extraRamGb * rates.perExtraRamGbNgn;
        overageNgn += (instanceEgressShare.get(instance.id)?.get(dateKey) ?? 0) * rates.perTrafficGbNgn;
      }

      points.push({
        date: dateKey,
        totalNgn: roundMoney(baseNgn + overageNgn),
        baseNgn: roundMoney(baseNgn),
        overageNgn: roundMoney(overageNgn),
      });
    }

    return { enabled: true, days: dayCount, rates, points };
  }

  /**
   * Upcoming renewal estimate: plan base + peak CPU/RAM + egress overages when PAYG is on.
   * Resource usage only — active-user counts are not billed on PAYG.
   */
  async billingEstimate(userId: string) {
    const subs = await SubscriptionModel.find({
      userId,
      status: { $in: ['ACTIVE', 'GRACE'] },
    }).sort({ nextBillingDate: 1 });

    const items = [];
    for (const sub of subs) {
      const quoted = await this.quoteSubscriptionRenewal(sub, {
        asOf: new Date(),
      });
      if (!quoted) continue;
      const {
        plan,
        instance,
        quote,
        trafficGb,
        activeUsers,
        periodStart,
        periodEnd,
        peak,
        billable,
      } = quoted;

      items.push({
        subscriptionId: sub.id,
        instanceId: instance.id,
        hostname: instance.hostname,
        status: sub.status,
        payAsYouGoEnabled: Boolean(instance.payAsYouGoEnabled),
        autoBackupEnabled: Boolean(instance.autoBackupEnabled),
        nextBillingDate: periodEnd.toISOString(),
        periodStart: periodStart.toISOString(),
        periodEnd: periodEnd.toISOString(),
        usage: {
          activeUsers,
          activeUsersUpdatedAt: instance.activeUsersUpdatedAt
            ? new Date(instance.activeUsersUpdatedAt).toISOString()
            : null,
          trafficGb,
          peak,
          billable,
          planIncluded: {
            cpu: plan.cpu,
            ramGb: roundMoney(plan.ramMb / 1024),
            storageGb: plan.storageGb,
          },
        },
        quote: {
          plan: quote.plan,
          included: quote.included,
          overage: quote.overage,
          lines: quote.lines,
          totalNgn: quote.totalNgn,
          warnings: quote.warnings,
        },
      });
    }

    const totalNgn = roundMoney(items.reduce((sum, item) => sum + item.quote.totalNgn, 0));
    return { items, totalNgn, rates: paygRatesFromEnv(this.config) };
  }

  /**
   * Opt in/out of pay-as-you-go on a paid-plan instance.
   * When on: platform may autoscale CPU/RAM; renewals use .env overage rates.
   * When off: flat plan price only (no peak overage).
   */
  async setPayAsYouGo(userId: string, instanceId: string, enabled: boolean) {
    const instance = await InstanceModel.findOne({
      _id: instanceId,
      userId,
      deletedAt: null,
    });
    if (!instance) throw new AppError('NOT_FOUND', 'Instance not found', 404);
    const plan = await PlanModel.findOne({ _id: instance.planId });
    if (!plan) throw new AppError('NOT_FOUND', 'Plan not found', 404);
    if (enabled && !(plan.priceNgn > 0)) {
      throw new AppError(
        'BAD_STATE',
        'Pay as you go requires a paid plan (Starter or higher)',
        409,
      );
    }

    const updatedAt = new Date();
    const $set: Record<string, unknown> = {
      payAsYouGoEnabled: enabled,
      updatedAt,
    };
    if (!enabled) {
      // Drop live headroom back to the plan floor when leaving PAYG.
      $set.allocatedCpu = plan.cpu;
      $set.allocatedRamMb = plan.ramMb;
      $set.allocatedStorageGb = plan.storageGb;
    } else if (instance.allocatedCpu == null) {
      $set.allocatedCpu = plan.cpu;
      $set.allocatedRamMb = plan.ramMb;
      $set.allocatedStorageGb = plan.storageGb;
    }

    await InstanceModel.updateOne({ _id: instanceId }, { $set });

    if (!enabled) {
      try {
        await this.applyDockerLimits(instanceId, plan.cpu, plan.ramMb);
      } catch (err) {
        this.logger.warn(
          `payg off: docker resize failed for ${instanceId}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    const rates = paygRatesFromEnv(this.config);
    return {
      instanceId,
      payAsYouGoEnabled: enabled,
      allocatedCpu: ($set.allocatedCpu as number | undefined) ?? instance.allocatedCpu ?? plan.cpu,
      allocatedRamMb:
        ($set.allocatedRamMb as number | undefined) ?? instance.allocatedRamMb ?? plan.ramMb,
      rates: {
        perExtraCpuNgn: rates.perExtraCpuNgn,
        perExtraRamGbNgn: rates.perExtraRamGbNgn,
        perTrafficGbNgn: rates.perTrafficGbNgn,
        includedTrafficGb: rates.includedTrafficGb,
      },
      updatedAt: updatedAt.toISOString(),
    };
  }

  /**
   * Renewal quote for one subscription.
   * PAYG off → plan base only.
   * PAYG on → base + .env rates × peak CPU/RAM/egress above the plan floor.
   */
  async quoteSubscriptionRenewal(
    sub: {
      id: string;
      instanceId: string;
      planId: string;
      nextBillingDate: Date;
    },
    opts: { asOf?: Date } = {},
  ) {
    const plan = await PlanModel.findOne({ _id: sub.planId });
    const instance = await InstanceModel.findOne({ _id: sub.instanceId });
    if (!plan || !instance || instance.deletedAt) return null;

    const periodEnd = sub.nextBillingDate;
    const periodStart = subMonth(periodEnd);
    const windowEnd = opts.asOf
      ? new Date(Math.min(opts.asOf.getTime(), periodEnd.getTime()))
      : periodEnd;

    const payg = Boolean(instance.payAsYouGoEnabled);
    const planCpu = plan.cpu > 0 ? plan.cpu : 1;
    const allocForPeak =
      typeof instance.allocatedCpu === 'number' && instance.allocatedCpu > 0
        ? instance.allocatedCpu
        : planCpu;

    const [trafficGb, peak] = await Promise.all([
      this.periodTrafficGb(instance.id, periodStart, windowEnd),
      this.periodResourcePeaks(instance.id, periodStart, windowEnd, allocForPeak),
    ]);
    const activeUsers =
      typeof instance.activeUsersCount === 'number' && Number.isFinite(instance.activeUsersCount)
        ? instance.activeUsersCount
        : 0;

    if (!payg) {
      // Flat plan: ignore peaks and plan meter fields for this renewal path.
      const quote = this.withAutoBackupLine(
        quotePlan(
          {
            ...(plan.toJSON() as Record<string, unknown>),
            perExtraCpuNgn: 0,
            perExtraRamGbNgn: 0,
            perExtraStorageGbNgn: 0,
            perTrafficGbNgn: 0,
            perActiveUserNgn: 0,
          } as Parameters<typeof quotePlan>[0],
          {
            cpu: plan.cpu,
            ramGb: plan.ramMb / 1024,
            storageGb: plan.storageGb,
            trafficGb: 0,
            activeUsers: 0,
          },
        ),
        Boolean(instance.autoBackupEnabled),
      );
      const billable = {
        cpu: plan.cpu,
        ramGb: roundMoney(plan.ramMb / 1024),
        storageGb: plan.storageGb,
      };
      return {
        plan,
        instance,
        quote,
        trafficGb,
        activeUsers,
        periodStart,
        periodEnd,
        peak,
        billable,
        payAsYouGoEnabled: false,
      };
    }

    const rates = paygRatesFromEnv(this.config);
    const billable = billableResources({
      planCpu,
      planRamGb: plan.ramMb / 1024,
      planStorageGb: plan.storageGb,
      peak,
      peakOnly: true,
    });

    const quote = this.withAutoBackupLine(
      quotePlan(
        {
          ...(plan.toJSON() as Record<string, unknown>),
          perExtraCpuNgn: rates.perExtraCpuNgn,
          perExtraRamGbNgn: rates.perExtraRamGbNgn,
          perExtraStorageGbNgn: 0,
          perTrafficGbNgn: rates.perTrafficGbNgn,
          includedTrafficGb: rates.includedTrafficGb,
          perActiveUserNgn: 0,
        } as Parameters<typeof quotePlan>[0],
        {
          activeUsers: 0,
          trafficGb,
          cpu: billable.cpu,
          ramGb: billable.ramGb,
          storageGb: plan.storageGb,
        },
      ),
      Boolean(instance.autoBackupEnabled),
    );

    return {
      plan,
      instance,
      quote,
      trafficGb,
      activeUsers,
      periodStart,
      periodEnd,
      peak,
      billable,
      payAsYouGoEnabled: true,
      rates,
    };
  }

  /** Append the weekly auto-backup add-on line when the instance opted in. */
  private withAutoBackupLine(quote: PlanQuote, enabled: boolean): PlanQuote {
    if (!enabled) return quote;
    const line: PricingLine = {
      code: 'auto_backup',
      label: 'Weekly auto-backup',
      quantity: 1,
      unit: 'month',
      unitPriceNgn: AUTO_BACKUP_PRICE_NGN,
      amountNgn: AUTO_BACKUP_PRICE_NGN,
    };
    const lines = [...quote.lines, line];
    return {
      ...quote,
      lines,
      totalNgn: roundMoney(quote.totalNgn + AUTO_BACKUP_PRICE_NGN),
    };
  }

  /**
   * For PAYG instances under pressure, raise allocated CPU/RAM and apply
   * `docker update` on the node. Billing still uses measured peaks.
   */
  async autoscalePayAsYouGo(): Promise<number> {
    const rates = paygRatesFromEnv(this.config);
    const rows = await InstanceModel.find({
      payAsYouGoEnabled: true,
      deletedAt: null,
      status: InstanceStatus.RUNNING,
    });
    if (rows.length === 0) return 0;

    const since = new Date(Date.now() - 15 * 60 * 1000);
    let scaled = 0;

    for (const instance of rows) {
      const plan = await PlanModel.findOne({ _id: instance.planId });
      if (!plan || !(plan.priceNgn > 0)) continue;

      const samples = await UsageMetricModel.find({
        instanceId: instance.id,
        timestamp: { $gte: since },
      })
        .select({ cpuPct: 1, ramMb: 1 })
        .lean();
      if (samples.length < 3) continue;

      const avgCpu =
        samples.reduce((s, r) => s + (typeof r.cpuPct === 'number' ? r.cpuPct : 0), 0) /
        samples.length;
      const avgRam =
        samples.reduce((s, r) => s + (typeof r.ramMb === 'number' ? r.ramMb : 0), 0) /
        samples.length;

      let nextCpu =
        typeof instance.allocatedCpu === 'number' && instance.allocatedCpu > 0
          ? instance.allocatedCpu
          : plan.cpu;
      let nextRam =
        typeof instance.allocatedRamMb === 'number' && instance.allocatedRamMb > 0
          ? instance.allocatedRamMb
          : plan.ramMb;

      let changed = false;
      if (avgCpu >= rates.autoscaleCpuThreshold && nextCpu < rates.autoscaleCpuMax) {
        nextCpu = Math.min(rates.autoscaleCpuMax, roundMoney(nextCpu + rates.autoscaleCpuStep));
        changed = true;
      }
      const ramHeadroomPct = nextRam > 0 ? (avgRam / nextRam) * 100 : 0;
      if (ramHeadroomPct >= rates.autoscaleRamThreshold && nextRam < rates.autoscaleRamMbMax) {
        nextRam = Math.min(rates.autoscaleRamMbMax, nextRam + rates.autoscaleRamMbStep);
        changed = true;
      }
      if (!changed) continue;
      if (nextCpu < plan.cpu) nextCpu = plan.cpu;
      if (nextRam < plan.ramMb) nextRam = plan.ramMb;

      await InstanceModel.updateOne(
        { _id: instance.id },
        {
          $set: {
            allocatedCpu: nextCpu,
            allocatedRamMb: nextRam,
            updatedAt: new Date(),
          },
        },
      );
      try {
        await this.applyDockerLimits(instance.id, nextCpu, nextRam);
        scaled += 1;
        this.logger.log(
          `payg autoscale ${instance.id} → ${nextCpu} vCPU / ${nextRam} MB (avgCpu=${avgCpu.toFixed(1)} avgRam=${Math.round(avgRam)})`,
        );
      } catch (err) {
        this.logger.warn(
          `payg autoscale docker failed ${instance.id}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    return scaled;
  }

  /** Best-effort live resize via SSH `docker update`. */
  private async applyDockerLimits(instanceId: string, cpu: number, ramMb: number): Promise<void> {
    const instance = (await InstanceModel.findOne({ _id: instanceId }).lean()) as unknown as {
      nodeId?: string;
    } | null;
    if (!instance?.nodeId) return;
    const node = (await NodeModel.findOne({ _id: instance.nodeId }).lean()) as unknown as {
      ip?: string;
      sshPasswordEnc?: string;
    } | null;
    if (!node?.ip || !node.sshPasswordEnc) return;
    const encKey = this.config.get<string>('ONBOARD_ENC_KEY') || '';
    if (!encKey) return;
    const password = aes256GcmDecrypt(node.sshPasswordEnc, encKey);
    const container = `nc-${instanceId}`;
    const swapMb = ramMb + 512;
    const script = `docker update --cpus ${cpu.toFixed(2)} --memory ${ramMb}m --memory-swap ${swapMb}m ${container}`;
    await this.sshOnNode(String(node.ip), password, script);
  }

  private sshOnNode(ip: string, password: string, script: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const escaped = script.replace(/'/g, `'\\''`);
      const child = spawn(
        '/usr/bin/sshpass',
        [
          '-e',
          'ssh',
          '-o',
          'StrictHostKeyChecking=no',
          '-o',
          'ConnectTimeout=15',
          `root@${ip}`,
          `bash -c '${escaped}'`,
        ],
        { env: { ...process.env, SSHPASS: password }, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (c: Buffer) => {
        stdout += c.toString('utf8');
      });
      child.stderr?.on('data', (c: Buffer) => {
        if (stderr.length < 2000) stderr += c.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(stdout);
        else reject(new Error((stderr || stdout || `ssh exit ${code}`).slice(0, 500)));
      });
    });
  }

  async rollupHourly(): Promise<number> {
    const since = new Date(Date.now() - 2 * 3600 * 1000);
    const rows = await UsageMetricModel.find({ timestamp: { $gte: since } });
    const buckets = new Map<string, typeof rows>();
    for (const r of rows) {
      const hour = new Date(r.timestamp);
      hour.setMinutes(0, 0, 0);
      const key = `${r.instanceId}|${hour.toISOString()}`;
      const arr = buckets.get(key) ?? [];
      arr.push(r);
      buckets.set(key, arr);
    }
    let written = 0;
    for (const [key, samples] of buckets) {
      const [instanceId, iso] = key.split('|');
      const periodStart = new Date(iso);
      const avg = (sel: (s: (typeof samples)[0]) => number) =>
        samples.reduce((a, s) => a + sel(s), 0) / samples.length;
      const update = {
        avgCpuPct: avg((s) => s.cpuPct),
        avgRamMb: avg((s) => s.ramMb),
        avgDiskGb: avg((s) => s.diskGb),
        avgNetworkMb: avg((s) => s.networkMb),
        samples: samples.length,
      };
      await UsageRollupModel.findOneAndUpdate(
        { instanceId, period: 'hourly', periodStart },
        { $set: update, $setOnInsert: { instanceId, period: 'hourly', periodStart } },
        { upsert: true },
      );

      // Keep a daily rollup in sync so history charts prefer persisted daily rows.
      const dayStart = new Date(periodStart);
      dayStart.setUTCHours(0, 0, 0, 0);
      const dayRows = await UsageRollupModel.find({
        instanceId,
        period: 'hourly',
        periodStart: {
          $gte: dayStart,
          $lt: new Date(dayStart.getTime() + 24 * 3600 * 1000),
        },
      });
      if (dayRows.length > 0) {
        const dayAvg = (sel: (s: (typeof dayRows)[0]) => number) =>
          dayRows.reduce((a, s) => a + sel(s), 0) / dayRows.length;
        await UsageRollupModel.findOneAndUpdate(
          { instanceId, period: 'daily', periodStart: dayStart },
          {
            $set: {
              avgCpuPct: dayAvg((s) => s.avgCpuPct),
              avgRamMb: dayAvg((s) => s.avgRamMb),
              avgDiskGb: dayAvg((s) => s.avgDiskGb),
              avgNetworkMb: dayAvg((s) => s.avgNetworkMb),
              samples: dayRows.reduce((a, s) => a + (s.samples ?? 0), 0),
            },
            $setOnInsert: { instanceId, period: 'daily', periodStart: dayStart },
          },
          { upsert: true },
        );
      }

      written++;
    }
    return written;
  }
}
