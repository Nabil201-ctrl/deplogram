import { createHash } from 'node:crypto';

const MAX_BUILT_BYTES = 512 * 1024 * 1024;
export const GUEST_ARCHIVE_VALIDATED = 'Archive validation passed';

const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";

/** Check one GNU tar listing on the guest without transferring file names over SSH. */
export function guestArchiveValidationCommand(archivePath: string): string {
  const checks = String.raw`
    function reject(message) {
      print message > "/dev/stderr"
      failed = 1
      exit 1
    }
    {
      if (NR > 20000)
        reject("Artifact must contain between 1 and 20,000 filesystem entries")
      if (substr($0, 1, 1) !~ /^[-d]$/)
        reject("Artifact contains a symbolic link, hard link, or special file; only regular files and directories are accepted")
      if ($3 !~ /^[0-9]+$/)
        reject("Could not read artifact entry size")
      total += $3
      if (total > 536870912)
        reject("Expanded artifact exceeds the 512 MiB deployment limit")
      path = $0
      if (!sub(/^[^ ]+ +[^ ]+ +[0-9]+ +[0-9-]+ +[0-9:.]+ /, "", path) || !length(path))
        reject("Could not inspect artifact paths")
      if (path ~ /^[/]/ || path ~ /(^|[/])[.][.]([/]|$)/ || index(path, "\\"))
        reject("Artifact contains an unsafe path")
    }
    END {
      if (!failed && NR == 0)
        reject("Artifact must contain between 1 and 20,000 filesystem entries")
    }
  `;
  // Preserve absolute paths in the listing so the validator can reject them.
  // Extraction uses tar's default path handling and its own checked exit code.
  const list = 'LC_ALL=C.UTF-8 tar --absolute-names --numeric-owner --full-time --quoting-style=escape -tvzf "$1"';
  const verify = `${list} | awk ${quote(checks)} && printf '%s\\n' ${quote(GUEST_ARCHIVE_VALIDATED)}`;
  return `bash -o pipefail -c ${quote(verify)} -- ${quote(archivePath)}`;
}

/** Preserve build-generated links so package entrypoints still work after an immutable restore. */
export function guestArtifactArchiveCommand(releaseDir: string, archivePath: string): string {
  return `umask 077; tar --hard-dereference --exclude=./.git -czf ${quote(archivePath)} -C ${quote(releaseDir)} .`;
}

/** Built artifacts can contain links created by package managers. Source uploads remain link-free. */
export function guestBuiltArchiveValidationCommand(archivePath: string): string {
  const script = String.raw`
import collections
import sys
import tarfile

def parts(value):
    if not value or value.startswith("/") or "\\" in value:
        raise ValueError("Artifact contains an unsafe path")
    return [component for component in value.split("/") if component not in ("", ".")]

def validate(path):
    entries = {}
    links = {}
    total = 0
    count = 0
    with tarfile.open(path, "r|gz") as archive:
        for member in archive:
            count += 1
            if count > 100_000:
                raise ValueError("Built artifact exceeds 100,000 filesystem entries")
            name = tuple(parts(member.name))
            if ".." in name or name in entries or (not name and not member.isdir()):
                raise ValueError("Artifact contains an unsafe or duplicate path")
            if member.issym():
                links[name] = parts(member.linkname)
            elif not member.isdir() and not member.isfile():
                raise ValueError("Built artifact contains a hard link or special file")
            total += member.size
            if total > 512 * 1024 * 1024:
                raise ValueError("Expanded artifact exceeds the 512 MiB deployment limit")
            entries[name] = member.isdir()
    if not count:
        raise ValueError("Built artifact is empty")

    for name in entries:
        for depth in range(1, len(name)):
            if entries.get(name[:depth]) is False:
                raise ValueError("Built artifact places files under a non-directory entry")

    for name, target in links.items():
        resolved = list(name[:-1])
        pending = collections.deque(target)
        followed = 0
        while pending:
            part = pending.popleft()
            if part == "..":
                if not resolved:
                    raise ValueError("Built artifact contains a link outside the release")
                resolved.pop()
            else:
                resolved.append(part)
                link = links.get(tuple(resolved))
                if link is not None:
                    followed += 1
                    if followed > 40:
                        raise ValueError("Built artifact contains a link cycle")
                    resolved.pop()
                    pending.extendleft(reversed(link))

try:
    validate(sys.argv[1])
except (OSError, EOFError, ValueError, tarfile.TarError) as error:
    print(error, file=sys.stderr)
    sys.exit(1)
`;
  const ensurePython = [
    'if ! command -v python3 >/dev/null 2>&1; then',
    '  if command -v apt-get >/dev/null 2>&1; then',
    '    apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=90 install -y -qq --no-install-recommends python3',
    '  elif command -v apk >/dev/null 2>&1; then',
    '    apk add --no-cache python3',
    '  elif command -v dnf >/dev/null 2>&1; then',
    '    dnf -y install python3',
    '  else',
    '    printf "%s\\n" "Python 3 is required to validate built artifacts on this guest" >&2',
    '    exit 1',
    '  fi',
    'fi',
  ].join('\n');
  return `(${ensurePython}) && python3 -c ${quote(script)} ${quote(archivePath)} && printf '%s\\n' ${quote(GUEST_ARCHIVE_VALIDATED)}`;
}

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
