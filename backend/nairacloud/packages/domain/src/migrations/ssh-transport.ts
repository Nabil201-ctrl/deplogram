import { Client, type SFTPWrapper } from 'ssh2';
import { createReadStream } from 'fs';
import type { Readable } from 'stream';
import {
  analyzeConsoleOutput,
  decideKnownPrompt,
  looksLikePrompt,
  redactSecrets,
  type PromptContext,
} from '../nodes/onboarding/groq-console-observer';

export type SshTransportOptions = {
  host: string;
  port?: number;
  username: string;
  password?: string;
  privateKey?: string;
  /** Expected SHA256 host-key fingerprint (base64, without the `SHA256:` prefix). */
  expectedHostKeyFingerprint?: string;
  /**
   * Allow a one-shot connect with no pin so the fingerprint can be captured for
   * customer TOFU confirmation. Never use for discovery transfer/execute.
   */
  allowUnverifiedFirstConnect?: boolean;
  timeoutMs?: number;
};

export type MigrationSshLiveEvent =
  | { kind: 'chunk'; text: string }
  | { kind: 'ai-watching'; reason: string }
  | { kind: 'ai-input'; input: string; reason: string; source: 'groq' | 'pattern' }
  | { kind: 'ai-hold'; reason: string };

export type ExecOptions = {
  timeoutMs?: number;
  /**
   * Allocate a PTY and reuse the node-onboarding Groq console observer so
   * host-key / yes-no / enter prompts can be answered safely during login
   * and discovery. Keep off for dumps and file transfers.
   */
  interactive?: boolean;
  onLive?: (event: MigrationSshLiveEvent) => void;
};

export type ExecResult = { code: number; stdout: string; stderr: string };

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

/**
 * SSH transport for customer migrations.
 *
 * Non-interactive by default (dumps/transfers). Login/discovery can enable the
 * same Groq console observer used by node onboarding so prompts are answered
 * safely (yes/no/enter + credentials from the form — never invented by the model).
 */
export class SshTransport {
  private client = new Client();
  private connected = false;
  private opts: SshTransportOptions | null = null;
  private capturedFingerprint: string | undefined;
  private promptContext: PromptContext = {};

  get hostKeyFingerprint(): string | undefined {
    return this.capturedFingerprint;
  }

  async connect(opts: SshTransportOptions): Promise<void> {
    this.opts = opts;
    this.promptContext = {
      user: opts.username,
      password: opts.password || undefined,
      host: opts.host,
    };
    this.connected = false;
    this.capturedFingerprint = undefined;
    this.client = new Client();

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          this.client.end();
        } catch {
          /* ignore */
        }
        reject(new Error(`SSH connect timeout to ${opts.host}`));
      }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

      this.client.once('ready', () => {
        clearTimeout(timer);
        this.connected = true;
        resolve();
      });
      this.client.once('error', (err) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
      this.client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        finish(
          prompts.map((p) =>
            /password|passphrase/i.test(p.prompt) ? (opts.password ?? '') : opts.username,
          ),
        );
      });

      this.client.connect({
        host: opts.host,
        port: opts.port ?? 22,
        username: opts.username,
        password: opts.password || undefined,
        privateKey: opts.privateKey || undefined,
        tryKeyboard: true,
        readyTimeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 3,
        hostHash: 'sha256',
        hostVerifier: (hash: string) => {
          this.capturedFingerprint = hash;
          const expected = opts.expectedHostKeyFingerprint?.replace(/^SHA256:/, '');
          if (expected) return expected === hash;
          // Trust-on-first-use: only a deliberate probe may proceed without a pin.
          return Boolean(opts.allowUnverifiedFirstConnect);
        },
      });
    });
  }

  /**
   * Warm the session the way node onboarding does: run a tiny interactive
   * command so MOTD / host prompts can be cleared by the Groq observer.
   */
  async warmLogin(onLive?: (event: MigrationSshLiveEvent) => void): Promise<void> {
    await this.exec("printf '__NC_READY__\\n'", {
      timeoutMs: 20_000,
      interactive: true,
      onLive,
    });
  }

  async exec(
    command: string,
    timeoutOrOpts: number | ExecOptions = DEFAULT_TIMEOUT_MS,
  ): Promise<ExecResult> {
    this.assertConnected();
    const options: ExecOptions =
      typeof timeoutOrOpts === 'number' ? { timeoutMs: timeoutOrOpts } : timeoutOrOpts;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!options.interactive) {
      return this.execPlain(command, timeoutMs);
    }
    return this.execInteractive(command, timeoutMs, options.onLive);
  }

  private execPlain(command: string, timeoutMs: number): Promise<ExecResult> {
    return new Promise<ExecResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`SSH command timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.client.exec(command, { pty: false }, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          return reject(err);
        }
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let settled = false;

        const finish = (code: number | null | undefined) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({
            code: code ?? 0,
            stdout: Buffer.concat(stdout).toString('utf8'),
            stderr: Buffer.concat(stderr).toString('utf8'),
          });
        };

        stream.on('data', (chunk: Buffer) => {
          if (stdoutBytes >= MAX_BUFFER_BYTES) return;
          stdoutBytes += chunk.length;
          stdout.push(chunk);
        });
        stream.stderr?.on('data', (chunk: Buffer) => {
          if (stderrBytes >= MAX_BUFFER_BYTES) return;
          stderrBytes += chunk.length;
          stderr.push(chunk);
        });
        stream.on('exit', (code: number | null) => finish(code));
        stream.on('close', (code: number | null) => finish(code));
        stream.on('error', (streamErr: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(streamErr);
        });
        stream.end();
      });
    });
  }

  private execInteractive(
    command: string,
    timeoutMs: number,
    onLive?: (event: MigrationSshLiveEvent) => void,
  ): Promise<ExecResult> {
    return new Promise<ExecResult>((resolve, reject) => {
      const out: string[] = [];
      const errOut: string[] = [];
      let promptTimer: NodeJS.Timeout | null = null;
      let settled = false;
      let handledPrompts = 0;
      let lastHoldKey = '';
      let streamRef: {
        close?: () => void;
        destroy?: () => void;
        write?: (s: string) => void;
      } | null = null;

      const stopTimers = () => {
        if (promptTimer) clearTimeout(promptTimer);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        stopTimers();
        try {
          streamRef?.close?.();
          streamRef?.destroy?.();
        } catch {
          /* ignore */
        }
        reject(new Error(`SSH interactive command timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.client.exec(command, { pty: true }, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          return reject(err);
        }
        streamRef = stream;

        const finish = (code: number | null | undefined) => {
          if (settled) return;
          settled = true;
          stopTimers();
          clearTimeout(timer);
          resolve({
            code: code ?? 0,
            stdout: out.join(''),
            stderr: errOut.join(''),
          });
        };

        const processChunk = (chunk: Buffer, isErr = false) => {
          const str = redactSecrets(chunk.toString('utf8'), this.promptContext);
          if (isErr) errOut.push(str);
          else out.push(str);
          onLive?.({ kind: 'chunk', text: str });

          if (/__NC_READY__/.test(out.join(''))) finish(0);

          if (handledPrompts >= 12) return;
          if (promptTimer) clearTimeout(promptTimer);
          promptTimer = setTimeout(async () => {
            const currentBuffer = out.join('') + errOut.join('');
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
        };

        stream.on('data', (chunk: Buffer) => processChunk(chunk, false));
        stream.stderr?.on('data', (chunk: Buffer) => processChunk(chunk, true));
        stream.on('exit', (code: number | null) => finish(code));
        stream.on('close', (code: number | null) => finish(code));
        stream.on('error', (streamErr: Error) => {
          if (settled) return;
          settled = true;
          stopTimers();
          clearTimeout(timer);
          reject(streamErr);
        });
      });
    });
  }

  async mustExec(command: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string> {
    const res = await this.exec(command, timeoutMs);
    if (res.code !== 0) {
      throw new Error(
        `SSH command failed (${res.code}): ${res.stderr || res.stdout || 'no output'}`.slice(
          0,
          800,
        ),
      );
    }
    return res.stdout;
  }

  /**
   * Run a command and stream its stdout into `onStdout`. Used to stream tar /
   * database dumps without buffering them fully in memory. If `inputFile` is
   * provided it is piped to the remote command's stdin.
   */
  async streamExec(
    command: string,
    options: {
      onStdout?: (chunk: Buffer) => void | Promise<void>;
      inputFile?: string;
      inputStream?: Readable;
      timeoutMs?: number;
      maxBytes?: number;
    } = {},
  ): Promise<ExecResult> {
    this.assertConnected();
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? MAX_BUFFER_BYTES;

    return new Promise<ExecResult>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`SSH stream command timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.client.exec(command, { pty: false }, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          return reject(err);
        }
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;

        const finish = (code: number | null | undefined) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({
            code: code ?? 0,
            stdout: Buffer.concat(stdout).toString('utf8'),
            stderr: Buffer.concat(stderr).toString('utf8'),
          });
        };

        stream.on('data', (chunk: Buffer) => {
          stdoutBytes += chunk.length;
          if (stdoutBytes > maxBytes) {
            try {
              stream.destroy();
            } catch {
              /* ignore */
            }
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(new Error(`SSH stream exceeded ${maxBytes} bytes`));
            }
            return;
          }
          if (options.onStdout) {
            void options.onStdout(chunk);
          } else {
            stdout.push(chunk);
          }
        });
        stream.stderr?.on('data', (chunk: Buffer) => {
          if (stderrBytes >= MAX_BUFFER_BYTES) return;
          stderrBytes += chunk.length;
          stderr.push(chunk);
        });
        stream.on('exit', (code: number | null) => finish(code));
        stream.on('close', (code: number | null) => finish(code));
        stream.on('error', (streamErr: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(streamErr);
        });

        if (options.inputFile) {
          const input = createReadStream(options.inputFile);
          input.on('error', (inputErr) => {
            try {
              stream.destroy();
            } catch {
              /* ignore */
            }
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(inputErr);
            }
          });
          input.pipe(stream);
        } else if (options.inputStream) {
          options.inputStream.pipe(stream);
        } else {
          stream.end();
        }
      });
    });
  }

  async writeFile(remotePath: string, data: Buffer | string): Promise<void> {
    this.assertConnected();
    await new Promise<void>((resolve, reject) => {
      this.client.sftp((err, sftp: SFTPWrapper) => {
        if (err) return reject(err);
        sftp.writeFile(remotePath, data, (writeErr) => {
          try {
            sftp.end();
          } catch {
            /* ignore */
          }
          if (writeErr) reject(writeErr);
          else resolve();
        });
      });
    });
  }

  dispose(): void {
    if (!this.connected) return;
    this.connected = false;
    try {
      this.client.end();
    } catch {
      /* ignore */
    }
  }

  private assertConnected(): void {
    if (!this.connected) throw new Error('SSH transport is not connected');
  }
}
