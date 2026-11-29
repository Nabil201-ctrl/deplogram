import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';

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
  constructor(private readonly db: DatabaseService) {}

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
    if (legacyOrganizationId) {
      const organizationMapping = await this.db.getInfrastructureTenantMappingByLegacyOrganizationId(legacyOrganizationId);
      if (organizationMapping && organizationMapping.workspaceId !== workspace.id) {
        throw new ConflictException('Legacy infrastructure organization is already assigned to another Deplogram workspace.');
      }
    }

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

  resolveLegacyWorkspace(legacyUserId: string): Promise<InfrastructureTenantMapping | undefined> {
    return this.db.getInfrastructureTenantMapping(legacyUserId);
  }
}
