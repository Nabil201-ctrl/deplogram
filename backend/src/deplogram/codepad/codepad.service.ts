import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import type { CodePad, CodePadFile, CodePadMetrics, CodePadSummary } from '../database/database.js';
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
  private readonly logger = new Logger(CodePadService.name);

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
  async startRun(userId: string, padId: string): Promise<{ id: string; clusterReopened?: boolean }> {
    const pad = await this.getPad(userId, padId);
    if (pad.runtime === 'static') {
      const id = await this.store.startPadRun(padId);
      if (!id) throw new NotFoundException('That pad does not exist.');
      return { id };
    }

    if (!this.execution) throw new ServiceUnavailableException('Remote execution is not configured.');

    // If the user's cluster was closed due to dormancy, re-open it by clearing
    // the closed flag so the free tier allocator provisions a fresh cluster.
    const workspace = await this.store.currentWorkspace(userId);
    let clusterReopened = false;
    if (workspace.clusterClosedAt) {
      await this.store.updateWorkspace(workspace.id, { clusterClosedAt: null });
      clusterReopened = true;
      this.logger.log(`Re-opened closed cluster for workspace ${workspace.id} (user ${userId})`);
    }

    const files = pad.files.map((file) => {
      const path = shellQuote(safePadPath(file.path));
      const content = Buffer.from(file.content).toString('base64');
      return `mkdir -p -- "$(dirname -- ${path})" && printf %s ${shellQuote(content)} | base64 -d > ${path}`;
    });
    let launch: string;
    if (pad.runtime === 'node') {
      const manifest = pad.files.find((file) => file.path === 'package.json');
      let pkg: { main?: string; scripts?: { start?: string } } = {};
      if (manifest) {
        try {
          pkg = JSON.parse(manifest.content) ?? {};
        } catch {
          throw new BadRequestException('Fix package.json before running the pad.');
        }
      }
      const entry = [pad.entry, pkg.main, 'index.js', 'server.js', 'app.js', 'src/index.js', 'src/server.js']
        .find((path) => path && pad.files.some((file) => file.path === path));
      if (!entry && !pkg.scripts?.start) throw new BadRequestException('Add a Node.js entry file or npm start script.');
      const start = pkg.scripts?.start ? 'npm start' : `node ${shellQuote(safePadPath(entry!))}`;
      if (manifest) {
        // Keep install output quiet: under a PTY npm redraws an ANSI progress
        // bar ("idealTree buildDeps"), which floods the run log. Reuse a
        // cluster-local cache so repeated runs do not re-download packages.
        const install = pad.files.some((file) => file.path === 'package-lock.json')
          ? 'npm ci'
          : 'npm install';
        launch = `echo "Installing dependencies…" && CI=1 npm_config_progress=false npm_config_update_notifier=false ${install} --no-audit --no-fund --no-progress --prefer-offline --loglevel=error --cache /tmp/deplogram-npm-cache && ${start}`;
      } else {
        launch = start;
      }
    } else if (pad.runtime === 'python') {
      launch = `python3 ${shellQuote(safePadPath(pad.entry || 'main.py'))}`;
    } else {
      throw new BadRequestException('This runtime is unavailable for CodePad runs.');
    }

    const command = [
      'workdir=$(mktemp -d)',
      `trap 'rm -rf -- "$workdir"' EXIT`,
      'cd -- "$workdir"',
      'export PORT=3000',
      ...files,
      launch,
    ].join(' && ');
    if (command.length > 200_000) throw new BadRequestException('This pad is too large to run.');
    return { id: await this.terminal.startRun(padId, userId, command), clusterReopened };
  }

  async stopRun(userId: string, runId: string, padId?: string): Promise<void> {
    if (padId) await this.getPad(userId, padId);
    if (await this.store.ownsRun(userId, runId, padId)) {
      await this.store.stopPadRun(runId);
      return;
    }
    await this.terminal.killTerminal(runId, userId, padId);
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
    if (await this.store.ownsRun(userId, runId)) {
      const stored = await this.store.getRunLogs(runId, after);
      if (stored) return stored;
    }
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

  async getCodePadMetrics(padId: string, range: string): Promise<CodePadMetrics> {
    return this.store.getCodePadMetrics(padId, range);
  }

  async deployPad(userId: string, padId: string): Promise<{ project: ProjectSummary; deployment: Deployment }> {
    await this.getPad(userId, padId);
    const result = await this.store.deployPad(padId);
    if (!result) throw new NotFoundException('That pad does not exist.');
    return result;
  }
}
