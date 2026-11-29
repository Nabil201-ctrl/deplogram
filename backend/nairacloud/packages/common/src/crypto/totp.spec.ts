import { createHmac } from 'crypto';
import { generateMfaSecret, totpCodeAt, verifyTotpCode } from './totp';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function toBase32(buf: Buffer): string {
  let acc = 0;
  let bits = 0;
  let out = '';
  for (const byte of buf) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(acc >>> bits) & 0x1f];
    }
  }
  if (bits > 0) out += B32[(acc << (5 - bits)) & 0x1f];
  while (out.length % 8 !== 0) out += '=';
  return out;
}

/** Independent RFC 4226 HOTP computation (SHA-1) for cross-checking. */
function hotp(seed: Buffer, counter: number): string {
  const buf = Buffer.alloc(8, 0);
  buf.writeBigUInt64BE(BigInt(counter >>> 0), 0);
  const mac = createHmac('sha1', seed).update(buf).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const code = mac.readUInt32BE(offset) & 0x7fffffff;
  return (code % 1_000_000).toString().padStart(6, '0');
}

const RFC_SEED = Buffer.from('12345678901234567890', 'ascii'); // 20-byte RFC test seed
const SECRET = toBase32(RFC_SEED);
const FIXED_NOW = 1_700_000_000_000; // arbitrary fixed time
const FIXED_COUNTER = Math.floor(FIXED_NOW / (30 * 1000));

describe('totp', () => {
  it('generates a valid base32 secret', () => {
    expect(SECRET).toMatch(/^[A-Z2-7]+=*$/);
    const s = generateMfaSecret();
    expect(s).toMatch(/^[A-Z2-7]+$/);
    expect(s.length).toBe(32);
  });

  it('produces a 6-digit numeric code', () => {
    const code = totpCodeAt(SECRET, 0, FIXED_NOW);
    expect(code).toMatch(/^\d{6}$/);
  });

  it('matches an independent RFC 4226 HOTP at a fixed time', () => {
    expect(totpCodeAt(SECRET, 0, FIXED_NOW)).toBe(hotp(RFC_SEED, FIXED_COUNTER));
  });

  it('matches HOTP at counter 0 (time 0)', () => {
    expect(totpCodeAt(SECRET, 0, 0)).toBe(hotp(RFC_SEED, 0));
  });

  it('accepts its own code within the tolerance window', () => {
    const code = totpCodeAt(SECRET, 0, FIXED_NOW);
    expect(verifyTotpCode(SECRET, code, 1, FIXED_NOW)).toBe(true);
  });

  it('validates codes from adjacent time steps within tolerance', () => {
    const next = totpCodeAt(SECRET, 1, FIXED_NOW);
    expect(verifyTotpCode(SECRET, next, 1, FIXED_NOW)).toBe(true);
  });

  it('rejects an incorrect code', () => {
    const correct = totpCodeAt(SECRET, 0, FIXED_NOW);
    let wrong = '000000';
    if (wrong === correct) wrong = '000001';
    expect(verifyTotpCode(SECRET, wrong, 0)).toBe(false);
  });

  it('rejects malformed input', () => {
    expect(verifyTotpCode(SECRET, '', 0)).toBe(false);
    expect(verifyTotpCode(SECRET, '123', 0)).toBe(false);
    expect(() => totpCodeAt('!!!', 0)).toThrow();
  });
});
