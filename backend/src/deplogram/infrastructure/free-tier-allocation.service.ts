import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';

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
 * A workspace owns one NairaCloud cluster. Every Deplogram project in that
 * workspace is routed to the same instance; the project count does not affect
 * allocation. CPU, memory, storage and provider quotas bound total capacity.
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
    const existing = await this.existingCluster(workspace.id);
    if (existing) return this.allocation(existing);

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
      if (concurrent) return this.allocation(concurrent);
      return await this.provision(workspace.id, projectName);
    } finally {
      await leases.deleteOne({ _id: workspace.id, token }).catch(() => undefined);
    }
  }

  private async existingCluster(workspaceId: string) {
    const resources = await this.database.listInfrastructureResources(workspaceId, 'instance');
    const projects = await this.database.listProjects(workspaceId);
    const projectCounts = new Map<string, number>();
    for (const project of projects) {
      if (project.target?.provider === 'nairacloud' && project.target.resourceId) {
        const id = project.target.resourceId;
        projectCounts.set(id, (projectCounts.get(id) ?? 0) + 1);
      }
    }
    return resources.filter((resource) =>
      resource.provider === 'nairacloud' && resource.legacyResourceId &&
      resource.status !== 'failed' && resource.status !== 'deleting',
    ).sort((a, b) =>
      (projectCounts.get(b.id) ?? 0) - (projectCounts.get(a.id) ?? 0) ||
      Number(b.status === 'running') - Number(a.status === 'running'),
    )[0];
  }

  private allocation(resource: InfrastructureResource) {
    return {
      resource,
      tier: 'free' as const,
      message: resourceMessage(resource.status) ?? 'This workspace uses its existing shared compute cluster.',
    };
  }

  private async provision(workspaceId: string, projectName: string) {
    const db = this.database.engine;
    const prefix = `dpl-${createHash('sha256').update(workspaceId).digest('hex').slice(0, 20)}`;
    try {
      // Recover a provider instance after a timeout or interrupted local write.
      const tracked = (await this.controlPlane.listWorkspaceInstances(workspaceId)).filter((instance) =>
        instance.hostname === prefix || instance.hostname?.startsWith(prefix + '-'),
      );
      const existing = tracked.find((instance) => !['failed', 'deleting'].includes(normalizeStatus(instance.status)));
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
        status: normalizeStatus(instance.status),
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

function resourceMessage(status: InfrastructureResourceStatus): string | null {
  if (status === 'running') {
    return 'Your shared compute cluster is running. New and existing projects deploy into this cluster.';
  }
  if (status === 'provisioning' || status === 'unknown') {
    return 'You are on the free tier. Your shared compute cluster is still provisioning — deployments will start when it is ready.';
  }
  return null;
}
