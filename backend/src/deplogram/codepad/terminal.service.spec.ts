import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DatabaseService } from '../database/database.service.js';
import { TerminalService } from './terminal.service.js';

describe('TerminalService ownership', () => {
  let service: TerminalService;
  const processHandle = { write: vi.fn(), kill: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TerminalService({} as DatabaseService);
    const sessions = (service as any).sessions as Map<string, unknown>;
    sessions.clear();
    sessions.set('term_owner', {
      id: 'term_owner',
      padId: 'pad_owner',
      userId: 'owner',
      process: processHandle,
      lines: [{ n: 1, at: new Date().toISOString(), level: 'info', source: 'app', text: 'private output' }],
      n: 1,
      done: false,
      exitCode: null,
    });
  });

  it('rejects input from a different user', async () => {
    await expect(service.sendInput('term_owner', 'attacker', 'id\n')).rejects.toBeInstanceOf(NotFoundException);
    expect(processHandle.write).not.toHaveBeenCalled();
  });

  it('does not expose terminal output to a different user', () => {
    expect(service.getTerminalLogs('term_owner', 'attacker', 0)).toBeUndefined();
    expect(service.getTerminalLogs('term_owner', 'owner', 0)?.lines).toHaveLength(1);
  });

  it('does not allow a different user to kill a terminal session', async () => {
    await expect(service.killTerminal('term_owner', 'attacker')).rejects.toBeInstanceOf(NotFoundException);
    expect(processHandle.kill).not.toHaveBeenCalled();
    expect((service as any).sessions.has('term_owner')).toBe(true);
  });
});
