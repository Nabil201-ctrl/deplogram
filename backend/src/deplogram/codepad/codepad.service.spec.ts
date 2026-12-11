import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TerminalService } from './terminal.service.js';

import { DatabaseService } from '../database/database.service.js';
import { CodePadService } from './codepad.service.js';

describe('CodePadService ownership', () => {
  let db: DatabaseService;
  let service: CodePadService;
  let ownerId: string;
  let otherUserId: string;
  const terminal = {
    startTerminal: vi.fn(async () => 'term_test'),
    sendInput: vi.fn(async () => undefined),
    getTerminalLogs: vi.fn(async (_sessionId: string, userId: string) => userId !== 'owner' ? undefined : ({
      lines: [{ n: 1, at: new Date().toISOString(), level: 'info', source: 'app', text: 'ready' }],
      done: true,
      exitCode: 0,
    })),
    killTerminal: vi.fn(async () => undefined),
  };

  beforeEach(async () => {
    process.env.MONGODB_URI = `mongodb://127.0.0.1:27017/deplogram_codepad_${randomUUID()}`;
    db = new DatabaseService();
    await db.connect();
    vi.clearAllMocks();
    service = new CodePadService(db, terminal as unknown as TerminalService);
    ownerId = (await db.signUp({
      name: 'Pad Owner',
      email: `owner-${randomUUID()}@example.test`,
      password: 'test-password-123',
    })).viewer.id;
    otherUserId = (await db.signUp({
      name: 'Other User',
      email: `other-${randomUUID()}@example.test`,
      password: 'test-password-123',
    })).viewer.id;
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

  it('scopes run logs to the owner of the pad', async () => {
    const pad = await service.createPad(ownerId, 'Private pad', 'static');
    const run = await service.startRun(ownerId, pad.id);

    await expect(service.getRunLogs(otherUserId, run.id, 0)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.getRunLogs(ownerId, run.id, 0)).resolves.toMatchObject({ done: true, exitCode: 0 });
  });
});
