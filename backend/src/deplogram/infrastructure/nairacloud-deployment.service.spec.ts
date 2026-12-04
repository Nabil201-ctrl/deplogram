import { describe, expect, it, vi } from 'vitest';

import { NairaCloudDeploymentService } from './nairacloud-deployment.service.js';

describe('NairaCloudDeploymentService release reconciliation', () => {
  it('clears a stale live flag when NairaCloud reports that a release was superseded', async () => {
    const deployment = {
      id: 'deployment_old',
      projectId: 'project_1',
      providerReleaseId: 'release_old',
      state: 'RUNNING',
      live: true,
    };
    const finishDeployment = vi.fn().mockResolvedValue(undefined);
    const unmarkLive = vi.fn().mockResolvedValue(undefined);
    const database = {
      engine: {
        finishDeployment,
        unmarkLive,
        currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_1' }),
        getProject: vi.fn().mockResolvedValue(undefined),
        getDeployment: vi.fn().mockResolvedValue({ ...deployment, live: false }),
      },
    };
    const controlPlane = {
      getRelease: vi.fn().mockResolvedValue({
        id: 'release_old',
        status: 'SUPERSEDED',
        isActive: false,
        error: null,
      }),
    };
    const service = new NairaCloudDeploymentService(database as never, controlPlane as never, controlPlane as never);

    await service.sync(deployment as never, 'user_1');

    expect(finishDeployment).toHaveBeenCalledWith('deployment_old', 'RUNNING');
    expect(unmarkLive).toHaveBeenCalledWith('project_1', 'deployment_old');
  });

  it('does not clear a release that NairaCloud confirms is still active', async () => {
    const deployment = {
      id: 'deployment_current',
      projectId: 'project_1',
      providerReleaseId: 'release_current',
      state: 'RUNNING',
      live: true,
    };
    const unmarkLive = vi.fn().mockResolvedValue(undefined);
    const database = {
      engine: {
        finishDeployment: vi.fn().mockResolvedValue(undefined),
        unmarkLive,
        currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_1' }),
        getProject: vi.fn().mockResolvedValue(undefined),
        markLive: vi.fn().mockResolvedValue(undefined),
        getDeployment: vi.fn().mockResolvedValue(deployment),
      },
    };
    const controlPlane = {
      getRelease: vi.fn().mockResolvedValue({
        id: 'release_current',
        status: 'ACTIVE',
        isActive: true,
        error: null,
      }),
    };
    const service = new NairaCloudDeploymentService(database as never, controlPlane as never, controlPlane as never);

    await service.sync(deployment as never, 'user_1');

    expect(unmarkLive).not.toHaveBeenCalled();
  });
});
