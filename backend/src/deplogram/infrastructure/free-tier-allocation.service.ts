import { Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';

import { DatabaseService } from '../database/database.service.js';
import type { InfrastructureResource, InfrastructureResourceStatus } from '../database/database.js';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';

const FREE_IMAGE = 'ubuntu-24.04';

export function freeTierEnabled(): boolean {
  return process.env.DEPLOGRAM_FREE_TIER !== 'false';
}

function normalizeStatus(status: string | undefined): InfrastructureResourceStatus {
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
 * Dynamic free-tier compute allocation.
 *
 * Free-tier workspaces can deploy up to three projects. Each project receives
 * its own NairaCloud instance: the release worker binds one project to one
 * instance and maintains one active-release pointer per instance. Sharing an
 * instance between projects would violate that isolation contract and cause
 * later projects to be rejected or overwrite another project's release.
 */
@Injectable()
export class FreeTierAllocationService {
  private readonly logger = new Logger(FreeTierAllocationService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

  async allocate(
    userId: string,
    projectName: string,
    options: { excludeProjectId?: string; forceNew?: boolean } = {},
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
    const resources = await db.listInfrastructureResources(workspace.id, 'instance');

    const managed = resources.filter(
      (resource) =>
        resource.kind === 'instance' &&
        resource.provider === 'nairacloud' &&
        Boolean(resource.legacyResourceId) &&
        resource.status !== 'deleting',
    );

    // The release worker has a strict one-project-per-instance binding.
    // Reuse only an unassigned instance; never attach a second project to a
    // resource already referenced by another project's target.
    const projects = await db.listProjects(workspace.id);
    const otherProjects = projects.filter((project) => project.id !== options.excludeProjectId);
    const assignedResourceIds = new Set(
      otherProjects
        .map((project) => project.target?.resourceId)
        .filter((resourceId): resourceId is string => Boolean(resourceId)),
    );
    const projectCount = otherProjects.filter(
      (project) => project.target?.provider === 'nairacloud' && Boolean(project.target.resourceId),
    ).length;
    if (projectCount >= 3) {
      throw new UnprocessableEntityException(
        'The free tier supports up to 3 projects per workspace. Upgrade your plan to deploy another project.',
      );
    }

    const reusable = options.forceNew
      ? undefined
      : managed.find(
          (resource) =>
            (resource.status === 'running' || resource.status === 'provisioning') &&
            !assignedResourceIds.has(resource.id),
        );
    if (reusable) {
      return {
        resource: reusable,
        tier: 'free',
        message:
          resourceMessage(reusable.status) ??
          'You are on the free tier. We are using an unassigned compute instance for this project.',
      };
    }

    // Failed/deleting resources do not consume the active free compute quota.
    // Each active project gets a dedicated instance because NairaCloud's
    // release model enforces one Deplogram project per instance.
    const activeManaged = managed.filter(
      (resource) => resource.status !== 'failed' && resource.status !== 'deleting',
    );
    if (activeManaged.length >= 3) {
      throw new UnprocessableEntityException(
        'The free tier supports up to 3 dedicated compute instances per workspace. Upgrade your plan to deploy another project.',
      );
    }

    const plan = await this.selectFreePlan(workspace.id);
    let instance;
    try {
      const created = await this.controlPlane.createInstance(
        {
          planId: plan.id,
          image: FREE_IMAGE,
          imageType: 'os',
          authMethod: 'password',
          rootPassword: `${randomBytes(24).toString('base64url')}Aa1!`,
        },
        workspace.id,
      );
      instance = created.instance;
    } catch (error) {
      this.logger.error(
        `Free-tier provisioning failed for workspace ${workspace.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw new ServiceUnavailableException(
        'Free compute is temporarily unavailable. Please try again in a moment.',
      );
    }

    const upstreamId = instance?.id ?? instance?._id;
    if (!upstreamId) {
      throw new ServiceUnavailableException(
        'The compute provider accepted the request without returning an instance identifier.',
      );
    }

    const resource = await db.createInfrastructureResource({
      workspaceId: workspace.id,
      kind: 'instance',
      name: instance?.hostname || `${projectName}-free`,
      status: normalizeStatus(instance?.status),
      provider: 'nairacloud',
      region: instance?.region ?? null,
      legacyResourceId: String(upstreamId),
      cpu: instance?.plan?.cpu ?? instance?.allocatedCpu ?? instance?.cpu ?? plan.cpu ?? null,
      memoryMb: instance?.plan?.ramMb ?? instance?.allocatedRamMb ?? instance?.ramMb ?? plan.ramMb ?? null,
      diskGb: instance?.plan?.storageGb ?? instance?.allocatedStorageGb ?? instance?.storageGb ?? plan.storageGb ?? null,
    });
    this.logger.log(
      `Allocated free instance ${resource.id} (${resource.legacyResourceId}) for workspace ${workspace.id}`,
    );
    return {
      resource,
      tier: 'free',
      message:
        'You are on the free tier. We are provisioning a free compute instance now — your deployment starts automatically as soon as it is ready.',
    };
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

function resourceMessage(status: InfrastructureResourceStatus): string | null {
  if (status === 'running') {
    return 'You are on the free tier. We are deploying to the free compute instance already allocated to this workspace.';
  }
  if (status === 'provisioning' || status === 'unknown') {
    return 'You are on the free tier. Your free compute instance is still provisioning — the deployment starts automatically when it is ready.';
  }
  return null;
}
