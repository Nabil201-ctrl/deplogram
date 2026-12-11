import { ConflictException, Injectable, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import type { CodePad, CodePadFile, CodePadSummary } from '../database/database.js';
import type { Deployment, ProjectSummary } from '../types.js';
import { INFRASTRUCTURE_EXECUTION_PORT } from '../infrastructure/infrastructure-execution.port.js';
import type { InfrastructureExecutionPort } from '../infrastructure/infrastructure-execution.port.js';
import { Inject } from '@nestjs/common';

@Injectable()
export class CodePadService {
  private readonly remoteRuns = new Map<string, { remoteId: string; workspaceId: string; instanceId: string; userId: string }>();

  constructor(
    private readonly store: DatabaseService,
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

  async createPad(
    userId: string,
    name: string,
    template: 'static' | 'node' | 'python',
  ): Promise<CodePad> {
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

  async savePadFile(
    userId: string,
    id: string,
    path: string,
    content: string,
  ): Promise<CodePadFile> {
    await this.getPad(userId, id);
    const saved = await this.store.savePadFile(id, path, content);
    if (!saved) throw new NotFoundException('That pad does not exist.');
    return saved;
  }

  async renamePadFile(
    userId: string,
    id: string,
    from: string,
    to: string,
  ): Promise<CodePad> {
    await this.getPad(userId, id);
    const result = await this.store.renamePadFile(id, from, to);
    if (result === 'exists') {
      throw new ConflictException(`There's already a file called ${to}.`);
    }
    if (!result) throw new NotFoundException('That pad does not exist.');
    return result;
  }

  async deletePadFile(userId: string, id: string, path: string): Promise<CodePad> {
    await this.getPad(userId, id);
    const pad = await this.store.deletePadFile(id, path);
    if (!pad) throw new NotFoundException('That pad does not exist.');
    return pad;
  }

  // ── runs ──────────────────────────────────────────────────────────────────────

  async startRun(userId: string, padId: string): Promise<{ id: string }> {
    const pad = await this.getPad(userId, padId);
    if (pad.runtime === 'static') return { id: await this.store.startPadRun(padId) as string };
    const workspace = await this.store.currentWorkspace(userId);
    const resources = await this.store.listInfrastructureResources(workspace.id, 'instance');
    const resource = resources.find((item) => item.provider === 'nairacloud' && item.legacyResourceId && item.status === 'running');
    if (!resource?.legacyResourceId) throw new ServiceUnavailableException('Your shared compute instance is not running yet. Start it and try again.');
    const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
    const writes = (pad.files ?? []).map((file) => {
      const path = file.path.replace(/^\/+/, '');
      if (!path || path.split('/').some((part) => part === '..')) throw new ServiceUnavailableException('CodePad contains an invalid file path.');
      const encoded = Buffer.from(file.content, 'utf8').toString('base64');
      return `mkdir -p ${quote(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.')} && printf %s ${quote(encoded)} | base64 -d > ${quote(path)}`;
    }).join('; ');
    const entry = pad.entry || (pad.runtime === 'node' ? 'index.js' : 'main.py');
    const command = `set -eu; dir=/tmp/deplogram-codepad-${pad.id}; rm -rf "$dir"; mkdir -p "$dir"; cd "$dir"; ${writes}; ${pad.runtime === 'node' ? `if [ -f package.json ]; then npm install --no-audit --no-fund; fi; exec node ${quote(entry)}` : `exec python3 ${quote(entry)}`}`;
    if (!this.execution) throw new ServiceUnavailableException('Remote execution is not configured.');
    const remote = await this.execution.execInstanceStart(resource.legacyResourceId, command, workspace.id);
    const id = `run_${remote.sessionId}`;
    this.remoteRuns.set(id, { remoteId: remote.sessionId, workspaceId: workspace.id, instanceId: resource.legacyResourceId, userId });
    return { id };
  }

  async stopRun(userId: string, runId: string): Promise<void> {
    const remote = this.remoteRuns.get(runId);
    if (remote) {
      if (remote.userId !== userId) throw new NotFoundException('That run does not exist.');
      await this.execution?.execInstanceKill(remote.remoteId, remote.workspaceId);
      this.remoteRuns.delete(runId);
      return;
    }
    await this.store.stopPadRun(runId);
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
    const remote = this.remoteRuns.get(runId);
    if (remote) {
      if (remote.userId !== userId) throw new NotFoundException('That run does not exist.');
      if (!this.execution) throw new ServiceUnavailableException('Remote execution is not configured.');
      const result = await this.execution.execInstanceLogs(remote.remoteId, after, remote.workspaceId);
      return { lines: result.lines.map((line) => ({ n: line.n, at: line.at, text: line.text, stream: line.level === 'error' ? 'stderr' : 'stdout' })), done: result.done, exitCode: result.exitCode };
    }
    if (!(await this.store.ownsRun(userId, runId))) throw new NotFoundException('That run does not exist.');
    const logs = await this.store.getRunLogs(runId, after);
    if (!logs) throw new NotFoundException('That run does not exist.');
    return logs;
  }

  async getCodePadMetrics(padId: string, range: string): Promise<{
    range: string;
    summary: { avgCpu: number; peakCpu: number; avgMemory: number; peakMemory: number; sampleCount: number };
    series: Array<{ t: string; cpu: number; memory: number }>;
  }> {
    return this.store.getCodePadMetrics(padId, range);
  }

  // ── deploy ────────────────────────────────────────────────────────────────────

  async deployPad(userId: string, padId: string): Promise<{ project: ProjectSummary; deployment: Deployment }> {
    await this.getPad(userId, padId);
    const result = await this.store.deployPad(padId);
    if (!result) throw new NotFoundException('That pad does not exist.');
    return result;
  }
}
