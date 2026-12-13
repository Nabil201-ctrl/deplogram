import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TerminalService } from './terminal.service.js';

import type { DatabaseService } from '../database/database.service.js';
import { InMemoryDatabase } from '../database/in-memory-database.js';
import type { InfrastructureExecutionPort } from '../infrastructure/infrastructure-execution.port.js';
import { CodePadService } from './codepad.service.js';

describe('CodePadService ownership', () => {
  let db: InMemoryDatabase;
  let service: CodePadService;
  const ownerId = 'owner';
  const otherUserId = 'other';
  const terminal = {
    startRun: vi.fn(async () => 'term_test'),
    sendInput: vi.fn(async () => undefined),
    getTerminalLogs: vi.fn(async (_sessionId: string, userId: string) => userId !== 'owner' ? undefined : ({
      lines: [{ n: 1, at: new Date().toISOString(), level: 'info', source: 'app', text: 'ready' }],
      done: true,
      exitCode: 0,
    })),
    killTerminal: vi.fn(async () => undefined),
  };

  beforeEach(() => {
    db = new InMemoryDatabase();
    vi.clearAllMocks();
    service = new CodePadService(
      db as unknown as DatabaseService,
      terminal as unknown as TerminalService,
      {} as InfrastructureExecutionPort,
    );
  });

  it('allows the owner to read a pad but hides it from other users', async () => {
    const pad = await service.createPad(ownerId, 'Private pad', 'static');
    expect((await service.getPad(ownerId, pad.id)).id).toBe(pad.id);
    await expect(service.getPad(otherUserId, pad.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('blocks another user from modifying or deleting a pad', async () => {
    const pad = await service.createPad(ownerId, 'Private pad', 'static');

    await expect(service.updatePad(otherUserId, pad.id, 'Stolen')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.savePadFile(otherUserId, pad.id, 'index.html', 'owned')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.renamePadFile(otherUserId, pad.id, 'index.html', 'stolen.html')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.deletePadFile(otherUserId, pad.id, 'index.html')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.deletePad(otherUserId, pad.id)).rejects.toBeInstanceOf(NotFoundException);

    expect((await service.getPad(ownerId, pad.id)).name).toBe('Private pad');
    expect((await service.getPad(ownerId, pad.id)).files.map((file) => file.path)).toContain('index.html');
  });

  it('blocks another user from starting or deploying a pad', async () => {
    const pad = await service.createPad(ownerId, 'Private pad', 'static');
    await expect(service.startRun(otherUserId, pad.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.deployPad(otherUserId, pad.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each(['node', 'python'] as const)('starts %s runs through the measured remote execution path', async (runtime) => {
    const pad = await service.createPad(ownerId, 'Measured pad', runtime);

    await expect(service.startRun(ownerId, pad.id)).resolves.toEqual({ id: 'term_test', clusterReopened: false });
    expect(terminal.startRun).toHaveBeenCalledExactlyOnceWith(
      pad.id, ownerId, expect.stringContaining(runtime === 'node' ? "node 'index.js'" : "python3 'main.py'"),
    );
  });

  it('scopes run logs to the owner of the pad', async () => {
    const pad = await service.createPad(ownerId, 'Private pad', 'static');
    const run = await service.startRun(ownerId, pad.id);

    await expect(service.getRunLogs(otherUserId, run.id, 0)).rejects.toBeInstanceOf(NotFoundException);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1_000);
    try {
      await expect(service.getRunLogs(ownerId, run.id, 0)).resolves.toMatchObject({ done: true, exitCode: 0 });
    } finally {
      clock.mockRestore();
    }
  });
});
