import { Client, type SFTPWrapper } from 'ssh2';
import {
  analyzeConsoleOutput,
  decideKnownPrompt,
  looksLikePrompt,
  redactSecrets,
  type PromptContext,
} from './groq-console-observer';

export type SshLiveEvent =
  | { kind: 'chunk'; text: string }
  | { kind: 'ai-watching'; reason: string }
  | { kind: 'ai-input'; input: string; reason: string; source: 'groq' | 'pattern' }
  | { kind: 'ai-hold'; reason: string };

export type SshExecOptions = {
  enableGroqObserver?: boolean;
  /** Allocate a PTY so the agent can type into prompts. Off for short read-only commands — a PTY keeps those channels open until timeout. */
  pty?: boolean;
  onLive?: (event: SshLiveEvent) => void;
  onInputReady?: (write: (input: string) => void) => void;
};

export type SshConnectOptions = {
  host: string;
  port?: number;
  user: string;
  password?: string;
  privateKey?: string;
  /** Passphrase for an encrypted private key. */
  passphrase?: string;
  timeoutMs?: number;
};

export type ExecResult = {
  code: number;
  out: string;
};

function isChannelOpenFailure(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Channel open failure|open failed/i.test(msg);
}

/**
 * Promise wrapper around ssh2 for outbound bootstrap & management connections.
 * Enables live stream monitoring with Groq AI observer to detect and auto-answer interactive prompts.
 */
export class SshSession {
  private conn = new Client();
  private disconnected = false;
  private connectOpts: SshConnectOptions | null = null;
  /** Add node fields for this session. The observer types them into matching prompts. */
  private promptContext: PromptContext = {};

  connect(opts: SshConnectOptions): Promise<void> {
    this.connectOpts = opts;
    this.promptContext = {
      user: opts.user,
      password: opts.password || undefined,
      host: opts.host,
    };
    this.disconnected = false;
    this.conn = new Client();
    return this.openConnection(opts);
  }

  private openConnection(opts: SshConnectOptions): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.conn.end();
        reject(new Error(`SSH connect timeout to ${opts.host}`));
      }, opts.timeoutMs ?? 30_000);

      this.conn.once('ready', () => {
        clearTimeout(timer);
        resolve();
      });
      this.conn.once('error', (err) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
      this.conn.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        finish(
          prompts.map((p) =>
            /password|passphrase/i.test(p.prompt) ? (opts.password ?? '') : opts.user,
          ),
        );
      });

      this.conn.connect({
        host: opts.host,
        port: opts.port ?? 22,
        username: opts.user,
        password: opts.password || undefined,
        privateKey: opts.privateKey || undefined,
        passphrase: opts.passphrase || undefined,
        tryKeyboard: true,
        readyTimeout: opts.timeoutMs ?? 30_000,
        keepaliveInterval: 15_000,
      });
    });
  }

  /** Drop and re-open the TCP session. Used after channel-open failures. */
  async reconnect(): Promise<void> {
    if (!this.connectOpts) throw new Error('SSH reconnect called before connect');
    try {
      this.conn.end();
    } catch {
      /* ignore */
    }
    this.conn = new Client();
    this.disconnected = false;
    await this.openConnection(this.connectOpts);
  }

  exec(
    command: string,
    timeoutMs = 120_000,
    opts: boolean | SshExecOptions = true,
  ): Promise<ExecResult> {
    return this.execOnce(command, timeoutMs, opts).catch(async (err) => {
      if (!isChannelOpenFailure(err) || !this.connectOpts) throw err;
      await this.reconnect();
      return this.execOnce(command, timeoutMs, opts);
    });
  }

  private execOnce(
    command: string,
    timeoutMs = 120_000,
    opts: boolean | SshExecOptions = true,
  ): Promise<ExecResult> {
    const options: SshExecOptions = typeof opts === 'boolean' ? { enableGroqObserver: opts } : opts;
    const enableGroqObserver = options.enableGroqObserver !== false;
    const usePty = options.pty === true;
    const onLive = options.onLive;

    return new Promise((resolve, reject) => {
      const out: string[] = [];
      let promptTimer: NodeJS.Timeout | null = null;
      let settled = false;
      let handledPrompts = 0;
      let pending = '';
      let flushTimer: NodeJS.Timeout | null = null;
      let exitGraceTimer: NodeJS.Timeout | null = null;
      let lastHoldKey = '';
      let streamRef: { close?: () => void; destroy?: () => void } | null = null;

      const flush = () => {
        if (!pending) return;
        const text = pending;
        pending = '';
        onLive?.({ kind: 'chunk', text });
      };
      const queueChunk = (text: string) => {
        pending += text;
        if (pending.length > 700) {
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
          flush();
          return;
        }
        if (!flushTimer) {
          flushTimer = setTimeout(() => {
            flushTimer = null;
            flush();
          }, 400);
        }
      };
      const stopTimers = () => {
        if (promptTimer) clearTimeout(promptTimer);
        if (flushTimer) clearTimeout(flushTimer);
        if (exitGraceTimer) clearTimeout(exitGraceTimer);
        flush();
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        stopTimers();
        // Close only this channel — do not kill the whole SSH session mid-onboard.
        try {
          streamRef?.close?.();
          streamRef?.destroy?.();
        } catch {
          /* ignore */
        }
        const partial = out
          .join('')
          .replace(/\n?__NC_DONE__:\d+\s*/g, '')
          .trim()
          .slice(-400);
        reject(
          new Error(
            `SSH exec timeout after ${timeoutMs}ms: ${command.slice(0, 80)}${partial ? `\n${partial}` : ''}`,
          ),
        );
      }, timeoutMs);

      this.conn.exec(command, usePty ? { pty: true } : {}, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          return reject(err);
        }
        streamRef = stream;

        const finish = (exitCode: number | null | undefined) => {
          if (settled) return;
          settled = true;
          stopTimers();
          clearTimeout(timer);
          const raw = out.join('');
          const marked = raw.match(/__NC_DONE__:(\d+)/);
          const text = raw.replace(/\n?__NC_DONE__:\d+\s*/g, '').trim();
          resolve({ code: marked ? Number(marked[1]) : (exitCode ?? 0), out: text });
        };

        const processChunk = (chunk: Buffer) => {
          const str = redactSecrets(chunk.toString('utf8'), this.promptContext);
          out.push(str);
          queueChunk(str);
          // Probe commands append this marker. Some SSH servers never close
          // the channel after a short command, which used to time out nproc.
          if (/__NC_DONE__:(\d+)/.test(out.join(''))) finish(0);

          if (enableGroqObserver && handledPrompts < 12) {
            if (promptTimer) clearTimeout(promptTimer);
            promptTimer = setTimeout(async () => {
              const currentBuffer = out.join('');
              try {
                const known = decideKnownPrompt(currentBuffer, this.promptContext);
                if (!known && !looksLikePrompt(currentBuffer)) return;

                let decision = known;
                if (!decision) {
                  onLive?.({ kind: 'ai-watching', reason: 'Groq is reading the prompt' });
                  decision = await analyzeConsoleOutput(currentBuffer, this.promptContext);
                }

                if (decision.held) {
                  const key = decision.reason ?? 'hold';
                  if (key !== lastHoldKey) {
                    lastHoldKey = key;
                    onLive?.({
                      kind: 'ai-hold',
                      reason: decision.reason ?? 'Prompt left unanswered',
                    });
                  }
                  return;
                }

                if (decision.shouldInput && decision.inputText) {
                  handledPrompts++;
                  const shown =
                    decision.displayText || decision.inputText.replace(/\n$/, '') || 'ENTER';
                  const logNote = `\n[groq-ai auto-input: ${shown}]\n`;
                  out.push(logNote);
                  queueChunk(logNote);
                  onLive?.({
                    kind: 'ai-input',
                    input: shown,
                    reason: decision.reason ?? 'Answered prompt',
                    source: decision.source ?? 'pattern',
                  });
                  try {
                    stream.write(decision.inputText);
                  } catch {
                    /* session already closed */
                  }
                }
              } catch {
                /* keep the command running */
              }
            }, 600);
          }
        };

        stream.on('data', processChunk);
        if (stream.stderr) stream.stderr.on('data', processChunk);

        // With a PTY, ssh2 often emits `exit` and never `close` until the
        // whole connection drops. Waiting only on `close` makes `nproc` hit
        // the 20s timeout even though the command already finished.
        //
        // But `exit` may arrive a tick before the last stdout chunks, which
        // truncated probe output: MemTotal read as "" made the probe sell a
        // 8GB host as 512MB. So treat `exit` as a fallback and give pending
        // data a moment to drain; `close` and the __NC_DONE__ marker still
        // finish immediately.
        stream.on('exit', (exitCode: number | null) => {
          if (settled) return;
          if (exitGraceTimer) clearTimeout(exitGraceTimer);
          exitGraceTimer = setTimeout(() => finish(exitCode), 500);
        });
        stream.on('close', (exitCode: number | null) => finish(exitCode));
        stream.on('error', (serr: Error) => {
          if (settled) return;
          settled = true;
          stopTimers();
          clearTimeout(timer);
          reject(serr);
        });
        // Tell the remote stdin is closed so a command cannot sit waiting
        // for input. Prompt-answering sessions keep stdin open.
        options.onInputReady?.((input) => stream.write(input));
        if (!usePty && !enableGroqObserver && !options.onInputReady) stream.end();
      });
    });
  }

  /** Run a command and fail fast if it exits non-zero. */
  async mustExec(command: string, timeoutMs?: number): Promise<string> {
    const res = await this.exec(command, timeoutMs);
    if (res.code !== 0) {
      throw new Error(`SSH command failed (${res.code}): ${command}\n${res.out}`);
    }
    return res.out;
  }

  writeFile(remotePath: string, data: Buffer | string): Promise<void> {
    const attempt = (): Promise<void> =>
      new Promise((resolve, reject) => {
        this.conn.sftp((err, sftp: SFTPWrapper) => {
          if (err) return reject(err);
          const finish = (werr?: Error | null) => {
            try {
              sftp.end();
            } catch {
              /* ignore */
            }
            if (werr) reject(werr);
            else resolve();
          };
          sftp.writeFile(remotePath, data, (werr) => finish(werr));
        });
      });

    return attempt().catch(async (err) => {
      if (!isChannelOpenFailure(err) || !this.connectOpts) throw err;
      await this.reconnect();
      return attempt();
    });
  }

  readFile(remotePath: string): Promise<Buffer> {
    const attempt = (): Promise<Buffer> =>
      new Promise((resolve, reject) => {
        this.conn.sftp((err, sftp: SFTPWrapper) => {
          if (err) return reject(err);
          sftp.readFile(remotePath, (readError, data) => {
            try {
              sftp.end();
            } catch {
              /* ignore */
            }
            if (readError) reject(readError);
            else resolve(Buffer.from(data));
          });
        });
      });

    return attempt().catch(async (err) => {
      if (!isChannelOpenFailure(err) || !this.connectOpts) throw err;
      await this.reconnect();
      return attempt();
    });
  }

  end(): void {
    if (!this.disconnected) {
      this.disconnected = true;
      this.conn.end();
    }
  }
}
