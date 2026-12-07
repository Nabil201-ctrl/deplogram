import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { execFileSync, spawn } from 'node:child_process';
import { rm, writeFile, mkdir, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DatabaseService } from '../database/database.service.js';
import type { CodePad, CodePadFile, CodePadSummary } from '../database/database.js';
import type { Deployment, ProjectSummary } from '../types.js';
import { NairaCloudDeploymentService } from '../infrastructure/nairacloud-deployment.service.js';
import type { PadRuntime } from './dto.js';

const RUN_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_LINES = 2_000;
const CODEPAD_ROOT = join(tmpdir(), 'deplogram-codepads');

/** Languages the codepad can run, with their entry file and run command. */
const RUNTIME_SPEC: Record<
  PadRuntime,
  { entry: string; runCommand: string; installCommand: string | null }
> = {
  static: { entry: 'index.html', runCommand: 'cat index.html', installCommand: null },
  node: { entry: 'index.js', runCommand: 'node index.js', installCommand: 'npm install' },
  python: { entry: 'main.py', runCommand: 'python main.py', installCommand: null },
  java: { entry: 'Main.java', runCommand: 'java Main.java', installCommand: null },
  go: { entry: 'main.go', runCommand: 'go run main.go', installCommand: null },
  php: { entry: 'index.php', runCommand: 'php -S localhost:8000 -t .', installCommand: null },
  ruby: { entry: 'main.rb', runCommand: 'ruby main.rb', installCommand: null },
  rust: { entry: 'main.rs', runCommand: 'rustc main.rs -o main && ./main', installCommand: null },
};

/** Default starter content per runtime. */
const STARTER_CONTENT: Record<PadRuntime, string> = {
  static: '<!DOCTYPE html>\n<html>\n  <head><meta charset="utf-8"><title>Pad</title></head>\n  <body><h1>Hello, CodePad</h1></body>\n</html>\n',
  node: `import http from 'http';\n\nconst server = http.createServer((req, res) => {\n  res.writeHead(200, { 'Content-Type': 'text/plain' });\n  res.end('Hello from Node.js\\n');\n});\n\nserver.listen(3000, () => {\n  console.log('Server running on http://localhost:3000');\n});\n`,
  python: `print("Hello from Python")\n`,
  java: `public class Main {\n  public static void main(String[] args) {\n    System.out.println("Hello from Java");\n  }\n}\n`,
  go: `package main\n\nimport "fmt"\n\nfunc main() {\n  fmt.Println("Hello from Go")\n}\n`,
  php: `<?php\necho "Hello from PHP";\n?>\n`,
  ruby: `puts "Hello from Ruby"\n`,
  rust: `fn main() {\n  println!("Hello from Rust");\n}\n`,
};

interface RunRecord {
  id: string;
  padId: string;
  startedAt: number;
  command: string;
  done: boolean;
  exitCode: number | null;
  lines: Array<{ n: number; at: string; text: string; stream: 'stdout' | 'stderr' }>;
  proc?: ReturnType<typeof spawn>;
}

interface TerminalSession {
  id: string;
  padId: string;
  active: boolean;
  lines: Array<{ n: number; at: string; text: string; stream: 'stdout' | 'stderr' }>;
  proc?: ReturnType<typeof spawn>;
}

const nowIso = () => new Date().toISOString();

@Injectable()
export class CodePadService {
  private readonly logger = new Logger(CodePadService.name);

  private readonly runs = new Map<string, RunRecord>();
  private readonly terminals = new Map<string, TerminalSession>();

  constructor(
    private readonly store: DatabaseService,
    private readonly nairacloudDeployments: NairaCloudDeploymentService,
  ) {}

  private padDir(padId: string): string {
    return join(CODEPAD_ROOT, padId);
  }

  private async ensurePadDir(padId: string): Promise<string> {
    const dir = this.padDir(padId);
    await mkdir(dir, { recursive: true });
    return dir;
  }

  private writeFileSafe(dir: string, filePath: string, content: string): Promise<void> {
    const full = join(dir, filePath);
    // Prevent path traversal.
    if (!full.startsWith(dir + '/') && full !== dir) {
      throw new UnprocessableEntityException(`Unsafe file path: ${filePath}`);
    }
    return writeFile(full, content, 'utf8');
  }

  private appendLine(
    record: { lines: Array<{ n: number; at: string; text: string; stream: string }> },
    text: string,
    stream: 'stdout' | 'stderr',
  ): void {
    const n = record.lines.length + 1;
    record.lines.push({ n, at: nowIso(), text, stream });
    if (record.lines.length > MAX_OUTPUT_LINES) {
      record.lines = record.lines.slice(-MAX_OUTPUT_LINES);
    }
  }

  private logLine(record: RunRecord, text: string, stream: 'stdout' | 'stderr'): void {
    this.appendLine(record, text, stream);
    if (record.lines.length > MAX_OUTPUT_LINES) {
      record.lines = record.lines.slice(-MAX_OUTPUT_LINES);
    }
  }

  // ── pads ──────────────────────────────────────────────────────────────────────

  async listPads(userId: string): Promise<CodePadSummary[]> {
    return this.store.listPads(userId);
  }

  async getPad(userId: string, id: string): Promise<CodePad> {
    const pad = await this.store.getPad(id);
    if (!pad) throw new NotFoundException('That pad does not exist.');
    return pad;
  }

  async createPad(
    userId: string,
    name: string,
    template: PadRuntime,
  ): Promise<CodePad> {
    const spec = RUNTIME_SPEC[template];
    const dir = await this.ensurePadDir(name.replace(/[^a-z0-9-]/gi, '-'));
    // Write starter files so the pad has something to run.
    await this.writeFileSafe(dir, spec.entry, STARTER_CONTENT[template]);
    if (template === 'node') {
      await this.writeFileSafe(
        dir,
        'package.json',
        JSON.stringify(
          {
            name: name.replace(/[^a-z0-9-]/gi, '-'),
            version: '1.0.0',
            description: 'A CodePad Node.js app',
            main: spec.entry,
            scripts: { start: `node ${spec.entry}` },
          },
          null,
          2,
        ),
      );
    }
    const pad = await this.store.createPad(userId, name, template);
    return pad;
  }

  async updatePad(userId: string, id: string, name: string): Promise<CodePad> {
    const pad = await this.store.updatePad(id, name);
    if (!pad) throw new NotFoundException('That pad does not exist.');
    return pad;
  }

  async deletePad(userId: string, id: string): Promise<void> {
    const deleted = await this.store.deletePad(id);
    if (!deleted) throw new NotFoundException('That pad does not exist.');
    await rm(this.padDir(id), { recursive: true, force: true });
  }

  async savePadFile(
    userId: string,
    id: string,
    path: string,
    content: string,
  ): Promise<CodePadFile> {
    const pad = await this.store.getPad(id);
    if (!pad) throw new NotFoundException('That pad does not exist.');
    const dir = await this.ensurePadDir(id);
    await this.writeFileSafe(dir, path, content);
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
    const pad = await this.store.getPad(id);
    if (!pad) throw new NotFoundException('That pad does not exist.');
    const result = await this.store.renamePadFile(id, from, to);
    if (result === 'exists') {
      throw new ConflictException(`There's already a file called ${to}.`);
    }
    if (!result) throw new NotFoundException('That pad does not exist.');
    // Rename the file on disk too.
    const dir = await this.ensurePadDir(id);
    try {
      await rename(join(dir, from), join(dir, to));
    } catch {
      // Ignore if source doesn't exist on disk.
    }
    return result;
  }

  async deletePadFile(userId: string, id: string, path: string): Promise<CodePad> {
    const pad = await this.store.getPad(id);
    if (!pad) throw new NotFoundException('That pad does not exist.');
    const dir = await this.ensurePadDir(id);
    try {
      await rm(join(dir, path), { force: true, recursive: true });
    } catch {
      // Ignore if file doesn't exist on disk.
    }
    const deleted = await this.store.deletePadFile(id, path);
    if (!deleted) throw new NotFoundException('That pad does not exist.');
    return deleted;
  }

  // ── runs ──────────────────────────────────────────────────────────────────────

  async startRun(userId: string, padId: string): Promise<{ id: string }> {
    const pad = await this.store.getPad(padId);
    if (!pad) throw new NotFoundException('That pad does not exist.');

    const spec = RUNTIME_SPEC[pad.runtime as PadRuntime];
    if (!spec) {
      throw new UnprocessableEntityException(`No runner for runtime ${pad.runtime}.`);
    }

    const runId = `run_${Date.now()}`;
    const record: RunRecord = {
      id: runId,
      padId,
      startedAt: Date.now(),
      command: spec.runCommand,
      done: false,
      exitCode: null,
      lines: [],
    };
    this.runs.set(runId, record);

    const dir = await this.ensurePadDir(padId);

    // Install dependencies first if the runtime has an install step.
    if (spec.installCommand) {
      const install = spec.installCommand.split(' ');
      try {
        const out = execFileSync(install[0], install.slice(1), {
          cwd: dir,
          timeout: RUN_TIMEOUT_MS,
          encoding: 'utf8',
          maxBuffer: 1024 * 1024,
        });
        this.logLine(record, out, 'stdout');
      } catch (err: any) {
        this.logLine(record, err.stdout?.toString() ?? '', 'stdout');
        this.logLine(record, err.stderr?.toString() ?? String(err), 'stderr');
        record.done = true;
        record.exitCode = err.status ?? 1;
        return { id: runId };
      }
    }

    // Run the entry command.
    const [cmd, ...args] = spec.runCommand.split(' ');
    const proc = spawn(cmd, args, {
      cwd: dir,
      env: { ...process.env, PORT: String(spec.runCommand.includes('3000') ? 3000 : 8000) },
    });

    record.proc = proc;

    proc.stdout.on('data', (chunk) => this.logLine(record, chunk.toString(), 'stdout'));
    proc.stderr.on('data', (chunk) => this.logLine(record, chunk.toString(), 'stderr'));

    proc.on('close', (code) => {
      record.done = true;
      record.exitCode = code ?? null;
      record.proc = undefined;
    });

    proc.on('error', (err) => {
      this.logLine(record, `Failed to start: ${err.message}`, 'stderr');
      record.done = true;
      record.exitCode = 1;
      record.proc = undefined;
    });

    // Auto-kill after the timeout.
    setTimeout(() => {
      if (!record.done && record.proc) {
        record.proc.kill();
        this.logLine(record, `Run timed out after ${RUN_TIMEOUT_MS / 1000}s`, 'stderr');
        record.done = true;
        record.exitCode = 124;
        record.proc = undefined;
      }
    }, RUN_TIMEOUT_MS);

    return { id: runId };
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
    const run = this.runs.get(runId);
    if (!run) throw new NotFoundException('That run does not exist.');
    const lines = run.lines.filter((l) => l.n > after);
    return { lines, done: run.done, exitCode: run.exitCode };
  }

  // ── terminal ──────────────────────────────────────────────────────────────────

  async execTerminalCommand(
    userId: string,
    padId: string,
    command: string,
  ): Promise<{ id: string }> {
    const pad = await this.store.getPad(padId);
    if (!pad) throw new NotFoundException('That pad does not exist.');

    // Basic safety guard: reject destructive commands.
    const blocked = ['rm -rf', 'sudo', 'su ', 'chmod 777', 'mkfs', 'dd '];
    const lower = command.toLowerCase();
    if (blocked.some((b) => lower.includes(b))) {
      throw new UnprocessableEntityException(
        'That command is not allowed in the CodePad terminal.',
      );
    }

    const termId = `term_${Date.now()}`;
    const session: TerminalSession = {
      id: termId,
      padId,
      active: true,
      lines: [],
    };
    this.terminals.set(termId, session);

    const dir = await this.ensurePadDir(padId);

    // Support `cd` by tracking it — simplest approach: run in a shell so `cd` persists
    // within this command only. For multi-command we use sh -c.
    const proc = spawn('sh', ['-c', command], {
      cwd: dir,
      env: { ...process.env },
    });

    session.proc = proc;

    proc.stdout.on('data', (chunk) =>
      this.appendLine(session, chunk.toString(), 'stdout'),
    );
    proc.stderr.on('data', (chunk) =>
      this.appendLine(session, chunk.toString(), 'stderr'),
    );

    proc.on('close', (code) => {
      session.active = false;
      session.proc = undefined;
      this.appendLine(session, `[exit code ${code ?? null}]`, 'stdout');
    });

    proc.on('error', (err) => {
      this.appendLine(session, `Failed to start: ${err.message}`, 'stderr');
      session.active = false;
      session.proc = undefined;
    });

    setTimeout(() => {
      if (session.active && session.proc) {
        session.proc.kill();
        this.appendLine(session, '[timed out]', 'stderr');
        session.active = false;
        session.proc = undefined;
      }
    }, RUN_TIMEOUT_MS);

    return { id: termId };
  }

  async getTerminalOutput(
    userId: string,
    termId: string,
    after: number,
  ): Promise<{
    lines: { n: number; at: string; text: string; stream: 'stdout' | 'stderr' }[];
    active: boolean;
  }> {
    const session = this.terminals.get(termId);
    if (!session) throw new NotFoundException('That terminal session does not exist.');
    const lines = session.lines.filter((l) => l.n > after);
    return { lines, active: session.active };
  }

  async killTerminal(userId: string, termId: string): Promise<void> {
    const session = this.terminals.get(termId);
    if (!session) return;
    if (session.proc) session.proc.kill();
    session.active = false;
    session.proc = undefined;
  }

  // ── deploy ────────────────────────────────────────────────────────────────────

  async deployPad(userId: string, padId: string): Promise<{ project: ProjectSummary; deployment: Deployment }> {
    const result = await this.store.deployPad(padId);
    if (!result) throw new NotFoundException('That pad does not exist.');
    try {
      await this.nairacloudDeployments.sync(result.deployment, userId);
    } catch (error) {
      this.logger.error(
        `sync() failed for pad ${padId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
    const deployment = await this.store.getDeployment(result.deployment.id);
    if (!deployment) return result;
    return { project: result.project, deployment };
  }
}
