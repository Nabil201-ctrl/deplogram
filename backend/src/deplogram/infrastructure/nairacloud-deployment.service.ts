import { Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { createHash } from 'node:crypto';

import { DatabaseService } from '../database/database.service.js';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';
import type { Deployment, Project } from '../types.js';

/**
 * Coordinates Deplogram releases with NairaCloud's partner deployment worker.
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
  ) {}

  async deploy(
    userId: string,
    project: Project,
    deployment: Deployment,
  ): Promise<{ releaseId: string; status: string }> {
    if (project.target?.provider !== 'nairacloud') {
      throw new UnprocessableEntityException('This project is not connected to a NairaCloud instance.');
    }
    if (!this.controlPlane.isConfigured()) {
      throw new ServiceUnavailableException('NairaCloud deployment credentials are not configured on Deplogram.');
    }

    const config = deployment.config;
    if (!config.startCommand?.trim() || !config.port || config.port < 1 || config.port > 65535) {
      throw new UnprocessableEntityException(
        'This project needs a valid start command and application port before it can be deployed.',
      );
    }
    if (project.runtime === 'static' || project.runtime === 'docker') {
      throw new UnprocessableEntityException(
        'This runtime is not supported by the current NairaCloud release worker yet.',
      );
    }

    const db = this.database.engine;
    const workspace = await db.currentWorkspace(userId);
    const resource = await db.getInfrastructureResource(workspace.id, project.target.resourceId);
    if (
      !resource ||
      resource.kind !== 'instance' ||
      resource.status !== 'running' ||
      !resource.legacyResourceId
    ) {
      throw new UnprocessableEntityException(
        'The selected NairaCloud instance is not running or is no longer available in this workspace.',
      );
    }

    const repository = (await db.getRepositories(userId)).find(
      (candidate) => candidate.fullName === project.repository,
    );
    if (!repository) {
      throw new UnprocessableEntityException(
        'The connected GitHub repository is no longer available. Reconnect GitHub and try again.',
      );
    }

    const sourceArchive = await db.getRepositoryArchive(
      userId,
      repository.id,
      deployment.commit.sha,
    );
    const env = Object.fromEntries(
      (project.env ?? [])
        .filter((item) => item.value !== null)
        .map((item) => [item.key, item.value as string]),
    );
    const response = await this.controlPlane.submitRelease({
      deploymentId: deployment.id,
      instanceId: resource.legacyResourceId,
      projectId: project.id,
      artifactBase64: sourceArchive.toString('base64'),
      sha256: createHash('sha256').update(sourceArchive).digest('hex'),
      buildCommand: config.buildCommand,
      rootDirectory: config.rootDirectory ?? '',
      stripTopLevel: true,
      env,
      startCommand: config.startCommand,
      port: config.port,
    });

    if (!response?.id) {
      throw new Error('NairaCloud accepted the request without returning a release identifier.');
    }
    await db.setDeploymentProviderReleaseId(deployment.id, response.id);
    if (response.url) await this.persistProductionUrl(project.id, deployment.id, response.url);
    await db.finishDeployment(deployment.id, 'DEPLOYING');
    this.logger.log(
      `Submitted deployment ${deployment.id} to NairaCloud release ${response.id} for workspace ${workspace.id}`,
    );
    return { releaseId: response.id, status: response.status };
  }

  async rollback(
    target: Deployment,
    rollbackDeployment: Deployment,
  ): Promise<{ releaseId: string; status: string }> {
    if (!target.providerReleaseId) {
      throw new UnprocessableEntityException(
        'This deployment has no stored NairaCloud artifact, so it cannot be rolled back without rebuilding.',
      );
    }
    const response = await this.controlPlane.rollbackRelease(
      target.providerReleaseId,
      rollbackDeployment.id,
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

  /** Reconcile the dashboard state with the authoritative NairaCloud release. */
  async sync(deployment: Deployment): Promise<Deployment> {
    if (!deployment.providerReleaseId) return deployment;
    if (['BUILD_FAILED', 'DEPLOY_FAILED', 'CRASHED'].includes(deployment.state)) {
      return deployment;
    }

    try {
      const release = await this.controlPlane.getRelease(deployment.providerReleaseId);
      const db = this.database.engine;
      if (release.url) await this.persistProductionUrl(deployment.projectId, deployment.id, release.url);
      if (release.status === 'ACTIVE' && release.isActive) {
        await db.finishDeployment(deployment.id, 'RUNNING');
        // NairaCloud is the production source of truth. Reassert the pointer
        // even when this deployment's local live flag is already true.
        await db.markLive(deployment.projectId, deployment.id);
      } else if (release.status === 'ACTIVE' || release.status === 'SUPERSEDED') {
        // This artifact was activated in the past but is no longer the
        // instance's current production pointer. Keep its deployment history
        // successful without leaving a stale live flag behind.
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
}
