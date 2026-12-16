import { ownsDomain } from '../projects/custom-domain-dns.js';
import { BadGatewayException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { posix } from 'node:path';

import { DatabaseService } from '../database/database.service.js';
import type { InfrastructureResource } from '../database/database.js';
import { FreeTierAllocationService } from './free-tier-allocation.service.js';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';
import { isInstanceNodeUnavailable, normalizeInstanceStatus } from './nairacloud-instance-status.js';
import { PlatformDnsService } from './platform-dns.service.js';
import {
  submissionAttemptsExhausted,
  submissionBackoffMs,
} from './submission-backoff.js';
import { INFRASTRUCTURE_EXECUTION_PORT } from './infrastructure-execution.port.js';
import type { InfrastructureExecutionPort } from './infrastructure-execution.port.js';
import type { Deployment, BuildLogLine, Project } from '../types.js';

function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

type InstanceReadiness =
  | { resource: InfrastructureResource; nodeStatus: string | null; unhealthy?: boolean }
  | 'provisioning';

/**
 * Coordinates Deplogram releases with its private NairaCloud infrastructure worker.
 * NairaCloud owns the durable build job, immutable artifact, health gate and
 * production route activation. Deplogram only marks a deployment live after
 * NairaCloud reports that activation completed.
 */
@Injectable()
export class NairaCloudDeploymentService {
  private readonly logger = new Logger(NairaCloudDeploymentService.name);
  private readonly pendingSyncs = new Map<string, Promise<Deployment>>();
  private readonly pendingReadiness = new Map<string, Promise<InstanceReadiness>>();

  constructor(
    private readonly database: DatabaseService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
    private readonly platformDns: PlatformDnsService,
    @Inject(INFRASTRUCTURE_EXECUTION_PORT)
    private readonly execution: InfrastructureExecutionPort,
    private readonly freeTier: FreeTierAllocationService,
  ) {}

  async deploy(
    userId: string,
    project: Project,
    deployment: Deployment,
  ): Promise<{ releaseId: string | null; status: string }> {
    const deployments = this.database.getCollection('deployments');
    const token = randomUUID();
    const now = new Date();
    const claimed = await deployments.findOneAndUpdate(
      {
        id: deployment.id,
        state: { $in: ['QUEUED', 'BUILDING', 'BUILT', 'DEPLOYING'] },
        providerReleaseId: null,
        $and: [
          // One submission at a time, even when several dashboard polls race.
          { $or: [{ submissionLease: null }, { 'submissionLease.expiresAt': { $lte: now } }] },
          // Respect the backoff written after the previous failed attempt.
          { $or: [{ nextSubmissionAt: null }, { nextSubmissionAt: { $lte: now } }] },
        ],
      },
      { $set: { submissionLease: { token, expiresAt: new Date(now.getTime() + 5 * 60_000) } } },
      { projection: { id: 1 }, returnDocument: 'after' },
    );
    if (!claimed) return { releaseId: null, status: 'RECONCILING' };
    try {
      const result = await this.deployInternal(userId, project, deployment);
      // A successful submission (or a cluster still provisioning) clears the
      // failure counters so the next outage starts with a fresh backoff.
      await deployments.updateOne(
        { id: deployment.id },
        { $unset: { submissionAttempts: '', nextSubmissionAt: '', submissionIssue: '' } },
      ).catch(() => undefined);
      return result;
    } catch (error) {
      const permanent = error instanceof UnprocessableEntityException;
      const accessDenied = error instanceof BadGatewayException && (error.cause === 401 || error.cause === 403);
      const reason = permanent ? error.message : accessDenied
        ? 'NairaCloud denied access to the workspace cluster. Deployment submission will retry.'
        : 'Deployment submission is waiting for the infrastructure service. It will retry automatically.';
      const attempts = await this.recordSubmissionFailure(deployment.id, reason);
      if (permanent || submissionAttemptsExhausted(attempts)) {
        await this.database.engine.finishDeployment(deployment.id, 'DEPLOY_FAILED');
        if (!permanent) {
          await this.recordSubmissionIssue(
            deployment.id,
            `Deployment submission stopped after ${attempts} attempts. Redeploy once the infrastructure service recovers.`,
          );
        }
      } else {
        await deployments.updateOne(
          { id: deployment.id, providerReleaseId: null },
          { $set: { nextSubmissionAt: new Date(Date.now() + submissionBackoffMs(attempts)) } },
        ).catch(() => undefined);
      }
      this.logger.warn(
        `Deployment submission for ${deployment.id} (attempt ${attempts}): ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw error;
    } finally {
      await deployments.updateOne(
        { id: deployment.id, 'submissionLease.token': token },
        { $unset: { submissionLease: '' } },
      ).catch(() => undefined);
    }
  }

  private async deployInternal(
    userId: string,
    project: Project,
    deployment: Deployment,
  ): Promise<{ releaseId: string | null; status: string }> {
    if (project.target && project.target.provider !== 'nairacloud') {
      throw new UnprocessableEntityException('This project is not connected to a NairaCloud instance.');
    }
    if (!this.controlPlane.isInternalConfigured()) {
      throw new ServiceUnavailableException('Deplogram internal infrastructure service credentials are not configured.');
    }

    const config = deployment.config;
    const isStatic = project.runtime === 'static' || project.runtime === 'vite';
    const outputDirectory = (config.outputDirectory ?? (project.runtime === 'vite' ? 'dist' : isStatic ? '.' : null))?.trim() || null;
    if (outputDirectory && (posix.isAbsolute(outputDirectory) || outputDirectory.split('/').includes('..'))) {
      throw new UnprocessableEntityException('Use a build output directory inside the project.');
    }

    // Runtime defaults so backend projects don't need manual config.
    const defaultStartCommand = ['node', 'nextjs', 'express', 'nuxt', 'sveltekit', 'remix', 'astro'].includes(project.runtime) ? 'npm start'
      : project.runtime === 'python' ? 'python3 -m http.server "$PORT"'
      : project.runtime === 'go' ? './app'
      : project.runtime === 'php' ? 'php artisan serve'
      : null;
    const defaultPort = project.runtime === 'node' ? 3000
      : project.runtime === 'python' ? 8000
      : project.runtime === 'go' ? 8080
      : project.runtime === 'php' ? 8000
      : null;

    const startCommand = isStatic
      ? `python3 -m http.server "$PORT" --directory ${shellQuote(outputDirectory ?? '.')}`
      : (config.startCommand?.trim() ?? defaultStartCommand);
    const port = config.port ?? defaultPort ?? (isStatic ? 3000 : null);
    if (!startCommand || !port || port < 1 || port > 65535) {
      throw new UnprocessableEntityException(
        'This project needs a valid start command and application port before it can be deployed.',
      );
    }
    if (isStatic && !outputDirectory) {
      throw new UnprocessableEntityException('Set the build output directory (for example dist) before deploying a static site.');
    }

    const healthPath = (config.healthPath ?? '/').trim() || '/';

    const db = this.database.engine;
    const workspace = await db.currentWorkspace(userId);
    if (project.workspaceId && project.workspaceId !== workspace.id) {
      throw new UnprocessableEntityException('The project does not belong to this workspace.');
    }

    let targetResourceId = project.target?.resourceId;
    if (!targetResourceId) {
      // Auto-allocate a free shared cluster for this workspace when no target
      // is set on the project (e.g. projects created before auto-allocation).
      const allocation = await this.freeTier.allocate(userId, project.name);
      targetResourceId = allocation.resource.id;
      await db.updateProject(project.id, {
        target: { provider: 'nairacloud', resourceId: targetResourceId, label: allocation.resource.name },
      });
    }
    const readiness = await this.ensureInstanceReady(workspace.id, targetResourceId);
    if (readiness === 'provisioning') {
      return { releaseId: null, status: 'PROVISIONING' };
    }
    let resource = readiness.resource;
    if (readiness.unhealthy || isInstanceNodeUnavailable({ nodeStatus: readiness.nodeStatus })) {
      // The container still claims to be running, but its host is gone, or a
      // previous provisioning attempt failed. Move the project onto a freshly
      // provisioned cluster instead of retrying against an unusable target.
      const replacement = await this.reallocateCluster(userId, project, workspace.id, resource);
      if (!replacement) return { releaseId: null, status: 'PROVISIONING' };
      resource = replacement.resource;
    }
    // Account creation pre-installs the runtime toolchain. Ensure runtimes are
    // installed before deploying so the deploy-time installCommand doesn't have
    // to install Node.js (slow and fragile, exit code 100). Start warm-up if
    // none is in flight (e.g. after an API restart cleared the in-memory cache).
    // If verification fails (e.g. exec unreachable), proceed anyway — the
    // installCommand handles runtime install as a fallback rather than blocking
    // the deployment indefinitely.
    if (resource.legacyResourceId) {
      const runtimesReady = await this.freeTier.ensureRuntimes(workspace.id, resource.legacyResourceId);
      if (!runtimesReady) {
        this.logger.warn(
          `Runtimes not verified for workspace ${workspace.id} cluster ${resource.legacyResourceId}; proceeding with on-demand install.`,
        );
      }
    }
    const isCodepadRepo = typeof project.repository === 'string' && (project.repository.startsWith('codepad_') || project.repository.startsWith('pad_'));
    let repository;
    if (!isCodepadRepo) {
      repository = (await db.getRepositories(userId)).find(
        (candidate) => candidate.id === project.repository || candidate.fullName === project.repository,
      );
      if (!repository) {
        throw new UnprocessableEntityException(
          'The connected GitHub repository is no longer available. Reconnect GitHub and try again.',
        );
      }
    }

    // Older queued deployments used a placeholder. Pin it once before submission.
    if (repository && /^0{40}$/.test(deployment.commit.sha)) {
      const branch = (await this.database.getBranches(repository.id, userId))
        .find((candidate) => candidate.name === deployment.commit.branch);
      if (!branch?.commit.sha || /^0+$/.test(branch.commit.sha)) {
        throw new UnprocessableEntityException('That GitHub branch has no deployable commit.');
      }
      const updated = await this.database.getCollection('deployments').findOneAndUpdate(
        { id: deployment.id, 'commit.sha': deployment.commit.sha },
        { $set: { 'commit.sha': branch.commit.sha } },
        { returnDocument: 'after', projection: { commit: 1 } },
      );
      const commit = updated?.commit ?? (await db.getDeployment(deployment.id))?.commit;
      if (!commit?.sha || /^0+$/.test(commit.sha)) {
        throw new UnprocessableEntityException('That deployment no longer has a deployable commit.');
      }
      deployment = { ...deployment, commit };
    }

    const sourceArchive = isCodepadRepo
      ? await db.getRepositoryArchive(userId, project.repository, deployment.commit.sha, project.id)
      : await db.getRepositoryArchive(userId, repository!.id, deployment.commit.sha);
    if (!sourceArchive.length || sourceArchive.length > 25 * 1024 * 1024) {
      throw new UnprocessableEntityException('The source archive must be between 1 byte and 25 MiB.');
    }
    const env = Object.fromEntries(
      (project.env ?? [])
        .filter((item) => item.value !== null)
        .map((item) => [item.key, item.value as string]),
    );
    const customDomains = (config.customDomains ?? []).filter(domain => project.config.customDomains?.includes(domain));
    for (const domain of customDomains) {
      if (!await ownsDomain(domain, project.id)) {
        throw new UnprocessableEntityException(`Publish the project verification TXT record for ${domain} before deploying.`);
      }
    }
    const response = await this.execution.submitRelease({
      deploymentId: deployment.id,
      instanceId: resource.legacyResourceId!,
      projectId: project.id,
      projectName: project.name,
      artifactBase64: sourceArchive.toString('base64'),
      sha256: createHash('sha256').update(sourceArchive).digest('hex'),
      installCommand: config.installCommand ?? undefined,
      buildCommand: config.buildCommand ?? undefined,
      outputDirectory: outputDirectory === '.' ? undefined : outputDirectory ?? undefined,
      rootDirectory: config.rootDirectory ?? '',
      stripTopLevel: true,
      env,
      startCommand,
      port,
      healthPath,
      customDomains,
    }, workspace.id);

    if (!response?.id) {
      throw new Error('NairaCloud accepted the request without returning a release identifier.');
    }
    await db.setDeploymentProviderReleaseId(deployment.id, response.id);
    await db.finishDeployment(deployment.id, 'DEPLOYING');
    this.logger.log(
      `Submitted deployment ${deployment.id} to NairaCloud release ${response.id} for workspace ${workspace.id}`,
    );
    return { releaseId: response.id, status: response.status };
  }
  /** Release an instance back to the pool so another project can use it. */
  async releaseInstance(workspaceId: string, resourceId: string): Promise<void> {
    await this.controlPlane.releaseInstance(resourceId, workspaceId);
  }


  /**
   * Returns the instance when it is running, or `'provisioning'` while the
   * free-tier allocator is still creating it. Failed instances are permanent.
   */
  private async ensureInstanceReady(
    workspaceId: string,
    resourceId: string,
  ): Promise<InstanceReadiness> {
    const key = JSON.stringify([workspaceId, resourceId]);
    const pending = this.pendingReadiness.get(key);
    if (pending) return pending;

    const request = this.checkInstanceReadiness(workspaceId, resourceId);
    this.pendingReadiness.set(key, request);
    try {
      return await request;
    } finally {
      this.pendingReadiness.delete(key);
    }
  }

  private async checkInstanceReadiness(workspaceId: string, resourceId: string): Promise<InstanceReadiness> {
    const db = this.database.engine;
    let resource = await db.getInfrastructureResource(workspaceId, resourceId);
    if (!resource || resource.kind !== 'instance' || !resource.legacyResourceId) {
      throw new UnprocessableEntityException(
        'The selected NairaCloud instance is no longer available in this workspace.',
      );
    }
    if (resource.provider !== 'nairacloud') {
      throw new UnprocessableEntityException(
        'This deployment target is not a managed NairaCloud instance.',
      );
    }
    // Ask NairaCloud for the authoritative lifecycle status. Provisioning is
    // asynchronous, so the first submit can arrive before the instance is up.
    let nodeStatus: string | null = null;
    try {
      const instance = await this.controlPlane.getInstance(resource.legacyResourceId, workspaceId);
      nodeStatus = instance?.nodeStatus ?? null;
      const status = normalizeInstanceStatus(instance?.status);
      if (status !== resource.status) {
        const updated = await db.updateInfrastructureResourceStatus(
          workspaceId,
          resource.id,
          status,
        );
        if (updated) resource = updated;
      }
    } catch (error) {
      if (error instanceof BadGatewayException && error.cause === 404) {
        // The instance no longer exists on NairaCloud. Mark it failed so the
        // next submission re-allocates a fresh cluster instead of failing permanently.
        await db.updateInfrastructureResourceStatus(workspaceId, resource.id, 'failed').catch(() => undefined);
        return { resource, nodeStatus: null, unhealthy: true };
      }
      throw error;
    }

    if (resource.status === 'running') return { resource, nodeStatus };
    if (resource.status === 'stopped') {
      await this.controlPlane.actionInstance(resource.legacyResourceId!, 'start', workspaceId);
      await db.updateInfrastructureResourceStatus(workspaceId, resource.id, 'provisioning');
      return 'provisioning';
    }
    if (resource.status === 'failed' || resource.status === 'deleting') {
      // Do not fail the whole deployment permanently: the project can be moved
      // to a replacement cluster automatically on this same submission.
      return { resource, nodeStatus, unhealthy: true };
    }
    return 'provisioning';
  }

  /**
   * Retire a cluster whose node is unavailable and move the project to a new
   * instance. Returns null while the replacement is still provisioning so the
   * caller can defer submission and let the queue retry.
   */
  private async reallocateCluster(
    userId: string,
    project: Project,
    workspaceId: string,
    stale: InfrastructureResource,
  ): Promise<{ resource: InfrastructureResource; nodeStatus: string | null } | null> {
    this.logger.warn(
      `Replacing workspace ${workspaceId} cluster ${stale.legacyResourceId ?? stale.id}: its node is unavailable.`,
    );
    const allocation = await this.freeTier.replaceUnhealthy(userId, project.name, stale.id);
    await this.database.engine.updateProject(project.id, {
      target: {
        provider: 'nairacloud',
        resourceId: allocation.resource.id,
        label: allocation.resource.name,
      },
    });
    const readiness = await this.ensureInstanceReady(workspaceId, allocation.resource.id);
    return readiness === 'provisioning' ? null : readiness;
  }

  async rollback(
    target: Deployment,
    rollbackDeployment: Deployment,
    userId: string,
  ): Promise<{ releaseId: string; status: string }> {
    if (!target.providerReleaseId) {
      throw new UnprocessableEntityException(
        'This deployment has no stored NairaCloud artifact, so it cannot be rolled back without rebuilding.',
      );
    }
    const workspace = await this.database.engine.currentWorkspace(userId);
    const response = await this.execution.rollbackRelease(
      target.providerReleaseId,
      rollbackDeployment.id,
      workspace.id,
    );
    if (!response?.id) {
      throw new Error('NairaCloud did not return the rollback release identifier.');
    }
    const db = this.database.engine;
    await db.setDeploymentProviderReleaseId(rollbackDeployment.id, response.id);
    await db.finishDeployment(rollbackDeployment.id, 'DEPLOYING');
    return { releaseId: response.id, status: response.status };
  }


  private async persistProductionUrl(projectId: string, deploymentId: string, rawUrl: string): Promise<void> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      this.logger.warn(`Ignoring invalid NairaCloud deployment URL for ${deploymentId}`);
      return;
    }
    if (
      url.protocol !== 'https:' ||
      !url.hostname.endsWith('.nairacloud.xyz') ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    ) {
      this.logger.warn(`Ignoring unexpected NairaCloud deployment URL for ${deploymentId}`);
      return;
    }
    const db = this.database.engine;
    await db.setDeploymentUrl(deploymentId, url.origin);
    await db.setProjectUrl(projectId, url.origin);
  }

  async deploymentEvents(deployment: Deployment, userId: string) {
    if (!deployment.providerReleaseId) return [];
    const workspace = await this.database.engine.currentWorkspace(userId);
    const release = await this.execution.getRelease(deployment.providerReleaseId, workspace.id, { includeLogs: false });
    return release.events ?? [];
  }

  async deploymentActivity(deployment: Deployment, userId: string) {
    if (!deployment.providerReleaseId) return { events: [], logs: [] as BuildLogLine[] };
    const workspace = await this.database.engine.currentWorkspace(userId);
    const release = await this.execution.getRelease(deployment.providerReleaseId, workspace.id, { includeLogs: false });
    const events = release.events ?? [];
    const logs: BuildLogLine[] = [];
    return { events, logs };
  }

  /** Reconcile the dashboard state with the authoritative NairaCloud release. */
  async sync(deployment: Deployment, userId?: string): Promise<Deployment> {
    // Coalesce overlapping polls for the same authenticated user and release.
    // Do not share a result across users or cache failures.
    const key = JSON.stringify([userId, deployment.id]);
    const pending = this.pendingSyncs.get(key);
    if (pending) return pending;
    const request = this.syncOnce(deployment, userId);
    this.pendingSyncs.set(key, request);
    try {
      return await request;
    } finally {
      if (this.pendingSyncs.get(key) === request) this.pendingSyncs.delete(key);
    }
  }

  private async syncOnce(deployment: Deployment, userId?: string): Promise<Deployment> {
    if (['BUILD_FAILED', 'DEPLOY_FAILED', 'CRASHED', 'DELETED'].includes(deployment.state)) {
      return deployment;
    }

    if (!deployment.providerReleaseId) {
      if (!userId || deployment.trigger === 'rollback' ||
          !['QUEUED', 'BUILDING', 'BUILT', 'DEPLOYING'].includes(deployment.state)) return deployment;
      const db = this.database.engine;
      const project = await db.getProject(deployment.projectId);
      if (!project) return deployment;

      try {
        const result = await this.deploy(userId, project, deployment);
        if (!result.releaseId) return (await db.getDeployment(deployment.id)) ?? deployment;
        deployment = (await db.getDeployment(deployment.id)) ?? deployment;
      } catch {
        return (await db.getDeployment(deployment.id)) ?? deployment;
      }
    }

    if (!deployment.providerReleaseId) return deployment;
    if (!userId) return deployment;

    try {
      const workspace = await this.database.engine.currentWorkspace(userId);
      const release = await this.controlPlane.getRelease(deployment.providerReleaseId, workspace.id, { includeLogs: false });
      const db = this.database.engine;

      if (release.status === 'ACTIVE' && release.isActive) {
        if (release.url && (!deployment.live || !deployment.url)) {
          await this.persistProductionUrl(deployment.projectId, deployment.id, release.url);
        }
        if (!deployment.live || deployment.state !== 'RUNNING') {
          await db.finishDeployment(deployment.id, 'RUNNING');
          await db.markLive(deployment.projectId, deployment.id);
          await this.syncHostedDns(deployment.id, workspace.id, release);
        }
      } else if (release.status === 'ACTIVE' || release.status === 'SUPERSEDED') {
        await db.finishDeployment(deployment.id, 'RUNNING');
        if (deployment.live) {
          await db.unmarkLive(deployment.projectId, deployment.id);
        }
      } else if (release.status === 'FAILED' || release.status === 'RECOVERY_REQUIRED') {
        await db.finishDeployment(deployment.id, 'DEPLOY_FAILED');
        this.logger.error(
          `NairaCloud release ${release.id} failed for deployment ${deployment.id}: ${release.error ?? release.status}`,
        );
      } else if (deployment.state !== 'DEPLOYING') {
        await db.finishDeployment(deployment.id, 'DEPLOYING');
      }
      return (await db.getDeployment(deployment.id)) ?? deployment;
    } catch (error) {
      // A temporary status API failure must not mark a healthy production
      // deployment as failed. The next dashboard poll will reconcile again.
      this.logger.warn(
        `Could not reconcile NairaCloud release for deployment ${deployment.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return deployment;
    }
  }

  private async recordSubmissionFailure(deploymentId: string, reason: string): Promise<number> {
    let attempts = 1;
    try {
      const updated = await this.database.getCollection('deployments').findOneAndUpdate(
        { id: deploymentId, providerReleaseId: null },
        { $inc: { submissionAttempts: 1 }, $set: { lastSubmissionAt: new Date() } },
        { returnDocument: 'after', projection: { submissionAttempts: 1 } },
      );
      if (updated?.submissionAttempts) attempts = Number(updated.submissionAttempts);
    } catch {
      this.logger.warn(`Could not record submission attempt for deployment ${deploymentId}.`);
    }
    await this.recordSubmissionIssue(deploymentId, reason);
    return attempts;
  }

  private async recordSubmissionIssue(deploymentId: string, reason: string): Promise<void> {
    try {
      const updated = await this.database.getCollection('deployments').updateOne(
        { id: deploymentId, providerReleaseId: null, submissionIssue: { $ne: reason } },
        { $set: { submissionIssue: reason } },
      );
      if (updated.modifiedCount === 1) {
        await this.database.engine.appendBuildLog(deploymentId, [['deploy', 'stderr', reason]]);
      }
    } catch {
      this.logger.warn(`Could not save submission diagnostics for deployment ${deploymentId}.`);
    }
  }

  /** Sync platform DNS records for a deployment immediately after activation,
   *  so custom domains resolve without waiting for the next dashboard poll. */
  async syncDeploymentDns(deploymentId: string, workspaceId: string): Promise<void> {
    const deployment = await this.database.engine.getDeployment(deploymentId);
    if (!deployment) throw new NotFoundException('Deployment not found.');
    if (!deployment.providerReleaseId) throw new NotFoundException('Deployment has no provider release.');
    const release = await this.controlPlane.getRelease(deployment.providerReleaseId, workspaceId, { includeLogs: false });
    if (release.status === 'ACTIVE' && release.isActive) {
      await this.syncHostedDns(deploymentId, workspaceId, release);
    }
  }

  private async syncHostedDns(
    deploymentId: string,
    workspaceId: string,
    release: Awaited<ReturnType<NairaCloudControlPlaneClient['getRelease']>>,
  ) {
    if (!this.platformDns.enabled || !release.instanceId) return;
    try {
      const instance = await this.controlPlane.getInstance(release.instanceId, workspaceId);
      if (!instance.hostname || (!instance.nodeIp && !instance.nodeIpv6)) return;
      const host = release.url ? new URL(release.url).hostname : '';
      const suffix = `-${instance.hostname}.nairacloud.xyz`;
      const label = release.routeLabel || (host.endsWith(suffix) ? host.slice(0, -suffix.length) : 'web');
      await this.platformDns.syncInstance(
        { id: deploymentId, hostname: instance.hostname },
        [{ label }],
        instance.nodeIp,
        instance.nodeIpv6,
      );
    } catch (error) {
      this.logger.warn(`DNS sync failed for ${deploymentId}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
}
