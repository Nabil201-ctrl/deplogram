import { NotFoundException } from '@nestjs/common';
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
    const service = new DeploymentService(db as never);

    await expect(service.getDeployment('deployment_1', 'user_a')).resolves.toBe(deployment);
  });

  it('returns not found for deployments owned by another workspace', async () => {
    const db = {
      getDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1', projectId: 'project_1' }),
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_b' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new DeploymentService(db as never);

    await expect(service.getDeployment('deployment_1', 'user_a')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns not found when a deployment has no owning project', async () => {
    const db = {
      getDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1', projectId: 'missing_project' }),
      getProject: vi.fn().mockResolvedValue(undefined),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new DeploymentService(db as never);

    await expect(service.getDeployment('deployment_1', 'user_a')).rejects.toBeInstanceOf(NotFoundException);
  });
});
