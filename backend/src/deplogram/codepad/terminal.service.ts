import { BadRequestException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';

import { DatabaseService } from '../database/database.service.js';
import { INFRASTRUCTURE_EXECUTION_PORT } from '../infrastructure/infrastructure-execution.port.js';
import type { InfrastructureExecutionPort } from '../infrastructure/infrastructure-execution.port.js';
import { FreeTierAllocationService } from '../infrastructure/free-tier-allocation.service.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import type { RuntimeLogLevel, RuntimeLogSource } from '../types.js';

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

@Injectable()
export class TerminalService {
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

  /** Start a bash session inside the user's shared NairaCloud cluster. */
  async startTerminal(padId: string, userId: string, command = 'bash'): Promise<string> {
    const { instanceId, workspaceId } = await this.resolveInstanceId(padId, userId);
    const pad = command === 'bash' ? await this.db.getPad(padId) : undefined;
    const files = (pad?.files ?? []).map(file => {
      const path = file.path.replace(/\\/g, '/');
      if (!path || path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..') || path.includes('\0')) {
        throw new BadRequestException('The pad contains an invalid file path.');
      }
      const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
      return `mkdir -p -- "$(dirname -- ${quote(path)})" && printf %s ${quote(Buffer.from(file.content).toString('base64'))} | base64 -d > ${quote(path)}`;
    });
    const directory = `/tmp/deplogram-codepad-${Buffer.from(padId).toString('hex')}`;
    const bootstrap = [`mkdir -p -- '${directory}'`, `cd -- '${directory}'`, ...files].join(' && ') + '\n';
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
    this.sessions.set(id, {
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
    });
    return id;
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
    await this.execution.execInstanceKill(session.remoteSessionId, session.workspaceId);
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
