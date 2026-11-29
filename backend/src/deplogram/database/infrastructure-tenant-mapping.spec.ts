import { describe, expect, it } from 'vitest';

import { InMemoryDatabase } from './in-memory-database.js';
import type { InfrastructureTenantMapping } from './database.js';

describe('Infrastructure tenant mappings', () => {
  const mapping: InfrastructureTenantMapping = {
    legacyUserId: 'legacy-user-1',
    legacyOrganizationId: 'legacy-org-1',
    deplogramUserId: 'user-1',
    workspaceId: 'workspace-1',
    mappedAt: '2026-11-29T00:00:00.000Z',
  };

  it('creates and retrieves a legacy identity mapping', async () => {
    const db = new InMemoryDatabase();

    await db.createInfrastructureTenantMapping(mapping);

    expect(await db.getInfrastructureTenantMapping(mapping.legacyUserId)).toEqual(mapping);
  });

  it('allows an idempotent retry for the same tenant mapping', async () => {
    const db = new InMemoryDatabase();
    await db.createInfrastructureTenantMapping(mapping);

    await expect(db.createInfrastructureTenantMapping({
      ...mapping,
      mappedAt: '2026-11-30T00:00:00.000Z',
    })).resolves.toBeUndefined();

    expect(await db.getInfrastructureTenantMapping(mapping.legacyUserId)).toEqual(mapping);
  });

  it('rejects remapping a legacy identity to another Deplogram workspace', async () => {
    const db = new InMemoryDatabase();
    await db.createInfrastructureTenantMapping(mapping);

    await expect(db.createInfrastructureTenantMapping({
      ...mapping,
      workspaceId: 'workspace-attacker',
    })).rejects.toThrow('already mapped to a different Deplogram tenant');

    expect(await db.getInfrastructureTenantMapping(mapping.legacyUserId)).toEqual(mapping);
  });
});
