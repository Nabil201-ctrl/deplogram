import { createHash } from 'crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { dirname, join } from 'path';
import { pipeline } from 'stream/promises';

/** Root for instance backup archives on the control-plane (master) host. */
export function backupRoot(envRoot?: string): string {
  return envRoot || process.env.BACKUP_ROOT || '/var/lib/nairacloud/backups';
}

export function backupRelPath(instanceId: string, backupId: string): string {
  return `${instanceId}/${backupId}.tar.gz`;
}

export function backupAbsPath(instanceId: string, backupId: string, root?: string): string {
  return join(backupRoot(root), backupRelPath(instanceId, backupId));
}

export function backupManifestPath(instanceId: string, backupId: string, root?: string): string {
  return join(backupRoot(root), instanceId, `${backupId}.manifest.json`);
}

export function ensureBackupDirs(instanceId: string, root?: string): string {
  const dir = join(backupRoot(root), instanceId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Free bytes on the filesystem that holds BACKUP_ROOT. */
export function backupFreeBytes(root?: string): number {
  const base = backupRoot(root);
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const st = statfsSync(base);
  return Number(st.bavail) * Number(st.bsize);
}

export function sha256File(absPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(absPath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function writeManifest(absManifest: string, data: Record<string, unknown>): void {
  mkdirSync(dirname(absManifest), { recursive: true, mode: 0o700 });
  writeFileSync(absManifest, JSON.stringify(data, null, 2), { mode: 0o600 });
}

export function removeBackupFiles(instanceId: string, backupId: string, root?: string): void {
  for (const p of [
    backupAbsPath(instanceId, backupId, root),
    backupManifestPath(instanceId, backupId, root),
  ]) {
    try {
      if (existsSync(p)) unlinkSync(p);
    } catch {
      /* ignore */
    }
  }
}

export function fileSize(absPath: string): number {
  return statSync(absPath).size;
}

/** Atomically replace dest with temp via rename. */
export async function finalizeTemp(tempPath: string, destPath: string): Promise<void> {
  mkdirSync(dirname(destPath), { recursive: true, mode: 0o700 });
  renameSync(tempPath, destPath);
}

export { createWriteStream, pipeline, existsSync };
