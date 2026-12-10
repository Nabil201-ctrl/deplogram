import { Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { createHash } from 'node:crypto';

import { DatabaseService } from '../database/database.service.js';
import type { InfrastructureResource, InfrastructureResourceStatus } from '../database/database.js';
import { FreeTierAllocationService } from './free-tier-allocation.service.js';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';
import { PlatformDnsService } from './platform-dns.service.js';
import { INFRASTRUCTURE_EXECUTION_PORT } from './infrastructure-execution.port.js';
import type { InfrastructureExecutionPort } from './infrastructure-execution.port.js';
import type { Deployment, BuildLogLine, Project } from '../types.js';

function normalizeInstanceStatus(status: string | undefined): InfrastructureResourceStatus {
  switch ((status ?? '').toLowerCase()) {
    case 'running':
    case 'active':
      return 'running';
    case 'creating':
    case 'provisioning':
    case 'starting':
    case 'installing':
      return 'provisioning';
    case 'stopped':
    case 'stopping':
      return 'stopped';
    case 'failed':
    case 'error':
    case 'deleted':
      return 'failed';
    case 'deleting':
      return 'deleting';
    default:
      return 'unknown';
  }
}

/**
 * Coordinates Deplogram releases with its private NairaCloud infrastructure worker.
 * NairaCloud owns the durable build job, immutable artifact, health gate and
 * production route activation. Deplogram only marks a deployment live after
 * NairaCloud reports that activation completed.
 */
@Injectable()
export class NairaCloudDeploymentService {
  private readonly logger = new Logger(NairaCloudDeploymentService.name);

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
    try {
      return await this.deployInternal(userId, project, deployment);
    } catch (error) {
      this.logger.error(`Deploy failed for ${deployment.id}: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }

  private async deployInternal(
    userId: string,
    project: Project,
    deployment: Deployment,
  ): Promise<{ releaseId: string | null; status: string }> {
    if (project.target?.provider !== 'nairacloud') {
      throw new UnprocessableEntityException('This project is not connected to a NairaCloud instance.');
    }
    if (!this.controlPlane.isInternalConfigured()) {
      throw new ServiceUnavailableException('Deplogram internal infrastructure service credentials are not configured.');
    }

    const config = deployment.config;
    const isStatic = project.runtime === 'static' || project.runtime === 'vite';
    const outputDirectory = (config.outputDirectory ?? (isStatic ? 'dist' : null))?.trim() || null;

    // Runtime defaults so backend projects don't need manual config.
    const defaultStartCommand = project.runtime === 'node' ? 'npm start'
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
      ? `python3 -m http.server "$PORT" --directory ${outputDirectory ?? 'dist'}`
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

    // Older free-tier projects may still point at the same shared instance.
    // NairaCloud release ownership is one project per instance, so migrate
    // every additional project to its own real instance before submitting a
    // release. This is idempotent: after the target is updated, later deploys
    // see a single project assigned to that resource.
    let targetResourceId = project.target.resourceId;
    const workspaceProjects = await db.listProjects(workspace.id);
    const sharedByOtherProject = workspaceProjects.some(
      (candidate) =>
        candidate.id !== project.id &&
        candidate.target?.provider === 'nairacloud' &&
        candidate.target.resourceId === targetResourceId,
    );
    if (sharedByOtherProject) {
      const previousResource = await db.getInfrastructureResource(workspace.id, targetResourceId);
      const allocation = await this.freeTier.allocate(userId, project.name, {
        excludeProjectId: project.id,
        forceNew: true,
      });

      // Clear the old provider-side project lock before moving this project.
      // The other project(s) still targeting that instance can then claim it
      // safely on their next release, while this project gets an isolated VM.
      if (previousResource?.legacyResourceId) {
        await this.nairacloudDeployments.releaseInstance(
          workspace.id,
          previousResource.legacyResourceId,
        );
      }

      await this.database.updateProjectTarget(project.id, {
        provider: 'nairacloud',
        resourceId: allocation.resource.id,
        label: allocation.resource.name,
      });
      targetResourceId = allocation.resource.id;
      this.logger.warn(
        `Migrated project ${project.id} from shared resource ${previousResource?.id ?? 'unknown'} to dedicated resource ${targetResourceId}`,
      );
    }

    const readiness = await this.ensureInstanceReady(workspace.id, targetResourceId);
    if (readiness === 'provisioning') {
      // Free-tier instance is still being created. Keep the deployment queued;
      // the next dashboard poll calls sync() and submits the release once ready.
      await db.finishDeployment(deployment.id, 'QUEUED');
      return { releaseId: null, status: 'PROVISIONING' };
    }
    const resource = readiness;
    const isCodepadRepo = project.repository.startsWith('codepad_');
    let repository;
    if (!isCodepadRepo) {
      repository = (await db.getRepositories(userId)).find(
        (candidate) => candidate.id === project.repository,
      );
      if (!repository) {
        throw new UnprocessableEntityException(
          'The connected GitHub repository is no longer available. Reconnect GitHub and try again.',
        );
      }
    }

    // Resolve placeholder commit SHA to the latest commit on the branch
    if (deployment.commit.sha === '0'.repeat(40)) {
      const repos = await db.getRepositories(userId);
      const repo = repos.find((r) => r.id === project.repository);
      if (repo) {
        const connection = await db.getCollection('gitConnections').findOne({ userId });
        const accessToken = connection?.accessToken;
        if (accessToken) {
          const [owner, repoName] = repo.fullName.split('/');
          try {
            const response = await fetch(
              `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/commits/${encodeURIComponent(deployment.commit.branch)}`,
              {
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'User-Agent': 'deplogram-backend',
                  Accept: 'application/vnd.github+json',
                },
              }
            );
            if (response.ok) {
              const data = await response.json();
              if (data.sha) deployment.commit.sha = data.sha;
            }
          } catch {
            // If we can't resolve the SHA, let the archive fetch fail naturally
          }
        }
      }
    }

    const sourceArchive = await db.getRepositoryArchive(
      userId,
      project.repository,
      deployment.commit.sha,
    );
    const env = Object.fromEntries(
      (project.env ?? [])
        .filter((item) => item.value !== null)
        .map((item) => [item.key, item.value as string]),
    );
    const customDomains = config.customDomains ?? null;
    const response = await this.execution.submitRelease({
      deploymentId: deployment.id,
      instanceId: resource.legacyResourceId!,
      projectId: project.id,
      projectName: project.name,
      artifactBase64: sourceArchive.toString('base64'),
      sha256: createHash('sha256').update(sourceArchive).digest('hex'),
      installCommand: config.installCommand ?? undefined,
      buildCommand: config.buildCommand ?? undefined,
      outputDirectory: outputDirectory ?? undefined,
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
  ): Promise<InfrastructureResource | 'provisioning'> {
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
    if (resource.status === 'running') return resource;
    if (resource.status === 'failed' || resource.status === 'deleting') {
      throw new UnprocessableEntityException(
        'The compute instance for this deployment is no longer available. Redeploy to allocate a new one.',
      );
    }

    // Ask NairaCloud for the authoritative lifecycle status. Provisioning is
    // asynchronous, so the first submit can arrive before the instance is up.
    try {
      const instance = await this.controlPlane.getInstance(resource.legacyResourceId, workspaceId);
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
      this.logger.warn(
        `Could not refresh instance ${resource.id} status: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return 'provisioning';
    }

    if (resource.status === 'running') return resource;
    if (resource.status === 'failed' || resource.status === 'deleting') {
      throw new UnprocessableEntityException(
        'The compute instance for this deployment failed to provision. Redeploy to try again.',
      );
    }
    return 'provisioning';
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
    if (target.url) await this.persistProductionUrl(target.projectId, rollbackDeployment.id, target.url);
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
    const release = await this.execution.getRelease(deployment.providerReleaseId, workspace.id);
    return release.events ?? [];
  }

  async deploymentActivity(deployment: Deployment, userId: string) {
    if (!deployment.providerReleaseId) return { events: [], logs: [] as BuildLogLine[] };
    const workspace = await this.database.engine.currentWorkspace(userId);
    const release = await this.execution.getRelease(deployment.providerReleaseId, workspace.id);
    const events = release.events ?? [];
    const logs: BuildLogLine[] = [];
    return { events, logs };
  }

  /** Reconcile the dashboard state with the authoritative NairaCloud release. */
  async sync(deployment: Deployment, userId?: string): Promise<Deployment> {
    if (['BUILD_FAILED', 'DEPLOY_FAILED', 'CRASHED'].includes(deployment.state)) {
      return deployment;
    }

    // A free-tier instance is provisioned asynchronously. On every dashboard
    // poll, check whether it is RUNNING yet and submit the release as soon as
    // it is, so the user never has to pick or provision an instance manually.
    if (!deployment.providerReleaseId) {
      if (!userId || !['QUEUED', 'DEPLOYING'].includes(deployment.state)) return deployment;
      const db = this.database.engine;
      const project = await db.getProject(deployment.projectId);
      if (!project) return deployment;

      // Free tier: allocate (or reuse) one shared instance per workspace,
      // capped at 3 projects per instance.
      if (!project.target || project.target.provider !== 'nairacloud') {
        try {
          const allocation = await this.freeTier.allocate(userId, project.name);
          await this.database.updateProjectTarget(project.id, {
            provider: 'nairacloud',
            resourceId: allocation.resource.id,
          });
          const updated = await this.database.getProject(project.id);
          if (!updated?.target) return deployment;
        } catch (error) {
          this.logger.warn(
            `Free-tier allocation deferred for deployment ${deployment.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
          );
          return (await db.getDeployment(deployment.id)) ?? deployment;
        }
      }

      try {
        const result = await this.deploy(userId, project, deployment);
        if (!result.releaseId) return (await db.getDeployment(deployment.id)) ?? deployment;
        deployment = (await db.getDeployment(deployment.id)) ?? deployment;
      } catch (error) {
        if (error instanceof UnprocessableEntityException) {
          await db.finishDeployment(deployment.id, 'DEPLOY_FAILED');
        } else {
          this.logger.warn(
            `Deployment ${deployment.id} will retry once free compute is ready: ${error instanceof Error ? error.message : 'unknown error'}`,
          );
        }
        return (await db.getDeployment(deployment.id)) ?? deployment;
      }
    }

    if (!deployment.providerReleaseId) return deployment;
    if (!userId) return deployment;

    try {
      const workspace = await this.database.engine.currentWorkspace(userId);
      const release = await this.controlPlane.getRelease(deployment.providerReleaseId, workspace.id);
      const db = this.database.engine;

      // Resolve instance hostname + public node IP for automatic platform DNS.
      let instanceHostname: string | null = null;
      let instanceIp: string | null = null;
      let instanceIpv6: string | null = null;
      const project = await db.getProject(deployment.projectId);
      if (project?.target?.provider === 'nairacloud' && project.target.resourceId) {
        try {
          const resource = await db.getInfrastructureResource(workspace.id, project.target.resourceId);
          if (resource?.legacyResourceId) {
            const instance = await this.controlPlane.getInstance(resource.legacyResourceId, workspace.id);
            instanceHostname = instance.hostname ?? null;
            // The instance address is the guest's private container IP; DNS
            // records must target the node's public address instead.
            instanceIp = instance.nodeIp ?? null;
            instanceIpv6 = instance.nodeIpv6 ?? null;
          }
        } catch {
          // instance lookup is best-effort
        }
      }

      if ((release.status === 'ACTIVE' || release.status === 'SUPERSEDED') && release.url) {
        await this.persistProductionUrl(deployment.projectId, deployment.id, release.url);
      }
      if (release.status === 'ACTIVE' && release.isActive) {
        await db.finishDeployment(deployment.id, 'RUNNING');
        await db.markLive(deployment.projectId, deployment.id);
        // Auto-create platform DNS A/AAAA records for the live hostname.
        if (instanceHostname && instanceIp && project) {
          const customDomains = project.config?.customDomains ?? [];
          const routes: { label: string; originPort: number; customDomains?: string[] }[] = [
            {
              label: 'web',
              originPort: project.config?.port ?? 3000,
              customDomains,
            },
          ];
          try {
            await this.platformDns.syncInstance(
              { id: deployment.id, hostname: instanceHostname },
              routes,
              instanceIp,
              instanceIpv6,
            );
          } catch {
            // DNS is best-effort; deployment is already live.
          }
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

  /** Sync platform DNS records for a deployment immediately after activation,
   *  so custom domains resolve without waiting for the next dashboard poll. */
  async syncDeploymentDns(deploymentId: string, workspaceId: string): Promise<void> {
    const deployment = await this.database.engine.getDeployment(deploymentId);
    if (!deployment) throw new NotFoundException('Deployment not found.');
    const project = await this.database.engine.getProject(deployment.projectId);
    if (!project) throw new NotFoundException('Project not found.');
    if (!project?.target?.provider || !project.target.resourceId) {
      throw new NotFoundException('Project has no NairaCloud infrastructure target.');
    }
    const resource = await this.database.engine.getInfrastructureResource(workspaceId, project.target.resourceId);
    if (!resource?.legacyResourceId) throw new NotFoundException('Instance not found.');
    const instance = await this.controlPlane.getInstance(resource.legacyResourceId, workspaceId);
    const instanceHostname = instance.hostname ?? null;
    const instanceIp = instance.nodeIp ?? null;
    const instanceIpv6 = instance.nodeIpv6 ?? null;
    if (!instanceHostname || !instanceIp) return;
    const customDomains = project.config?.customDomains ?? [];
    const routes: { label: string; originPort: number; customDomains?: string[] }[] = [
      {
        label: 'web',
        originPort: project.config?.port ?? 3000,
        customDomains,
      },
    ];
    try {
      await this.platformDns.syncInstance(
        { id: deploymentId, hostname: instanceHostname },
        routes,
        instanceIp,
        instanceIpv6,
      );
    } catch {
      // DNS is best-effort; deployment is already live.
    }
  }
}
