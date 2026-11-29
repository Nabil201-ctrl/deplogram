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
    const service = new ProjectsService(db as never);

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

  it('uses the selected branch head instead of generating a placeholder commit', async () => {
    const project = { id: 'project_1', name: 'my-app', runtime: 'node', updatedAt: new Date().toISOString(), repository: 'owner/my-app', branch: 'main' };
    const db = {
      getRepositories: vi.fn().mockResolvedValue([{ id: 'repo_1', fullName: 'owner/my-app' }]),
      getBranches: vi.fn().mockResolvedValue([{ name: 'main', commit: { sha: 'abc123', message: 'initial commit' } }]),
      createProject: vi.fn().mockResolvedValue(project),
      createDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1' }),
      deploymentsOfProject: vi.fn().mockResolvedValue([]),
    };
    const service = new ProjectsService(db as never, {
      listInstances: vi.fn().mockResolvedValue({ items: [{ id: 'inst_123', hostname: 'api-prod', status: 'RUNNING' }] }),
    } as never);

    await service.createProject('user_a', {
      name: 'my-app',
      repositoryId: 'repo_1',
      branch: 'main',
      runtime: 'node',
      config: { buildCommand: null, startCommand: 'npm start', port: 3000, rootDirectory: null },
      env: [],
      target: { provider: 'nairacloud', resourceId: 'inst_123', label: 'api-prod' },
    });

    expect(db.createDeployment).toHaveBeenCalledWith('project_1', expect.objectContaining({
      commitSha: 'abc123',
      commitMessage: 'initial commit',
    }));
  });

  it('binds only a running instance owned by the linked NairaCloud account', async () => {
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
      target: { provider: 'nairacloud', resourceId: 'inst_123', label: 'api-prod' },
      workspaceId: 'workspace_a',
    };
    const db = {
      getRepositories: vi.fn().mockResolvedValue([{ id: 'repo_1', fullName: 'owner/my-app' }]),
      getBranches: vi.fn().mockResolvedValue([{ name: 'main', commit: { sha: 'abc123', message: 'initial commit' } }]),
      createProject: vi.fn().mockResolvedValue(project),
      createDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1' }),
      deploymentsOfProject: vi.fn().mockResolvedValue([]),
    };
    const nairaCloud = {
      listInstances: vi.fn().mockResolvedValue({
        items: [{ id: 'inst_123', hostname: 'api-prod', status: 'RUNNING' }],
      }),
    };
    const service = new ProjectsService(db as never, nairaCloud as never);

    await service.createProject('user_a', {
      name: 'my-app',
      repositoryId: 'repo_1',
      branch: 'main',
      runtime: 'node',
      config: { buildCommand: null, startCommand: 'npm start', port: 3000, rootDirectory: null },
      env: [],
      target: { provider: 'nairacloud', resourceId: 'inst_123', label: 'client-supplied-label' },
    });

    expect(db.createProject).toHaveBeenCalledWith('user_a', expect.objectContaining({
      target: { provider: 'nairacloud', resourceId: 'inst_123', label: 'api-prod' },
    }));
  });

  it('rejects a stopped or foreign NairaCloud instance as a project target', async () => {
    const db = {
      getRepositories: vi.fn().mockResolvedValue([{ id: 'repo_1', fullName: 'owner/my-app' }]),
      getBranches: vi.fn().mockResolvedValue([{ name: 'main', commit: { sha: 'abc123', message: 'initial commit' } }]),
      createProject: vi.fn(),
    };
    const nairaCloud = {
      listInstances: vi.fn().mockResolvedValue({ items: [{ id: 'inst_123', hostname: 'api-prod', status: 'STOPPED' }] }),
    };
    const service = new ProjectsService(db as never, nairaCloud as never);

    await expect(service.createProject('user_a', {
      name: 'my-app',
      repositoryId: 'repo_1',
      branch: 'main',
      runtime: 'node',
      config: { buildCommand: null, startCommand: 'npm start', port: 3000, rootDirectory: null },
      env: [],
      target: { provider: 'nairacloud', resourceId: 'inst_123', label: 'api-prod' },
    })).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(db.createProject).not.toHaveBeenCalled();
  });

  it('returns a project owned by the current workspace', async () => {
    const project = { id: 'project_1', workspaceId: 'workspace_a' };
    const db = {
      getProject: vi.fn().mockResolvedValue(project),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toBe(project);
  });

  it('hides projects owned by another workspace', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_b' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toBeUndefined();
  });

  it('does not mutate a project owned by another workspace', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_b' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      updateProject: vi.fn(),
    };
    const service = new ProjectsService(db as never);

    await expect(service.updateProject('project_1', 'user_a', { name: 'hijacked' }))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(db.updateProject).not.toHaveBeenCalled();
  });

  it('fails closed when a legacy project has no workspace owner', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toBeUndefined();
  });
});
