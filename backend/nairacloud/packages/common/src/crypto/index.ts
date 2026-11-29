import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'crypto';

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function hmacSha256Hex(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export function hmacSha512Hex(secret: string, payload: string | Buffer): string {
  return createHmac('sha512', secret).update(payload).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('hex');
}

export function randomOtp(digits = 6): string {
  const n = randomBytes(4).readUInt32BE(0) % 10 ** digits;
  return n.toString().padStart(digits, '0');
}

/**
 * Generate a strong, human-retrievable root password: mixes case, digits and
 * two symbol families so it survives most complexity policies.
 */
export function randomPassword(length = 20): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*';
  const all = upper + lower + digits;
  const budget = length - 4;
  const chars = [
    upper[randomBytes(1).readUInt8(0) % upper.length],
    lower[randomBytes(1).readUInt8(0) % lower.length],
    digits[randomBytes(1).readUInt8(0) % digits.length],
    symbols[randomBytes(1).readUInt8(0) % symbols.length],
  ];
  const bytes = randomBytes(budget);
  for (let i = 0; i < budget; i += 1) {
    if (i > 0 && i % 7 === 0) {
      chars.push(symbols[bytes[i] % symbols.length]);
    } else {
      chars.push(all[bytes[i] % all.length]);
    }
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomBytes(1).readUInt8(0) % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) {
    return false;
  }
  return timingSafeEqual(ba, bb);
}

export function sshFingerprint(publicKey: string): string {
  const parts = publicKey.trim().split(/\s+/);
  const b64 = parts[1] ?? parts[0];
  const key = Buffer.from(b64, 'base64');
  const digest = createHash('sha256').update(key).digest();
  return `SHA256:${digest.toString('base64').replace(/=+$/, '')}`;
}

export * from './totp';

const AES_ALGO = 'aes-256-gcm';

const AES_VERSION = 'v1';

/** Derive a fixed-width key from any passphrase (ONBOARD_ENC_KEY). */
function aesKey(passphrase: string): Buffer {
  return createHash('sha256').update(passphrase).digest();
}

/**
 * Symmetric AES-256-GCM encryption. Output format:
 *   v1.<iv-base64>.<authTagBase64+	ciphertextBase64>
 * Throws if the passphrase is empty.
 */
export function aes256GcmEncrypt(plaintext: string, passphrase: string): string {
  if (!passphrase) {
    throw new Error('aes256GcmEncrypt requires a non-empty passphrase');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv(AES_ALGO, aesKey(passphrase), iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${AES_VERSION}.${iv.toString('base64')}.${Buffer.concat([tag, ct]).toString('base64')}`;
}

/** Reverse of aes256GcmEncrypt. Throws on tampered/malformed payload. */
export function aes256GcmDecrypt(payload: string, passphrase: string): string {
  if (!passphrase) {
    throw new Error('aes256GcmDecrypt requires a non-empty passphrase');
  }
  const [version, ivB64, dataB64] = String(payload).split('.');
  if (version !== AES_VERSION || !ivB64 || !dataB64) {
    throw new Error('Invalid encrypted payload format');
  }
  const iv = Buffer.from(ivB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');
  const tag = data.subarray(0, 16);
  const ct = data.subarray(16);
  const decipher = createDecipheriv(AES_ALGO, aesKey(passphrase), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
