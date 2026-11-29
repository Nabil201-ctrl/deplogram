import { AppError } from '@nairacloud/common';

/** Single-quote a value for safe interpolation into a POSIX shell command. */
export function shQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

const ALLOWED_SOURCE_ROOTS = [
  '/var/www',
  '/srv',
  '/opt',
  '/home',
  '/root',
  '/var/lib',
  '/etc',
  '/usr/local',
  '/data',
];

const ALLOWED_DEST_ROOTS = ['/opt/nairacloud/migrated', '/var/www', '/srv', '/home'];

/**
 * Validate a path read from an untrusted source server before it is used in a
 * tar/find command. Rejects traversal, control characters and paths outside
 * the directories a customer application can reasonably live in.
 */
export function assertSafeSourcePath(raw: string): string {
  return validatePath(raw, ALLOWED_SOURCE_ROOTS, 'source');
}

/** Validate a path we are about to write on the destination guest. */
export function assertSafeDestinationPath(raw: string): string {
  return validatePath(raw, ALLOWED_DEST_ROOTS, 'destination');
}

function validatePath(raw: string, roots: string[], kind: string): string {
  const value = String(raw ?? '').trim();
  if (!value) throw new AppError('MIGRATION_INVALID_PATH', `Empty ${kind} path`, 400);
  if (value.length > 1024) {
    throw new AppError('MIGRATION_INVALID_PATH', `${kind} path is too long`, 400);
  }
  if (/[\0\r\n]/.test(value)) {
    throw new AppError('MIGRATION_INVALID_PATH', `${kind} path contains control characters`, 400);
  }
  if (!value.startsWith('/')) {
    throw new AppError('MIGRATION_INVALID_PATH', `${kind} path must be absolute`, 400);
  }
  const segments = value.split('/').filter(Boolean);
  if (segments.some((s) => s === '..' || s === '.')) {
    throw new AppError('MIGRATION_INVALID_PATH', `${kind} path contains traversal segments`, 400);
  }
  const normalized = `/${segments.join('/')}`;
  const allowed = roots.some((root) => normalized === root || normalized.startsWith(`${root}/`));
  if (!allowed) {
    throw new AppError(
      'MIGRATION_UNSAFE_PATH',
      `${kind} path is outside the allowed application directories`,
      400,
    );
  }
  return normalized;
}

/** Convert an absolute path into a safe relative path for `tar -C root`. */
export function relativeToRoot(root: string, absolutePath: string): string {
  const normalizedRoot = validatePath(root, ALLOWED_SOURCE_ROOTS, 'source').replace(/\/+$/, '');
  const normalizedPath = assertSafeSourcePath(absolutePath);
  if (normalizedPath === normalizedRoot) return '.';
  if (!normalizedPath.startsWith(`${normalizedRoot}/`)) {
    throw new AppError('MIGRATION_UNSAFE_PATH', 'Path is not inside the project root', 400);
  }
  return normalizedPath.slice(normalizedRoot.length + 1);
}

/** A deterministic, filesystem-safe directory name for a migrated app. */
export function safeSlug(value: string): string {
  return (
    String(value)
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'app'
  );
}
