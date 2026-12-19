import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { WorkspaceController } from './workspace.controller.js';

function setup(overrides: Partial<{ reachable: boolean; computeAvailable: boolean }> = {}) {
  const workspace = { id: 'workspace_1', name: 'Team Workspace' };
  const resource = {
    id: 'instance_1',
    workspaceId: workspace.id,
    kind: 'instance',
    name: 'dpl-cluster',
    status: 'provisioning',
    provider: 'nairacloud',
    region: null,
    legacyResourceId: 'guest_1',
    cpu: 0.5,
    memoryMb: 512,
    diskGb: 10,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const db = {
    currentWorkspace: vi.fn().mockResolvedValue(workspace),
    createInfrastructureResource: vi.fn(),
  };
  const freeTier = {
    allocate: vi.fn().mockResolvedValue({ resource, tier: 'free', message: 'ready' }),
  };
  const controlPlane = {
    status: vi.fn().mockResolvedValue({
      configured: true,
      reachable: overrides.reachable ?? true,
      provisioningEnabled: true,
      computeAvailable: overrides.computeAvailable ?? true,
      onlineNodes: (overrides.computeAvailable ?? true) ? 1 : 0,
      checkedAt: new Date().toISOString(),
      message: 'ok',
    }),
  };
  const controller = new WorkspaceController(
    db as never,
    freeTier as never,
    controlPlane as never,
  );
  const req = { user: { id: 'user_1' } } as never;
  return { controller, req, db, freeTier, controlPlane, workspace, resource };
}

describe('WorkspaceController provisionCluster', () => {
  it('delegates to real compute allocation and returns the instance resource', async () => {
    const { controller, req, db, freeTier, resource, workspace } = setup();

    await expect(controller.provisionCluster(req)).resolves.toEqual({
      cluster: resource,
      hasCompute: true,
    });
    expect(freeTier.allocate).toHaveBeenCalledWith('user_1', `${workspace.name} cluster`);
    expect(db.createInfrastructureResource).not.toHaveBeenCalled();
  });

  it('rejects when the control plane reports no placeable compute', async () => {
    const { controller, req, db, freeTier } = setup({ computeAvailable: false });

    await expect(controller.provisionCluster(req)).rejects.toBeInstanceOf(ConflictException);
    expect(freeTier.allocate).not.toHaveBeenCalled();
    expect(db.createInfrastructureResource).not.toHaveBeenCalled();
  });

  it('rejects when the control plane is unreachable', async () => {
    const { controller, req, freeTier } = setup({ reachable: false, computeAvailable: false });

    await expect(controller.provisionCluster(req)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(freeTier.allocate).not.toHaveBeenCalled();
  });
});
