import { BadRequestException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { OnModuleDestroy } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import { INFRASTRUCTURE_EXECUTION_PORT } from '../infrastructure/infrastructure-execution.port.js';
import type { InfrastructureExecutionPort } from '../infrastructure/infrastructure-execution.port.js';
import { FreeTierAllocationService } from '../infrastructure/free-tier-allocation.service.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import type { RuntimeLogLevel, RuntimeLogSource } from '../types.js';
import { readRunTelemetry, withRunTelemetry, type RunSample } from './run-telemetry.js';

const METRICS_POLL_MS = 5_000;
// Allow one extra minute to retrieve the final output after the remote execution timeout.
const RUN_TIMEOUT_MS = 31 * 60_000;

/**
 * Remove ANSI/VT control sequences from captured terminal output. Programs
 * such as npm emit cursor-control codes and redraw progress lines when they
 * run under a PTY; leaving them in the log makes CodePad output unreadable.
 */
function stripAnsi(text: string): string {
  /* eslint-disable no-control-regex -- ANSI escape sequences are control characters */
  return text
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '') // OSC sequences
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '') // CSI sequences
    .replace(/\u001b[@-_]/g, '') // Remaining two-byte escapes
    .replace(/\r/g, ''); // Carriage returns used for in-place redraws
  /* eslint-enable no-control-regex */
}

/** Collapse npm/yarn progress-bar frames that survive ANSI stripping. */
export function cleanLogLine(text: string): string {
  return stripAnsi(text).replace(/^\[\s*[.#-]+\]\s*[\\|/-]?\s*/, '').trimEnd();
}

interface RunTelemetry {
  marker: string;
  pendingFrame: string;
  pendingSamples: Array<RunSample & { at: string }>;
  deadline: number;
  timer?: NodeJS.Timeout;
  refresh?: Promise<void>;
}

interface RemoteTerminalSession {
  id: string;
  padId: string;
  userId: string;
  kind: 'remote';
  instanceId: string;
  workspaceId: string;
  remoteSessionId: string;
  lines: TerminalLogLine[];
  telemetry?: RunTelemetry;
  n: number;
  done: boolean;
  exitCode: number | null;
}

@Injectable()
export class TerminalService implements OnModuleDestroy {
  private readonly logger = new Logger(TerminalService.name);
  private destroyed = false;
  private readonly sessions = new Map<string, RemoteTerminalSession>();

  constructor(
    private readonly db: DatabaseService,
    @Inject(INFRASTRUCTURE_EXECUTION_PORT) private readonly execution: InfrastructureExecutionPort,
    private readonly allocation: FreeTierAllocationService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

  /**
   * Resolve the canonical workspace-owned NairaCloud cluster. CodePad is not
   * project-bound: every pad in a workspace shares the same allocated cluster.
   * Allocation reuses the workspace cluster and never creates one per pad.
   */
  private async resolveInstanceId(padId: string, userId: string): Promise<{ instanceId: string; workspaceId: string }> {
    const pad = await this.db.getPad(padId);
    if (!pad || !(await this.db.ownsPad(userId, padId))) {
      throw new NotFoundException('That pad does not exist.');
    }

    const workspace = await this.db.currentWorkspace(userId);
    const { resource } = await this.allocation.allocate(userId, pad.name);
    if (
      resource.workspaceId !== workspace.id ||
      resource.kind !== 'instance' ||
      resource.provider !== 'nairacloud' ||
      !resource.legacyResourceId
    ) {
      throw new ServiceUnavailableException('Your workspace compute cluster is not available for CodePad.');
    }

    // Wake the workspace cluster when it has been stopped. Never fall back to
    // a Deplogram-host process: that would consume platform resources instead
    // of the compute resources belonging to the customer.
    let upstream = await this.controlPlane.getInstance(resource.legacyResourceId, workspace.id);
    let status = String(upstream.status ?? resource.status).toLowerCase();
    if (status === 'stopped') {
      await this.controlPlane.actionInstance(resource.legacyResourceId, 'start', workspace.id);
      upstream = await this.controlPlane.getInstance(resource.legacyResourceId, workspace.id);
      status = String(upstream.status ?? 'starting').toLowerCase();
    }
    if (status !== 'running' && status !== 'active') {
      throw new ServiceUnavailableException(
        status === 'provisioning' || status === 'creating' || status === 'starting'
          ? 'Your NairaCloud cluster is starting. Try CodePad again once it is running.'
          : 'Your NairaCloud cluster is not running. Start the cluster before using CodePad.',
      );
    }
    return { instanceId: resource.legacyResourceId, workspaceId: workspace.id };
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    for (const { telemetry } of this.sessions.values()) clearTimeout(telemetry?.timer);
  }

  /** Start a bash session inside the user's shared NairaCloud cluster. */
  async startTerminal(padId: string, userId: string, command = 'bash'): Promise<string> {
    return this.startSession(padId, userId, command);
  }

  async startRun(padId: string, userId: string, command: string): Promise<string> {
    const marker = randomBytes(16).toString('hex');
    return this.startSession(padId, userId, withRunTelemetry(command, marker), marker);
  }

  private async startSession(padId: string, userId: string, command: string, marker?: string): Promise<string> {
    if (command.length > 200_000) throw new BadRequestException('This pad is too large to run.');
    const { instanceId, workspaceId } = await this.resolveInstanceId(padId, userId);
    const pad = command === 'bash' ? await this.db.getPad(padId) : undefined;
    const directory = `/opt/deplogram/codepad/${Buffer.from(padId).toString('hex')}`;
    const packageFiles = pad?.files.filter(f => f.path === 'package.json') ?? [];
    const packageHash = packageFiles.length > 0
      ? Buffer.from(packageFiles[0].content).toString('hex').slice(0, 16)
      : '';
    const hashFile = `${directory}/.package-hash`;
    const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
    const fileWrites = (pad?.files ?? []).map(file => {
      const path = file.path.replace(/\\/g, '/');
      if (!path || path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..') || path.includes('\0')) {
        throw new BadRequestException('The pad contains an invalid file path.');
      }
      const q = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
      return `mkdir -p -- "$(dirname -- ${q(path)})" && printf %s ${q(Buffer.from(file.content).toString('base64'))} | base64 -d > ${q(path)}`;
    });
    // Kill any existing node process running from this pad's directory so the
    // new server can bind to its port (prevents EADDRINUSE on rerun).
    const killStep = pad ? `pkill -f "node.*${directory}/index.js" 2>/dev/null || true` : '';
    // Smart install: only reinstall dependencies when node_modules is missing
    // or package.json changed. Persistent directory keeps node_modules across runs.
    const installStep = packageHash
      ? `if [ ! -d node_modules ] || [ ! -f ${quote(hashFile)} ] || [ "$(cat ${quote(hashFile)} 2>/dev/null)" != "${packageHash}" ]; then npm install --no-audit --no-fund --prefer-offline && printf %s ${quote(packageHash)} > ${quote(hashFile)}; fi`
      : '';
    const bootstrap = [`mkdir -p -- '${directory}'`, `cd -- '${directory}'`, killStep, ...fileWrites, installStep].filter(Boolean).join(' && ') + '\n';
    if (Buffer.byteLength(bootstrap) > 16000) throw new BadRequestException('This pad is too large to open in the terminal.');
    const { sessionId: remoteSessionId } = await this.execution.execInstanceStart(instanceId, command, workspaceId);
    if (pad) {
      try {
        await this.execution.execInstanceInput(remoteSessionId, bootstrap, workspaceId);
      } catch (error) {
        await this.execution.execInstanceKill(remoteSessionId, workspaceId).catch(() => undefined);
        throw error;
      }
    }
    const id = `term_${randomBytes(16).toString('hex')}`;
    const session: RemoteTerminalSession = {
      id,
      padId,
      userId,
      kind: 'remote',
      instanceId,
      workspaceId,
      remoteSessionId,
      lines: [],
      n: 0,
      done: false,
      exitCode: null,
      telemetry: marker ? { marker, pendingFrame: '', pendingSamples: [], deadline: Date.now() + RUN_TIMEOUT_MS } : undefined,
    };
    this.sessions.set(id, session);
    if (session.telemetry) this.scheduleMetricsPoll(session, session.telemetry);
    return id;
  }

  private scheduleMetricsPoll(session: RemoteTerminalSession, telemetry: RunTelemetry): void {
    if (telemetry.timer || this.destroyed || Date.now() >= telemetry.deadline ||
        (session.done && telemetry.pendingSamples.length === 0)) return;
    telemetry.timer = setTimeout(async () => {
      telemetry.timer = undefined;
      try {
        await this.refreshMeasuredRun(session, telemetry);
      } catch {
        this.logger.warn(`Could not collect CodePad metrics for run ${session.id}. Retrying while the run is active.`);
      }
      this.scheduleMetricsPoll(session, telemetry);
    }, METRICS_POLL_MS);
    telemetry.timer.unref();
  }

  private refreshMeasuredRun(session: RemoteTerminalSession, telemetry: RunTelemetry): Promise<void> {
    if (session.done && telemetry.pendingSamples.length === 0) return Promise.resolve();
    telemetry.refresh ??= this.readMeasuredRun(session, telemetry).finally(() => {
      telemetry.refresh = undefined;
    });
    return telemetry.refresh;
  }

  private async readMeasuredRun(session: RemoteTerminalSession, telemetry: RunTelemetry): Promise<void> {
    if (!session.done) {
      const result = await this.execution.execInstanceLogs(session.remoteSessionId, session.n, session.workspaceId);
      for (const line of result.lines) {
        const decoded = readRunTelemetry(telemetry.pendingFrame, line.text, telemetry.marker);
        telemetry.pendingSamples.push(...decoded.samples.map((sample) => ({ ...sample, at: line.at })));
        telemetry.pendingFrame = decoded.pending;
        if (decoded.text) {
          const text = cleanLogLine(decoded.text);
          if (text) {
            session.lines.push({ ...line, text, level: line.level as RuntimeLogLevel, source: line.source as RuntimeLogSource });
          }
        }
        session.n = line.n;
      }
      session.done = result.done;
      session.exitCode = result.exitCode;
    }

    try {
      while (telemetry.pendingSamples.length > 0) {
        const sample = telemetry.pendingSamples[0];
        const sampleId = `${session.id}:${sample.sequence}`;
        await this.db.recordCodePadSample(session.padId, session.id, sample.cpu, sample.memory, sample.at, sampleId);
        telemetry.pendingSamples.shift();
      }
    } catch {
      this.logger.warn(`Could not save CodePad metrics for run ${session.id}. The samples will be retried.`);
    }
  }

  async sendInput(sessionId: string, userId: string, input: string, padId?: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.userId !== userId || (padId && session.padId !== padId) || session.done) {
      throw new NotFoundException('Terminal session not found or has ended.');
    }
    await this.execution.execInstanceInput(session.remoteSessionId, input, session.workspaceId);
  }

  async getTerminalLogs(
    sessionId: string,
    userId: string,
    after: number,
    padId?: string,
  ): Promise<{ lines: TerminalLogLine[]; done: boolean; exitCode: number | null } | undefined> {
    const session = this.sessions.get(sessionId);
    if (!session || session.userId !== userId || (padId && session.padId !== padId)) return undefined;
    if (session.telemetry) {
      await this.refreshMeasuredRun(session, session.telemetry);
      return { lines: session.lines.filter((line) => line.n > after), done: session.done, exitCode: session.exitCode };
    }
    if (session.done) return { lines: [], done: true, exitCode: session.exitCode };

    const result = await this.execution.execInstanceLogs(session.remoteSessionId, after, session.workspaceId);
    const lines = result.lines.map((line) => ({
      n: line.n,
      at: line.at,
      level: line.level as RuntimeLogLevel,
      source: line.source as RuntimeLogSource,
      text: line.text,
    }));
    session.n = lines.length > 0 ? Math.max(session.n, lines[lines.length - 1].n) : session.n;
    session.done = result.done;
    session.exitCode = result.exitCode;
    return { lines, done: result.done, exitCode: result.exitCode };
  }

  async killTerminal(sessionId: string, userId: string, padId?: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.userId !== userId || (padId && session.padId !== padId)) {
      throw new NotFoundException('Terminal session not found.');
    }
    if (session.done) return;
    const telemetry = session.telemetry;
    if (telemetry) {
      // Some gateways discard the logs as part of stopping a command.
      await this.refreshMeasuredRun(session, telemetry).catch(() => undefined);
      if (session.done) return;
    }
    await this.execution.execInstanceKill(session.remoteSessionId, session.workspaceId);
    if (telemetry) await this.refreshMeasuredRun(session, telemetry).catch(() => undefined);
    session.done = true;
    session.exitCode = 143;
  }
}

interface TerminalLogLine {
  n: number;
  at: string;
  level: RuntimeLogLevel;
  source: RuntimeLogSource;
  text: string;
}
