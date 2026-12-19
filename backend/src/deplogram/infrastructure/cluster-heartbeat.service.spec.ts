import { describe, expect, it, vi } from 'vitest';

import { ClusterHeartbeatService } from './cluster-heartbeat.service.js';

function createService(ensureRuntimes: ReturnType<typeof vi.fn>) {
  const collection = (rows: unknown[]) => ({
    find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue(rows) }),
    updateOne: vi.fn().mockResolvedValue({}),
  });
  const database = {
    engine: {
      getCollection: vi.fn((name: string) =>
        name === 'workspaces' ? collection([]) : collection([
          { _id: 'resource_1', workspaceId: 'workspace_1', legacyResourceId: 'guest_1', status: 'running' },
        ]),
      ),
    },
  };
  const controlPlane = {
    getInstance: vi.fn().mockResolvedValue({ id: 'guest_1', status: 'RUNNING' }),
  };
  const service = new ClusterHeartbeatService(
    database as never,
    { ensureRuntimes } as never,
    controlPlane as never,
  );
  return service;
}

describe('ClusterHeartbeatService runtime checks', () => {
  it('retries runtime readiness on the next heartbeat after a failed check', async () => {
    const ensureRuntimes = vi.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const service = createService(ensureRuntimes);
    const check = (service as unknown as { checkAllClusters(): Promise<void> }).checkAllClusters.bind(service);

    await check();
    await check();
    await check();

    expect(ensureRuntimes).toHaveBeenCalledTimes(2);
  });
});
