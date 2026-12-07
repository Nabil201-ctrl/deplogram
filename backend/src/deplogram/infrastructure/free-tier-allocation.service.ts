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
 * Free-tier users get ONE shared compute instance per workspace. Up to 3
 * free projects in that workspace deploy to that same instance. All projects
 * share the same workspace-level caps: build minutes, bandwidth, storage,
 * and active deployments. Only when build minutes or another cap is reached
 * must the user upgrade to a paid plan. We deliberately do NOT provision a
 * new cluster per free project — all free projects share one instance.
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
    const resources = await db.listInfrastructureResources(workspace.id, 'instance');

    const managed = resources.filter(
      (resource) =>
        resource.kind === 'instance' &&
        resource.provider === 'nairacloud' &&
        Boolean(resource.legacyResourceId) &&
        resource.status !== 'deleting',
    );

    // Free tier: reuse one shared instance per workspace if fewer than 3
    // projects are already on it. Count how many projects target each
    // instance to enforce the 3-project cap per shared cluster.
    const projects = await db.listProjects(workspace.id);
    const instanceProjectCount = new Map<string, number>();
    for (const p of projects) {
      const rid = p.target?.resourceId;
      if (rid) instanceProjectCount.set(rid, (instanceProjectCount.get(rid) ?? 0) + 1);
    }

    const reusable = managed.find(
      (resource) =>
        (resource.status === 'running' || resource.status === 'provisioning') &&
        (instanceProjectCount.get(resource.id) ?? 0) < 3,
    );
    if (reusable) {
      return {
        resource: reusable,
        tier: 'free',
        message:
          resourceMessage(reusable.status) ??
          'You are on the free tier. We are using a free compute instance already allocated to this workspace.',
      };
    }

    // One shared free instance per workspace cap. If an instance exists but
    // is full (3 projects), tell the user to upgrade or delete a project.
    if (managed.length >= 1) {
      throw new UnprocessableEntityException(
        'The free tier includes one shared compute instance per workspace with up to 3 projects. You are at capacity — upgrade your plan to deploy more, or delete an existing project first.',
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
