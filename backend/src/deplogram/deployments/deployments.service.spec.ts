import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { DeploymentService } from './deployments.service.js';

describe('DeploymentService reconciliation worker', () => {
  it('continues processing queued deployments while another submission waits on the provider', async () => {
    vi.useFakeTimers();
    vi.stubEnv('DEPLOYMENT_RECONCILE_CONCURRENCY', '2');
    const service = new DeploymentService({} as never, {} as never);
    let finishSlow: (outcome: { deploymentId: string }) => void = () => undefined;
    const slow = new Promise<{ deploymentId: string }>((resolve) => { finishSlow = resolve; });
    const claim = vi.spyOn(service, 'reconcileNext')
      .mockReturnValueOnce(slow)
      .mockResolvedValueOnce({ deploymentId: 'fast_1' })
      .mockResolvedValueOnce({ deploymentId: 'fast_2' })
      .mockResolvedValue({ deploymentId: null });
    const stop = service.startReconciliation();

    try {
      await vi.advanceTimersByTimeAsync(10);
      expect(claim).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(claim).toHaveBeenCalledTimes(4);
    } finally {
      stop();
      finishSlow({ deploymentId: 'slow' });
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });
});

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


  it('returns persisted provider build events and derives deployment step states', async () => {
    const deployment = {
      id: 'deployment_1',
      projectId: 'project_1',
      providerReleaseId: 'release_1',
      state: 'DEPLOYING',
      live: false,
    };
    const events = [
      { sequence: 1, step: 'clone', state: 'succeeded', message: 'Source archive verified', at: '2026-12-01T10:00:00.000Z' },
      { sequence: 2, step: 'build', state: 'running', message: 'Running build command', at: '2026-12-01T10:00:01.000Z' },
      { sequence: 3, step: 'build', state: 'succeeded', message: 'Immutable artifact stored', at: '2026-12-01T10:00:05.000Z' },
      { sequence: 4, step: 'runtime', state: 'running', message: 'Starting candidate', at: '2026-12-01T10:00:06.000Z' },
    ];
    const db = {
      getDeployment: vi.fn().mockResolvedValue(deployment),
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_a' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      getBuildLog: vi.fn().mockResolvedValue({ lines: [], end: 0 }),
    };
    const provider = {
      sync: vi.fn().mockResolvedValue(deployment),
      deploymentActivity: vi.fn().mockResolvedValue({ events, logs: [] }),
      deploymentEvents: vi.fn().mockResolvedValue(events),
    };
    const service = new DeploymentService(db as never, provider as never);

    const result = await service.getLogs('deployment_1', 0, 'user_a');

    expect(result.lines).toHaveLength(4);
    expect(result.lines[2]).toMatchObject({ n: 1_000_003, step: 'build', text: 'Immutable artifact stored' });
    expect(result.steps.find((step) => step.id === 'build')).toMatchObject({
      state: 'succeeded',
      startedAt: '2026-12-01T10:00:01.000Z',
      endedAt: '2026-12-01T10:00:05.000Z',
    });
    expect(result.steps.find((step) => step.id === 'runtime')?.state).toBe('running');
    expect(result.done).toBe(false);
  });

  it('prefers realtime command/output lines over lifecycle events', async () => {
    const deployment = {
      id: 'deployment_2',
      projectId: 'project_1',
      providerReleaseId: 'release_2',
      state: 'DEPLOYING',
      live: false,
    };
    const events = [
      { sequence: 1, step: 'install', state: 'running', message: 'Installing dependencies', at: '2026-12-01T10:00:00.000Z' },
    ];
    const logs = [
      { n: 1, at: '2026-12-01T10:00:00.000Z', step: 'install', stream: 'stdout', text: '$ npm install' },
      { n: 2, at: '2026-12-01T10:00:04.000Z', step: 'install', stream: 'stdout', text: 'added 42 packages in 3s' },
    ];
    const db = {
      getDeployment: vi.fn().mockResolvedValue(deployment),
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_a' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      getBuildLog: vi.fn().mockResolvedValue({ lines: [], end: 0 }),
    };
    const provider = {
      sync: vi.fn().mockResolvedValue(deployment),
      deploymentActivity: vi.fn().mockResolvedValue({ events, logs }),
      deploymentEvents: vi.fn().mockResolvedValue(events),
    };
    const service = new DeploymentService(db as never, provider as never);

    const result = await service.getLogs('deployment_2', 0, 'user_a');

    expect(result.lines.map((line) => line.text)).toEqual(['$ npm install', 'added 42 packages in 3s']);
    expect(result.lines.map((line) => line.n)).toEqual([2_000_001, 2_000_002]);
    expect(result.steps.find((step) => step.id === 'install')?.state).toBe('running');
    expect(provider.deploymentActivity).toHaveBeenCalledWith(deployment, 'user_a', undefined);

    await service.getLogs('deployment_2', 2_000_001, 'user_a');
    expect(provider.deploymentActivity).toHaveBeenLastCalledWith(deployment, 'user_a', 1);
  });

  it('adds the provider failure reason to the build log when live output ends at exit 137', async () => {
    const deployment = {
      id: 'deployment_failed',
      projectId: 'project_1',
      providerReleaseId: 'release_failed',
      state: 'DEPLOY_FAILED',
      live: false,
      createdAt: '2026-12-19T14:30:00.000Z',
    };
    const events = [
      { sequence: 1797691043372, step: 'install', state: 'failed', message: 'Install failed with exit code 137', at: '2026-12-19T14:37:23.372Z' },
    ];
    const logs = [
      { n: 1, at: '2026-12-19T14:33:13.108Z', step: 'install', stream: 'stdout', text: '$ npm install' },
      { n: 2, at: '2026-12-19T14:37:22.000Z', step: 'install', stream: 'stdout', text: 'Killed' },
      { n: 3, at: '2026-12-19T14:37:23.372Z', step: 'install', stream: 'stdout', text: '$ # exit 137' },
    ];
    const db = {
      getDeployment: vi.fn().mockResolvedValue(deployment),
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_a' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      getBuildLog: vi.fn().mockResolvedValue({ lines: [], end: 0 }),
    };
    const provider = {
      sync: vi.fn().mockResolvedValue(deployment),
      deploymentActivity: vi.fn().mockResolvedValue({
        events,
        logs,
        error: 'Release dependency installation failed with exit code 137; application output was withheld to protect environment secrets',
      }),
      deploymentEvents: vi.fn().mockResolvedValue(events),
    };
    const service = new DeploymentService(db as never, provider as never);

    const result = await service.getLogs('deployment_failed', 0, 'user_a');

    expect(result.done).toBe(true);
    expect(result.lines.at(-1)).toMatchObject({
      step: 'install',
      stream: 'stderr',
      text: expect.stringContaining('exit code 137 (killed, likely because it ran out of memory)'),
    });
    expect(result.steps.find((step) => step.id === 'install')?.state).toBe('failed');
  });

  it('does not duplicate a failure reason already written to the live log', async () => {
    const deployment = {
      id: 'deployment_failed_live',
      projectId: 'project_1',
      providerReleaseId: 'release_failed_live',
      state: 'DEPLOY_FAILED',
      live: false,
      createdAt: '2026-12-19T14:30:00.000Z',
    };
    const failure = 'Install failed with exit code 137 (killed, likely out of memory)';
    const events = [
      { sequence: 3, step: 'install', state: 'failed', message: failure, at: '2026-12-19T14:37:23.372Z' },
    ];
    const logs = [
      { n: 1, at: '2026-12-19T14:33:13.108Z', step: 'install', stream: 'stdout', text: '$ npm install' },
      { n: 2, at: '2026-12-19T14:37:23.372Z', step: 'install', stream: 'stdout', text: failure },
    ];
    const db = {
      getDeployment: vi.fn().mockResolvedValue(deployment),
      getProject: vi.fn().mockResolvedValue({ id: 'project_1', workspaceId: 'workspace_a' }),
      currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace_a' }),
      getBuildLog: vi.fn().mockResolvedValue({ lines: [], end: 0 }),
    };
    const provider = {
      sync: vi.fn().mockResolvedValue(deployment),
      deploymentActivity: vi.fn().mockResolvedValue({
        events,
        logs,
        error: 'Release dependency installation failed with exit code 137 (killed, likely out of memory); application output was withheld to protect environment secrets',
      }),
      deploymentEvents: vi.fn().mockResolvedValue(events),
    };
    const service = new DeploymentService(db as never, provider as never);

    const result = await service.getLogs('deployment_failed_live', 0, 'user_a');

    expect(result.lines).toHaveLength(2);
    expect(result.lines.at(-1)?.text).toBe(failure);
    expect(result.lines.some((line) => line.n === 3_000_000)).toBe(false);
  });

});
