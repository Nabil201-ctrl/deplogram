import { Injectable } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import type { InfrastructureResource } from '../database/database.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import { Plan, Project, Usage, UsageLimit, UsageLimitId } from '../types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function trafficByHour(points: import('../types.js').TrafficPoint[]): number[][] {
  const rows: number[][] = [];
  for (let weekday = 0; weekday < 7; weekday += 1) {
    const row: number[] = [];
    for (let hour = 0; hour < 24; hour += 1) {
      row.push(0);
    }
    rows.push(row);
  }
  for (const point of points) {
    const date = new Date(point.at);
    const weekday = (date.getUTCDay() + 6) % 7;
    rows[weekday][date.getUTCHours()] += 1;
  }
  return rows;
}

@Injectable()
export class UsageService {
  constructor(
    private readonly db: DatabaseService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

  async current(userId: string): Promise<Usage> {
    const workspace = await this.db.currentWorkspace(userId);
    const plan = workspace.plan;
    const projects = await this.db.listProjects(workspace.id);
    const projectIds = new Set(projects.map((p) => p.id));
    const deployments = await this.db.allDeployments(workspace.id);

    const buildMinutes = Math.round(
      deployments
        .filter((d) => d.durationSeconds)
        .reduce((sum, d) => sum + (d.durationSeconds ?? 0), 0) / 60,
    );

    // Bandwidth comes from NairaCloud's measured per-instance network counters.
    // Storage is the workspace drive's real contents, not the container's whole
    // base filesystem (which would count the OS image against the app quota).
    const resources = await this.db.listInfrastructureResources(workspace.id, 'instance');
    const telemetry = await this.telemetry(workspace.id);
    const compute = await this.computeUsage(workspace.id, resources);
    const bandwidthBytes = telemetry
      ? Math.round(
          telemetry.items.reduce((sum, item) => sum + item.usage.latestNetworkMb, 0) * 1024 * 1024,
        )
      : 0;
    const [storageBytes, buildArtifactBytes, objectStorageBytes] = await Promise.all([
      this.db.getStorageUsage(workspace.id),
      this.db.getBuildArtifactStorageUsage(workspace.id),
      this.db.getObjectStorageUsage(workspace.id),
    ]);

    const limits = this.getLimits(plan).map((limit) => {
      const used = this.usedStatic(
        limit.id,
        buildMinutes,
        bandwidthBytes,
        buildArtifactBytes,
        objectStorageBytes,
        projectIds,
        deployments,
      );
      return { ...limit, used, unit: unitFor(limit.id) };
    });

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const requests: Usage['requests'] = [];
    for (let day = 29; day >= 0; day -= 1) {
      const dayStart = today.getTime() - day * DAY_MS;
      requests.push({
        date: new Date(dayStart).toISOString().slice(0, 10),
        requests: await this.countRequests(dayStart, dayStart + DAY_MS, projectIds),
        previous: await this.countRequests(
          shiftMonths(dayStart, -1),
          shiftMonths(dayStart + DAY_MS, -1),
          projectIds,
        ),
      });
    }

    const builds: Usage['builds'] = [];
    for (let day = 29; day >= 0; day -= 1) {
      const dayStart = today.getTime() - day * DAY_MS;
      builds.push({
        date: new Date(dayStart).toISOString().slice(0, 10),
        succeeded: 0,
        failed: 0,
      });
    }
    for (const deployment of deployments) {
      const index = builds.findIndex(
        (entry) => entry.date === deployment.createdAt.slice(0, 10),
      );
      if (index < 0) continue;
      if (isFailed(deployment.state)) builds[index].failed += 1;
      else builds[index].succeeded += 1;
    }

    const now = Date.now();
    const end = periodEnd();
    const start = periodStart();
    const requestsPeriod = (await this.db.getRequests()).filter(
      (point) =>
        Date.parse(point.at) >= start &&
        // The period ends at the next monthly reset; only count traffic that
        // has actually happened so far.
        Date.parse(point.at) < Math.min(now, end) &&
        projectIds.has(point.projectId),
    );
    let served = 0;
    for (const point of requestsPeriod) {
      if (!point.error) served += 1;
    }

    const byHour = trafficByHour(requestsPeriod);

    const bandwidthByProject = await this.bandwidthByProject(telemetry, projectIds, projects, resources);

    const storageByKind = [
      { kind: 'container' as const, bytes: storageBytes },
      { kind: 'static' as const, bytes: buildArtifactBytes },
    ];

    return {
      period: {
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
      },
      limits,
      requests,
      builds,
      bandwidthByProject,
      storageByKind,
      trafficByHour: byHour,
      uptime: requestsPeriod.length === 0 ? 1 : served / requestsPeriod.length,
      compute,
    };
  }

  private getLimits(plan: Plan) {
    const planLimits: Record<string, Omit<UsageLimit, 'used' | 'unit'>[]> = {
      free: [
        { id: 'active_deployments', label: 'Active deployments', limit: 3 },
        { id: 'build_minutes', label: 'Build minutes', limit: 120 },
        { id: 'bandwidth', label: 'Bandwidth', limit: 500 * 1024 * 1024 },
        { id: 'build_artifact_storage', label: 'Build artifact storage', limit: 1 * 1024 * 1024 * 1024 },
        { id: 'object_storage', label: 'Object storage', limit: 1 * 1024 * 1024 * 1024 },
      ],
      starter: [
        { id: 'active_deployments', label: 'Active deployments', limit: 5 },
        { id: 'build_minutes', label: 'Build minutes', limit: 1000 },
        { id: 'bandwidth', label: 'Bandwidth', limit: 5 * 1024 * 1024 * 1024 },
        { id: 'build_artifact_storage', label: 'Build artifact storage', limit: 3 * 1024 * 1024 * 1024 },
        { id: 'object_storage', label: 'Object storage', limit: 5 * 1024 * 1024 * 1024 },
      ],
      basic: [
        { id: 'active_deployments', label: 'Active deployments', limit: 20 },
        { id: 'build_minutes', label: 'Build minutes', limit: 5000 },
        { id: 'bandwidth', label: 'Bandwidth', limit: 50 * 1024 * 1024 * 1024 },
        { id: 'build_artifact_storage', label: 'Build artifact storage', limit: 5 * 1024 * 1024 * 1024 },
        { id: 'object_storage', label: 'Object storage', limit: 10 * 1024 * 1024 * 1024 },
      ],
      standard: [
        { id: 'active_deployments', label: 'Active deployments', limit: 50 },
        { id: 'build_minutes', label: 'Build minutes', limit: 10000 },
        { id: 'bandwidth', label: 'Bandwidth', limit: 500 * 1024 * 1024 * 1024 },
        { id: 'build_artifact_storage', label: 'Build artifact storage', limit: 8 * 1024 * 1024 * 1024 },
        { id: 'object_storage', label: 'Object storage', limit: 20 * 1024 * 1024 * 1024 },
      ],
      pro: [
        { id: 'active_deployments', label: 'Active deployments', limit: 100 },
        { id: 'build_minutes', label: 'Build minutes', limit: 20000 },
        { id: 'bandwidth', label: 'Bandwidth', limit: 500 * 1024 * 1024 * 1024 },
        { id: 'build_artifact_storage', label: 'Build artifact storage', limit: 10 * 1024 * 1024 * 1024 },
        { id: 'object_storage', label: 'Object storage', limit: 30 * 1024 * 1024 * 1024 },
      ],
    };
    return planLimits[plan] ?? [];
  }

  private usedStatic(
    limitId: UsageLimitId,
    buildMinutes: number,
    bandwidthBytes: number,
    buildArtifactBytes: number,
    objectStorageBytes: number,
    _projectIds: Set<string>,
    deployments: import('../types.js').Deployment[],
  ): number {
    switch (limitId) {
      case 'active_deployments':
        return deployments.filter((d) => d.live).length;
      case 'build_minutes':
        return buildMinutes;
      case 'bandwidth':
        return bandwidthBytes;
      case 'build_artifact_storage':
        return buildArtifactBytes;
      case 'object_storage':
        return objectStorageBytes;
    }
  }

  private async countRequests(start: number, end: number, projectIds: Set<string>): Promise<number> {
    const requests = await this.db.getRequests();
    return requests.filter((point) => {
      const at = Date.parse(point.at);
      return projectIds.has(point.projectId) && at >= start && at < end;
    }).length;
  }

  private async bandwidthByProject(
    telemetry: Awaited<ReturnType<NairaCloudControlPlaneClient['reconcileWorkspaceUsage']>> | null,
    projectIds: Set<string>,
    projects: Project[],
    resources: InfrastructureResource[],
  ): Promise<Usage['bandwidthByProject']> {
    // Map provider instance IDs back to Deplogram projects through the
    // workspace's resource bindings. Never expose provider IDs to the client.
    if (!telemetry) return [];
    const providerByResource = new Map(
      resources
        .filter((resource) => resource.legacyResourceId)
        .map((resource) => [resource.id, resource.legacyResourceId!]),
    );
    const usageByProvider = new Map(
      telemetry.items.map((item) => [item.instanceId, item.usage]),
    );
    const result: Usage['bandwidthByProject'] = [];
    for (const project of projects) {
      if (!projectIds.has(project.id)) continue;
      if (project.target?.provider !== 'nairacloud') continue;
      const providerId = providerByResource.get(project.target.resourceId);
      if (!providerId) continue;
      const usage = usageByProvider.get(providerId);
      if (!usage) continue;
      const bytes = Math.round(usage.latestNetworkMb * 1024 * 1024);
      if (bytes <= 0) continue;
      result.push({ projectId: project.id, name: project.name, bytes });
    }
    return result;
  }

  /** Workspace compute snapshot, or null when NairaCloud is unreachable. */
  private async telemetry(workspaceId: string) {
    try {
      return await this.controlPlane.reconcileWorkspaceUsage(workspaceId);
    } catch {
      return null;
    }
  }

  /**
   * Build a real CPU/RAM series from NairaCloud's per-instance agent samples.
   * Buckets are already hourly; we weight CPU by sample count and sum RAM
   * across the instances running in that bucket. No samples means the series
   * is explicitly unavailable rather than a fake flat zero line.
   */
  private async computeUsage(
    workspaceId: string,
    resources: InfrastructureResource[],
  ): Promise<Usage['compute']> {
    const base: Usage['compute'] = {
      range: '24h',
      available: false,
      points: [],
      memoryLimitMb: resources.reduce((sum, resource) => sum + (resource.memoryMb ?? 0), 0),
      cpuLimit: Math.round(resources.reduce((sum, resource) => sum + (resource.cpu ?? 0), 0) * 100) / 100,
      latest: null,
      averages: { cpuPct: 0, ramMb: 0 },
    };
    try {
      const series = await this.controlPlane.getWorkspaceUsageSeries(workspaceId, '24h');
      const buckets = new Map<
        string,
        { cpuWeighted: number; cpuWeight: number; ramMb: number; samples: number }
      >();
      for (const point of series.points) {
        if (!point.samples || point.samples <= 0) continue;
        const bucket = buckets.get(point.periodStart) ?? {
          cpuWeighted: 0,
          cpuWeight: 0,
          ramMb: 0,
          samples: 0,
        };
        bucket.cpuWeighted += point.cpuPct * point.samples;
        bucket.cpuWeight += point.samples;
        bucket.ramMb += point.ramMb;
        bucket.samples += point.samples;
        buckets.set(point.periodStart, bucket);
      }
      const points: Usage['compute']['points'] = [...buckets.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([t, bucket]) => ({
          t,
          cpuPct: Math.round((bucket.cpuWeighted / Math.max(1, bucket.cpuWeight)) * 100) / 100,
          ramMb: Math.round(bucket.ramMb),
          samples: bucket.samples,
        }));
      if (points.length === 0) return base;
      const latest = points[points.length - 1];
      return {
        ...base,
        available: true,
        points,
        latest: { cpuPct: latest.cpuPct, ramMb: latest.ramMb },
        averages: {
          cpuPct:
            Math.round(
              (points.reduce((sum: number, point: { cpuPct: number; ramMb: number }) => sum + point.cpuPct, 0) / points.length) * 100,
            ) / 100,
          ramMb: Math.round(points.reduce((sum: number, point: { cpuPct: number; ramMb: number }) => sum + point.ramMb, 0) / points.length),
        },
      };
    } catch {
      return base;
    }
  }
}

function isFailed(state: string): boolean {
  return state === 'BUILD_FAILED' || state === 'DEPLOY_FAILED' || state === 'CRASHED';
}

function periodStart(): number {
  const date = new Date();
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

/** When the current monthly period resets: the first instant of next month (UTC). */
function periodEnd(): number {
  const date = new Date();
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

function unitFor(limitId: UsageLimitId): UsageLimit['unit'] {
  if (limitId === 'build_minutes') return 'minutes';
  if (limitId === 'bandwidth' || limitId === 'build_artifact_storage' || limitId === 'object_storage') return 'bytes';
  return 'count';
}

function shiftMonths(dayStart: number, months: number): number {
  const date = new Date(dayStart);
  const day = date.getUTCDate();
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.getTime();
}
