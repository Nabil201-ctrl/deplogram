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
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never, {} as never);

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
      getInfrastructureResource: vi.fn().mockResolvedValue({ id: 'infra_123', workspaceId: 'workspace_a', kind: 'instance', name: 'api-prod', status: 'running', provider: 'nairacloud', region: 'eu-central', legacyResourceId: 'inst_123', cpu: 4, memoryMb: 8192, diskGb: 80, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }),
      createProject: vi.fn().mockResolvedValue(project),
      createDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1' }),
      getProject: vi.fn().mockResolvedValue(project),
      deploymentsOfProject: vi.fn().mockResolvedValue([]),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never, {} as never);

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
        status: 'running', provider: 'nairacloud', region: 'eu-central', legacyResourceId: 'inst_123',
        cpu: 4, memoryMb: 8192, diskGb: 80, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }),
      createProject: vi.fn().mockResolvedValue(project),
      createDeployment: vi.fn().mockResolvedValue({ id: 'deployment_1' }),
      getProject: vi.fn().mockResolvedValue(project),
      deploymentsOfProject: vi.fn().mockResolvedValue([]),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never, {} as never);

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

  it('rejects a target without a managed provider instance', async () => {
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
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never, {} as never);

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
        status: 'running', provider: 'nairacloud', region: null, legacyResourceId: 'inst_foreign',
        cpu: null, memoryMb: null, diskGb: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }),
      createProject: vi.fn(),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never, {} as never);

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
    const project = { id: 'project_1', workspaceId: 'workspace_a', env: [] };
    const db = {
      getProject: vi.fn().mockResolvedValue(project),
      deploymentsOfProject: vi.fn().mockResolvedValue([]),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never, {} as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toMatchObject({ id: project.id, env: [] });
  });

  it('hides projects owned by another workspace', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_b' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never, {} as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toBeUndefined();
  });

  it('does not mutate a project owned by another workspace', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_b' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      updateProject: vi.fn(),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never, {} as never);

    await expect(service.updateProject('project_1', 'user_a', { name: 'hijacked' }))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(db.updateProject).not.toHaveBeenCalled();
  });

  it('fails closed when a legacy project has no workspace owner', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({ id: 'project_1' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
    };
    const service = new ProjectsService(db as never, { deploy: vi.fn().mockResolvedValue({ releaseId: 'release_1', status: 'PENDING' }), sync: vi.fn((deployment: unknown) => Promise.resolve(deployment)) } as never, {} as never);

    await expect(service.getProject('project_1', 'user_a')).resolves.toBeUndefined();
  });

  it('does not release the shared compute instance when deleting a project', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({
        id: 'project_1',
        workspaceId: 'workspace_a',
        target: { provider: 'nairacloud', resourceId: 'infra_1' },
      }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      deleteProject: vi.fn().mockResolvedValue(undefined),
    };
    const controlPlane = { releaseInstance: vi.fn().mockResolvedValue({ released: true }) };
    const service = new ProjectsService(
      db as never,
      { deploy: vi.fn(), sync: vi.fn() } as never,
      controlPlane as never,
    );

    await service.deleteProject('project_1', 'user_a');

    expect(controlPlane.releaseInstance).not.toHaveBeenCalled();
    expect(db.deleteProject).toHaveBeenCalledWith('project_1');
  });

  it('still deletes the project when the instance cannot be released', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({
        id: 'project_1',
        workspaceId: 'workspace_a',
        target: { provider: 'nairacloud', resourceId: 'infra_1' },
      }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      deleteProject: vi.fn().mockResolvedValue(undefined),
    };
    const service = new ProjectsService(
      db as never,
      { deploy: vi.fn(), sync: vi.fn() } as never,
      undefined as never,
    );

    await expect(service.deleteProject('project_1', 'user_a')).resolves.toBeUndefined();
    expect(db.deleteProject).toHaveBeenCalledWith('project_1');
  });
});

describe('ProjectsService metrics', () => {
  it('keeps partially overlapping provider buckets and weights assigned-instance averages by sample count', async () => {
    const end = Date.parse('2026-12-12T12:02:30Z');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(end);
    try {
      const db = {
        getProject: vi.fn().mockResolvedValue({
          workspaceId: 'ws_1', target: { provider: 'nairacloud', resourceId: 'resource_1' },
        }),
        getInfrastructureResource: vi.fn().mockResolvedValue({
          provider: 'nairacloud', kind: 'instance', legacyResourceId: 'instance_1', cpu: 2, memoryMb: 2048,
        }),
        requestsOfProject: vi.fn().mockResolvedValue([
          { projectId: 'proj_1', at: '2026-12-12T11:02:29Z', status: 200, path: '/', latencyMs: 99 },
          { projectId: 'proj_1', at: '2026-12-12T11:02:30Z', status: 200, path: '/', latencyMs: 10 },
          { projectId: 'proj_1', at: '2026-12-12T12:01:00Z', status: 503, path: '/', latencyMs: 22 },
          { projectId: 'proj_1', at: '2026-12-12T12:02:30Z', status: 503, path: '/', latencyMs: 99 },
        ]),
      };
      const controlPlane = {
        getWorkspaceUsageSeries: vi.fn().mockResolvedValue({
          points: [
            { instanceId: 'instance_1', periodStart: '2026-12-12T11:01:00Z', cpuPct: 90, ramMb: 900, samples: 8 },
            { instanceId: 'instance_1', periodStart: '2026-12-12T11:02:00Z', cpuPct: 10, ramMb: 100, samples: 1 },
            { instanceId: 'instance_1', periodStart: '2026-12-12T11:03:00Z', cpuPct: 30, ramMb: 300, samples: 3 },
            { instanceId: 'instance_2', periodStart: '2026-12-12T11:03:00Z', cpuPct: 99, ramMb: 999, samples: 3 },
          ],
        }),
      };
      const service = new ProjectsService(db as never, {} as never, controlPlane as never);

      const metrics = await service.getMetrics('proj_1', '1h');

      expect(db.getInfrastructureResource).toHaveBeenCalledWith('ws_1', 'resource_1');
      expect(metrics.asOf).toBe('2026-12-12T12:02:30.000Z');
      expect(metrics.summary).toMatchObject({ requests: 2, errorRate: 0.5, p95: 22 });
      expect(metrics.series[0]).toMatchObject({
        t: '2026-12-12T11:00:00.000Z', requests: 1, cpu: 25, memory: 250, samples: 4,
      });
      expect(metrics.series[1].samples).toBe(0);
      expect(metrics.series.at(-1)).toMatchObject({ t: '2026-12-12T12:00:00.000Z', requests: 1, errors: 1 });
      expect(metrics.compute).toEqual({ available: true, cpuLimit: 2, samples: 4 });
      expect(metrics.memoryLimit).toBe(2048);
    } finally {
      clock.mockRestore();
    }
  });

  it('rejects metrics for a deployment belonging to another project', async () => {
    const db = {
      getProject: vi.fn().mockResolvedValue({}),
      getDeployment: vi.fn().mockResolvedValue({ projectId: 'proj_2' }),
      requestsOfProject: vi.fn(),
    };
    const service = new ProjectsService(db as never, {} as never, {} as never);

    await expect(service.getMetrics('proj_1', '24h', 'deploy_2')).rejects.toBeInstanceOf(NotFoundException);
    expect(db.requestsOfProject).not.toHaveBeenCalled();
  });
});
