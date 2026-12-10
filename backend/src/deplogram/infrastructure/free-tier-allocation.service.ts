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
 * Shared workspace compute allocation.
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
    const resources = await db.listInfrastructureResources(workspace.id, 'instance');
    const existing = resources.find(
      (resource) =>
        resource.kind === 'instance' &&
        resource.provider === 'nairacloud' &&
        Boolean(resource.legacyResourceId) &&
        resource.status !== 'failed' &&
        resource.status !== 'deleting',
    );

    // Do not allocate another instance just because the existing cluster is
    // stopped, provisioning, or already hosts other projects. The workspace
    // owns one cluster; its lifecycle and plan determine available capacity.
    if (existing) {
      return {
        resource: existing,
        tier: 'free',
        message: resourceMessage(existing.status) ??
          'This workspace already has its shared compute cluster. All projects use this cluster.',
      };
    }

    const plan = await this.selectFreePlan(workspace.id);
    let instance: any;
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
        `Shared cluster provisioning failed for workspace ${workspace.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw new ServiceUnavailableException(
        'Your shared compute cluster could not be provisioned. Please try again in a moment.',
      );
    }

    const upstreamId = instance?.id ?? instance?._id;
    if (!upstreamId) {
      throw new ServiceUnavailableException(
        'The compute provider accepted the request without returning a cluster identifier.',
      );
    }

    const resource = await db.createInfrastructureResource({
      workspaceId: workspace.id,
      kind: 'instance',
      name: instance?.hostname || `${projectName}-cluster`,
      status: normalizeStatus(instance?.status),
      provider: 'nairacloud',
      region: instance?.region ?? null,
      legacyResourceId: String(upstreamId),
      cpu: instance?.plan?.cpu ?? instance?.allocatedCpu ?? instance?.cpu ?? plan.cpu ?? null,
      memoryMb: instance?.plan?.ramMb ?? instance?.allocatedRamMb ?? instance?.ramMb ?? plan.ramMb ?? null,
      diskGb: instance?.plan?.storageGb ?? instance?.allocatedStorageGb ?? instance?.storageGb ?? plan.storageGb ?? null,
    });
    this.logger.log(
      `Provisioned shared cluster ${resource.id} (${resource.legacyResourceId}) for workspace ${workspace.id}`,
    );
    return {
      resource,
      tier: 'free',
      message:
        'Your shared compute cluster is provisioning. All your projects will be hosted on this cluster.',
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
    return 'Your shared compute cluster is running. New and existing projects deploy into this cluster.';
  }
  if (status === 'provisioning' || status === 'unknown') {
    return 'You are on the free tier. Your shared compute cluster is still provisioning — deployments will start when it is ready.';
  }
  return null;
}
