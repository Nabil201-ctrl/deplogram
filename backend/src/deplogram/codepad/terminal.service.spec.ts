import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DatabaseService } from '../database/database.service.js';
import { FreeTierAllocationService } from '../infrastructure/free-tier-allocation.service.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import type { InfrastructureExecutionPort } from '../infrastructure/infrastructure-execution.port.js';
import { TerminalService } from './terminal.service.js';

describe('TerminalService ownership and cluster routing', () => {
  let service: TerminalService;
  const execution = {
    execInstanceStart: vi.fn(async () => ({ sessionId: 'remote-session' })),
    execInstanceInput: vi.fn(async () => undefined),
    execInstanceLogs: vi.fn(async () => ({
      lines: [{ n: 1, at: new Date().toISOString(), level: 'info', source: 'app', text: 'private output' }],
      done: false,
      exitCode: null,
    })),
    execInstanceKill: vi.fn(async () => undefined),
  };
  const allocation = {
    allocate: vi.fn(async () => ({
      resource: {
        id: 'resource_1',
        workspaceId: 'workspace_1',
        kind: 'instance',
        provider: 'nairacloud',
        legacyResourceId: 'cluster_1',
        status: 'running',
      },
      tier: 'free' as const,
      message: 'shared cluster',
    })),
  };
  const controlPlane = {
    getInstance: vi.fn(async () => ({ id: 'cluster_1', status: 'RUNNING' })),
    actionInstance: vi.fn(async () => undefined),
  };
  const db = {
    getPad: vi.fn(async () => ({ id: 'pad_owner', name: 'Owner pad' })),
    ownsPad: vi.fn(async (userId: string) => userId === 'owner'),
    currentWorkspace: vi.fn(async () => ({ id: 'workspace_1' })),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TerminalService(
      db as unknown as DatabaseService,
      execution as unknown as InfrastructureExecutionPort,
      allocation as unknown as FreeTierAllocationService,
      controlPlane as unknown as NairaCloudControlPlaneClient,
    );
  });

  it('starts a terminal on the canonical shared workspace cluster', async () => {
    const id = await service.startTerminal('pad_owner', 'owner');
    expect(id).toMatch(/^term_/);
    expect(allocation.allocate).toHaveBeenCalledWith('owner', 'Owner pad');
    expect(controlPlane.getInstance).toHaveBeenCalledWith('cluster_1', 'workspace_1');
    expect(execution.execInstanceStart).toHaveBeenCalledWith('cluster_1', 'bash', 'workspace_1');
  });

  it('rejects terminal access for a different user', async () => {
    await expect(service.startTerminal('pad_owner', 'attacker')).rejects.toBeInstanceOf(NotFoundException);
    expect(execution.execInstanceStart).not.toHaveBeenCalled();
  });

  it('does not allow another user to send input, read logs, or kill a session', async () => {
    const id = await service.startTerminal('pad_owner', 'owner');
    execution.execInstanceInput.mockClear();
    await expect(service.sendInput(id, 'attacker', 'id\\n')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.killTerminal(id, 'attacker')).rejects.toBeInstanceOf(NotFoundException);
    expect(await service.getTerminalLogs(id, 'attacker', 0)).toBeUndefined();
    expect(execution.execInstanceInput).not.toHaveBeenCalled();
    expect(execution.execInstanceKill).not.toHaveBeenCalled();
  });

  it('passes workspace scope to terminal input, logs, and stop', async () => {
    const id = await service.startTerminal('pad_owner', 'owner');
    await service.sendInput(id, 'owner', 'echo hello\n', 'pad_owner');
    await service.getTerminalLogs(id, 'owner', 0, 'pad_owner');
    await expect(service.killTerminal(id, 'owner', 'another_pad')).rejects.toBeInstanceOf(NotFoundException);
    await service.killTerminal(id, 'owner', 'pad_owner');
    expect(execution.execInstanceInput).toHaveBeenCalledWith('remote-session', 'echo hello\n', 'workspace_1');
    expect(execution.execInstanceLogs).toHaveBeenCalledWith('remote-session', 0, 'workspace_1');
    expect(execution.execInstanceKill).toHaveBeenCalledWith('remote-session', 'workspace_1');
    expect(await service.getTerminalLogs(id, 'owner', 1)).toMatchObject({ done: true, exitCode: 143 });
  });

  it('never starts a local shell when the cluster is unavailable', async () => {
    controlPlane.getInstance.mockResolvedValueOnce({ id: 'cluster_1', status: 'ERROR' });
    await expect(service.startTerminal('pad_owner', 'owner')).rejects.toThrow(/not running/i);
    expect(execution.execInstanceStart).not.toHaveBeenCalled();
  });
});
