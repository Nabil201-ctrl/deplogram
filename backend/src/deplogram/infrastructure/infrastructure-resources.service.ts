import { Inject, BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import type { InfrastructureResource, InfrastructureResourceKind, InfrastructureResourceStatus } from '../database/database.js';

const RESOURCE_KINDS = new Set<InfrastructureResourceKind>(['instance', 'cluster', 'node']);
const RESOURCE_STATUSES = new Set<InfrastructureResourceStatus>(['provisioning', 'running', 'stopped', 'failed', 'deleting', 'unknown']);

@Injectable()
export class InfrastructureResourcesService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async workspaceId(userId: string): Promise<string> {
    const workspace = await this.db.currentWorkspace(userId);
    return workspace.id;
  }

  async list(userId: string, kind?: string): Promise<InfrastructureResource[]> {
    if (kind && !RESOURCE_KINDS.has(kind as InfrastructureResourceKind)) {
      throw new BadRequestException('Resource kind must be instance, cluster, or node.');
    }
    const workspace = await this.db.currentWorkspace(userId);
    return this.db.listInfrastructureResources(workspace.id, kind as InfrastructureResourceKind | undefined);
  }

  async get(userId: string, id: string): Promise<InfrastructureResource> {
    const workspace = await this.db.currentWorkspace(userId);
    const resource = await this.db.getInfrastructureResource(workspace.id, id);
    if (!resource) throw new NotFoundException('Infrastructure resource not found.');
    return resource;
  }

  /** Register an upstream instance against the authenticated Deplogram workspace. */
  async registerManagedInstance(userId: string, input: {
    legacyResourceId: string;
    name: string;
    status: InfrastructureResourceStatus;
    region?: string | null;
    cpu?: number | null;
    memoryMb?: number | null;
    diskGb?: number | null;
  }): Promise<InfrastructureResource> {
    const workspace = await this.db.currentWorkspace(userId);
    return this.db.createInfrastructureResource({
      workspaceId: workspace.id,
      kind: 'instance',
      name: input.name.trim() || input.legacyResourceId,
      status: input.status,
      provider: 'nairacloud',
      region: input.region ?? null,
      legacyResourceId: input.legacyResourceId,
      cpu: input.cpu ?? null,
      memoryMb: input.memoryMb ?? null,
      diskGb: input.diskGb ?? null,
    });
  }

  /** Mark a managed instance as deleting after NairaCloud accepts the deletion request. */
  async markManagedInstanceDeleting(userId: string, id: string): Promise<InfrastructureResource> {
    const resource = await this.get(userId, id);
    if (resource.kind !== 'instance' || resource.provider !== 'nairacloud' || !resource.legacyResourceId) {
      throw new NotFoundException('Managed instance not found.');
    }
    const workspace = await this.db.currentWorkspace(userId);
    const updated = await this.db.updateInfrastructureResourceStatus(workspace.id, id, 'deleting');
    if (!updated) throw new NotFoundException('Managed instance not found.');
    return updated;
  }

  /** Remove a managed instance mapping only after the provider confirms deletion. */
  async removeManagedInstance(userId: string, id: string): Promise<boolean> {
    const resource = await this.get(userId, id);
    if (resource.kind !== 'instance' || resource.provider !== 'nairacloud' || !resource.legacyResourceId) {
      throw new NotFoundException('Managed instance not found.');
    }
    const workspace = await this.db.currentWorkspace(userId);
    return this.db.deleteInfrastructureResource(workspace.id, id);
  }

  /** Internal migration entry point. Workspace ownership comes only from the immutable identity map. */
  async importLegacyResource(input: {
    legacyUserId: string;
    kind: InfrastructureResourceKind;
    legacyResourceId: string;
    name: string;
    status: InfrastructureResourceStatus;
    provider: string;
    region?: string | null;
    cpu?: number | null;
    memoryMb?: number | null;
    diskGb?: number | null;
  }): Promise<InfrastructureResource> {
    const mapping = await this.db.getInfrastructureTenantMapping(input.legacyUserId.trim());
    if (!mapping) throw new NotFoundException('Legacy identity has not been mapped to a Deplogram workspace.');
    if (!RESOURCE_KINDS.has(input.kind) || !RESOURCE_STATUSES.has(input.status)) {
      throw new BadRequestException('Unsupported infrastructure resource kind or status.');
    }
    const name = input.name.trim();
    const provider = input.provider.trim();
    const legacyResourceId = input.legacyResourceId.trim();
    if (!name || !provider || !legacyResourceId) throw new BadRequestException('Resource name, provider, and legacy id are required.');
    for (const [label, value] of [['CPU', input.cpu], ['memory', input.memoryMb], ['disk', input.diskGb]] as const) {
      if (value !== undefined && value !== null && (!Number.isFinite(value) || value < 0)) {
        throw new BadRequestException(`${label} capacity must be a non-negative number.`);
      }
    }
    return this.db.createInfrastructureResource({
      workspaceId: mapping.workspaceId,
      kind: input.kind,
      name,
      status: input.status,
      provider,
      region: input.region?.trim() || null,
      legacyResourceId,
      cpu: input.cpu ?? null,
      memoryMb: input.memoryMb ?? null,
      diskGb: input.diskGb ?? null,
    });
  }
}