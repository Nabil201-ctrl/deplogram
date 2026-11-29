/**
 * Redact secrets from discovery command strings before they are persisted in
 * manifests or sent to enrichment models.
 */

const SECRET_PATTERNS: RegExp[] = [
  /(password|passwd|pwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|auth|credential)\s*[=:]\s*([^\s;'"]+)/gi,
  /(mysql|postgres|postgresql|mongo|mongodb|redis|amqp|https?):\/\/([^:\s]+):([^@\s]+)@/gi,
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
];

/** Replace credential-looking substrings with `[REDACTED]`. */
export function sanitizeDiscoveryText(input: string, maxLen = 500): string {
  let out = String(input ?? '');
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, ...args) => {
      // URL user:pass@ → keep scheme://user:[REDACTED]@
      if (/:\/\//.test(match) && args.length >= 3 && typeof args[2] === 'string') {
        return match.replace(`:${args[2]}@`, ':[REDACTED]@');
      }
      if (/[=:]/.test(match) && !/:\/\//.test(match)) {
        const sep = match.includes('=') ? '=' : ':';
        const key = match.split(/[=:]/)[0];
        return `${key}${sep}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  if (out.length > maxLen) out = `${out.slice(0, maxLen)}…`;
  return out;
}
