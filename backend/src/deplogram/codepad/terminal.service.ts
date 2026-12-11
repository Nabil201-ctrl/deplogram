import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { mkdirSync } from 'fs';
import { spawn } from 'pty';

import { DatabaseService } from '../database/database.service.js';
import { INFRASTRUCTURE_EXECUTION_PORT } from '../infrastructure/infrastructure-execution.port.js';
import type { InfrastructureExecutionPort } from '../infrastructure/infrastructure-execution.port.js';
import type { RuntimeLogLevel, RuntimeLogSource } from '../types.js';

interface LocalTerminalSession {
  id: string;
  padId: string;
  userId: string;
  kind: 'local';
  process: any;
  lines: Array<{ n: number; at: string; level: RuntimeLogLevel; source: RuntimeLogSource; text: string }>;
  n: number;
  done: boolean;
  exitCode: number | null;
}

interface RemoteTerminalSession {
  id: string;
  padId: string;
  userId: string;
  kind: 'remote';
  instanceId: string;
  workspaceId: string;
  remoteSessionId: string;
  lines: Array<{ n: number; at: string; level: RuntimeLogLevel; source: RuntimeLogSource; text: string }>;
  n: number;
  done: boolean;
  exitCode: number | null;
}

type TerminalSession = LocalTerminalSession | RemoteTerminalSession;

@Injectable()
export class TerminalService {
  private readonly logger = new Logger(TerminalService.name);
  private readonly sessions = new Map<string, TerminalSession>();

  constructor(
    private readonly db: DatabaseService,
    @Inject(INFRASTRUCTURE_EXECUTION_PORT) private readonly execution: InfrastructureExecutionPort,
  ) {}

  /** Resolve the NairaCloud instance id for a pad, if the pad's project has a nairacloud target. */
  private async resolveInstanceId(padId: string, userId: string): Promise<{ instanceId: string; workspaceId: string } | null> {
    const pad = await this.db.getPad(padId);
    if (!pad || !(await this.db.ownsPad(userId, padId))) return null;
    if (!pad.projectId) return null;

    const project = await this.db.getProject(pad.projectId);
    if (!project?.target || project.target.provider !== 'nairacloud') return null;

    const workspace = await this.db.currentWorkspace(userId);
    const resource = await this.db.getInfrastructureResource(workspace.id, project.target.resourceId);
    if (!resource || resource.kind !== 'instance' || resource.provider !== 'nairacloud' || !resource.legacyResourceId) {
      return null;
    }
    return { instanceId: resource.legacyResourceId, workspaceId: workspace.id };
  }

  /** Start a bash terminal session for a pad. Returns the session id. */
  async startTerminal(padId: string, userId: string): Promise<string> {
    const pad = await this.db.getPad(padId);
    if (!pad || !(await this.db.ownsPad(userId, padId))) throw new NotFoundException('That pad does not exist.');

    const id = `term_${randomBytes(16).toString('hex')}`;
    const instanceId = await this.resolveInstanceId(padId, userId);

    if (instanceId) {
      // Start bash on the user's NairaCloud instance instead of locally.
      const { sessionId } = await this.execution.execInstanceStart(instanceId.instanceId, 'bash', instanceId.workspaceId);
      const session: RemoteTerminalSession = {
        id,
        padId,
        userId,
        kind: 'remote',
        instanceId: instanceId.instanceId,
        workspaceId: instanceId.workspaceId,
        remoteSessionId: sessionId,
        lines: [],
        n: 0,
        done: false,
        exitCode: null,
      };
      this.sessions.set(id, session);
      return id;
    }

    // Fall back to local execution when no cluster target is configured.
    const padDir = `/tmp/deplogram-pads/${padId}`;
    mkdirSync(padDir, { recursive: true });

    const child = spawn('bash', [], {
      cwd: padDir,
      env: { ...process.env, TERM: 'xterm-256color' },
      cols: 80,
      rows: 24,
    });

    const session: LocalTerminalSession = {
      id,
      padId,
      userId,
      kind: 'local',
      process: child,
      lines: [],
      n: 0,
      done: false,
      exitCode: null,
    };

    child.on('data', (data: Buffer) => {
      const text = data.toString();
      session.lines.push({ n: ++session.n, at: isoNow(), level: 'info', source: 'app', text });
    });

    child.on('exit', (code: number | null) => {
      session.done = true;
      session.exitCode = code ?? null;
    });

    this.sessions.set(id, session);
    return id;
  }

  /** Send input bytes to the terminal's stdin. */
  async sendInput(sessionId: string, userId: string, input: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.userId !== userId || session.done) {
      throw new NotFoundException('Terminal session not found or has ended.');
    }

    if (session.kind === 'remote') {
      await this.execution.execInstanceInput(session.remoteSessionId, input);
      return;
    }
    session.process.write(input);
  }

  /** Get terminal output lines after the given cursor. */
  async getTerminalLogs(
    sessionId: string,
    userId: string,
    after: number,
  ): Promise<{ lines: TerminalLogLine[]; done: boolean; exitCode: number | null } | undefined> {
    const session = this.sessions.get(sessionId);
    if (!session || session.userId !== userId) return undefined;

    if (session.kind === 'remote') {
      const result = await this.execution.execInstanceLogs(session.remoteSessionId, after, session.workspaceId);
      session.lines = result.lines.map((l) => ({
        n: l.n,
        at: l.at,
        level: l.level as RuntimeLogLevel,
        source: l.source as RuntimeLogSource,
        text: l.text,
      }));
      session.n = result.lines.length > 0 ? result.lines[result.lines.length - 1].n : session.n;
      session.done = result.done;
      session.exitCode = result.exitCode;
      const lines = session.lines.filter((l) => l.n > after);
      return { lines, done: result.done, exitCode: result.exitCode };
    }

    const lines = session.lines.filter((l) => l.n > after);
    return { lines, done: session.done, exitCode: session.exitCode };
  }

  /** Kill the terminal session and remove it. */
  async killTerminal(sessionId: string, userId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.userId !== userId) return;

    if (session.kind === 'remote') {
      try {
        await this.execution.execInstanceKill(session.remoteSessionId, session.workspaceId);
      } catch {
        // Ignore kill errors
      }
    } else if (!session.done) {
      try {
        session.process.kill('SIGTERM');
      } catch {
        // Ignore kill errors
      }
      session.done = true;
    }
    this.sessions.delete(sessionId);
  }
}

interface TerminalLogLine {
  n: number;
  at: string;
  level: RuntimeLogLevel;
  source: RuntimeLogSource;
  text: string;
}

function isoNow(): string {
  return new Date().toISOString();
}
