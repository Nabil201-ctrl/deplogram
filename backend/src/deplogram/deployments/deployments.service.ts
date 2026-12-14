import { createHash } from 'node:crypto';
import { Inject, ConflictException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import { NairaCloudDeploymentService } from '../infrastructure/nairacloud-deployment.service.js';
import {
  Deployment,
  DeploymentState,
  DeploymentLogs,
  type BuildStep,
} from '../types.js';

const IN_PROGRESS_STATES: readonly DeploymentState[] = [
  'QUEUED',
  'BUILDING',
  'BUILT',
  'DEPLOYING',
];

const STATUS_GROUPS: Record<string, readonly DeploymentState[]> = {
  running: ['RUNNING'],
  in_progress: ['QUEUED', 'BUILDING', 'BUILT', 'DEPLOYING'],
  failed: ['BUILD_FAILED', 'DEPLOY_FAILED', 'CRASHED'],
};

@Injectable()
export class DeploymentService {
  private readonly logger = new Logger(DeploymentService.name);

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    private readonly nairaCloudDeployments: NairaCloudDeploymentService,
  ) {}

  // ── list ─────────────────────────────────────────────────────────────────────

  async list(userId: string, params: {
    q?: string;
    status?: string[];
    project?: string[];
    branch?: string[];
    trigger?: string[];
    sort?: string;
    page: number;
    pageSize: number;
  }): Promise<{ items: Deployment[]; total: number; page: number; pageSize: number }> {
    const workspace = await this.db.currentWorkspace(userId);
    const deployments = await this.db.allDeployments(workspace.id);
    const statusGroups = params.status ?? [];
    const sorted = this.sort(deployments, params.sort ?? '-created');

    const filtered = sorted.filter((deployment) => {
      if (statusGroups.length) {
        const matched = statusGroups.some((group) => {
          const states = STATUS_GROUPS[group];
          return Boolean(states && states.includes(deployment.state));
        });
        if (!matched) return false;
      }
      if (params.project?.length && !params.project.includes(deployment.projectId)) return false;
      if (params.branch?.length && !params.branch.includes(deployment.commit.branch)) return false;
      if (params.trigger?.length && !params.trigger.includes(deployment.trigger)) return false;
      if (params.q && !this.matchesQuery(deployment, params.q)) return false;
      return true;
    });

    const page = Math.max(1, params.page);
    const pageSize = Math.max(1, params.pageSize);
    const start = (page - 1) * pageSize;
    const items = filtered.slice(start, start + pageSize);
    const reconciled = await Promise.allSettled(items.map((deployment) => this.nairaCloudDeployments.sync(deployment, userId)));
    const latest = items.map((deployment, i) => {
      const result = reconciled[i];
      if (result.status === 'fulfilled') return result.value;
      this.logger.warn(`Deployment sync failed for ${deployment.id}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
      return deployment;
    });
    return {
      items: latest,
      total: filtered.length,
      page,
      pageSize,
    };
  }

  // ── detail ───────────────────────────────────────────────────────────────────

  async getDeployment(id: string, userId: string): Promise<Deployment> {
    const deployment = await this.db.getDeployment(id);
    if (!deployment) throw new NotFoundException('That deployment does not exist.');

    let workspace;
    try {
      workspace = await this.db.currentWorkspace(userId);
    } catch {
      throw new NotFoundException('That deployment does not exist.');
    }

    const project = await this.db.getProject(deployment.projectId);
    if (!project || !project.workspaceId || project.workspaceId !== workspace.id) {
      // Do not disclose whether a deployment owned by another workspace exists.
      throw new NotFoundException('That deployment does not exist.');
    }
    return this.nairaCloudDeployments.sync(deployment, userId);
  }

  /** Queue and immediately reconcile a deployment created by a verified GitHub push webhook. */
  async triggerGitPush(
    userId: string,
    project: import('../types.js').Project,
    commit: { sha: string; message: string; author: { name: string; avatarUrl: string | null } },
  ): Promise<{ deployment: Deployment; duplicate: boolean }> {
    const workspace = await this.db.currentWorkspace(userId);
    const existing = (await this.db.allDeployments(workspace.id)).find(
      (deployment) => deployment.projectId === project.id && deployment.commit.sha === commit.sha && deployment.trigger === 'git',
    );
    if (existing) return { deployment: existing, duplicate: true };

    const id = `deploy_git_${createHash('sha256').update(JSON.stringify([project.id, commit.sha])).digest('hex')}`;
    let deployment: Deployment;
    try {
      deployment = await this.db.createDeployment(project.id, {
        trigger: 'git',
        commitSha: commit.sha,
        commitMessage: commit.message,
        author: commit.author,
      }, id);
    } catch (error) {
      const code = (error as { code?: string | number }).code;
      if (code !== 11000 && code !== '23505') throw error;
      const concurrent = await this.db.getDeployment(id);
      if (!concurrent) throw error;
      return { deployment: concurrent, duplicate: true };
    }
    const reconciled = await this.nairaCloudDeployments.sync(deployment, userId);
    return { deployment: reconciled, duplicate: false };
  }

  /** Claim one pending deployment so standalone and scheduled workers can share the queue. */
  async reconcileNext(): Promise<{ deploymentId: string | null }> {
    const now = new Date();
    // Keep a crash-recovery lease, but do not force healthy jobs to wait for
    // its expiry after reconciliation has finished.
    const claimUntil = new Date(now.getTime() + 30_000);
    const collection = this.db.getCollection('deployments');
    const claimed = await collection.findOneAndUpdate(
      {
        state: { $in: IN_PROGRESS_STATES },
        $nor: [{ trigger: 'rollback', providerReleaseId: null }],
        $or: [{ reconcileAfter: { $exists: false } }, { reconcileAfter: { $lte: now } }],
      },
      { $set: { reconcileAfter: claimUntil } },
      { sort: { reconcileAfter: 1, createdAt: 1 }, projection: { id: 1 }, returnDocument: 'after' },
    );
    if (!claimed) return { deploymentId: null };
    let retryMs = 5_000;
    try {
      const deployment = await this.db.getDeployment(claimed.id);
      if (deployment && IN_PROGRESS_STATES.includes(deployment.state)) {
        const project = await this.db.getProject(deployment.projectId);
        const workspace = project?.workspaceId ? await this.db.getWorkspace(project.workspaceId) : undefined;
        if (workspace) await this.nairaCloudDeployments.sync(deployment, workspace.ownerId);
      }
      return { deploymentId: claimed.id };
    } catch (error) {
      retryMs = 15_000;
      throw error;
    } finally {
      // Compare the lease we claimed so an expired, slow worker cannot
      // shorten another worker's newer claim.
      await collection.updateOne(
        { id: claimed.id, reconcileAfter: claimUntil },
        { $set: { reconcileAfter: new Date(Date.now() + retryMs) } },
      ).catch((error: unknown) => {
        this.logger.warn(`Could not reschedule deployment ${claimed.id}: ${error instanceof Error ? error.message : 'unknown error'}`);
      });
    }
  }

  async reconcileBatch(): Promise<void> {
    const attempts = await Promise.allSettled(Array.from({ length: 4 }, () => this.reconcileNext()));
    for (const attempt of attempts) {
      if (attempt.status === 'rejected') {
        this.logger.warn(`Deployment reconciliation failed: ${attempt.reason instanceof Error ? attempt.reason.message : 'unknown error'}`);
      }
    }
  }

  // ── logs ─────────────────────────────────────────────────────────────────────

  async getLogs(id: string, after: number, userId: string): Promise<DeploymentLogs> {
    const deployment = await this.getDeployment(id, userId);
    const stored = await this.db.getBuildLog(id, after);
    let events: Awaited<ReturnType<NairaCloudDeploymentService['deploymentEvents']>> = [];
    let liveLogs: Awaited<ReturnType<NairaCloudDeploymentService['deploymentActivity']>>['logs'] = [];
    try {
      const activity = await this.nairaCloudDeployments.deploymentActivity(deployment, userId);
      events = activity.events;
      liveLogs = activity.logs;
    } catch {
      // A temporary provider outage must not hide locally persisted log lines.
    }

    const stepLabels: Record<string, string> = {
      clone: 'Fetch source',
      install: 'Install dependencies',
      build: 'Build application',
      deploy: 'Deploy candidate',
      runtime: 'Start and verify runtime',
    };
    const stepState: Record<string, BuildStep> = {};
    for (const id of Object.keys(stepLabels)) {
      stepState[id] = {
        id: id as BuildStep['id'],
        label: stepLabels[id],
        state: 'pending',
        startedAt: null,
        endedAt: null,
      };
    }
    const providerLines = events
      .slice()
      .sort((a, b) => a.sequence - b.sequence)
      .map((event) => {
        const step = stepState[event.step];
        if (step) {
          if (event.state === 'running' && !step.startedAt) step.startedAt = event.at;
          if (event.state === 'succeeded' || event.state === 'failed' || event.state === 'skipped') {
            step.state = event.state;
            step.endedAt = event.at;
          } else if (event.state === 'running') {
            step.state = 'running';
          }
        }
        return {
          n: 1_000_000 + event.sequence,
          at: event.at,
          step: event.step,
          stream: event.state === 'failed' ? 'stderr' as const : 'stdout' as const,
          text: event.message,
        };
      })
      .filter((line) => line.n > after);
    // Prefer the worker's realtime command/output stream when it is present;
    // fall back to the lifecycle events for older releases whose ephemeral
    // stream has already expired.
    const liveLines = liveLogs
      .map((line) => {
        const at = Date.parse(line.at);
        return {
          // Keep new lines monotonic with the event cursor (same millisecond
          // range) so the frontend's `after` value stays compatible when a
          // release flips from event fallback to live output.
          n: 1_000_000 + (Number.isFinite(at) ? at : 0) + (line.n % 997) / 1000,
          at: line.at,
          step: line.step,
          stream: line.stream,
          text: line.text,
        };
      })
      .filter((line) => line.n > after);
    const providerSource = liveLines.length > 0 ? liveLines : providerLines;
    return {
      lines: [...stored.lines, ...providerSource].sort((a, b) => a.n - b.n),
      steps: Object.values(stepState),
      done: !IN_PROGRESS_STATES.includes(deployment.state),
    };
  }

  // ── actions ──────────────────────────────────────────────────────────────────

  /** Sync platform DNS records for a deployment immediately after activation. */
  async syncDeploymentDns(id: string, workspaceId: string): Promise<void> {
    const deployment = await this.db.getDeployment(id);
    if (!deployment) throw new NotFoundException('That deployment does not exist.');
    const project = await this.db.getProject(deployment.projectId);
    if (!project || project.workspaceId !== workspaceId) {
      throw new NotFoundException('That deployment does not exist.');
    }
    return this.nairaCloudDeployments.syncDeploymentDns(id, workspaceId);
  }

  /** Builds the same commit again — used by "Redeploy" on a finished deployment. */
  async redeploy(id: string, userId: string): Promise<Deployment> {
    const deployment = await this.getDeployment(id, userId);
    if (deployment.state === 'DELETED') throw new ConflictException('This deployment was deleted.');
    const fresh = await this.db.createDeployment(deployment.projectId, {
      trigger: 'redeploy',
      commitSha: deployment.commit.sha,
      commitMessage: deployment.commit.message,
      author: deployment.commit.author,
    });
    return this.nairaCloudDeployments.sync(fresh, userId);
  }

  /**
   * Makes an earlier successful deployment live again by creating a new
   * rollback deployment that copies it.
   */
  async rollback(id: string, userId: string): Promise<{ deployment: Deployment; previousLiveId: string | null }> {
    const target = await this.getDeployment(id, userId);
    if (target.state !== 'RUNNING' || target.live)
      throw new ConflictException('No earlier deployment to roll back to');
    if (!target.providerReleaseId) {
      throw new ConflictException('This deployment has no immutable NairaCloud artifact to restore.');
    }

    const currentLive = (await this.db.deploymentsOfProject(target.projectId)).find(
      (deployment) => deployment.live,
    );
    const previousLiveId = currentLive?.id ?? null;

    const rollbackDeployment = await this.db.createDeployment(target.projectId, {
      trigger: 'rollback',
      commitSha: target.commit.sha,
      commitMessage: target.commit.message,
      author: target.commit.author,
      branch: target.commit.branch,
      config: target.config,
      previousLiveId,
    });
    const rollbackProject = await this.db.getProject(target.projectId);
    if (!rollbackProject) throw new NotFoundException('Project not found.');

    // NairaCloud restores the stored artifact, checks candidate health, and
    // changes the edge route. Deplogram marks it live only after ACTIVE.
    try {
      await this.nairaCloudDeployments.rollback(target, rollbackDeployment, userId);
    } catch (error) {
      this.logger.error(`Rollback deploy failed for ${rollbackDeployment.id}: ${error instanceof Error ? error.message : String(error)}`);
      await this.db.finishDeployment(rollbackDeployment.id, 'DEPLOY_FAILED');
    }
    const current = (await this.db.getDeployment(rollbackDeployment.id)) ?? rollbackDeployment;
    return { deployment: current, previousLiveId };
  }

  /** Delete an inactive release record without releasing the shared compute instance. */
  async deleteDeployment(id: string, userId: string): Promise<{ id: string; state: string; projectId: string }> {
    const deployment = await this.getDeployment(id, userId);
    if (deployment.live || IN_PROGRESS_STATES.includes(deployment.state)) {
      throw new ConflictException('Only completed, inactive deployments can be deleted.');
    }
    if (deployment.state !== 'DELETED') await this.db.finishDeployment(id, 'DELETED');
    return { id: deployment.id, state: 'DELETED', projectId: deployment.projectId };
  }

  private sort(
    deployments: Deployment[],
    sort: string | undefined,
  ): Deployment[] {
    const copy = [...deployments];
    switch (sort) {
      case 'created':
      case '-created':
        return copy.sort((a, b) => compareCreated(a, b, sort === '-created'));
      case 'duration':
      case '-duration':
        return copy.sort((a, b) => compareDuration(a, b, sort === '-duration'));
      default:
        return copy.sort((a, b) => compareCreated(a, b, false));
    }
  }

  private matchesQuery(deployment: Deployment, query: string): boolean {
    const needle = query.toLowerCase();
    return (
      deployment.projectName.toLowerCase().includes(needle) ||
      deployment.commit.message.toLowerCase().includes(needle) ||
      deployment.commit.sha.includes(needle)
    );
  }
}

function compareCreated(
  a: Deployment,
  b: Deployment,
  oldestFirst: boolean,
): number {
  const result = a.createdAt < b.createdAt ? 1 : -1;
  return oldestFirst ? -result : result;
}

function compareDuration(
  a: Deployment,
  b: Deployment,
  shortestFirst: boolean,
): number {
  const aDuration = a.durationSeconds ?? Number.MAX_SAFE_INTEGER;
  const bDuration = b.durationSeconds ?? Number.MAX_SAFE_INTEGER;
  const result = aDuration - bDuration;
  return shortestFirst ? result : -result;
}
