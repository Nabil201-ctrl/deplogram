import { describe, expect, it } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { InMemoryDatabase } from '../database/in-memory-database.js';
import { InfrastructureResourcesService } from './infrastructure-resources.service.js';

describe('InfrastructureResourcesService', () => {
  it('imports legacy resources into the mapped Deplogram workspace and is idempotent', async () => {
    const db = new InMemoryDatabase();
    const auth = await db.signUp({ name: 'Owner', email: 'owner@example.com', password: 'strong-password-123' });
    const workspace = await db.currentWorkspace(auth.viewer.id);
    await db.createInfrastructureTenantMapping({
      legacyUserId: 'legacy-owner', legacyOrganizationId: null, deplogramUserId: auth.viewer.id,
      workspaceId: workspace.id, mappedAt: '2026-11-29T00:00:00.000Z',
    });
    const service = new InfrastructureResourcesService(db as never);
    const input = { legacyUserId: 'legacy-owner', kind: 'instance' as const, legacyResourceId: 'old-instance-7', name: 'api-prod', status: 'running' as const, provider: 'contabo', region: 'eu-central', cpu: 4, memoryMb: 8192, diskGb: 80 };
    const first = await service.importLegacyResource(input);
    const retry = await service.importLegacyResource(input);
    expect(first).toEqual(retry);
    expect(first.workspaceId).toBe(workspace.id);
    expect((await service.list(auth.viewer.id, 'instance'))).toEqual([first]);
    expect(await service.get(auth.viewer.id, first.id)).toEqual(first);
  });

  it('marks a managed instance as deleting without dropping its workspace mapping', async () => {
    const db = new InMemoryDatabase();
    const owner = await db.signUp({ name: 'Owner', email: 'deleting-owner@example.com', password: 'strong-password-123' });
    const service = new InfrastructureResourcesService(db as never);
    const resource = await service.registerManagedInstance(owner.viewer.id, {
      legacyResourceId: 'nc-instance-delete',
      name: 'api-to-delete',
      status: 'running',
    });

    const deleting = await service.markManagedInstanceDeleting(owner.viewer.id, resource.id);
    expect(deleting.status).toBe('deleting');
    expect(await service.get(owner.viewer.id, resource.id)).toEqual(deleting);
  });

  it('does not import a resource without an immutable tenant mapping', async () => {
    const db = new InMemoryDatabase();
    const service = new InfrastructureResourcesService(db as never);
    await expect(service.importLegacyResource({ legacyUserId: 'unmapped', kind: 'cluster', legacyResourceId: 'c-1', name: 'cluster', status: 'running', provider: 'contabo' }))
      .rejects.toThrow('Legacy identity has not been mapped');
  });

  it('never returns a resource from another workspace', async () => {
    const db = new InMemoryDatabase();
    const first = await db.signUp({ name: 'One', email: 'one@example.com', password: 'strong-password-123' });
    const second = await db.signUp({ name: 'Two', email: 'two@example.com', password: 'strong-password-123' });
    const firstWorkspace = await db.currentWorkspace(first.viewer.id);
    const secondWorkspace = await db.currentWorkspace(second.viewer.id);
    const resource = await db.createInfrastructureResource({ workspaceId: firstWorkspace.id, kind: 'node', name: 'node-1', status: 'running', provider: 'manual', region: null, legacyResourceId: null, cpu: null, memoryMb: null, diskGb: null });
    const service = new InfrastructureResourcesService(db as never);
    await expect(service.get(second.viewer.id, resource.id)).rejects.toBeInstanceOf(NotFoundException);
    expect(await db.getInfrastructureResource(secondWorkspace.id, resource.id)).toBeUndefined();
  });
  it('registers and removes a provider instance only within its owning workspace', async () => {
    const db = new InMemoryDatabase();
    const owner = await db.signUp({ name: 'Owner', email: 'managed-owner@example.com', password: 'strong-password-123' });
    const other = await db.signUp({ name: 'Other', email: 'managed-other@example.com', password: 'strong-password-123' });
    const service = new InfrastructureResourcesService(db as never);
    const resource = await service.registerManagedInstance(owner.viewer.id, {
      legacyResourceId: 'nc-instance-1',
      name: 'api-prod',
      status: 'provisioning',
      region: 'eu-central',
      cpu: 2,
      memoryMb: 4096,
      diskGb: 40,
    });

    expect(resource.provider).toBe('nairacloud');
    expect((await service.list(owner.viewer.id, 'instance'))).toEqual([resource]);
    await expect(service.removeManagedInstance(other.viewer.id, resource.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.removeManagedInstance(owner.viewer.id, resource.id)).resolves.toBe(true);
    expect(await service.list(owner.viewer.id, 'instance')).toEqual([]);
  });

});