import { Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';

import { DatabaseService } from '../database/database.service.js';
import type { InfrastructureResource, InfrastructureResourceStatus } from '../database/database.js';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';

const FREE_IMAGE = 'ubuntu-24.04';

function freeTierMaxInstances(): number {
  const value = Number(process.env.DEPLOGRAM_FREE_TIER_MAX_INSTANCES);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 3;
}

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
 * Users should not have to provision an instance before deploying an app. When
 * a project has no explicit deployment target we reuse an unassigned instance
 * in the workspace, otherwise we provision a free plan instance through the
 * NairaCloud partner API and register it as a workspace resource. The release
 * is submitted as soon as the instance reports RUNNING.
 */
@Injectable()
export class FreeTierAllocationService {
  private readonly logger = new Logger(FreeTierAllocationService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

  async allocate(userId: string, projectName: string): Promise<{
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
    const [projects, resources] = await Promise.all([
      db.listProjects(workspace.id),
      db.listInfrastructureResources(workspace.id, 'instance'),
    ]);
    const assigned = new Set(
      projects
        .map((project) => project.target?.resourceId)
        .filter((id): id is string => Boolean(id)),
    );
    const managed = resources.filter(
      (resource) =>
        resource.kind === 'instance' &&
        resource.provider === 'nairacloud' &&
        Boolean(resource.legacyResourceId) &&
        resource.status !== 'deleting',
    );

    const reusable = managed.find(
      (resource) =>
        !assigned.has(resource.id) &&
        (resource.status === 'running' || resource.status === 'provisioning'),
    );
    if (reusable) {
      // The resource is no longer referenced by any project, but NairaCloud may
      // still have it bound to a deleted project. Clear that stale binding so
      // the new deploy is not rejected with a project conflict. This is best
      // effort: an older NairaCloud build may not expose the release endpoint.
      if (reusable.legacyResourceId) {
        try {
          await this.controlPlane.releaseInstance(reusable.legacyResourceId, workspace.id);
        } catch (error) {
          this.logger.warn(
            `Could not clear the previous project binding on instance ${reusable.legacyResourceId}: ${error instanceof Error ? error.message : 'unknown error'}`,
          );
        }
      }
      return {
        resource: reusable,
        tier: 'free',
        message:
          resourceMessage(reusable.status) ??
          'You are on the free tier. We are using the free compute instance already allocated to this workspace.',
      };
    }

    const cap = freeTierMaxInstances();
    if (managed.length >= cap) {
      throw new UnprocessableEntityException(
        `The free tier includes ${cap} app${cap === 1 ? '' : 's'}. Upgrade your plan to deploy more, or choose an existing paid instance.`,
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
