import { Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import { FreeTierAllocationService, freeTierEnabled } from '../infrastructure/free-tier-allocation.service.js';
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
  RuntimeLogLine,
  RuntimeLogs,
} from '../types.js';

const METRICS_RANGES: readonly MetricsRange[] = ['1h', '24h', '7d'];

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    private readonly nairaCloudDeployments: NairaCloudDeploymentService,
    private readonly freeTierAllocation?: FreeTierAllocationService,
    private readonly controlPlane?: NairaCloudControlPlaneClient,
  ) {}

  // ── projects ─────────────────────────────────────────────────────────────────

  async listProjects(userId: string): Promise<ProjectSummary[]> {
    const workspace = await this.db.currentWorkspace(userId);
    const summaries: ProjectSummary[] = [];
    for (const project of await this.db.listProjects(workspace.id)) {
      summaries.push(await this.summarize(project, false, userId));
    }
    return summaries;
  }

  async getProject(id: string, userId: string): Promise<Project | undefined> {
    const project = await this.db.getProject(id);
    if (!project) return undefined;

    // Never authorize access by project ID alone. A project must belong to the
    // authenticated user's current workspace before it can be read or mutated.
    const workspace = await this.db.currentWorkspace(userId);
    if (!project.workspaceId || project.workspaceId !== workspace.id) return undefined;

    // Free tier: allocate a shared compute instance if the project has no
    // target yet, then sync deployment state with NairaCloud. Always sync
    // pending deployments so they progress even after the target is set.
    // Sync errors must not block reading or deleting the project.
    const latest = await this.db.latestDeployment(project.id);
    if (latest && ['QUEUED', 'DEPLOYING'].includes(latest.state) && !latest.providerReleaseId) {
      try {
        await this.nairaCloudDeployments.sync(latest, userId);
      } catch (error) {
        this.logger.warn(
          `Sync failed for project ${id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return this.db.getProject(id);
  }

  /** Project detail with reconciled deployment state and history. */
  async getProjectDetail(id: string, userId: string): Promise<Project | ProjectSummary | undefined> {
    const project = await this.getProject(id, userId);
    if (!project) return undefined;
    return this.summarize(project, true, userId);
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
      rootDirectory?: string | null;
      healthPath?: string | null;
    };
    env: { key: string; value: string }[];
    target?: ProjectDeploymentTargetInput | null;
  }): Promise<{
    project: ProjectSummary;
    deployment: Deployment;
    allocation?: { tier: 'free'; message: string };
  }> {
    // Repository IDs are untrusted client input. Resolve them against the
    // authenticated user's GitHub connection before creating any resources.
    const repositories = await this.db.getRepositories(userId);
    const repository = repositories.find((item) => item.id === input.repositoryId);
    if (!repository) {
      throw new NotFoundException('That repository is not available to this account.');
    }

    const branches = await this.db.getBranches(repository.id);
    const selectedBranch = branches.find((item) => item.name === input.branch);
    if (!selectedBranch?.commit.sha) {
      throw new UnprocessableEntityException('That branch is unavailable or has no commit to deploy.');
    }

    let deploymentTarget: ProjectDeploymentTarget | null = null;
    let allocationMessage: string | null = null;
    const wantsAutoTarget =
      !input.target ||
      input.target.resourceId === 'auto' ||
      input.target.resourceId === '';
    if (wantsAutoTarget) {
      if (!freeTierEnabled() || !this.freeTierAllocation) {
        throw new UnprocessableEntityException(
          'Choose a deployment target before creating the project.',
        );
      }
      const allocation = await this.freeTierAllocation.allocate(userId, input.name);
      allocationMessage = allocation.message;
      deploymentTarget = {
        provider: 'nairacloud',
        resourceId: allocation.resource.id,
        label: `${allocation.resource.name} · free tier`,
        tier: 'free',
      };
    } else {
      if (input.target!.provider !== 'nairacloud') {
        throw new UnprocessableEntityException('External SSH deployment is not enabled yet. Choose a managed compute instance for now.');
      }
      if (typeof input.target!.resourceId !== 'string' || input.target!.resourceId.length > 128) {
        throw new UnprocessableEntityException('Choose a valid managed compute instance.');
      }
      const workspace = await this.db.currentWorkspace(userId);
      const targetInstance = await this.db.getInfrastructureResource(workspace.id, input.target!.resourceId);
      if (!targetInstance || targetInstance.workspaceId !== workspace.id || targetInstance.kind !== 'instance' || targetInstance.status !== 'running') {
        throw new UnprocessableEntityException('Choose a running compute instance in the current workspace.');
      }
      deploymentTarget = {
        provider: 'nairacloud',
        resourceId: targetInstance.id,
        label: targetInstance.name,
        tier: 'paid',
      };
    }

    // JavaScript projects need their dependencies installed before the start
    // command runs. Persist a default so a client that only sent a start
    // command still gets node_modules on the instance.
    const jsRuntimes = new Set(['node', 'nextjs', 'nuxt', 'nestjs', 'vite']);
    const installCommand =
      input.config?.installCommand?.trim() ||
      (jsRuntimes.has(input.runtime) ? 'npm install' : null);

    const project = await this.db.createProject(userId, {
      ...input,
      config: {
        installCommand,
        buildCommand: input.config?.buildCommand ?? null,
        outputDirectory: input.config?.outputDirectory ?? null,
        startCommand: input.config?.startCommand ?? null,
        port: input.config?.port ?? null,
        rootDirectory: input.config?.rootDirectory ?? null,
        healthPath: input.config?.healthPath ?? null,
      },
      env: input.env ?? [],
      target: deploymentTarget,
    });
    const deployment = await this.db.createDeployment(project.id, {
      trigger: 'git',
      commitSha: selectedBranch.commit.sha,
      commitMessage: selectedBranch.commit.message,
      author: { name: 'GitHub', avatarUrl: null },
    });
    try {
      await this.nairaCloudDeployments.deploy(userId, project, deployment);
    } catch {
      // Keep the project and deployment visible so the user can correct the
      // configuration and redeploy; never mark a failed provider submission live.
      await this.db.finishDeployment(deployment.id, 'DEPLOY_FAILED');
    }
    const currentDeployment = (await this.db.getDeployment(deployment.id)) ?? deployment;
    return {
      project: await this.summarize(project, false, userId),
      deployment: currentDeployment,
      ...(deploymentTarget?.tier === 'free'
        ? { allocation: { tier: 'free' as const, message: allocationMessage ?? 'You are on the free tier.' } }
        : {}),
    };
  }

  /** Create a project from an existing GitHub repository (auto-detects runtime) and start its first deployment. */
  async deployFromRepository(
    userId: string,
    repositoryId: string,
    input: {
      name: string;
      branch?: string;
      target?: ProjectDeploymentTargetInput;
    },
  ): Promise<{
    project: ProjectSummary;
    deployment: Deployment;
    allocation?: { tier: 'free'; message: string };
  }> {
    const repositories = await this.db.getRepositories(userId);
    const repository = repositories.find((item) => item.id === repositoryId);
    if (!repository) {
      throw new NotFoundException('That repository is not available to this account.');
    }

    const branch = input.branch ?? repository.defaultBranch;

    // Auto-detect runtime from the repository.
    const detection = await this.db.detect(repositoryId, branch, '');

    if (!detection.runtime) {
      throw new UnprocessableEntityException(
        'Could not detect a supported runtime from this repository. Add a package.json, requirements.txt, go.mod, composer.json, Dockerfile, or index.html.',
      );
    }

    return this.createProject(userId, {
      name: input.name,
      repositoryId,
      branch,
      runtime: detection.runtime,
      config: {
        installCommand: null,
        buildCommand: detection.buildCommand ?? null,
        outputDirectory: null,
        startCommand: detection.startCommand ?? null,
        port: detection.port ?? null,
        rootDirectory: '',
        healthPath: '/',
      },
      env: [],
      target: input.target,
    });
  }

  async updateProject(id: string, userId: string, update: ProjectUpdate): Promise<Project | undefined> {
    await this.requireOwnedProject(id, userId);
    await this.db.updateProject(id, {
      name: update.name,
      branch: update.branch,
      config: update.config,
    });
    return this.db.getProject(id);
  }

  /** Add or replace custom domains for a project. */
  async setCustomDomains(
    id: string,
    userId: string,
    domains: string[],
  ): Promise<Project | undefined> {
    await this.requireOwnedProject(id, userId);
    const normalized = domains
      .map((d) => String(d).trim().toLowerCase())
      .filter((d, i, arr) => d && arr.indexOf(d) === i);
    await this.db.updateProject(id, {
      name: undefined,
      branch: undefined,
      config: { customDomains: normalized.length ? normalized : null },
    });
    return this.db.getProject(id);
  }

  /** Remove a single custom domain from a project. */
  async removeCustomDomain(
    id: string,
    userId: string,
    domain: string,
  ): Promise<Project | undefined> {
    await this.requireOwnedProject(id, userId);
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
    return this.db.getProject(id);
  }

  async deleteProject(id: string, userId: string): Promise<void> {
    const project = await this.requireOwnedProject(id, userId);
    // Do not release the compute instance when deleting a project. Free-tier
    // instances are shared across all free projects in the workspace, so
    // removing one project must not take down the others. Paid instances are
    // workspace-owned resources that persist beyond any single project.
    await this.db.deleteProject(id);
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

  async getEnvVars(id: string, userId: string): Promise<EnvVarRecord[]> {
    await this.requireOwnedProject(id, userId);
    return this.db.getEnvVars(id);
  }

  async saveEnvVars(
    id: string,
    userId: string,
    values: { key: string; value: string | null }[],
  ): Promise<EnvVarRecord[]> {
    await this.requireOwnedProject(id, userId);
    return this.db.saveEnvVars(id, values);
  }

  // ── runtime logs ─────────────────────────────────────────────────────────────

  async getRuntimeLogs(projectId: string, userId: string, after: number): Promise<RuntimeLogs> {
    await this.requireOwnedProject(projectId, userId);
    const deployment = await this.db.latestDeployment(projectId);
    if (!deployment) throw new Error('Unknown deployment');
    const { lines } = await this.db.getRuntimeLog(deployment.id, after);

    // Surface NairaCloud deployment/runtime events as runtime log lines so the
    // logs page shows real lifecycle activity even before a runtime agent ships
    // app output or a proxy logs access traffic.
    let eventLines: RuntimeLogLine[] = [];
    let liveLines: RuntimeLogLine[] = [];
    if (deployment.providerReleaseId) {
      try {
        const activity = await this.nairaCloudDeployments.deploymentActivity(deployment, userId);
        eventLines = activity.events
          .filter((e) => e.step === 'runtime')
          .map((e) => ({
            // The provider's sequence is stable across polls, so it can be used
            // as the incremental cursor (an array index would shift if a line
            // is ever inserted before it).
            n: 1_000_000 + e.sequence,
            at: e.at,
            level: (e.state === 'failed' ? 'error' : 'info') as import('../types.js').RuntimeLogLevel,
            source: 'app' as const,
            text: e.message,
          }))
          .filter((l) => l.n > after);
        liveLines = activity.logs
          .filter((line) => line.step === 'runtime')
          .map((line) => {
            const at = Date.parse(line.at);
            return {
              n: 1_000_000 + (Number.isFinite(at) ? at : 0) + (line.n % 997) / 1000,
              at: line.at,
              level: 'info' as const,
              source: 'app' as const,
              text: line.text,
            };
          })
          .filter((l) => l.n > after);
      } catch {
        // A temporary provider outage must not hide locally persisted log lines.
      }
    }

    const providerLines = liveLines.length > 0 ? liveLines : eventLines;
    return {
      lines: [...lines, ...providerLines].sort((a, b) => a.n - b.n),
      live: deployment.live,
    };
  }

  // ── metrics ──────────────────────────────────────────────────────────────────

  async getMetrics(projectId: string, userId: string, range: string): Promise<Metrics> {
    const project = await this.requireOwnedProject(projectId, userId);
    const metricsRange: MetricsRange = METRICS_RANGES.includes(
      range as MetricsRange,
    )
      ? (range as MetricsRange)
      : '24h';
    const start = startOfRange(metricsRange);
    const allRequests = await this.db.getRequests();
    const periodRequests = allRequests.filter(
      (point) =>
        point.projectId === projectId &&
        Date.parse(point.at) >= start &&
        Date.parse(point.at) < Date.now(),
    );

    const { summary, series, statuses, paths, memoryLimit } = this.aggregate(
      periodRequests,
      metricsRange,
    );

    // CPU/RAM are sourced from NairaCloud's persisted node-agent samples.
    // Resolve the provider instance through this workspace's resource binding;
    // never trust a provider instance ID supplied by the browser.
    let computeSamples = 0;
    let computeAvailable = false;
    if (this.controlPlane && project.target?.provider === 'nairacloud') {
      try {
        const workspace = await this.db.currentWorkspace(userId);
        const resource = await this.db.getInfrastructureResource(workspace.id, project.target.resourceId);
        const providerInstanceId = resource?.legacyResourceId;
        if (providerInstanceId) {
          const telemetry = await this.controlPlane.getWorkspaceUsageSeries(workspace.id, metricsRange);
          const samples = telemetry.points.filter((point) => point.instanceId === providerInstanceId && point.samples > 0);
          const buckets = new Map<number, { cpuTotal: number; ramTotal: number; weight: number }>();
          for (const sample of samples) {
            const bucketIndex = Math.max(0, Math.floor((Date.parse(sample.periodStart) - start) / bucketSizeOf(metricsRange)));
            if (bucketIndex < 0 || bucketIndex >= series.length) continue;
            const current = buckets.get(bucketIndex) ?? { cpuTotal: 0, ramTotal: 0, weight: 0 };
            current.cpuTotal += sample.cpuPct * sample.samples;
            current.ramTotal += sample.ramMb * sample.samples;
            current.weight += sample.samples;
            buckets.set(bucketIndex, current);
            computeSamples += sample.samples;
          }
          for (const [index, bucket] of buckets) {
            if (bucket.weight <= 0) continue;
            series[index].cpu = Math.round((bucket.cpuTotal / bucket.weight) * 100) / 100;
            series[index].memory = Math.round(bucket.ramTotal / bucket.weight);
          }
          computeAvailable = computeSamples > 0;
        }
      } catch (error) {
        this.logger.warn(
          `NairaCloud compute telemetry unavailable for project ${projectId}: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    }
    return {
      range: metricsRange,
      summary,
      series,
      statuses,
      paths,
      memoryLimit,
      compute: { available: computeAvailable, samples: computeSamples },
      traffic: { available: allRequests.length > 0 },
    };
  }

  // ── helpers ──────────────────────────────────────────────────────────────────

  private async requireOwnedProject(id: string, userId: string): Promise<Project> {
    const project = await this.getProject(id, userId);
    if (!project) throw new NotFoundException('That project does not exist.');
    return project;
  }

  private async summarize(project: Project, withConfig: boolean, userId: string): Promise<ProjectSummary | Project> {
    const deployments = await this.db.deploymentsOfProject(project.id);
    const latest = deployments[0]
      ? await this.nairaCloudDeployments.sync(deployments[0], userId)
      : undefined;
    const state: DeploymentState = latest ? latest.state : 'QUEUED';
    const url = state === 'RUNNING' && latest ? project.url : null;
    const summary: ProjectSummary = {
      id: project.id,
      name: project.name,
      runtime: project.runtime,
      state,
      url,
      repository: project.repository,
      branch: project.branch,
      target: project.target ?? null,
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
      // Never expose persisted secret values through GET /projects/:id.
      // The deployment service reads the full values directly from the database.
      env: project.env.map(({ key, updatedAt }) => ({ key, updatedAt, value: null })),
    };
  }

  private aggregate(
    requests: import('../types.js').TrafficPoint[],
    range: MetricsRange,
  ) {
    const start = startOfRange(range);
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
        serverError += 1;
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
        uptime: total === 0 ? 1 : ok / total,
      },
      series,
      statuses: { ok, redirect, clientError, serverError },
      paths,
      memoryLimit: 512,
    };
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
  const index = Math.min(Math.floor((percent / 100) * sorted.length), sorted.length - 1);
  return sorted[index];
}
