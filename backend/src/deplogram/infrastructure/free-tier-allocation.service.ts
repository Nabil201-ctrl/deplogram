import { Injectable, Logger, BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';

import { DatabaseService } from '../database/database.service.js';
import type { InfrastructureResource, InfrastructureResourceStatus } from '../database/database.js';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';
import { isInstanceNodeUnavailable, normalizeInstanceStatus } from './nairacloud-instance-status.js';
import {
  RUNTIME_BOOTSTRAP_TIMEOUT_MS,
  RUNTIME_BOOTSTRAP_VERSION,
  RUNTIME_LOG_POLL_MS,
  RUNTIME_STATUS_POLL_MS,
  runtimeBootstrapCommand,
  runtimeBootstrapEnabled,
} from './runtime-bootstrap.js';

const FREE_IMAGE = 'ubuntu-22.04';

export function freeTierEnabled(): boolean {
  return process.env.DEPLOGRAM_FREE_TIER !== 'false';
}

/**
 * Shared workspace compute allocation.
 *
 * A workspace owns one NairaCloud cluster. Every Deplogram project in that
 * workspace is routed to the same instance; the project count does not affect
 * allocation. CPU, memory, storage and provider quotas bound total capacity.
 */
@Injectable()
export class FreeTierAllocationService {
  private readonly logger = new Logger(FreeTierAllocationService.name);
  /** One warm-up per cluster; repeated allocations await the same promise. */
  private readonly runtimeWarmups = new Map<string, Promise<boolean>>();
  private readonly runtimeReady = new Set<string>();

  constructor(
    private readonly database: DatabaseService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

  /** One durable NairaCloud cluster per Deplogram workspace. Every project
   * in the workspace shares this instance; project count never provisions
   * extra compute. Capacity is enforced by the cluster plan at runtime. */
  async allocate(
    userId: string,
    projectName: string,
  ): Promise<{
    resource: InfrastructureResource;
    tier: 'free';
    message: string;
  }> {
    if (!this.controlPlane.isInternalConfigured()) {
      throw new ServiceUnavailableException(
        'Free-tier compute is not configured on this environment yet.',
      );
    }

    const db = this.database.engine;
    const workspace = await db.currentWorkspace(userId);
    const existing = await this.existingCluster(workspace.id);
    if (existing) return this.withRuntimeWarmup(workspace.id, this.allocation(existing));

    if (!freeTierEnabled()) throw new ServiceUnavailableException('Automatic compute provisioning is disabled.');
    const leases = this.database.getCollection('computeProvisioningLeases');
    const token = randomBytes(16).toString('hex');
    const now = new Date();
    try {
      await leases.updateOne(
        { _id: workspace.id, expiresAt: { $lte: now } },
        { $set: { token, expiresAt: new Date(now.getTime() + 120_000) } },
        { upsert: true },
      );
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      throw new ServiceUnavailableException('Compute provisioning is already in progress for this workspace.');
    }

    try {
      const concurrent = await this.existingCluster(workspace.id);
      if (concurrent) return this.withRuntimeWarmup(workspace.id, this.allocation(concurrent));
      return this.withRuntimeWarmup(workspace.id, await this.provision(workspace.id, projectName));
    } finally {
      await leases.deleteOne({ _id: workspace.id, token }).catch(() => undefined);
    }
  }

  private async existingCluster(workspaceId: string) {
    const resources = (await this.database.listInfrastructureResources(workspaceId, 'instance')).filter((resource) =>
      resource.provider === 'nairacloud' && resource.legacyResourceId &&
      resource.status !== 'failed' && resource.status !== 'deleting',
    );
    // A cluster can look RUNNING locally while its host node is offline. Never
    // hand that instance back to the deployment path: it can only fail during
    // artifact upload. Retire it so provisioning starts on a healthy node.
    const healthy: InfrastructureResource[] = [];
    for (const resource of resources) {
      if (await this.clusterIsHealthy(workspaceId, resource)) healthy.push(resource);
    }
    if (healthy.length <= 1) return healthy[0];

    const projects = await this.database.listProjects(workspaceId);
    const projectCounts = new Map<string, number>();
    for (const project of projects) {
      if (project.target?.provider === 'nairacloud' && project.target.resourceId) {
        const id = project.target.resourceId;
        projectCounts.set(id, (projectCounts.get(id) ?? 0) + 1);
      }
    }
    return healthy.sort((a, b) =>
      (projectCounts.get(b.id) ?? 0) - (projectCounts.get(a.id) ?? 0) ||
      Number(b.status === 'running') - Number(a.status === 'running'),
    )[0];
  }

  private async clusterIsHealthy(
    workspaceId: string,
    resource: InfrastructureResource,
  ): Promise<boolean> {
    const instanceId = resource.legacyResourceId;
    if (!instanceId) return false;
    let instance;
    try {
      instance = await this.controlPlane.getInstance(instanceId, workspaceId);
    } catch (error) {
      // A definitive provider answer (HTTP 404) retires the cluster; only
      // transient control-plane failures keep it for another check.
      if (error instanceof BadGatewayException && error.cause === 404) {
        await this.database.engine
          .updateInfrastructureResourceStatus(workspaceId, resource.id, 'failed')
          .catch(() => undefined);
        this.logger.warn(
          `Retiring workspace ${workspaceId} cluster ${instanceId}: instance no longer exists on NairaCloud.`,
        );
        return false;
      }
      this.logger.warn(
        `Could not verify workspace ${workspaceId} cluster ${instanceId}; keeping it: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      return true;
    }
    if (isInstanceNodeUnavailable(instance) || normalizeInstanceStatus(instance?.status) === 'failed') {
      this.logger.warn(
        `Retiring workspace ${workspaceId} cluster ${instanceId}: node ${instance?.nodeStatus ?? 'unknown'}, instance ${instance?.status ?? 'unknown'}.`,
      );
      await this.database.engine
        .updateInfrastructureResourceStatus(workspaceId, resource.id, 'failed')
        .catch(() => undefined);
      return false;
    }
    return true;
  }

  /** Provision a replacement after the current cluster's node went offline. */
  async replaceUnhealthy(
    userId: string,
    projectName: string,
    staleResourceId: string,
  ): Promise<{ resource: InfrastructureResource; tier: 'free'; message: string }> {
    const workspace = await this.database.engine.currentWorkspace(userId);
    await this.database.engine
      .updateInfrastructureResourceStatus(workspace.id, staleResourceId, 'failed')
      .catch(() => undefined);
    const allocation = await this.provision(workspace.id, projectName);
    return this.withRuntimeWarmup(workspace.id, allocation);
  }

  private allocation(resource: InfrastructureResource) {
    return {
      resource,
      tier: 'free' as const,
      message: resourceMessage(resource.status) ?? 'This workspace uses its existing shared compute cluster.',
    };
  }

  /**
   * Start the runtime bootstrap without blocking allocation. Account creation
   * already runs allocation in the background, so the toolchain installs while
   * the user creates their first project instead of on the first deploy.
   */
  private withRuntimeWarmup<T extends { resource: InfrastructureResource }>(
    workspaceId: string,
    allocation: T,
  ): T {
    const instanceId = allocation.resource.legacyResourceId;
    if (instanceId) {
      void this.ensureRuntimes(workspaceId, instanceId).then((ready) => {
        if (ready) {
          this.logger.log(
            `Runtime toolchain ready for workspace ${workspaceId} cluster ${instanceId}.`,
          );
        }
      });
    }
    return allocation;
  }

  /**
   * Idempotently install Node.js, Python, Go and PHP in a workspace cluster.
   * Concurrent callers share one run, and a guest-side version marker makes
   * later allocations a no-op. Failures are logged but never block allocation:
   * the deployment path still has its on-demand install as a fallback.
   */
  async ensureRuntimes(
    workspaceId: string,
    instanceId: string,
    options: {
      timeoutMs?: number;
      statusPollMs?: number;
      logPollMs?: number;
    } = {},
  ): Promise<boolean> {
    if (!runtimeBootstrapEnabled() || !instanceId) return false;
    const key = `${workspaceId}:${instanceId}`;
    if (this.runtimeReady.has(key)) return true;
    const pending = this.runtimeWarmups.get(key);
    if (pending) return pending;

    const run = this.runRuntimeBootstrap(workspaceId, instanceId, options)
      .then((ready) => {
        if (ready) this.runtimeReady.add(key);
        return ready;
      })
      .catch((error) => {
        this.logger.warn(
          `Runtime bootstrap for workspace ${workspaceId} cluster ${instanceId} failed: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
        return false;
      })
      .finally(() => {
        this.runtimeWarmups.delete(key);
      });
    this.runtimeWarmups.set(key, run);
    return run;
  }

  /**
   * Wait for an in-flight warm-up so a first deployment does not race a
   * package install. Returns false when no warm-up is running (for example
   * after an API restart) or when the wait times out.
   */
  async waitForRuntimes(
    workspaceId: string,
    instanceId: string,
    timeoutMs = 3 * 60_000,
  ): Promise<boolean> {
    if (this.runtimeReady.has(`${workspaceId}:${instanceId}`)) return true;
    const pending = this.runtimeWarmups.get(`${workspaceId}:${instanceId}`);
    if (!pending) return false;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Confirm runtimes are already installed on the guest (version marker
   * present). Never installs anything — used by the deployment path so a
   * missing marker never blocks a deployment.
   */
  async checkRuntimesInstalled(workspaceId: string, instanceId: string): Promise<void> {
    if (!runtimeBootstrapEnabled() || !instanceId) return;
    const key = `${workspaceId}:${instanceId}`;
    if (this.runtimeReady.has(key)) return;
    try {
      const check = await this.controlPlane.execInstanceStart(
        instanceId,
        `[ -f /opt/nairacloud/.deplogram-runtimes ] && cat /opt/nairacloud/.deplogram-runtimes | grep -qx "${RUNTIME_BOOTSTRAP_VERSION}" && echo RUNTIMES_OK || echo RUNTIMES_MISSING`,
        workspaceId,
      );
      let cursor = 0;
      const deadline = Date.now() + 30_000;
      for (;;) {
        const logs = await this.controlPlane.execInstanceLogs(check.sessionId, cursor, workspaceId);
        for (const line of logs.lines ?? []) {
          cursor = Math.max(cursor, line.n);
          if (line.text.trim() === 'RUNTIMES_OK') {
            this.runtimeReady.add(key);
            return;
          }
        }
        if (logs.done) return;
        if (Date.now() > deadline) return;
        await sleep(1_000);
      }
    } catch {
      // Ignore — deployment will proceed and fall back to its installCommand.
    }
  }

  /** True while a cluster is still installing its runtime toolchain. */
  runtimeWarmupPending(workspaceId: string, instanceId: string): boolean {
    return this.runtimeWarmups.has(`${workspaceId}:${instanceId}`);
  }

  private async runRuntimeBootstrap(
    workspaceId: string,
    instanceId: string,
    options: {
      timeoutMs?: number;
      statusPollMs?: number;
      logPollMs?: number;
    },
  ): Promise<boolean> {
    const timeoutMs = options.timeoutMs ?? RUNTIME_BOOTSTRAP_TIMEOUT_MS;
    const statusPollMs = options.statusPollMs ?? RUNTIME_STATUS_POLL_MS;
    const logPollMs = options.logPollMs ?? RUNTIME_LOG_POLL_MS;
    const deadline = Date.now() + timeoutMs;

    await this.waitForInstanceRunning(workspaceId, instanceId, deadline, statusPollMs);
    const { sessionId } = await this.startInstanceExecWithRetry(
      instanceId,
      runtimeBootstrapCommand(),
      workspaceId,
      deadline,
      statusPollMs,
    );

    let cursor = 0;
    const tail: string[] = [];
    for (;;) {
      const logs = await this.controlPlane.execInstanceLogs(sessionId, cursor, workspaceId);
      for (const line of logs.lines ?? []) {
        cursor = Math.max(cursor, line.n);
        tail.push(line.text);
        if (tail.length > 40) tail.shift();
      }
      if (logs.done) {
        if ((logs.exitCode ?? 1) !== 0) {
          throw new Error(
            `runtime bootstrap exited with code ${logs.exitCode ?? 'unknown'}: ${tail.slice(-8).join(' ').slice(0, 600)}`,
          );
        }
        // Verify every expected runtime binary is actually available after install.
        const check = await this.controlPlane.execInstanceStart(
          instanceId,
          `command -v node && command -v npm && command -v python3 && command -v pip3 && command -v go && command -v php && command -v composer && echo "RUNTIMES_VERIFIED"`,
          workspaceId,
        );
        let cursor = 0;
        let verified = false;
        for (;;) {
          const logs = await this.controlPlane.execInstanceLogs(check.sessionId, cursor, workspaceId);
          for (const line of logs.lines ?? []) {
            cursor = Math.max(cursor, line.n);
            if (line.text.trim() === 'RUNTIMES_VERIFIED') {
              verified = true;
            }
          }
          if (logs.done) {
            if (!verified) {
              this.logger.warn(
                `Runtime bootstrap completed but not all runtimes verified for workspace ${workspaceId} cluster ${instanceId}.`,
              );
            }
            return verified;
          }
          if (Date.now() >= deadline) {
            await this.controlPlane.execInstanceKill(check.sessionId, workspaceId).catch(() => undefined);
            throw new Error('runtime verification timed out');
          }
          await sleep(logPollMs);
        }
      }
      if (Date.now() >= deadline) {
        await this.controlPlane.execInstanceKill(sessionId, workspaceId).catch(() => undefined);
        throw new Error('runtime bootstrap timed out');
      }
      await sleep(logPollMs);
    }
  }

  /**
   * An instance can report RUNNING before the node agent finishes applying its
   * SSH root password (the agent applies it asynchronously a few seconds after
   * container start). Retry that short SSH readiness window instead of failing
   * the whole runtime bootstrap on the first connect attempt.
   */
  private async startInstanceExecWithRetry(
    instanceId: string,
    command: string,
    workspaceId: string,
    deadline: number,
    pollMs: number,
  ): Promise<{ sessionId: string }> {
    const retryUntil = Math.min(deadline, Date.now() + 60_000);
    for (;;) {
      try {
        return await this.controlPlane.execInstanceStart(instanceId, command, workspaceId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const retryable = message.includes('SSH_CONNECT_FAILED') ||
          message.includes('INSTANCE_NOT_READY');
        if (!retryable || Date.now() >= retryUntil) throw error;
        await sleep(Math.min(pollMs, 5_000));
      }
    }
  }

  private async waitForInstanceRunning(
    workspaceId: string,
    instanceId: string,
    deadline: number,
    pollMs: number,
  ): Promise<void> {
    for (;;) {
      let instance;
      try {
        instance = await this.controlPlane.getInstance(instanceId, workspaceId);
      } catch (error) {
        if (Date.now() >= deadline) throw error;
        await sleep(pollMs);
        continue;
      }
      const status = normalizeInstanceStatus(instance?.status);
      if (status === 'running') return;
      if (status === 'failed' || status === 'deleting') {
        throw new Error(`cluster is ${status}`);
      }
      if (Date.now() >= deadline) {
        throw new Error(`cluster did not start in time (last status: ${status})`);
      }
      await sleep(pollMs);
    }
  }

  private async provision(workspaceId: string, projectName: string) {
    const db = this.database.engine;
    const prefix = `dpl-${createHash('sha256').update(workspaceId).digest('hex').slice(0, 20)}`;
    try {
      // Recover a provider instance after a timeout or interrupted local write.
      const tracked = (await this.controlPlane.listWorkspaceInstances(workspaceId)).filter((instance) =>
        instance.hostname === prefix || instance.hostname?.startsWith(prefix + '-'),
      );
      const existing = tracked.find((instance) =>
        !['failed', 'deleting'].includes(normalizeInstanceStatus(instance.status)) &&
        !isInstanceNodeUnavailable(instance),
      );
      const names = new Set(tracked.map((instance) => instance.hostname));
      let suffix = 0;
      let hostname = prefix;
      while (names.has(hostname)) hostname = `${prefix}-${++suffix}`;
      const plan = existing ? null : await this.selectFreePlan(workspaceId);
      const instance = existing ?? (await this.controlPlane.createInstance({
        planId: plan!.id,
        hostname,
        image: FREE_IMAGE,
        imageType: 'os',
        authMethod: 'password',
        rootPassword: `${randomBytes(24).toString('base64url')}Aa1!`,
      }, workspaceId)).instance;
      const upstreamId = instance?.id ?? instance?._id;
      if (!upstreamId) throw new ServiceUnavailableException('The provider did not return a compute identifier.');
      const resource = await db.createInfrastructureResource({
        workspaceId,
        kind: 'instance',
        name: instance.hostname || `${projectName}-cluster`,
        status: normalizeInstanceStatus(instance.status),
        provider: 'nairacloud',
        region: instance.region ?? null,
        legacyResourceId: String(upstreamId),
        cpu: instance.plan?.cpu ?? plan?.cpu ?? null,
        memoryMb: instance.plan?.ramMb ?? plan?.ramMb ?? null,
        diskGb: instance.plan?.storageGb ?? plan?.storageGb ?? null,
      });
      return this.allocation(resource);
    } catch (error) {
      this.logger.warn(`Shared cluster provisioning deferred for workspace ${workspaceId}: ${error instanceof Error ? error.message : 'unknown error'}`);
      throw error;
    }
  }

  private async selectFreePlan(workspaceId: string) {
    const plans = await this.controlPlane.listPlans(workspaceId);
    const usable = plans.filter(
      (plan) => plan.status !== 'DISABLED' && plan.priceNgn === 0 && plan.cpu && plan.ramMb,
    );
    const plan =
      usable.find((candidate) => candidate.slug === 'free') ??
      usable.find((candidate) => !candidate.dedicated) ??
      usable[0];
    if (!plan?.id) {
      throw new ServiceUnavailableException('No free compute plan is available right now.');
    }
    return plan;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resourceMessage(status: InfrastructureResourceStatus): string | null {
  if (status === 'running') {
    return 'Your shared compute cluster is running. New and existing projects deploy into this cluster.';
  }
  if (status === 'provisioning' || status === 'unknown') {
    return 'You are on the free tier. Your shared compute cluster is still provisioning — deployments will start when it is ready.';
  }
  return null;
}
