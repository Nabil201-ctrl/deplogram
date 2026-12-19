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
import { describeBuildFailure } from './deployment-failure.js';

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
    const page = boundedInteger(params.page, 1, 100_000);
    const pageSize = boundedInteger(params.pageSize, 20, 100);
    const states = params.status?.length
      ? [...new Set(params.status.flatMap((group) => STATUS_GROUPS[group] ?? []))]
      : undefined;
    const { items, total } = await this.db.pageDeployments(workspace.id, {
      ...params, states, page, pageSize,
    });
    // Serverless installations still rely on dashboard reconciliation. Never
    // contact the provider for historical releases; limit concurrent status
    // work and allow dedicated-worker installations to serve DB-only lists.
    if (process.env.DEPLOYMENT_LIST_RECONCILE !== 'false') {
      const candidates = items.filter((item) => item.live || IN_PROGRESS_STATES.includes(item.state));
      for (let start = 0; start < candidates.length; start += 4) {
        const batch = candidates.slice(start, start + 4);
        const results = await Promise.allSettled(batch.map((item) => this.nairaCloudDeployments.sync(item, userId)));
        for (const [i, result] of results.entries()) {
          if (result.status === 'fulfilled') {
            items[items.findIndex((item) => item.id === batch[i].id)] = result.value;
          }
        }
      }
    }
    return { items, total, page, pageSize };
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
    const existing = await this.db.findGitDeployment(workspace.id, project.id, commit.sha);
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

  startReconciliation(): () => void {
    let stopped = false;
    const poll = async () => {
      if (stopped) return;
      let delay = 2_000;
      try {
        const { deploymentId } = await this.reconcileNext();
        if (deploymentId) delay = 0;
      } catch (error) {
        this.logger.warn(`Deployment reconciliation failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      }
      if (!stopped) setTimeout(() => void poll(), delay).unref();
    };

    const concurrency = boundedInteger(Number(process.env.DEPLOYMENT_RECONCILE_CONCURRENCY ?? 4), 4, 32);
    for (let worker = 0; worker < concurrency; worker += 1) {
      void poll();
    }
    return () => { stopped = true; };
  }

  // ── logs ─────────────────────────────────────────────────────────────────────

  async getLogs(id: string, after: number, userId: string): Promise<DeploymentLogs> {
    const deployment = await this.getDeployment(id, userId);
    const stored = await this.db.getBuildLog(id, after);
    let events: Awaited<ReturnType<NairaCloudDeploymentService['deploymentEvents']>> = [];
    let liveLogs: Awaited<ReturnType<NairaCloudDeploymentService['deploymentActivity']>>['logs'] = [];
    let providerError: string | null = null;
    try {
      // Provider log lines are numbered from 2_000_000 so they never collide
      // with locally persisted lines or lifecycle events (1_000_000 + sequence).
      const afterLogs = after >= 2_000_000 && after < 3_000_000 ? after - 2_000_000 : undefined;
      const activity = await this.nairaCloudDeployments.deploymentActivity(deployment, userId, afterLogs);
      events = activity.events;
      liveLogs = activity.logs;
      providerError = activity.error ?? null;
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
          text: event.state === 'failed' ? describeBuildFailure(event.message) : event.message,
        };
      })
      .filter((line) => line.n > after);
    // Prefer the worker's realtime command/output stream when it is present;
    // fall back to the lifecycle events for older releases whose ephemeral
    // stream has already expired.
    const liveLines = liveLogs
      .map((line) => ({
        n: 2_000_000 + line.n,
        at: line.at,
        step: line.step,
        stream: line.stream,
        text: line.text,
      }))
      .filter((line) => line.n > after);
    const providerSource = liveLines.length > 0 ? liveLines : providerLines;
    // The realtime stream wins over lifecycle events, but a release's terminal
    // error must still be visible when the last output lines only say "Killed"
    // or stop at a non-zero command exit.
    const failedEvent = [...events].reverse().find((event) => event.state === 'failed');
    const failedMessage = failedEvent ? describeBuildFailure(failedEvent.message) : null;
    const liveAlreadyExplainsFailure = failedMessage
      ? liveLines.some((line) => line.text.includes(failedMessage))
      : false;
    const failureLines: DeploymentLogs['lines'] = [];
    if (
      providerError &&
      liveLines.length > 0 &&
      !liveAlreadyExplainsFailure &&
      !IN_PROGRESS_STATES.includes(deployment.state) &&
      3_000_000 > after
    ) {
      failureLines.push({
        n: 3_000_000,
        at: failedEvent?.at ?? liveLines.at(-1)?.at ?? deployment.createdAt,
        step: failedEvent?.step ?? liveLines.at(-1)?.step ?? 'deploy',
        stream: 'stderr',
        text: describeBuildFailure(providerError),
      });
    }
    return {
      lines: [...stored.lines, ...providerSource, ...failureLines].sort((a, b) => a.n - b.n),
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
      branch: deployment.commit.branch,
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

}

function boundedInteger(value: number, fallback: number, maximum: number): number {
  return Number.isFinite(value) ? Math.min(maximum, Math.max(1, Math.trunc(value))) : fallback;
}
