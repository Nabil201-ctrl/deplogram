import { NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { ProjectsService } from './projects.service.js';

describe('ProjectsService workspace access', () => {
  it('rejects a repository that is not connected to the signed-in user', async () => {
    const db = {
      getRepositories: vi.fn().mockResolvedValue([{ id: 'repo_other' }]),
      getBranches: vi.fn(),
      createProject: vi.fn(),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never);

    await expect(service.createProject('user_a', {
      name: 'my-app',
      repositoryId: 'repo_private',
      branch: 'main',
      runtime: 'node',
      config: { buildCommand: null, startCommand: 'npm start', port: 3000, rootDirectory: null },
      env: [],
    })).rejects.toBeInstanceOf(NotFoundException);
    expect(db.createProject).not.toHaveBeenCalled();
  });

  it('uses the selected branch head and workspace-owned compute resource', async () => {
    const project = { id: 'project_1', name: 'my-app', runtime: 'node', updatedAt: new Date().toISOString(), repository: 'owner/my-app', branch: 'main' };
    const db = {
      getRepositories: vi.fn().mockResolvedValue([{ id: 'repo_1', fullName: 'owner/my-app' }]),
      getBranches: vi.fn().mockResolvedValue([{ name: 'main', commit: { sha: 'abc123', message: 'initial commit' } }]),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      getInfrastructureResource: vi.fn().mockResolvedValue({ id: 'infra_123', workspaceId: 'workspace_a', kind: 'instance', name: 'api-prod', status: 'running', provider: 'contabo', region: 'eu-central', legacyResourceId: 'inst_123', cpu: 4, memoryMb: 8192, diskGb: 80, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }),
      createProject: vi.fn().mockResolvedValue(project),
      createDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1' }),
      getDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1' }),
      deploymentsOfProject: vi.fn().mockResolvedValue([]),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never);

    await service.createProject('user_a', {
      name: 'my-app',
      repositoryId: 'repo_1',
      branch: 'main',
      runtime: 'node',
      config: { buildCommand: null, startCommand: 'npm start', port: 3000, rootDirectory: null },
      env: [],
      target: { provider: 'nairacloud', resourceId: 'infra_123' },
    });

    expect(db.createDeployment).toHaveBeenCalledWith('project_1', expect.objectContaining({
      commitSha: 'abc123',
      commitMessage: 'initial commit',
    }));
  });

  it('binds only a running compute resource owned by the current workspace', async () => {
    const project = {
      id: 'project_1',
      name: 'my-app',
      runtime: 'node',
      state: 'QUEUED',
      url: null,
      repository: 'owner/my-app',
      branch: 'main',
      updatedAt: new Date().toISOString(),
      latest: null,
      recent: [],
      createdAt: new Date().toISOString(),
      liveDeploymentId: null,
      envCount: 0,
      config: { runtimeVersion: '22', buildCommand: null, startCommand: 'npm start', port: 3000, rootDirectory: null },
      env: [],
      target: { provider: 'nairacloud', resourceId: 'infra_123', label: 'api-prod', tier: 'paid' },
      workspaceId: 'workspace_a',
    };
    const db = {
      getRepositories: vi.fn().mockResolvedValue([{ id: 'repo_1', fullName: 'owner/my-app' }]),
      getBranches: vi.fn().mockResolvedValue([{ name: 'main', commit: { sha: 'abc123', message: 'initial commit' } }]),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      getInfrastructureResource: vi.fn().mockResolvedValue({
        id: 'infra_123', workspaceId: 'workspace_a', kind: 'instance', name: 'api-prod',
        status: 'running', provider: 'contabo', region: 'eu-central', legacyResourceId: null,
        cpu: 4, memoryMb: 8192, diskGb: 80, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }),
      createProject: vi.fn().mockResolvedValue(project),
      createDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1' }),
      getDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1' }),
      deploymentsOfProject: vi.fn().mockResolvedValue([]),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never);

    await service.createProject('user_a', {
      name: 'my-app',
      repositoryId: 'repo_1',
      branch: 'main',
      runtime: 'node',
      config: { buildCommand: null, startCommand: 'npm start', port: 3000, rootDirectory: null },
      env: [],
      target: { provider: 'nairacloud', resourceId: 'infra_123' },
    });

    expect(db.getInfrastructureResource).toHaveBeenCalledWith('workspace_a', 'infra_123');
    expect(db.createProject).toHaveBeenCalledWith('user_a', expect.objectContaining({
      target: expect.objectContaining({ provider: 'nairacloud', resourceId: 'infra_123', label: 'api-prod' }),
    }));
  });

  it('rejects stopped, non-instance, or foreign workspace compute resources', async () => {
    const db = {
      getRepositories: vi.fn().mockResolvedValue([{ id: 'repo_1', fullName: 'owner/my-app' }]),
      getBranches: vi.fn().mockResolvedValue([{ name: 'main', commit: { sha: 'abc123', message: 'initial commit' } }]),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      getInfrastructureResource: vi.fn().mockResolvedValue({
        id: 'infra_123', workspaceId: 'workspace_a', kind: 'instance', name: 'api-prod',
        status: 'stopped', provider: 'contabo', region: null, legacyResourceId: null,
        cpu: null, memoryMb: null, diskGb: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }),
      createProject: vi.fn(),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never);

    await expect(service.createProject('user_a', {
      name: 'my-app',
      repositoryId: 'repo_1',
      branch: 'main',
      runtime: 'node',
      config: { buildCommand: null, startCommand: 'npm start', port: 3000, rootDirectory: null },
      env: [],
      target: { provider: 'nairacloud', resourceId: 'infra_123' },
    })).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(db.createProject).not.toHaveBeenCalled();
  });

  it('fails closed if a persistence adapter returns a resource from another workspace', async () => {
    const db = {
      getRepositories: vi.fn().mockResolvedValue([{ id: 'repo_1', fullName: 'owner/my-app' }]),
      getBranches: vi.fn().mockResolvedValue([{ name: 'main', commit: { sha: 'abc123', message: 'initial commit' } }]),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      getInfrastructureResource: vi.fn().mockResolvedValue({
        id: 'infra_foreign', workspaceId: 'workspace_b', kind: 'instance', name: 'foreign',
        status: 'running', provider: 'contabo', region: null, legacyResourceId: null,
        cpu: null, memoryMb: null, diskGb: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }),
      createProject: vi.fn(),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never);

    await expect(service.createProject('user_a', {
      name: 'my-app',
      repositoryId: 'repo_1',
      branch: 'main',
      runtime: 'node',
      config: { buildCommand: null, startCommand: 'npm start', port: 3000, rootDirectory: null },
      env: [],
      target: { provider: 'nairacloud', resourceId: 'infra_foreign' },
    })).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(db.createProject).not.toHaveBeenCalled();
  });

  it('returns a project owned by the current workspace', async () => {
    const project = { id: 'project_1', workspaceId: 'workspace_a' };
    const db = {
      getProject: vi.fn().mockResolvedValue(project),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toBe(project);
  });

  it('hides projects owned by another workspace', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_b' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toBeUndefined();
  });

  it('does not mutate a project owned by another workspace', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_b' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      updateProject: vi.fn(),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never);

    await expect(service.updateProject('project_1', 'user_a', { name: 'hijacked' }))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(db.updateProject).not.toHaveBeenCalled();
  });

  it('fails closed when a legacy project has no workspace owner', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toBeUndefined();
  });

  it('releases the bound NairaCloud instance when deleting a project', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({
        id: 'project_1',
        workspaceId: 'workspace_a',
        target: { provider: 'nairacloud', resourceId: 'infra_1' },
      }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      getInfrastructureResource: vi.fn().mockResolvedValue({ id: 'infra_1', legacyResourceId: 'instance_1' }),
      deleteProject: vi.fn().mockResolvedValue(undefined),
    };
    const controlPlane = { releaseInstance: vi.fn().mockResolvedValue({ released: true }) };
    const service = new ProjectsService(
      db as never,
      { deploy: vi.fn(), sync: vi.fn() } as never,
      undefined,
      controlPlane as never,
    );

    await service.deleteProject('project_1', 'user_a');

    expect(controlPlane.releaseInstance).toHaveBeenCalledWith('instance_1', 'workspace_a');
    expect(db.deleteProject).toHaveBeenCalledWith('project_1');
  });

  it('still deletes the project when releasing the instance fails', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({
        id: 'project_1',
        workspaceId: 'workspace_a',
        target: { provider: 'nairacloud', resourceId: 'infra_1' },
      }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      getInfrastructureResource: vi.fn().mockResolvedValue({ id: 'infra_1', legacyResourceId: 'instance_1' }),
      deleteProject: vi.fn().mockResolvedValue(undefined),
    };
    const controlPlane = { releaseInstance: vi.fn().mockRejectedValue(new Error('HTTP 404')) };
    const service = new ProjectsService(
      db as never,
      { deploy: vi.fn(), sync: vi.fn() } as never,
      undefined,
      controlPlane as never,
    );

    await expect(service.deleteProject('project_1', 'user_a')).resolves.toBeUndefined();
    expect(db.deleteProject).toHaveBeenCalledWith('project_1');
  });
});
