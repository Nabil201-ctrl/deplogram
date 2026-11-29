import { createHmac, randomBytes } from 'crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Base32 (RFC 4648) decode — used to turn a stored TOTP secret back into bytes.
 * Tolerant of padding and lowercase. Non-alphabet characters are ignored.
 */
function base32ToBytes(b32: string): Buffer {
  const upper = b32.toUpperCase().replace(/=+$/, '');
  let bits = 0;
  let acc = 0;
  const bytes: number[] = [];
  for (const ch of upper) {
    const val = BASE32_ALPHABET.indexOf(ch);
    if (val < 0) continue;
    acc = (acc << 5) | val;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

/** Base32 (RFC 4648) encode — inverse of base32ToBytes. */
function bytesToBase32(buf: Buffer): string {
  let acc = 0;
  let bits = 0;
  let out = '';
  for (const byte of buf) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(acc >>> bits) & 0x1f];
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(acc << (5 - bits)) & 0x1f];
  while (out.length % 8 !== 0) out += '=';
  return out;
}

/**
 * Generate a new random TOTP secret encoded as base32 (RFC 4648), suitable for
 * a QR `otpauth://` URI.
 */
export function generateMfaSecret(): string {
  return bytesToBase32(randomBytes(20));
}

const EPOCH = 30; // seconds per TOTP step

function counterForTime(time: number): number {
  return Math.floor(time / EPOCH);
}

/**
 * RFC 6238 TOTP code (6 digits) for the given base32 secret.
 *
 * @param secret  base32-encoded TOTP secret
 * @param step     number of 30-second steps to shift (negative = past, positive = future)
 * @param now      optional reference time in ms (defaults to Date.now())
 */
export function totpCodeAt(secret: string, step = 0, now: number = Date.now()): string {
  const key = base32ToBytes(secret);
  if (key.length === 0) {
    throw new Error('Invalid TOTP secret');
  }
  const counter = counterForTime((now + step * EPOCH * 1000) / 1000);
  const buf = Buffer.alloc(8, 0);
  buf.writeUInt32BE(Math.floor(counter / 0x1_0000_0000) * 0x1_0000_0000, 0); // high 32 bits (usually 0)
  buf.writeUInt32BE(counter >>> 0, 4); // low 32 bits
  const mac = createHmac('sha1', key).update(buf).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const code = mac.readUInt32BE(offset) & 0x7fffffff;
  return (code % 1_000_000).toString().padStart(6, '0');
}

/**
 * Verify a TOTP code against the secret, accepting a configurable tolerance
 * window (default ±1 step = ±30s on each side).
 */
export function verifyTotpCode(
  secret: string,
  token: string,
  tolerance = 1,
  now: number = Date.now(),
): boolean {
  if (!token || token.length !== 6) return false;
  for (let i = -tolerance; i <= tolerance; i += 1) {
    if (timingSafeEqualOtp(token, totpCodeAt(secret, i, now))) return true;
  }
  return false;
}

function timingSafeEqualOtp(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  let diff = 0;
  for (let i = 0; i < ba.length; i += 1) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

/** Build an `otpauth://` URI for QR encoders (Google Authenticator / Authy). */
export function mfaOtpAuthUri(secret: string, label: string, issuer = 'NairaCloud'): string {
  const params = `secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${EPOCH}`;
  return `otpauth://totp/${encodeURIComponent(label)}?${params}`;
}
