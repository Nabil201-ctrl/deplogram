import { createHash, randomUUID } from 'node:crypto';
import { Client, type SFTPWrapper } from 'ssh2';

type StorageKind = 'CLUSTER_UPLOAD_BUCKET' | 'CLUSTER_ARTIFACT_BUCKET';
export const MAX_WORKSPACE_UPLOAD_BYTES = 128 * 1024 ** 2;
export interface ClusterSshInfo { host: string; port: number; username: string; password: string }

export class ObjectStoreError extends Error {
  constructor(readonly status: number, method: string) {
    super(`Cluster object storage ${method} failed (${status}).`);
  }
}

function missing(error: unknown): boolean {
  const code = (error as { code?: string | number })?.code;
  return code === 2 || code === 'ENOENT';
}

export class ClusterObjectStore {
  constructor(private readonly kind: StorageKind, private readonly ssh: ClusterSshInfo) {}

  private path(key: string) {
    if (!key.split('/').every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part))) {
      throw new ObjectStoreError(400, 'key validation');
    }
    return `/opt/nairacloud/storage/${this.kind}/${key}`;
  }

  private async withSftp<T>(operation: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
    const client = new Client();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<T>((resolve, reject) => {
        timer = setTimeout(() => reject(new ObjectStoreError(504, 'timeout')), 180_000);
        client.on('error', reject);
        client.once('ready', () => {
          client.sftp((error, sftp) => {
            if (error) reject(error);
            else void operation(sftp).then(resolve, reject);
          });
        });
        client.connect({ ...this.ssh, readyTimeout: 15_000 });
      });
    } finally {
      clearTimeout(timer);
      client.end();
    }
  }

  private async stat(sftp: SFTPWrapper, path: string) {
    return new Promise<import('ssh2').Stats | undefined>((resolve, reject) => {
      sftp.stat(path, (error, stats) => error ? missing(error) ? resolve(undefined) : reject(error) : resolve(stats));
    });
  }

  private async makeParents(sftp: SFTPWrapper, path: string) {
    let current = '';
    for (const part of path.split('/').slice(1, -1)) {
      current += '/' + part;
      const directory = current;
      if ((await this.stat(sftp, directory))?.isDirectory()) continue;
      await new Promise<void>((resolve, reject) => {
        sftp.mkdir(directory, { mode: 0o700 }, error => error ? reject(error) : resolve());
      }).catch(async error => {
        if (!(await this.stat(sftp, directory))?.isDirectory()) throw error;
      });
    }
  }

  async put(key: string, bytes: Buffer, checksum?: string): Promise<void> {
    const path = this.path(key);
    if (checksum && createHash('sha256').update(bytes).digest('hex') !== checksum) throw new ObjectStoreError(422, 'write');
    await this.withSftp(async sftp => {
      if (await this.stat(sftp, path)) throw new ObjectStoreError(412, 'write');
      await this.makeParents(sftp, path);
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        await new Promise<void>((resolve, reject) => {
          const stream = sftp.createWriteStream(temporary, { flags: 'wx', mode: 0o600 });
          stream.once('error', reject);
          stream.once('close', resolve);
          stream.end(bytes);
        });
        await new Promise<void>((resolve, reject) => {
          sftp.ext_openssh_hardlink(temporary, path, error => error ? reject(error) : resolve());
        }).catch(async error => {
          if (await this.stat(sftp, path)) throw new ObjectStoreError(412, 'write');
          throw error;
        });
      } finally {
        await new Promise<void>(resolve => sftp.unlink(temporary, () => resolve()));
      }
    });
  }

  private checkSize(size: number) {
    if (this.kind === 'CLUSTER_UPLOAD_BUCKET' && size > MAX_WORKSPACE_UPLOAD_BYTES) {
      throw new ObjectStoreError(413, 'read');
    }
  }

  async get(key: string): Promise<Buffer> {
    const path = this.path(key);
    return this.withSftp(async sftp => {
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of sftp.createReadStream(path)) {
          size += chunk.length;
          this.checkSize(size);
          chunks.push(Buffer.from(chunk));
        }
      } catch (error) {
        if (missing(error)) throw new ObjectStoreError(404, 'read');
        throw error;
      }
      return Buffer.concat(chunks);
    });
  }

  async head(key: string): Promise<{ size: number; checksum: string } | undefined> {
    const path = this.path(key);
    return this.withSftp(async sftp => {
      const stat = await this.stat(sftp, path);
      if (!stat) return undefined;
      if (!stat.isFile()) throw new ObjectStoreError(409, 'inspect');
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of sftp.createReadStream(path)) {
        hash.update(chunk);
        size += chunk.length;
        this.checkSize(size);
      }
      return { size, checksum: hash.digest('hex') };
    });
  }

  async verify(key: string, checksum: string, size: number) {
    const stored = await this.head(key);
    if (stored?.size !== size || stored.checksum !== checksum) throw new Error('Stored guest object failed verification.');
  }

  async delete(key: string) {
    const path = this.path(key);
    return this.withSftp(sftp => new Promise<void>((resolve, reject) => {
      sftp.unlink(path, error => error && !missing(error) ? reject(error) : resolve());
    }));
  }
}
