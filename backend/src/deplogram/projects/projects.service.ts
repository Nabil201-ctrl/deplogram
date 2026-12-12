import { Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import { NairaCloudDeploymentService } from '../infrastructure/nairacloud-deployment.service.js';
import {
  Deployment,
  DeploymentState,
  EnvVarRecord,
  Metrics,
  MetricsRange,
  Project,
  ProjectDeploymentTarget,
  ProjectDeploymentTargetInput,
  ProjectSummary,
  ProjectUpdate,
  RuntimeLogLevel,
  RuntimeLogLine,
  RuntimeLogs,
  RuntimeLogSource,
} from '../types.js';
import { ownsDomain, pointsToHost, validDomain } from './custom-domain-dns.js';

const METRICS_RANGES: readonly MetricsRange[] = ['1h', '24h', '7d'];

/** Container memory limit in MB — matches the free-tier instance plan. */
const DEFAULT_MEMORY_LIMIT_MB = 512;

@Injectable()
export class ProjectsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly nairacloudDeployments: NairaCloudDeploymentService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

  // ── projects ─────────────────────────────────────────────────────────────────

  async listProjects(userId: string): Promise<ProjectSummary[]> {
    const workspace = await this.db.currentWorkspace(userId);
    const summaries: ProjectSummary[] = [];
    for (const project of await this.db.listProjects(workspace.id)) {
      summaries.push(await this.summarize(project, false));
    }
    return summaries;
  }

  async getProject(id: string, userId?: string): Promise<Project | undefined> {
    const project = await this.db.getProject(id);
    if (!project) return undefined;
    if (userId) {
      const workspace = await this.db.currentWorkspace(userId);
      if (project.workspaceId !== workspace.id) return undefined;
    }
    return this.summarize(project, true) as Promise<Project>;
  }

  async createProject(userId: string, input: {
    name: string;
    repositoryId: string;
    branch: string;
    runtime: string;
    config: {
      installCommand?: string | null;
      buildCommand: string | null;
      outputDirectory?: string | null;
      startCommand: string | null;
      port: number | null;
      rootDirectory: string | null;
      healthPath?: string | null;
      customDomains?: string[] | null;
    };
    env: { key: string; value: string }[];
    target?: ProjectDeploymentTarget | null;
  }): Promise<{ project: ProjectSummary; deployment: Deployment }> {
    const repositories = await this.db.getRepositories(userId);
    if (!repositories.some((repository) => repository.id === input.repositoryId)) {
      throw new NotFoundException('That repository is not available to your connected GitHub account.');
    }
    const branch = (await this.db.getBranches(input.repositoryId, userId)).find((candidate) => candidate.name === input.branch);
    if (!branch?.commit.sha || /^0+$/.test(branch.commit.sha)) {
      throw new UnprocessableEntityException('That GitHub branch has no deployable commit.');
    }

    let target = input.target?.provider === 'nairacloud' && input.target.resourceId === 'auto' ? null : input.target;
    if (target) {
      const workspace = await this.db.currentWorkspace(userId);
      const resource = await this.db.getInfrastructureResource(workspace.id, target.resourceId);
      if (target.provider !== 'nairacloud' || resource?.provider !== 'nairacloud' ||
          resource.workspaceId !== workspace.id || resource.kind !== 'instance' ||
          !resource.legacyResourceId || resource.status === 'failed' || resource.status === 'deleting') {
        throw new UnprocessableEntityException('Select a managed compute instance in this workspace.');
      }
      target = { provider: 'nairacloud', resourceId: resource.id, label: resource.name };
    }

    const project = await this.db.createProject(userId, { ...input, target });
    let deployment: Deployment;
    try {
      deployment = await this.db.createDeployment(project.id, {
        trigger: 'git',
        commitSha: branch.commit.sha,
        commitMessage: branch.commit.message || `Deploy ${input.branch}`,
        author: { name: 'GitHub', avatarUrl: null },
      });
    } catch (error) {
      await this.db.deleteProject(project.id).catch(() => undefined);
      throw error;
    }

    const currentDeployment = await this.nairacloudDeployments.sync(deployment, userId);
    const currentProject = await this.db.getProject(project.id) ?? project;
    return { project: await this.summarize(currentProject, false), deployment: currentDeployment };
  }

  async updateProject(id: string, userId: string, update: ProjectUpdate): Promise<Project | undefined> {
    await this.requireProjectOwner(id, userId);
    return this.db.updateProject(id, {
      name: update.name,
      branch: update.branch,
      config: update.config,
    });
  }

  async deleteProject(id: string, userId: string): Promise<void> {
    await this.requireProjectOwner(id, userId);

    // The cluster belongs to the workspace, not to an individual project.
    // Deleting one project must never release, stop, or delete shared compute.
    // Project-specific route/process cleanup is handled independently.
    await this.db.deleteProject(id);
  }

  private async requireProjectOwner(id: string, userId: string): Promise<void> {
    const [project, workspace] = await Promise.all([this.db.getProject(id), this.db.currentWorkspace(userId)]);
    if (!project || project.workspaceId !== workspace.id) throw new NotFoundException('That project does not exist.');
  }

  /** Is the name (and therefore the URL) still free within the user's workspace? */
  async checkNameAvailability(userId: string, name: string): Promise<{
    available: boolean;
    url: string;
    suggestion: string | null;
  }> {
    const workspace = await this.db.currentWorkspace(userId);
    for (const project of await this.db.listProjects(workspace.id)) {
      if (project.name === name) {
        return { available: false, url: `${name}.deplogram.app`, suggestion: null };
      }
    }
    return { available: true, url: `${name}.deplogram.app`, suggestion: null };
  }

  // ── environment variables ────────────────────────────────────────────────────

  async getEnvVars(id: string): Promise<EnvVarRecord[]> {
    return this.db.getEnvVars(id);
  }

  async saveEnvVars(
    id: string,
    values: { key: string; value: string | null }[],
  ): Promise<EnvVarRecord[]> {
    return this.db.saveEnvVars(id, values);
  }

  // ── runtime logs ─────────────────────────────────────────────────────────────

  async getRuntimeLogs(projectId: string, after: number): Promise<RuntimeLogs> {
    const project = await this.db.getProject(projectId);
    if (!project) throw new Error('Unknown project');
    const deployment = await this.db.latestDeployment(projectId);
    if (!deployment) throw new Error('Unknown deployment');
    let { lines } = await this.db.getRuntimeLog(deployment.id, after);

    // Seed a first line when a deployment has no runtime log yet, so the logs
    // page has something to show. Only seed on the initial request (after=0)
    // and only when no lines have ever been stored — otherwise polling would
    // append a new line forever.
    if (lines.length === 0 && after === 0) {
      await this.db.appendRuntimeLog(deployment.id, [
        ['info', 'app', `${project.name} deployed`],
      ]);
      lines = (await this.db.getRuntimeLog(deployment.id, after)).lines;
    }

    return { lines, live: deployment.live };
  }

  async getLatestDeployment(projectId: string): Promise<Deployment | undefined> {
    const deployment = await this.db.latestDeployment(projectId);
    return deployment;
  }

  async appendRuntimeLog(
    deploymentId: string,
    entries: [RuntimeLogLevel, RuntimeLogSource, string][],
  ): Promise<void> {
    await this.db.appendRuntimeLog(deploymentId, entries);
  }

  // ── metrics ──────────────────────────────────────────────────────────────────

  async getMetrics(projectId: string, range: string, deploymentId?: string): Promise<Metrics> {
    const project = await this.db.getProject(projectId);
    if (!project) throw new Error('Unknown project');
    const metricsRange: MetricsRange = METRICS_RANGES.includes(
      range as MetricsRange,
    )
      ? (range as MetricsRange)
      : '24h';
    const start = startOfRange(metricsRange);
    // Read through the project-scoped query so metrics cannot lose requests
    // during a workspace-wide result cap or accidentally aggregate another
    // project's traffic.
    const periodRequests = (await this.db.requestsOfProject(projectId, new Date(start).toISOString(), deploymentId))
      .filter(
        (point) =>
          point.projectId === projectId &&
          Date.parse(point.at) >= start &&
          Date.parse(point.at) < Date.now(),
      );

    const { summary, series, statuses, paths } = this.aggregate(
      periodRequests,
      metricsRange, start,
    );

    // CPU/RAM are sourced from the same NairaCloud agent samples used by
    // workspace usage. Resolve the Deplogram resource binding first; never
    // expose provider instance identifiers to the browser.
    let compute: Metrics['compute'] = { available: false, samples: 0, cpuLimit: 0 };
    let memoryLimit = DEFAULT_MEMORY_LIMIT_MB;
    if (!deploymentId && project.target?.provider === 'nairacloud' && project.workspaceId) {
      try {
        const resources = await this.db.listInfrastructureResources(project.workspaceId, 'instance');
        const resource = resources.find((item) => item.id === project.target?.resourceId);
        const providerInstanceId = resource?.provider === 'nairacloud' ? resource.legacyResourceId : null;
        if (resource?.memoryMb) memoryLimit = resource.memoryMb;
        compute = { available: false, samples: 0, cpuLimit: resource?.cpu ?? 0 };
        if (providerInstanceId) {
          const telemetry = await this.controlPlane.getWorkspaceUsageSeries(project.workspaceId, metricsRange);
          const instancePoints = telemetry.points.filter((point) => point.instanceId === providerInstanceId);
          const buckets = new Map<number, { cpuWeighted: number; samples: number; ramMb: number }>();
          for (const point of instancePoints) {
            const at = Date.parse(point.periodStart);
            const index = Math.floor((at - start) / bucketSizeOf(metricsRange));
            if (!Number.isFinite(at) || index < 0 || index >= series.length || point.samples <= 0) continue;
            const bucket = buckets.get(index) ?? { cpuWeighted: 0, samples: 0, ramMb: 0 };
            bucket.cpuWeighted += point.cpuPct * point.samples;
            bucket.samples += point.samples;
            bucket.ramMb = Math.max(bucket.ramMb, point.ramMb);
            buckets.set(index, bucket);
          }
          let sampleCount = 0;
          for (const [index, bucket] of buckets) {
            series[index].cpu = Math.round((bucket.cpuWeighted / Math.max(1, bucket.samples)) * 100) / 100;
            series[index].samples = bucket.samples;
            series[index].memory = Math.round(bucket.ramMb);
            sampleCount += bucket.samples;
          }
          compute = { available: sampleCount > 0, samples: sampleCount, cpuLimit: resource?.cpu ?? 0 };
        }
      } catch {
        // Traffic metrics remain available when the telemetry provider is down.
      }
    }

    return {
      range: metricsRange,
      summary,
      series,
      statuses,
      paths,
      memoryLimit,
      compute,
    };
  }

  // ── helpers ──────────────────────────────────────────────────────────────────

  private async summarize(project: Project, withConfig: boolean): Promise<ProjectSummary | Project> {
    const deployments = await this.db.deploymentsOfProject(project.id);
    const latest = deployments[0];
    const state: DeploymentState = latest ? latest.state : 'QUEUED';
    const url = deployments.some((deployment) => deployment.live && deployment.state === 'RUNNING') ? project.url : null;
    const summary: ProjectSummary = {
      id: project.id,
      name: project.name,
      runtime: project.runtime,
      state,
      url,
      repository: project.repository,
      branch: project.branch,
      updatedAt: project.updatedAt,
      latest: latest
        ? {
            id: latest.id,
            state: latest.state,
            live: latest.live,
            sha: latest.commit.sha,
            message: latest.commit.message,
            createdAt: latest.createdAt,
          }
        : null,
      recent: deployments.slice(0, 10).map((deployment) => deployment.state),
    };
    if (!withConfig) return summary;
    return {
      ...summary,
      createdAt: project.createdAt,
      liveDeploymentId: project.liveDeploymentId,
      envCount: project.env.length,
      config: project.config,
      env: project.env,
    };
  }

  private aggregate(
    requests: import('../types.js').TrafficPoint[],
    range: MetricsRange,
    start: number,
  ) {
    const bucketSize = bucketSizeOf(range);
    const bucketCount = bucketsOf(range);

    const series = [];
    const latenciesPerBucket: number[][] = [];
    for (let index = 0; index < bucketCount; index += 1) {
      const bucketStart = start + index * bucketSize;
      series.push({
        t: new Date(bucketStart).toISOString(),
        requests: 0,
        errors: 0,
        p50: 0,
        p95: 0,
        cpu: 0,
        memory: 0,
        samples: 0,
      // NOTE: CPU and memory are currently placeholders (0) until the runtime
      // reports per-bucket resource telemetry through the NairaCloud control plane.
      // memoryLimit is the free-tier instance plan limit (512 MB).
      });
      latenciesPerBucket.push([]);
    }

    let ok = 0;
    let redirect = 0;
    let clientError = 0;
    let serverError = 0;
    const latencies: number[] = [];
    const perPath = new Map<string, { requests: number; p95sum: number[] }>();
    for (const request of requests) {
      const at = new Date(request.at).getTime();
      const index = Math.min(Math.floor((at - start) / bucketSize), bucketCount - 1);
      const point = series[index];
      point.requests += 1;
      if (request.status >= 500) {
        point.errors += 1;
      } else if (request.status >= 200 && request.status < 300) {
        ok += 1;
      }
      latencies.push(request.latencyMs);
      latenciesPerBucket[index].push(request.latencyMs);
      const entry = perPath.get(request.path) ?? { requests: 0, p95sum: [] };
      entry.requests += 1;
      entry.p95sum.push(request.latencyMs);
      perPath.set(request.path, entry);
      if (request.status >= 300 && request.status < 400) redirect += 1;
      else if (request.status >= 400 && request.status < 500) clientError += 1;
      else if (request.status >= 500) serverError += 1;
    }
    for (let index = 0; index < series.length; index += 1) {
      const latencies = latenciesPerBucket[index];
      series[index].p50 = percentile(latencies, 50);
      series[index].p95 = percentile(latencies, 95);
    }

    const paths = [...perPath.entries()]
      .map(([path, entry]) => ({
        path,
        requests: entry.requests,
        p95: percentile(entry.p95sum, 95),
      }))
      .sort((a, b) => b.requests - a.requests);

    const total = series.reduce((sum, point) => sum + point.requests, 0);

    return {
      summary: {
        requests: total,
        errorRate: total === 0 ? 0 : serverError / total,
        p95: percentile(latencies, 95),
        uptime: total === 0 ? 1 : (total - serverError) / total,
      },
      series,
      statuses: { ok, redirect, clientError, serverError },
      paths,
      memoryLimit: DEFAULT_MEMORY_LIMIT_MB,
    };
  }

  // ── custom domains ──────────────────────────────────────────────────────────

  async setCustomDomains(id: string, domains: string[]): Promise<Project | undefined> {
    const project = await this.db.getProject(id);
    if (!project) return undefined;
    if (!Array.isArray(domains) || domains.some(domain => typeof domain !== 'string' || !validDomain(domain.trim().toLowerCase()))) {
      throw new UnprocessableEntityException('Enter a valid hostname for each domain.');
    }
    const next = [...new Set(domains.map(domain => domain.trim().toLowerCase()))];
    await this.db.updateProject(id, { config: { customDomains: next } });
    return this.getProject(id);
  }

  async removeCustomDomain(id: string, domain: string): Promise<Project | undefined> {
    const project = await this.db.getProject(id);
    if (!project) return undefined;
    const current = (project.config?.customDomains ?? []).map((d) => String(d).trim().toLowerCase());
    const target = String(domain).trim().toLowerCase();
    const next = current.filter((d) => d !== target);
    await this.db.updateProject(id, {
      name: undefined,
      branch: undefined,
      config: { customDomains: next.length ? next : null },
    });
    return this.getProject(id);
  }

  async verifyCustomDomains(id: string) {
    const project = await this.getProject(id);
    if (!project) throw new NotFoundException('Project not found.');
    const host = project.url ? new URL(project.url.includes('://') ? project.url : `https://${project.url}`).hostname : '';
    const domainChecks = await Promise.all((project.config.customDomains ?? []).map(async domain => {
      const [owned, routed] = await Promise.all([ownsDomain(domain, id), pointsToHost(domain, host)]);
      return { domain, owned, routed };
    }));
    return { ...project, domainChecks };
  }
}

function bucketsOf(range: MetricsRange): number {
  return range === '1h' ? 12 : range === '24h' ? 24 : 28;
}

function bucketSizeOf(range: MetricsRange): number {
  return range === '1h'
    ? 5 * 60 * 1000
    : range === '24h'
      ? 60 * 60 * 1000
      : 6 * 60 * 60 * 1000;
}

function startOfRange(range: MetricsRange): number {
  const milliseconds =
    range === '1h'
      ? 60 * 60 * 1000
      : range === '24h'
        ? 24 * 60 * 60 * 1000
        : 7 * 24 * 60 * 60 * 1000;
  return Date.now() - milliseconds;
}

function percentile(values: number[], percent: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(Math.ceil((percent / 100) * sorted.length) - 1, sorted.length - 1);
  return sorted[index];
}
