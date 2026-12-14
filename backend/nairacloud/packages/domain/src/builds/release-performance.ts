import { createHash } from 'node:crypto';

const MAX_BUILT_BYTES = 512 * 1024 * 1024;

const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";

/** Scope downloaded packages to the workspace's project, not the release. */
export function projectNpmCache(partnerId: string, projectId: string): string {
  const digest = createHash('sha256').update(JSON.stringify([partnerId, projectId])).digest('hex');
  return `/opt/nairacloud/deplogram/cache/${digest}/npm`;
}

/** Source archives have a GitHub wrapper; post-build snapshots do not. */
export function stripArchiveTopLevel(stripSource: boolean, built: boolean): boolean {
  return stripSource && !built;
}

/**
 * Commit a snapshot on the guest where it was built, without downloading and
 * re-uploading it to the same guest. Use a temporary file on the destination
 * filesystem and an atomic no-overwrite hard link, just like the SFTP store.
 * An existing immutable object is accepted only if size and digest match.
 */
export function guestArtifactCommitCommand(source: string, destination: string): string {
  return [
    'set -eu',
    'umask 077',
    `source=${quote(source)}`,
    `destination=${quote(destination)}`,
    'test -f "$source" && test ! -L "$source"',
    'size=$(stat -c %s -- "$source")',
    `test "$size" -gt 0 && test "$size" -le ${MAX_BUILT_BYTES}`,
    'checksum=$(sha256sum < "$source")',
    'checksum=${checksum%% *}',
    'mkdir -p -- "$(dirname -- "$destination")"',
    'temporary=$(mktemp "${destination}.XXXXXX")',
    "trap 'rm -f -- \"$temporary\"' EXIT",
    'cp -- "$source" "$temporary"',
    'chmod 600 -- "$temporary"',
    'test "$(stat -c %s -- "$temporary")" = "$size"',
    'copied=$(sha256sum < "$temporary")',
    'test "${copied%% *}" = "$checksum"',
    'ln -T -- "$temporary" "$destination" 2>/dev/null || test -f "$destination"',
    'test -f "$destination" && test ! -L "$destination"',
    'test "$(stat -c %s -- "$destination")" = "$size"',
    'stored=$(sha256sum < "$destination")',
    'test "${stored%% *}" = "$checksum"',
    'printf "%s %s\\n" "$size" "$checksum"',
  ].join('\n');
}

export function parseGuestArtifactCommit(output: string): { artifactBytes: number; artifactSha256: string } {
  const match = /^(\d+) ([a-f0-9]{64})$/.exec(output.trim());
  const size = Number(match?.[1]);
  if (!match || !Number.isSafeInteger(size) || size < 1 || size > MAX_BUILT_BYTES) {
    throw new Error('Guest artifact commit returned invalid size or checksum');
  }
  return { artifactBytes: size, artifactSha256: match[2] };
}

/** Restore a checksum-verified snapshot locally instead of round-tripping its bytes over SSH. */
export function guestArtifactRestoreCommand(source: string, destination: string, checksum: string, maxBytes: number): string {
  if (!/^[a-f0-9]{64}$/i.test(checksum) || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BUILT_BYTES) {
    throw new Error('Invalid artifact restore metadata');
  }
  return [
    'set -eu',
    'umask 077',
    `source=${quote(source)}`,
    `destination=${quote(destination)}`,
    'test -f "$source" && test ! -L "$source"',
    'size=$(stat -c %s -- "$source")',
    `test "$size" -gt 0 && test "$size" -le ${maxBytes}`,
    'temporary=$(mktemp "${destination}.XXXXXX")',
    "trap 'rm -f -- \"$temporary\"' EXIT",
    'cp -- "$source" "$temporary"',
    'chmod 600 -- "$temporary"',
    'test "$(stat -c %s -- "$temporary")" = "$size"',
    'actual=$(sha256sum < "$temporary")',
    'test "${actual%% *}" = ' + quote(checksum.toLowerCase()),
    'mv -T -- "$temporary" "$destination"',
  ].join('\n');
}
