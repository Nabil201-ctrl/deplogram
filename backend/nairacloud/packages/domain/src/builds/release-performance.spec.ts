import { execFileSync, spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GUEST_ARCHIVE_VALIDATED, guestArtifactArchiveCommand, guestBuiltArchiveValidationCommand, guestArtifactCommitCommand, guestArtifactRestoreCommand, guestArchiveValidationCommand, parseGuestArtifactCommit, projectNpmCache, stripArchiveTopLevel } from './release-performance';

describe('release performance helpers', () => {

  it('validates paths, entry types and expanded size with the guest tar command', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-archive-validation-'));
    try {
      const source = join(root, 'source');
      const archive = join(root, "release's archive.tgz");
      mkdirSync(source);
      writeFileSync(join(source, '🪴 file with spaces.txt'), 'fixture');
      writeFileSync(join(source, '  leading space.txt'), 'fixture');
      const pack = (...args: string[]) => execFileSync(
        'tar', ['-czf', archive, '-C', source, ...args],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const validate = () => spawnSync('sh', ['-c', guestArchiveValidationCommand(archive)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000 });
      pack('.');
      expect(validate()).toMatchObject({ status: 0, stdout: GUEST_ARCHIVE_VALIDATED + '\n' });

      symlinkSync('🪴 file with spaces.txt', join(source, 'link'));
      pack('.');
      expect(validate()).toMatchObject({ status: 1, stderr: expect.stringContaining('symbolic link') });
      pack('--files-from=/dev/null');
      expect(validate()).toMatchObject({ status: 1, stderr: expect.stringContaining('20,000 filesystem entries') });

      const oversized = join(source, 'expanded');
      writeFileSync(oversized, '');
      truncateSync(oversized, 512 * 1024 * 1024 + 1);
      pack('--sparse', 'expanded');
      expect(validate()).toMatchObject({ status: 1, stderr: expect.stringContaining('512 MiB') });

      writeFileSync(archive, 'corrupt archive');
      expect(validate().status).not.toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('restores a package command with its relative imports intact', () => {
    const root = mkdtempSync(join(tmpdir(), 'built-release-packages-'));
    try {
      const source = join(root, 'release');
      const output = join(root, 'restored');
      const archive = join(root, 'release.tgz');
      const modules = join(source, 'node_modules');
      mkdirSync(join(modules, 'example', 'bin'), { recursive: true });
      mkdirSync(join(modules, '.bin'));
      mkdirSync(output);
      writeFileSync(join(modules, 'example', 'marker.cjs'), 'module.exports = "expected build";');
      writeFileSync(join(modules, 'example', 'bin', 'example.cjs'),
        'require("node:fs").writeSync(1, require("../marker.cjs") + "\\n");');
      symlinkSync('../example/bin/example.cjs', join(modules, '.bin', 'example'));

      const options: SpawnSyncOptionsWithStringEncoding = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
      execFileSync('sh', ['-c', guestArtifactArchiveCommand(source, archive)], options);
      expect(execFileSync('sh', ['-c', guestBuiltArchiveValidationCommand(archive)], options))
        .toBe(GUEST_ARCHIVE_VALIDATED + '\n');
      execFileSync('tar', ['-xzf', archive, '-C', output], options);
      expect(execFileSync(process.execPath, [join(output, 'node_modules', '.bin', 'example')], options))
        .toBe('expected build\n');

      symlinkSync('../outside', join(source, 'external'));
      execFileSync('sh', ['-c', guestArtifactArchiveCommand(source, archive)], options);
      const rejected = spawnSync('sh', ['-c', guestBuiltArchiveValidationCommand(archive)], options);
      expect(rejected).toMatchObject({ status: 1, stderr: expect.stringContaining('outside the release') });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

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
