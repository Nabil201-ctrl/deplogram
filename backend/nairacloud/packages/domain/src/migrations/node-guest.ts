import { createReadStream, promises as fs } from 'fs';
import { dirname, join } from 'path';
import { SshSession } from '../nodes/onboarding/ssh-executor';
import { resolveNodeSshCreds, type NodeSshRecord } from '../nodes/node-ssh-creds';
import { shQuote } from './remote-paths';

export type NodeGuestNode = NodeSshRecord & {
  id: string;
};

const KNOWN_HOSTS_ROOT = '/var/lib/nairacloud/ssh-known-hosts';

/**
 * Execute commands on a destination node and inside its instance guest.
 * Supports password and/or private-key auth stored on the node record.
 */
export class NodeGuest {
  private readonly creds: ReturnType<typeof resolveNodeSshCreds>;
  private readonly knownHostsPath: string;
  private readonly knownHostsSeed: string | null;
  readonly container: string;

  constructor(
    node: NodeGuestNode,
    instanceId: string,
    private readonly encKey: string,
  ) {
    this.creds = resolveNodeSshCreds(node, encKey);
    this.container = `nc-${instanceId}`;
    const safeIp = this.creds.host.replace(/[^0-9a-fA-F.:]/g, '_');
    this.knownHostsPath = join(KNOWN_HOSTS_ROOT, `${safeIp}.known_hosts`);
    this.knownHostsSeed = node.sshKnownHosts?.trim() || null;
  }

  private async session(): Promise<SshSession> {
    if (this.knownHostsSeed) {
      await fs.mkdir(dirname(this.knownHostsPath), { recursive: true });
      await fs.writeFile(this.knownHostsPath, `${this.knownHostsSeed.trim()}\n`, { mode: 0o600 });
    }
    const s = new SshSession();
    await s.connect({
      host: this.creds.host,
      port: this.creds.port,
      user: this.creds.user,
      password: this.creds.password,
      privateKey: this.creds.privateKey,
      passphrase: this.creds.passphrase,
      timeoutMs: 30_000,
    });
    return s;
  }

  /** Run a command on the node host. */
  async execOnNode(script: string, timeoutMs = 120_000): Promise<string> {
    const s = await this.session();
    try {
      const r = await s.exec(`bash -c ${shQuote(script)}`, timeoutMs, {
        enableGroqObserver: false,
        pty: false,
      });
      if (r.code !== 0) {
        throw new Error(
          `node command failed (${r.code}): ${(r.out || 'no output').slice(0, 1000)}`,
        );
      }
      return r.out;
    } finally {
      s.end();
    }
  }

  /** Run a shell script inside the destination guest. */
  async execInGuest(script: string, timeoutMs = 300_000): Promise<string> {
    return this.execOnNode(
      `docker exec ${shQuote(this.container)} sh -c ${shQuote(script)}`,
      timeoutMs,
    );
  }

  async mkdirGuest(path: string): Promise<void> {
    await this.execInGuest(`mkdir -p ${shQuote(path)}`);
  }

  /** Write a file inside the guest with owner-only permissions. */
  async writeGuestFile(path: string, content: string | Buffer): Promise<void> {
    const s = await this.session();
    try {
      const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
      // Upload via a short base64 pipe so we do not need a separate SFTP path.
      const b64 = data.toString('base64');
      const remote = `docker exec -i ${shQuote(this.container)} sh -c ${shQuote(
        `umask 077; base64 -d > ${shQuote(path)} && chmod 600 ${shQuote(path)}`,
      )}`;
      // Use streamExec-like write: ssh2 exec with stdin — fall back to printf chunks via exec.
      const chunkSize = 30_000;
      if (b64.length <= chunkSize) {
        const r = await s.exec(`printf '%s' ${shQuote(b64)} | ${remote}`, 60_000, {
          enableGroqObserver: false,
          pty: false,
        });
        if (r.code !== 0) throw new Error((r.out || 'write failed').slice(0, 1000));
        return;
      }
      // Large files: write via node host temp then docker cp.
      const tmp = `/tmp/nc-mig-${Date.now()}.b64`;
      const writeR = await s.exec(
        `umask 077; printf '%s' ${shQuote(b64)} > ${shQuote(tmp)} && base64 -d ${shQuote(tmp)} | docker exec -i ${shQuote(this.container)} sh -c ${shQuote(`umask 077; cat > ${shQuote(path)} && chmod 600 ${shQuote(path)}`)} ; rm -f ${shQuote(tmp)}`,
        120_000,
        { enableGroqObserver: false, pty: false },
      );
      if (writeR.code !== 0) throw new Error((writeR.out || 'write failed').slice(0, 1000));
    } finally {
      s.end();
    }
  }

  /** Stream a local archive into the guest and extract it under `remoteDir`. */
  async extractArchiveInGuest(
    remoteDir: string,
    archivePath: string,
    maxBytes: number,
    timeoutMs = 15 * 60_000,
  ): Promise<void> {
    await this.streamFile(
      `docker exec -i ${shQuote(this.container)} tar xzf - -C ${shQuote(remoteDir)}`,
      archivePath,
      maxBytes,
      timeoutMs,
    );
  }

  /** Pipe a local file into a command running on the node host. */
  async streamFileToNode(
    command: string,
    localPath: string,
    maxBytes: number,
    timeoutMs = 15 * 60_000,
  ): Promise<void> {
    await this.streamFile(command, localPath, maxBytes, timeoutMs);
  }

  private async streamFile(
    command: string,
    localPath: string,
    maxBytes: number,
    timeoutMs: number,
  ): Promise<void> {
    // Prefer OpenSSH + sshpass/key for stdin piping (ssh2 streamExec is heavier here).
    const { spawn } = await import('child_process');
    const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = await import('fs');
    const { tmpdir } = await import('os');
    const dir = mkdtempSync(join(tmpdir(), 'nc-node-ssh-'));
    const keyPath = join(dir, 'key');
    const opts = [
      '-o',
      'StrictHostKeyChecking=accept-new',
      '-o',
      `UserKnownHostsFile=${this.knownHostsPath}`,
      '-o',
      'GlobalKnownHostsFile=/dev/null',
      '-o',
      'ConnectTimeout=20',
    ];
    await fs.mkdir(dirname(this.knownHostsPath), { recursive: true }).catch(() => undefined);
    try {
      await fs.access(this.knownHostsPath);
    } catch {
      await fs.writeFile(this.knownHostsPath, '', { mode: 0o600 });
    }

    let bin = 'ssh';
    let prefix: string[] = [];
    const env = { ...process.env };
    if (this.creds.privateKey) {
      writeFileSync(
        keyPath,
        this.creds.privateKey.endsWith('\n') ? this.creds.privateKey : `${this.creds.privateKey}\n`,
        {
          mode: 0o600,
        },
      );
      opts.push('-i', keyPath, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes');
      if (this.creds.passphrase) {
        // Encrypted keys: fall back to loading into ssh2 is not available for stdin pipe;
        // require unencrypted key for large transfers, or password auth.
        throw new Error(
          'streaming transfers need an unencrypted private key or a node SSH password',
        );
      }
    } else if (this.creds.password) {
      bin = '/usr/bin/sshpass';
      prefix = ['-e', 'ssh'];
      env.SSHPASS = this.creds.password;
    } else {
      throw new Error('node ssh credentials missing');
    }

    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        bin,
        [...prefix, ...opts, `${this.creds.user}@${this.creds.host}`, command],
        { env, stdio: ['pipe', 'ignore', 'pipe'] },
      );
      const input = createReadStream(localPath);
      let sent = 0;
      let settled = false;
      const err: Buffer[] = [];
      let errBytes = 0;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGKILL');
        input.destroy();
        reject(new Error(`transfer timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      child.stderr.on('data', (chunk: Buffer) => {
        if (errBytes < 16_384) {
          err.push(chunk);
          errBytes += chunk.length;
        }
      });
      input.on('data', (chunk: Buffer | string) => {
        sent += Buffer.byteLength(chunk);
        if (sent > maxBytes) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          child.kill('SIGKILL');
          input.destroy();
          reject(new Error(`transfer exceeded ${maxBytes} bytes`));
        }
      });
      input.on('error', (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill('SIGKILL');
        reject(e);
      });
      child.on('error', (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        input.destroy();
        reject(e);
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const stderr = Buffer.concat(err).toString('utf8').trim();
        if (code !== 0) {
          reject(new Error(`transfer failed (${code}): ${stderr || 'no output'}`.slice(0, 1000)));
          return;
        }
        resolve();
      });
      input.pipe(child.stdin);
    }).finally(() => {
      try {
        unlinkSync(keyPath);
      } catch {
        /* ignore */
      }
      try {
        rmdirSync(dir);
      } catch {
        /* ignore */
      }
    });
  }
}
