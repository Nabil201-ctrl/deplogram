import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppError } from '@nairacloud/common';

/** Normalize an OpenSSH public key line to `type base64` (drop comment). */
export function normalizePublicKey(pub: string): string {
  const line = String(pub ?? '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  if (!line) return '';
  const parts = line.split(/\s+/);
  if (parts.length < 2) return line;
  return `${parts[0]} ${parts[1]}`;
}

/**
 * Derive the OpenSSH public key from a private key via ssh-keygen.
 * Supports PEM and OpenSSH private key formats; optional passphrase.
 */
export function derivePublicKeyFromPrivate(privateKey: string, passphrase?: string): string {
  const pem = String(privateKey ?? '').trim();
  if (!pem) throw new AppError('VALIDATION_ERROR', 'SSH private key is empty', 400);

  const dir = mkdtempSync(join(tmpdir(), 'nc-sshkey-'));
  const keyPath = join(dir, 'id');
  try {
    writeFileSync(keyPath, pem.endsWith('\n') ? pem : `${pem}\n`, { mode: 0o600 });
    const args = ['-y', '-f', keyPath, '-P', passphrase ?? ''];
    const out = execFileSync('/usr/bin/ssh-keygen', args, {
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return normalizePublicKey(out);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/incorrect passphrase|load failed|Passphrase/i.test(msg)) {
      throw new AppError('VALIDATION_ERROR', 'SSH private key passphrase is incorrect', 400);
    }
    throw new AppError(
      'VALIDATION_ERROR',
      `Could not read SSH private key: ${msg.slice(0, 200)}`,
      400,
    );
  } finally {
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
  }
}

/** Ensure the provided public key matches the private key (and passphrase). */
export function assertKeyPairMatch(
  privateKey: string,
  publicKey: string,
  passphrase?: string,
): string {
  const provided = normalizePublicKey(publicKey);
  if (!provided) {
    throw new AppError('VALIDATION_ERROR', 'SSH public key is required with a private key', 400);
  }
  const derived = derivePublicKeyFromPrivate(privateKey, passphrase);
  if (derived !== provided) {
    throw new AppError(
      'VALIDATION_ERROR',
      'SSH public and private keys do not form a matching pair',
      400,
    );
  }
  return provided;
}

/** Shell snippet: ensure ~/.ssh/authorized_keys contains this public key line. */
export function ensureAuthorizedKeysSnippet(publicKey: string): string {
  const line = normalizePublicKey(publicKey).replace(/'/g, `'\\''`);
  return [
    'mkdir -p "$HOME/.ssh"',
    'chmod 700 "$HOME/.ssh"',
    `touch "$HOME/.ssh/authorized_keys"`,
    'chmod 600 "$HOME/.ssh/authorized_keys"',
    `grep -qxF '${line}' "$HOME/.ssh/authorized_keys" 2>/dev/null || printf '%s\\n' '${line}' >> "$HOME/.ssh/authorized_keys"`,
  ].join(' && ');
}
