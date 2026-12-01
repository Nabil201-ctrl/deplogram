import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { DeploymentService } from './deployments.service.js';

describe('DeploymentService workspace access', () => {
  it('allows a deployment when its project belongs to the current workspace', async () => {
    const deployment = { id: 'deployment_1', projectId: 'project_1' };
    const db = {
      getDeployment: vi.fn().mockResolvedValue(deployment),
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_a' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new DeploymentService(db as never, { sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)), rollback: vi.fn().mockResolvedValue({ releaseId: 'rollback_release', status: 'PENDING' }) } as never);

    await expect(service.getDeployment('deployment_1', 'user_a')).resolves.toBe(deployment);
  });

  it('returns not found for deployments owned by another workspace', async () => {
    const db = {
      getDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1', projectId: 'project_1' }),
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_b' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new DeploymentService(db as never, { sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)), rollback: vi.fn().mockResolvedValue({ releaseId: 'rollback_release', status: 'PENDING' }) } as never);

    await expect(service.getDeployment('deployment_1', 'user_a')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns not found when a deployment has no owning project', async () => {
    const db = {
      getDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1', projectId: 'missing_project' }),
      getProject: vi.fn().mockResolvedValue(undefined),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new DeploymentService(db as never, { sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)), rollback: vi.fn().mockResolvedValue({ releaseId: 'rollback_release', status: 'PENDING' }) } as never);

    await expect(service.getDeployment('deployment_1', 'user_a')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('queues a rollback using the selected release snapshot without switching production live state', async () => {
    const target = {
      id: 'deployment_old',
      projectId: 'project_1',
      state: 'RUNNING',
      live: false,
      providerReleaseId: 'release_previous',
      commit: { sha: 'abc123', message: 'previous release', author: { name: 'Dev', avatarUrl: null } },
      config: { runtimeVersion: '20', buildCommand: 'npm run build', startCommand: 'npm start', port: 3000 },
    };
    const live = { id: 'deployment_live', live: true };
    const db = {
      getDeployment: vi.fn().mockImplementation(async (id: string) => id === 'rollback_1' ? { id: 'rollback_1', state: 'QUEUED', live: false } : target),
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_a' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      deploymentsOfProject: vi.fn().mockResolvedValue([live, target]),
      createDeployment: vi.fn().mockResolvedValue({ id: 'rollback_1', state: 'QUEUED', live: false }),
      markLive: vi.fn(),
    };
    const service = new DeploymentService(db as never, { sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)), rollback: vi.fn().mockResolvedValue({ releaseId: 'rollback_release', status: 'PENDING' }) } as never);

    const result = await service.rollback('deployment_old', 'user_a');

    expect(db.createDeployment).toHaveBeenCalledWith('project_1', expect.objectContaining({
      trigger: 'rollback',
      commitSha: 'abc123',
      config: target.config,
      previousLiveId: 'deployment_live',
    }));
    expect(db.markLive).not.toHaveBeenCalled();
    expect(result.previousLiveId).toBe('deployment_live');
    expect(result.deployment.state).toBe('QUEUED');
  });

  it('rejects rollback to a deployment that is not a completed release', async () => {
    const db = {
      getDeployment: vi.fn().mockResolvedValue({ id: 'deployment_old', projectId: 'project_1', state: 'BUILDING', live: false }),
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_a' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new DeploymentService(db as never, { sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)), rollback: vi.fn().mockResolvedValue({ releaseId: 'rollback_release', status: 'PENDING' }) } as never);

    await expect(service.rollback('deployment_old', 'user_a')).rejects.toBeInstanceOf(ConflictException);
  });

});