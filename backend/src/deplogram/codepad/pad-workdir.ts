import { createHash } from 'node:crypto';

/** Quote a value for safe interpolation into a POSIX shell command. */
export function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

/**
 * Shell snippet that enters a pad's persistent work directory. Using `$HOME`
 * keeps the directory writable regardless of which user the customer cluster
 * executes as; a hard-coded `/opt` path fails for non-root runtimes.
 */
export function padDirectoryCommand(padId: string): string {
  const hex = Buffer.from(padId).toString('hex');
  return `pad_dir="$HOME/.deplogram/codepad/${hex}"; mkdir -p -- "$pad_dir"; cd -- "$pad_dir"`;
}

/**
 * Deterministic fingerprint of the dependency manifests. Changes only when
 * package.json/package-lock.json change, so file edits reuse node_modules.
 */
export function packageFingerprint(files: Array<{ path: string; content: string }>): string {
  const relevant = files
    .filter((file) => file.path === 'package.json' || file.path === 'package-lock.json')
    .sort((a, b) => a.path.localeCompare(b.path));
  if (relevant.length === 0) return '';
  const hash = createHash('sha256');
  for (const file of relevant) hash.update(file.path).update('\0').update(file.content).update('\0');
  return hash.digest('hex').slice(0, 32);
}

/**
 * Stop the previous run for this pad before starting a new one. The run is
 * launched in its own session (see `withRunTelemetry`), which writes its group
 * leader PID to `.run.pid`; killing the negative PID tears down npm and node
 * descendants together. Freeing the port is a fallback for leaked processes.
 */
export function stopPreviousRunCommand(): string {
  return [
    'if [ -f .run.pid ]; then p=$(cat .run.pid 2>/dev/null || true); ' +
      'if [ -n "$p" ] && [ "$p" != "$$" ] && [ -d "/proc/$p" ] && [ "$(readlink -f "/proc/$p/cwd" 2>/dev/null)" = "$(pwd -P)" ]; then ' +
      'kill -TERM -- "-$p" 2>/dev/null || true; sleep 0.5; kill -KILL -- "-$p" 2>/dev/null || true; fi; ' +
      'rm -f .run.pid; fi',
    'if command -v lsof >/dev/null 2>&1; then ' +
      'for pid in $(lsof -ti tcp:3000 2>/dev/null || true); do ' +
      'if [ "$(readlink -f "/proc/$pid/cwd" 2>/dev/null)" = "$(pwd -P)" ]; then kill -9 "$pid" 2>/dev/null || true; fi; ' +
      'done; ' +
      'elif command -v fuser >/dev/null 2>&1; then ' +
      'fuser -k -TERM 3000/tcp >/dev/null 2>&1 || true; sleep 0.3; fuser -k -KILL 3000/tcp >/dev/null 2>&1 || true; fi',
  ].join('; ');
}

/** Remove stale pad files while preserving reusable dependencies and state. */
export function cleanPadDirectoryCommand(): string {
  return "find . -mindepth 1 -maxdepth 1 ! -name node_modules ! -name .package-hash ! -name .run.pid -exec rm -rf {} + 2>/dev/null || true";
}

/**
 * Install dependencies only when node_modules is missing or the manifests
 * changed. Output is quieted because npm redraws an ANSI progress bar under a
 * PTY, which otherwise floods the run log.
 */
export function npmInstallCommand(files: Array<{ path: string; content: string }>): string {
  const fingerprint = packageFingerprint(files);
  if (!fingerprint) return '';
  const install = files.some((file) => file.path === 'package-lock.json') ? 'npm ci' : 'npm install';
  return [
    `if [ ! -d node_modules ] || [ "$(cat .package-hash 2>/dev/null)" != ${shellQuote(fingerprint)} ]; then`,
    "echo 'Installing dependencies…' &&",
    'CI=1 npm_config_progress=false npm_config_update_notifier=false',
    `${install} --no-audit --no-fund --no-progress --prefer-offline --loglevel=error --cache "$HOME/.deplogram/npm-cache"`,
    `&& printf %s ${shellQuote(fingerprint)} > .package-hash;`,
    'fi',
  ].join(' ');
}
