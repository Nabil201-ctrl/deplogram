import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestArtifactCommitCommand, guestArtifactRestoreCommand, parseGuestArtifactCommit, projectNpmCache, stripArchiveTopLevel } from './release-performance';

describe('release performance helpers', () => {
  it('commits, verifies and idempotently reuses the exact same immutable object', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-perf-'));
    try {
      const source = join(root, "source's archive");
      const destination = join(root, 'storage', 'release.tar.gz');
      const bytes = Buffer.from('build artifact');
      writeFileSync(source, bytes);
      const persist = () => parseGuestArtifactCommit(execFileSync('sh', ['-c', guestArtifactCommitCommand(source, destination)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
      const expected = { artifactBytes: bytes.length, artifactSha256: createHash('sha256').update(bytes).digest('hex') };
      expect(persist()).toEqual(expected);
      expect(persist()).toEqual(expected);
      expect(readFileSync(destination)).toEqual(bytes);
      expect(statSync(destination).mode & 0o777).toBe(0o600);
      writeFileSync(source, 'different bytes');
      expect(persist).toThrow();
      expect(readFileSync(destination)).toEqual(bytes);
      expect(readdirSync(join(root, 'storage'))).toEqual(['release.tar.gz']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('restores only checksum-verified bytes, without replacing the staging file on corruption', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-restore-'));
    try {
      const source = join(root, 'stored.tar.gz');
      const destination = join(root, 'stage.tar.gz');
      const bytes = Buffer.from('build artifact');
      const checksum = createHash('sha256').update(bytes).digest('hex');
      writeFileSync(source, bytes);
      const restore = () => execFileSync('sh', ['-c', guestArtifactRestoreCommand(source, destination, checksum, 1024)], { stdio: ['ignore', 'pipe', 'pipe'] });
      restore();
      expect(readFileSync(destination)).toEqual(bytes);
      expect(statSync(destination).mode & 0o777).toBe(0o600);
      writeFileSync(source, 'corrupt');
      expect(restore).toThrow();
      expect(readFileSync(destination)).toEqual(bytes);
      expect(readdirSync(root).sort()).toEqual(['stage.tar.gz', 'stored.tar.gz']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects empty objects and malformed storage metadata', () => {
    expect(() => parseGuestArtifactCommit('0 ' + 'a'.repeat(64))).toThrow();
    expect(() => parseGuestArtifactCommit('536870913 ' + 'a'.repeat(64))).toThrow();
    expect(() => parseGuestArtifactCommit('100 invalid')).toThrow();
  });

  it('only strips the original source wrapper and uses stable per-project caches', () => {
    expect(stripArchiveTopLevel(true, false)).toBe(true);
    expect(stripArchiveTopLevel(true, true)).toBe(false);
    expect(stripArchiveTopLevel(false, false)).toBe(false);
    expect(projectNpmCache('partner', 'project')).toBe(projectNpmCache('partner', 'project'));
    expect(projectNpmCache('partner2', 'project')).not.toBe(projectNpmCache('partner', 'project'));
    expect(projectNpmCache('partner', 'other')).not.toBe(projectNpmCache('partner', 'project'));
  });
});
