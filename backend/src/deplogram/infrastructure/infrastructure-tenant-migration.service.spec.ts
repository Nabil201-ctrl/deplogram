import { randomUUID } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DatabaseService } from '../database/database.service.js';
import { InfrastructureTenantMigrationService } from './infrastructure-tenant-migration.service.js';

describe('InfrastructureTenantMigrationService', () => {
  let db: DatabaseService;
  let service: InfrastructureTenantMigrationService;
  let userId: string;

  beforeEach(async () => {
    process.env.MONGODB_URI = `mongodb://127.0.0.1:27017/deplogram_test_${randomUUID()}`;
    db = new DatabaseService();
    await db.connect();
    service = new InfrastructureTenantMigrationService(db);
    const result = await db.signUp({
      name: 'Compute Owner',
      email: 'compute-owner@example.test',
      password: 'test-password-123',
    });
    userId = result.viewer.id;
  });

  it('maps a legacy identity to the authenticated platform user workspace', async () => {
    const workspace = await db.currentWorkspace(userId);
    const mapping = await service.mapLegacyIdentity({
      legacyUserId: 'legacy-user-42',
      legacyOrganizationId: 'legacy-org-9',
      deplogramUserId: userId,
    });

    expect(mapping.workspaceId).toBe(workspace.id);
    expect(mapping.deplogramUserId).toBe(userId);
    expect(await service.resolveLegacyWorkspace('legacy-user-42')).toEqual(mapping);
  });

  it('is idempotent for the same legacy identity and tenant', async () => {
    const input = { legacyUserId: 'legacy-user-42', deplogramUserId: userId };
    const first = await service.mapLegacyIdentity(input);
    const retry = await service.mapLegacyIdentity(input);
    expect(retry).toEqual(first);
  });

  it('rejects a remap to a different Deplogram tenant', async () => {
    await service.mapLegacyIdentity({
      legacyUserId: 'legacy-user-42',
      deplogramUserId: userId,
    });
    const other = await db.signUp({
      name: 'Other Owner',
      email: 'other-owner@example.test',
      password: 'test-password-123',
    });

    await expect(service.mapLegacyIdentity({
      legacyUserId: 'legacy-user-42',
      deplogramUserId: other.viewer.id,
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it('allows multiple legacy users from one organization in the same workspace', async () => {
    const first = await service.mapLegacyIdentity({
      legacyUserId: 'legacy-user-42',
      legacyOrganizationId: 'legacy-org-9',
      deplogramUserId: userId,
    });
    const second = await service.mapLegacyIdentity({
      legacyUserId: 'legacy-user-43',
      legacyOrganizationId: 'legacy-org-9',
      deplogramUserId: userId,
    });

    expect(second.workspaceId).toBe(first.workspaceId);
    expect(await db.getInfrastructureTenantMappingByLegacyOrganizationId('legacy-org-9')).toEqual(first);
    expect(await db.getInfrastructureOrganizationMapping('legacy-org-9')).toEqual(expect.objectContaining({
      legacyOrganizationId: 'legacy-org-9',
      workspaceId: first.workspaceId,
      mappedAt: expect.any(String),
    }));
  });

  it('rejects mapping one legacy organization into different Deplogram workspaces', async () => {
    await service.mapLegacyIdentity({
      legacyUserId: 'legacy-user-42',
      legacyOrganizationId: 'legacy-org-9',
      deplogramUserId: userId,
    });
    const other = await db.signUp({
      name: 'Other Owner',
      email: 'other-owner@example.test',
      password: 'test-password-123',
    });

    await expect(service.mapLegacyIdentity({
      legacyUserId: 'legacy-user-43',
      legacyOrganizationId: 'legacy-org-9',
      deplogramUserId: other.viewer.id,
    })).rejects.toBeInstanceOf(ConflictException);
  });


  it('resolves the current workspace through its immutable organization mapping', async () => {
    const workspace = await db.currentWorkspace(userId);
    await service.mapLegacyIdentity({
      legacyUserId: 'legacy-user-42',
      legacyOrganizationId: 'legacy-org-9',
      deplogramUserId: userId,
    });

    await expect(service.resolveCurrentWorkspace(userId)).resolves.toEqual({
      workspaceId: workspace.id,
      legacyOrganizationId: 'legacy-org-9',
    });
  });


  it('creates and persists a NairaCloud organization mapping for a new workspace', async () => {
    const workspace = await db.currentWorkspace(userId);
    const ensureOrganization = async (workspaceId: string) => {
      expect(workspaceId).toBe(workspace.id);
      return 'nairacloud-org-created';
    };
    const mapping = await service.resolveCurrentWorkspace(userId, ensureOrganization);

    expect(mapping).toEqual({
      workspaceId: workspace.id,
      legacyOrganizationId: 'nairacloud-org-created',
    });
    expect(await db.getInfrastructureOrganizationMappingByWorkspaceId(workspace.id)).toEqual({
      legacyOrganizationId: 'nairacloud-org-created',
      workspaceId: workspace.id,
      mappedAt: expect.any(String),
    });
  });

  it('accepts a concurrent bootstrap only when the winning mapping is identical', async () => {
    const originalCreate = db.createInfrastructureOrganizationMapping.bind(db);
    vi.spyOn(db, 'createInfrastructureOrganizationMapping').mockImplementationOnce(async (mapping) => {
      await originalCreate(mapping);
      throw new Error('already mapped');
    });

    await expect(service.resolveCurrentWorkspace(userId, async () => 'nairacloud-org-race')).resolves.toEqual({
      workspaceId: (await db.currentWorkspace(userId)).id,
      legacyOrganizationId: 'nairacloud-org-race',
    });
  });

  it('rejects a workspace with no NairaCloud organization mapping', async () => {
    await expect(service.resolveCurrentWorkspace(userId)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects mapping a second legacy organization to the same workspace', async () => {
    await service.mapLegacyIdentity({
      legacyUserId: 'legacy-user-42',
      legacyOrganizationId: 'legacy-org-9',
      deplogramUserId: userId,
    });
    await expect(service.mapLegacyIdentity({
      legacyUserId: 'legacy-user-43',
      legacyOrganizationId: 'legacy-org-10',
      deplogramUserId: userId,
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not create a mapping for a missing Deplogram user', async () => {
    await expect(service.mapLegacyIdentity({
      legacyUserId: 'legacy-user-missing',
      deplogramUserId: 'missing-user',
    })).rejects.toBeInstanceOf(NotFoundException);
  });
});
