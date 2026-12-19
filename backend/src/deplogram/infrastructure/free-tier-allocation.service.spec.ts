import { describe, expect, it, vi } from 'vitest';

import { FreeTierAllocationService } from './free-tier-allocation.service.js';

function serviceWith(controlPlane: Record<string, unknown>) {
  return new FreeTierAllocationService({} as never, controlPlane as never);
}

describe('FreeTierAllocationService runtime warm-up', () => {
  it('reuses the only workspace cluster without fetching the project inventory', async () => {
    const resource = { id: 'room', provider: 'nairacloud', legacyResourceId: 'guest', status: 'running' };
    const listProjects = vi.fn().mockResolvedValue([]);
    const database = {
      engine: { currentWorkspace: vi.fn().mockResolvedValue({ id: 'workspace' }) },
      listInfrastructureResources: vi.fn().mockResolvedValue([resource]),
      listProjects,
    };
    const service = new FreeTierAllocationService(
      database as never, { isInternalConfigured: () => true } as never,
    );
    vi.spyOn(service, 'ensureRuntimes').mockResolvedValue(false);

    await expect(service.allocate('owner', 'app')).resolves.toMatchObject({ resource });
    expect(listProjects).not.toHaveBeenCalled();
  });

  it('installs the toolchain once the cluster is running', async () => {
    const controlPlane = {
      getInstance: vi
        .fn()
        .mockResolvedValueOnce({ id: 'guest_1', status: 'CREATING' })
        .mockResolvedValue({ id: 'guest_1', status: 'RUNNING' }),
      execInstanceStart: vi.fn()
        .mockResolvedValueOnce({ sessionId: 'exec_1' })
        .mockResolvedValueOnce({ sessionId: 'exec_2' }),
      execInstanceLogs: vi
        .fn()
        .mockResolvedValueOnce({ lines: [], done: false, exitCode: null })
        .mockResolvedValueOnce({
          lines: [{ n: 1, at: new Date().toISOString(), level: 'info', source: 'app', text: 'ready' }],
          done: true,
          exitCode: 0,
        })
        .mockResolvedValueOnce({
          lines: [{ n: 1, at: new Date().toISOString(), level: 'info', source: 'app', text: 'RUNTIMES_VERIFIED\r' }],
          done: true,
          exitCode: 0,
        }),
    };
    const service = serviceWith(controlPlane);

    await expect(
      service.ensureRuntimes('workspace_1', 'guest_1', { statusPollMs: 1, logPollMs: 1 }),
    ).resolves.toBe(true);

    expect(controlPlane.getInstance).toHaveBeenCalledWith('guest_1', 'workspace_1');
    expect(controlPlane.execInstanceStart).toHaveBeenCalledWith(
      'guest_1',
      expect.stringMatching(/^printf %s [A-Za-z0-9+/=]+ \| base64 -d \| \/bin\/bash -l$/),
      'workspace_1',
    );
    expect(service.runtimeWarmupPending('workspace_1', 'guest_1')).toBe(false);
  });

  it('shares one bootstrap between concurrent allocations', async () => {
    const controlPlane = {
      getInstance: vi.fn().mockResolvedValue({ id: 'guest_1', status: 'RUNNING' }),
      execInstanceStart: vi.fn().mockResolvedValue({ sessionId: 'exec_1' }),
      execInstanceLogs: vi.fn().mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { lines: [{ n: 1, at: new Date().toISOString(), level: 'info', source: 'app', text: 'RUNTIMES_VERIFIED' }], done: true, exitCode: 0 };
      }),
    };
    const service = serviceWith(controlPlane);

    const [first, second] = await Promise.all([
      service.ensureRuntimes('workspace_1', 'guest_1', { statusPollMs: 1, logPollMs: 1 }),
      service.ensureRuntimes('workspace_1', 'guest_1', { statusPollMs: 1, logPollMs: 1 }),
    ]);

    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(controlPlane.execInstanceStart).toHaveBeenCalledTimes(2);
  });

  it('returns false when the install fails so deployment can use its fallback', async () => {
    const controlPlane = {
      getInstance: vi.fn().mockResolvedValue({ id: 'guest_1', status: 'RUNNING' }),
      execInstanceStart: vi.fn().mockResolvedValue({ sessionId: 'exec_1' }),
      execInstanceLogs: vi.fn().mockResolvedValue({
        lines: [{ n: 1, at: new Date().toISOString(), level: 'error', source: 'app', text: 'apt failed' }],
        done: true,
        exitCode: 100,
      }),
    };
    const service = serviceWith(controlPlane);

    await expect(
      service.ensureRuntimes('workspace_1', 'guest_1', { statusPollMs: 1, logPollMs: 1 }),
    ).resolves.toBe(false);
  });

  it('retries a transient SSH readiness failure right after instance creation', async () => {
    const controlPlane = {
      getInstance: vi.fn().mockResolvedValue({ id: 'guest_1', status: 'RUNNING' }),
      execInstanceStart: vi.fn()
        .mockRejectedValueOnce(new Error('Private NairaCloud infrastructure service returned HTTP 502: {"error":{"code":"SSH_CONNECT_FAILED"}}'))
        .mockResolvedValueOnce({ sessionId: 'exec_1' })
        .mockResolvedValueOnce({ sessionId: 'exec_2' }),
      execInstanceLogs: vi
        .fn()
        .mockResolvedValueOnce({
          lines: [{ n: 1, at: new Date().toISOString(), level: 'info', source: 'app', text: 'ready' }],
          done: true,
          exitCode: 0,
        })
        .mockResolvedValueOnce({
          lines: [{ n: 1, at: new Date().toISOString(), level: 'info', source: 'app', text: 'RUNTIMES_VERIFIED' }],
          done: true,
          exitCode: 0,
        }),
    };
    const service = serviceWith(controlPlane);

    await expect(
      service.ensureRuntimes('workspace_1', 'guest_1', { statusPollMs: 1, logPollMs: 1 }),
    ).resolves.toBe(true);
    expect(controlPlane.execInstanceStart).toHaveBeenCalledTimes(3);
  });

  it('does not start a bootstrap for a failed cluster', async () => {
    const controlPlane = {
      getInstance: vi.fn().mockResolvedValue({ id: 'guest_1', status: 'FAILED' }),
      execInstanceStart: vi.fn(),
      execInstanceLogs: vi.fn(),
    };
    const service = serviceWith(controlPlane);

    await expect(
      service.ensureRuntimes('workspace_1', 'guest_1', { statusPollMs: 1, logPollMs: 1 }),
    ).resolves.toBe(false);
    expect(controlPlane.execInstanceStart).not.toHaveBeenCalled();
  });
});
