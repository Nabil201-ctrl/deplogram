import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { aes256GcmDecrypt, AppError } from '@nairacloud/common';
import { InstanceModel, InstanceStatus, NodeModel } from '@nairacloud/mongoose';
import { SshSession, type SshLiveEvent } from '../nodes/onboarding/ssh-executor';
import { platformInstanceScopeFilter, type PlatformInstanceScope } from '../instances/instances.service';

type Line = { n: number; at: string; level: string; source: string; text: string };
type Session = {
  id: string;
  workspaceId: string;
  organizationId: string;
  partnerId: string;
  instanceId: string;
  ssh: SshSession;
  lines: Line[];
  done: boolean;
  exitCode: number | null;
  interactive: boolean;
  pendingInput: string;
  write?: (input: string) => void;
};

@Injectable()
export class PlatformCommandService {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly config: ConfigService) {}

  async start(userId: string, scope: PlatformInstanceScope, instanceId: string, command: string) {
    if (!command || command.length > 200_000) throw new AppError('VALIDATION_ERROR', 'Command is empty or too large', 400);
    const instance: any = await InstanceModel.findOne({ ...platformInstanceScopeFilter(userId, scope, instanceId), deletedAt: null });
    if (!instance || instance.status !== InstanceStatus.RUNNING) throw new AppError('BAD_STATE', 'Instance is not running', 409);
    const node: any = instance.nodeId ? await NodeModel.findOne({ _id: instance.nodeId }).lean() : null;
    const password = instance.rootPasswordEnc
      ? aes256GcmDecrypt(instance.rootPasswordEnc, this.config.get<string>('ONBOARD_ENC_KEY', ''))
      : '';
    const host = node?.ip ?? instance.ip;
    const port = Number(instance.sshPort ?? 22);
    if (!host || !password || !Number.isInteger(port)) throw new AppError('SERVICE_UNAVAILABLE', 'Instance SSH is not available', 503);
    const id = `exec_${randomBytes(18).toString('hex')}`;
    const ssh = new SshSession();
    const interactive = command === 'bash';
    const session: Session = {
      id, workspaceId: scope.workspaceId, organizationId: scope.organizationId, partnerId: scope.partnerId,
      instanceId, ssh, lines: [], done: false, exitCode: null, interactive, pendingInput: '',
    };
    await ssh.connect({ host, port, user: 'root', password, timeoutMs: 30_000 });
    this.sessions.set(id, session);
    void ssh.exec(command, 30 * 60_000, {
      enableGroqObserver: false,
      pty: interactive,
      onInputReady: interactive ? (write) => {
        session.write = write;
        if (session.pendingInput) write(session.pendingInput);
        session.pendingInput = '';
      } : undefined,
      onLive: (event: SshLiveEvent) => {
        if (event.kind !== 'chunk') return;
        for (const text of event.text.split(/(?<=\n)/).filter(Boolean)) session.lines.push({ n: session.lines.length + 1, at: new Date().toISOString(), level: 'info', source: 'app', text });
      },
    }).then((result) => { session.exitCode = result.code; session.done = true; }).catch((error) => {
      session.lines.push({ n: session.lines.length + 1, at: new Date().toISOString(), level: 'error', source: 'app', text: `${error instanceof Error ? error.message : String(error)}\n` });
      session.exitCode = 1; session.done = true;
    }).finally(() => { if (session.done) ssh.end(); });
    return { sessionId: id };
  }

  logs(scope: PlatformInstanceScope, sessionId: string, after: number) {
    const session = this.authorize(scope, sessionId);
    return { lines: session.lines.filter((line) => line.n > after), done: session.done, exitCode: session.exitCode };
  }

  input(scope: PlatformInstanceScope, sessionId: string, input: unknown): void {
    const session = this.authorize(scope, sessionId);
    if (!session.interactive || session.done) throw new AppError('BAD_STATE', 'Terminal is not accepting input', 409);
    if (typeof input !== 'string' || Buffer.byteLength(session.pendingInput) + Buffer.byteLength(input) > 16_384) {
      throw new AppError('VALIDATION_ERROR', 'Terminal input is too large or invalid', 400);
    }
    if (session.write) session.write(input);
    else session.pendingInput += input;
  }

  kill(scope: PlatformInstanceScope, sessionId: string) {
    const session = this.authorize(scope, sessionId);
    session.ssh.end(); session.done = true; session.exitCode = 143;
  }

  private authorize(scope: PlatformInstanceScope, id: string): Session {
    const session = this.sessions.get(id);
    if (!session || session.workspaceId !== scope.workspaceId || session.organizationId !== scope.organizationId || session.partnerId !== scope.partnerId) throw new AppError('NOT_FOUND', 'Execution session not found', 404);
    return session;
  }
}
