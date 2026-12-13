import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ssh2 = require('ssh2');
const { Client: SshClient } = ssh2;
type SshInstance = InstanceType<typeof SshClient>;
type SFTPWrapper = Awaited<ReturnType<SshInstance['sftp']>>;

type BucketVariable = 'CLUSTER_UPLOAD_BUCKET' | 'CLUSTER_ARTIFACT_BUCKET';

export interface ClusterSshInfo {
  host: string;
  port: number;
  username: string;
  password: string;
}

export class ObjectStoreError extends Error {
  constructor(readonly status: number, method: string) {
    super(`Cluster object storage ${method} failed (${status}).`);
  }
}

function sha256(body: Buffer | string): string {
  return createHash('sha256').update(body).digest('hex');
}

function encodePathPart(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/** Cluster-local storage via SSH/SFTP.
 *
 * All resources (CPU, RAM, storage, build artifacts, object storage) are stored
 * on the user's own cluster, not in a central S3 bucket. Files live under
 * `/opt/nairacloud/storage/<bucketVariable>/<key>` on the cluster's disk.
 */
export class ClusterObjectStore {
  constructor(
    private readonly bucketVariable: BucketVariable,
    private readonly ssh: ClusterSshInfo,
  ) {}

  private async withSftp<T>(fn: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
    const conn = new SshClient();
    await new Promise<void>((resolve, reject) => {
      conn.connect({
        host: this.ssh.host,
        port: this.ssh.port,
        username: this.ssh.username,
        password: this.ssh.password,
        readyTimeout: 15_000,
      });
      conn.once('ready', resolve);
      conn.once('error', reject);
    });
    const sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
      conn.sftp((err: Error | null, sftp: SFTPWrapper) => (err ? reject(err) : resolve(sftp)));
    });
    try {
      return await fn(sftp);
    } finally {
      sftp.end();
      conn.end();
    }
  }

  private async mkdirRecursive(sftp: SFTPWrapper, dir: string): Promise<void> {
    const parts = dir.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      try {
        await new Promise<void>((resolve, reject) => {
          sftp.mkdir(current, (err: Error | null) => (err ? reject(err) : resolve()));
        });
      } catch {
        // Directory may already exist
      }
    }
  }

  private storageRoot(): string {
    return `/opt/nairacloud/storage/${this.bucketVariable}`;
  }

  async put(key: string, bytes: Buffer, checksum?: string): Promise<void> {
    await this.withSftp(async (sftp) => {
      const dir = key.split('/').slice(0, -1).join('/');
      if (dir) await this.mkdirRecursive(sftp, dir);
      await new Promise<void>((resolve, reject) => {
        const stream = sftp.createWriteStream(`${this.storageRoot()}/${encodePathPart(key)}`);
        stream.on('error', reject);
        stream.on('close', resolve);
        stream.end(bytes);
      });
    });
  }

  async get(key: string): Promise<Buffer> {
    return this.withSftp(async (sftp) => {
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        const stream = sftp.createReadStream(`${this.storageRoot()}/${encodePathPart(key)}`);
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', resolve);
        stream.on('error', reject);
      });
      return Buffer.concat(chunks);
    });
  }

  async verify(key: string, checksum: string, size: number): Promise<void> {
    const data = await this.get(key);
    if (data.length !== size) throw new Error('Stored cluster object failed size verification.');
    const hash = sha256(data);
    if (hash !== checksum) throw new Error('Stored cluster object failed checksum verification.');
  }

  async head(key: string): Promise<{ size: number; checksum: string | null } | undefined> {
    return this.withSftp(async (sftp) => {
      const stat = await new Promise<any>((resolve, reject) => {
        sftp.stat(`${this.storageRoot()}/${encodePathPart(key)}`, (err: Error | null, stat: any) => {
          if (err) resolve(null);
          else resolve(stat);
        });
      });
      if (!stat) return undefined;
      return { size: stat.size, checksum: null };
    });
  }

  async delete(key: string): Promise<void> {
    await this.withSftp(async (sftp) => {
      await new Promise<void>((resolve, reject) => {
        sftp.unlink(`${this.storageRoot()}/${encodePathPart(key)}`, (err: Error | null) => {
          if (err && (err as any).code !== 'ENOENT') reject(err);
          else resolve();
        });
      });
    });
  }
}
