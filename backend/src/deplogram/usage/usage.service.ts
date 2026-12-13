import { Injectable } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import type { InfrastructureResource } from '../database/database.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import { objectStorageLimitBytes, PlansService } from '../plans/plans.service.js';
import type { Plan, Usage, UsageLimit, UsageLimitId } from '../types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const GIB = 1024 ** 3;
const GB = 1000 ** 3;
const planActivityLimits: Record<Plan, { deployments: number; buildMinutes: number }> = {
  free: { deployments: 3, buildMinutes: 120 },
  starter: { deployments: 5, buildMinutes: 1000 },
  basic: { deployments: 20, buildMinutes: 5000 },
  standard: { deployments: 50, buildMinutes: 10000 },
  pro: { deployments: 100, buildMinutes: 20000 },
};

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
    private readonly plans: PlansService,
  ) {}

  async current(userId: string): Promise<Usage> {
    const workspace = await this.db.currentWorkspace(userId);
    const plan = workspace.plan;
    const projects = await this.db.listProjects(workspace.id);
    const projectIds = new Set(projects.map((p) => p.id));
    const deployments = await this.db.allDeployments(workspace.id);

    const now = Date.now();
    const today = new Date(now);
    today.setUTCHours(0, 0, 0, 0);
    const year = today.getUTCFullYear();
    const month = today.getUTCMonth();
    const start = Date.UTC(year, month, 1);
    const end = Date.UTC(year, month + 1, 1);
    const buildDurations = await Promise.all(deployments
      .filter(deployment => deployment.providerReleaseId && Date.parse(deployment.createdAt) >= start && Date.parse(deployment.createdAt) <= now)
      .map(async deployment => {
        try {
          const release = await this.controlPlane.getRelease(deployment.providerReleaseId!, workspace.id);
          const events = (release.events ?? []).filter(event => event.step === 'build');
          const started = events.find(event => event.state === 'running');
          const finished = events.findLast(event => event.state === 'succeeded' || event.state === 'failed');
          if (!started || !finished) return 0;
          const elapsed = Date.parse(finished.at) - Date.parse(started.at);
          return Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
        } catch {
          return 0;
        }
      }));
    const buildMinutes = Math.round(buildDurations.reduce((sum, duration) => sum + duration, 0) / 60000 * 100) / 100;

    const [compute, artifactStorage, objectStorageBytes, egress] = await Promise.all([
      this.db.listInfrastructureResources(workspace.id, 'instance')
        .then((resources) => this.computeUsage(workspace.id, resources)),
      this.controlPlane.getArtifactStorage(workspace.id).catch(() => undefined),
      this.db.getStorageUsage(workspace.id),
      this.controlPlane.getWorkspaceEgress(workspace.id).catch(() => undefined),
    ]);
    const artifactBytes = artifactStorage?.bytes;
    const buildArtifactBytes = typeof artifactBytes === 'number' && Number.isSafeInteger(artifactBytes) && artifactBytes >= 0
      ? artifactBytes
      : undefined;

    const firstDay = today.getTime() - 59 * DAY_MS;
    const daily = Array<number>(60).fill(0);
    const traffic = (await Promise.all(projects.map(project =>
      this.db.requestsOfProject(project.id, new Date(firstDay).toISOString())
    ))).flat().filter(point => Date.parse(point.at) <= now && Date.parse(point.at) >= firstDay);
    for (const point of traffic) daily[Math.floor((Date.parse(point.at) - firstDay) / DAY_MS)]++;
    const requests = daily.slice(30).map((count, i) => ({
      date: new Date(firstDay + (30 + i) * DAY_MS).toISOString().slice(0, 10),
      requests: count,
      previous: daily[i],
    }));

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
      else if (deployment.state === 'RUNNING') builds[index].succeeded += 1;
    }

    const requestsPeriod = traffic.filter(point => Date.parse(point.at) >= start);
    let served = 0;
    for (const point of requestsPeriod) {
      if (point.status < 500) served += 1;
    }

    const byHour = trafficByHour(traffic.filter(point => Date.parse(point.at) > now - 7 * DAY_MS));

    const bytesByProject = new Map<string, number>();
    for (const point of requestsPeriod) {
      const { projectId, responseBytes } = point;
      if (typeof responseBytes !== 'number' || !Number.isSafeInteger(responseBytes) || responseBytes < 0) continue;
      bytesByProject.set(projectId, (bytesByProject.get(projectId) ?? 0) + responseBytes);
    }
    const bandwidthByProject = projects.filter(project => bytesByProject.has(project.id))
      .map(project => ({ projectId: project.id, name: project.name, bytes: bytesByProject.get(project.id)! }));
    const measuredEgress = egress && Date.parse(egress.periodStart) === start &&
      egress.measuredInstances > 0 && Number.isSafeInteger(egress.bytes) && egress.bytes >= 0
      ? egress
      : undefined;
    const bandwidthBytes = measuredEgress?.bytes ?? bandwidthByProject.reduce((sum, project) => sum + project.bytes, 0);
    const bandwidthSource: Usage['bandwidthSource'] = measuredEgress
      ? measuredEgress.complete ? 'workspace-egress' : 'partial-workspace-egress'
      : 'runtime-proxy';
    const limits = this.getLimits(plan).flatMap((limit) => {
      const used = this.usedStatic(
        limit.id,
        buildMinutes,
        bandwidthBytes,
        buildArtifactBytes,
        objectStorageBytes,
        projectIds,
        deployments,
      );
      return used === undefined ? [] : [{ ...limit, used, unit: unitFor(limit.id) }];
    });

    const storageByKind = [
      { kind: 'Object storage', bytes: objectStorageBytes },
      ...(buildArtifactBytes === undefined ? [] : [{ kind: 'Build artifacts', bytes: buildArtifactBytes }]),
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
      bandwidthSource,
      storageByKind,
      trafficByHour: byHour,
      periodRequests: requestsPeriod.length,
      uptime: requestsPeriod.length === 0 ? 1 : served / requestsPeriod.length,
      compute,
    };
  }

  private getLimits(plan: Plan): Omit<UsageLimit, 'used' | 'unit'>[] {
    const catalogPlan = this.plans.getPublic(plan);
    if (!catalogPlan) return [];

    const activity = planActivityLimits[plan];
    return [
      { id: 'active_deployments', label: 'Active deployments', limit: activity.deployments },
      { id: 'build_minutes', label: 'Build minutes', limit: activity.buildMinutes },
      { id: 'bandwidth', label: 'Bandwidth', limit: catalogPlan.bandwidthGb * GB },
      { id: 'build_artifact_storage', label: 'Build artifact storage', limit: catalogPlan.buildArtifactStorageGb * GIB },
      { id: 'object_storage', label: 'Object storage', limit: objectStorageLimitBytes(plan) },
    ];
  }

  private usedStatic(
    limitId: UsageLimitId,
    buildMinutes: number,
    bandwidthBytes: number,
    buildArtifactBytes: number | undefined,
    objectStorageBytes: number,
    _projectIds: Set<string>,
    deployments: import('../types.js').Deployment[],
  ): number | undefined {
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

function unitFor(limitId: UsageLimitId): UsageLimit['unit'] {
  if (limitId === 'build_minutes') return 'minutes';
  if (limitId === 'bandwidth' || limitId === 'build_artifact_storage' || limitId === 'object_storage') return 'bytes';
  return 'count';
}
