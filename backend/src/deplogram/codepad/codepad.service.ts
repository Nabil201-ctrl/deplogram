import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import type { CodePad, CodePadFile, CodePadSummary } from '../database/database.js';
import { TerminalService } from './terminal.service.js';
import type { Deployment, ProjectSummary } from '../types.js';
import { INFRASTRUCTURE_EXECUTION_PORT } from '../infrastructure/infrastructure-execution.port.js';
import type { InfrastructureExecutionPort } from '../infrastructure/infrastructure-execution.port.js';
import { Inject } from '@nestjs/common';

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function safePadPath(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  const parts = normalized.split('/');
  if (
    !normalized ||
    normalized.startsWith('/') ||
    parts.some((part) => part === '..' || part === '.' || part === '') ||
    normalized.includes('\0')
  ) {
    throw new BadRequestException(`Invalid CodePad file path: ${value}`);
  }
  return normalized;
}

@Injectable()
export class CodePadService {
  constructor(
    private readonly store: DatabaseService,
    private readonly terminal: TerminalService,
    @Optional() @Inject(INFRASTRUCTURE_EXECUTION_PORT) private readonly execution?: InfrastructureExecutionPort,
  ) {}

  // ── pads ──────────────────────────────────────────────────────────────────────

  async listPads(userId: string): Promise<CodePadSummary[]> {
    return this.store.listPads(userId);
  }

  async getPad(userId: string, id: string): Promise<CodePad> {
    if (!(await this.store.ownsPad(userId, id))) throw new NotFoundException('That pad does not exist.');
    const pad = await this.store.getPad(id);
    if (!pad) throw new NotFoundException('That pad does not exist.');
    return pad;
  }

  async createPad(userId: string, name: string, template: 'static' | 'node' | 'python'): Promise<CodePad> {
    return this.store.createPad(userId, name, template);
  }

  async updatePad(userId: string, id: string, name: string): Promise<CodePad> {
    await this.getPad(userId, id);
    const pad = await this.store.updatePad(id, name);
    if (!pad) throw new NotFoundException('That pad does not exist.');
    return pad;
  }

  async deletePad(userId: string, id: string): Promise<void> {
    await this.getPad(userId, id);
    const deleted = await this.store.deletePad(id);
    if (!deleted) throw new NotFoundException('That pad does not exist.');
  }

  async savePadFile(userId: string, id: string, path: string, content: string): Promise<CodePadFile> {
    await this.getPad(userId, id);
    const saved = await this.store.savePadFile(id, path, content);
    if (!saved) throw new NotFoundException('That pad does not exist.');
    return saved;
  }

  async renamePadFile(userId: string, id: string, from: string, to: string): Promise<CodePad> {
    await this.getPad(userId, id);
    const result = await this.store.renamePadFile(id, from, to);
    if (result === 'exists') throw new ConflictException(`There's already a file called ${to}.`);
    if (!result) throw new NotFoundException('That pad does not exist.');
    return result;
  }

  async deletePadFile(userId: string, id: string, path: string): Promise<CodePad> {
    await this.getPad(userId, id);
    const pad = await this.store.deletePadFile(id, path);
    if (!pad) throw new NotFoundException('That pad does not exist.');
    return pad;
  }

  /**
   * Run CodePad files on the user's shared NairaCloud cluster. Files are
   * streamed into a pad-scoped directory before the runtime is launched.
   * The run id is the authenticated remote terminal session id, so logs and
   * stop operations address the same process on the customer's cluster.
   */
  async startRun(userId: string, padId: string): Promise<{ id: string }> {
    const pad = await this.getPad(userId, padId);
    if (pad.runtime === 'static') return { id: await this.store.startPadRun(padId) as string };

    if (!this.execution) throw new ServiceUnavailableException('Remote execution is not configured.');

    const sessionId = await this.terminal.startTerminal(padId, userId);
    return { id: sessionId };
  }

  async stopRun(userId: string, runId: string): Promise<void> {
    await this.terminal.killTerminal(runId, userId);
  }

  async getRunLogs(
    userId: string,
    runId: string,
    after: number,
  ): Promise<{
    lines: { n: number; at: string; text: string; stream: 'stdout' | 'stderr' }[];
    done: boolean;
    exitCode: number | null;
  }> {
    const logs = await this.terminal.getTerminalLogs(runId, userId, after);
    if (!logs) throw new NotFoundException('That run does not exist.');
    return {
      lines: logs.lines.map((line) => ({
        n: line.n,
        at: line.at,
        text: line.text,
        stream: line.level === 'error' ? 'stderr' : 'stdout',
      })),
      done: logs.done,
      exitCode: logs.exitCode,
    };
  }

  async getCodePadMetrics(padId: string, range: string): Promise<{
    range: string;
    summary: { avgCpu: number; peakCpu: number; avgMemory: number; peakMemory: number; sampleCount: number };
    series: Array<{ t: string; cpu: number; memory: number }>;
  }> {
    return this.store.getCodePadMetrics(padId, range);
  }

  async deployPad(userId: string, padId: string): Promise<{ project: ProjectSummary; deployment: Deployment }> {
    await this.getPad(userId, padId);
    const result = await this.store.deployPad(padId);
    if (!result) throw new NotFoundException('That pad does not exist.');
    return result;
  }
}
