import { Inject, ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import type { InfrastructureTenantMapping } from '../database/database.js';

/**
 * Internal migration boundary between legacy NairaCloud ownership and Deplogram.
 *
 * This service is deliberately not exposed as a customer API. Migration jobs
 * must resolve a real Deplogram user and their current workspace before a
 * legacy identity can be attached. Once written, the mapping is immutable.
 */
@Injectable()
export class InfrastructureTenantMigrationService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async mapLegacyIdentity(input: {
    legacyUserId: string;
    legacyOrganizationId?: string | null;
    deplogramUserId: string;
  }): Promise<InfrastructureTenantMapping> {
    const legacyUserId = input.legacyUserId.trim();
    const legacyOrganizationId = input.legacyOrganizationId?.trim() || null;
    const deplogramUserId = input.deplogramUserId.trim();
    if (!legacyUserId || !deplogramUserId) {
      throw new ConflictException('Both legacy and Deplogram user identifiers are required.');
    }

    const user = await this.db.getUser(deplogramUserId);
    if (!user) throw new NotFoundException('Deplogram user not found.');

    const workspace = await this.db.currentWorkspace(deplogramUserId);
    const existing = await this.db.getInfrastructureTenantMapping(legacyUserId);
    if (existing) {
      if (
        existing.deplogramUserId !== deplogramUserId ||
        existing.workspaceId !== workspace.id ||
        existing.legacyOrganizationId !== legacyOrganizationId
      ) {
        throw new ConflictException('Legacy infrastructure identity is already assigned to another Deplogram tenant.');
      }
      return existing;
    }

    if (legacyOrganizationId) {
      const [organizationMapping, legacyUserMapping, workspaceOrganizationMapping] = await Promise.all([
        this.db.getInfrastructureOrganizationMapping(legacyOrganizationId),
        this.db.getInfrastructureTenantMappingByLegacyOrganizationId(legacyOrganizationId),
        this.db.getInfrastructureOrganizationMappingByWorkspaceId(workspace.id),
      ]);
      if (
        (organizationMapping && organizationMapping.workspaceId !== workspace.id) ||
        (legacyUserMapping && legacyUserMapping.workspaceId !== workspace.id) ||
        (workspaceOrganizationMapping && workspaceOrganizationMapping.legacyOrganizationId !== legacyOrganizationId)
      ) {
        throw new ConflictException('Legacy infrastructure organization is already assigned to another Deplogram workspace.');
      }
      try {
        await this.db.createInfrastructureOrganizationMapping({
          legacyOrganizationId,
          workspaceId: workspace.id,
          mappedAt: organizationMapping?.mappedAt ?? new Date().toISOString(),
        });
      } catch (error) {
        if (error instanceof Error && error.message.includes('already mapped')) {
          throw new ConflictException('Legacy infrastructure organization is already assigned to another Deplogram workspace.');
        }
        throw error;
      }
    }

    const mapping: InfrastructureTenantMapping = {
      legacyUserId,
      legacyOrganizationId,
      deplogramUserId,
      workspaceId: workspace.id,
      mappedAt: new Date().toISOString(),
    };

    await this.db.createInfrastructureTenantMapping(mapping);
    return mapping;
  }


  /**
   * Resolve the active Deplogram workspace to exactly one immutable legacy
   * NairaCloud organization and its migration identity. No request body or
   * customer-supplied organization ID is trusted for this resolution.
   */
  async resolveCurrentWorkspace(
    userId: string,
    ensureOrganization?: (workspaceId: string) => Promise<string>,
  ): Promise<{ workspaceId: string; legacyOrganizationId: string }> {
    const workspace = await this.db.currentWorkspace(userId);
    let organization = await this.db.getInfrastructureOrganizationMappingByWorkspaceId(workspace.id);

    // New Deplogram workspaces receive an internal NairaCloud organization
    // lazily. The callback is supplied only by the authenticated control-plane
    // controller; customers cannot choose or submit a legacy organization ID.
    if (!organization && ensureOrganization) {
      const legacyOrganizationId = (await ensureOrganization(workspace.id)).trim();
      if (!legacyOrganizationId) {
        throw new ConflictException('NairaCloud did not return a valid organization identity.');
      }
      try {
        await this.db.createInfrastructureOrganizationMapping({
          legacyOrganizationId,
          workspaceId: workspace.id,
          mappedAt: new Date().toISOString(),
        });
      } catch (error) {
        // Concurrent first requests for the same workspace may both reach
        // this point. Accept only the exact same immutable mapping; never
        // swallow a collision with another workspace or organization.
        const raced = await this.db.getInfrastructureOrganizationMappingByWorkspaceId(workspace.id);
        if (!raced || raced.legacyOrganizationId !== legacyOrganizationId) {
          throw error;
        }
      }
      organization = await this.db.getInfrastructureOrganizationMappingByWorkspaceId(workspace.id);
    }

    if (!organization) {
      throw new NotFoundException('This workspace is not linked to a NairaCloud organization.');
    }
    const reverse = await this.db.getInfrastructureOrganizationMapping(organization.legacyOrganizationId);
    if (!reverse || reverse.workspaceId !== workspace.id) {
      throw new ConflictException('NairaCloud organization ownership mapping is inconsistent.');
    }
    return { workspaceId: workspace.id, legacyOrganizationId: organization.legacyOrganizationId };
  }

  resolveLegacyWorkspace(legacyUserId: string): Promise<InfrastructureTenantMapping | undefined> {
    return this.db.getInfrastructureTenantMapping(legacyUserId);
  }
}
