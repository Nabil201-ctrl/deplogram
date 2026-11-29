import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_NAME: z.string().default('nairacloud'),
  APP_URL: z.string().default('http://localhost:3000'),
  FRONTEND_URL: z.string().default('http://localhost:3001'),
  CORS_ORIGINS: z.string().default('http://localhost:3001,http://localhost:3003'),

  API_PORT: z.coerce.number().default(3000),
  WS_PORT: z.coerce.number().default(3002),
  API_PREFIX: z.string().default('v1'),

  DATABASE_URL: z
    .string()
    .min(1)
    .refine(
      (v) => v.startsWith('mongodb'),
      'DATABASE_URL must be a mongodb:// or mongodb+srv:// URI',
    ),
  UPSTASH_REDIS_REST_URL: z.string().optional().default(''),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional().default(''),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  REDIS_HOST: z.string().default('localhost'),
  REDIS_PORT: z.coerce.number().default(6379),
  REDIS_PASSWORD: z.string().optional().default(''),
  REDIS_TLS: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === 'true')
    .default(false),

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('7d'),

  COOKIE_DOMAIN: z.string().optional().default(''),
  COOKIE_SECURE: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === 'true')
    .default(false),
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('none'),
  COOKIE_ACCESS: z.string().default('nc_access'),
  COOKIE_REFRESH: z.string().default('nc_refresh'),
  COOKIE_CSRF: z.string().default('nc_csrf'),

  PAYSTACK_SECRET_KEY: z.string().default(''),
  PAYSTACK_PUBLIC_KEY: z.string().default(''),
  PAYSTACK_WEBHOOK_SECRET: z.string().optional().default(''),

  EMAIL_FROM: z.string().default('NairaCloud <support@nairacloud.xyz>'),
  EMAIL_PROVIDER: z.enum(['console', 'resend', 'mailtrap']).default('console'),
  RESEND_API_KEY: z.string().optional().default(''),
  MAILTRAP_API_TOKEN: z.string().optional().default(''),

  AGENT_HMAC_SECRET: z.string().min(16),

  /** Private Deplogram-to-NairaCloud service identity. Empty disables the internal platform API. */
  DEPLOGRAM_SERVICE_ID: z.string().optional().default(''),
  DEPLOGRAM_SERVICE_SECRET: z
    .string()
    .refine((value) => value.length === 0 || value.length >= 32, 'DEPLOGRAM_SERVICE_SECRET must be at least 32 characters when configured')
    .optional()
    .default(''),
  /** Single internal NairaCloud partner principal used for Deplogram wholesale compute. */
  DEPLOGRAM_PLATFORM_USER_ID: z.string().optional().default(''),
  DEPLOGRAM_PARTNER_PROGRAM_ID: z.string().optional().default(''),
  DEPLOGRAM_PLATFORM_EMAIL: z.string().email().optional().or(z.literal('')).default(''),
  DEPLOGRAM_PLATFORM_USER_ID: z.string().optional().default('deplogram-platform-user'),
  DEPLOGRAM_PARTNER_PROGRAM_ID: z.string().optional().default('deplogram-platform'),
  DEPLOGRAM_PLATFORM_EMAIL: z.string().email().optional().default('platform@deplogram.internal'),
  AGENT_MTLS_ENABLED: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === 'true')
    .default(false),

  /** Symmetric key used to encrypt one-time node SSH credentials at rest. */
  ONBOARD_ENC_KEY: z.string().optional().default(''),

  /** Base URL the node agent reports/heartbeats to (e.g. https://api.nairacloud.xyz). */
  CONTROL_PLANE_URL: z.string().optional().default(''),

  /** Vercel DNS automation for customer site hostnames. */
  VERCEL_API_TOKEN: z.string().optional().default(''),
  VERCEL_TEAM_ID: z.string().optional().default(''),
  PLATFORM_DNS_ZONE: z.string().default('nairacloud.xyz'),

  /** When true, onboarding builds the nairacloud/bootstrap:* images on the node. */
  NODE_ONBOARD_BUILD_IMAGES: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === 'true')
    .default(true),

  /** When true, onboarding installs the Falco breakout-detection stack
   *  (falco + nairacloud-watchdog) on the node. Declared here so the flag is
   *  coerced to a real boolean; an undeclared key falls through to process.env
   *  as the string "false", which never satisfies `!== false`. */
  NODE_ONBOARD_INSTALL_FALCO: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === 'true')
    .default(true),

  /** When true, a Falco install failure fails onboarding instead of being
   *  logged best-effort. Defaults to false so a missing falco bundle never
   *  blocks enrolling a node. */
  NODE_ONBOARD_FALCO_REQUIRED: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === 'true')
    .default(false),

  /** Base port the node agent should listen on. Onboarding scans from here
   *  upward when the base port is already taken on the host. */
  AGENT_PORT: z.coerce.number().int().min(1).max(65535).default(8443),

  /** How many consecutive ports to scan for a free agent port. */
  AGENT_PORT_ATTEMPTS: z.coerce.number().int().min(1).default(50),

  SENTRY_DSN: z.string().optional().default(''),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional().default(''),
  LOG_LEVEL: z.string().default('info'),

  THROTTLE_TTL_SECONDS: z.coerce.number().default(60),
  THROTTLE_LIMIT: z.coerce.number().default(60),
  AUTH_THROTTLE_LIMIT: z.coerce.number().default(10),

  GRACE_PERIOD_DAYS: z.coerce.number().default(3),
  SUSPEND_DELETE_AFTER_DAYS: z.coerce.number().default(14),

  /** When true, subscription renewals try wallet debit before saved-card charge. */
  WALLET_FIRST_RENEWAL: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === 'true')
    .default(false),

  /**
   * Pay-as-you-go platform rates (NGN). Used when a customer enables PAYG on a
   * paid plan instance. Overage is charged on renewal above the plan floor.
   */
  USAGE_RATE_CPU_NGN: z.coerce.number().min(0).default(2000),
  USAGE_RATE_RAM_GB_NGN: z.coerce.number().min(0).default(1500),
  USAGE_RATE_EGRESS_GB_NGN: z.coerce.number().min(0).default(20),
  USAGE_INCLUDED_EGRESS_GB: z.coerce.number().min(0).default(100),
  USAGE_AUTOSCALE_CPU_THRESHOLD: z.coerce.number().min(1).max(100).default(80),
  USAGE_AUTOSCALE_RAM_THRESHOLD: z.coerce.number().min(1).max(100).default(85),
  USAGE_AUTOSCALE_CPU_MAX: z.coerce.number().min(1).default(8),
  USAGE_AUTOSCALE_RAM_MB_MAX: z.coerce.number().min(256).default(16384),
  USAGE_AUTOSCALE_CPU_STEP: z.coerce.number().min(0.25).default(1),
  USAGE_AUTOSCALE_RAM_MB_STEP: z.coerce.number().min(256).default(1024),

  /** When false, log amount mismatches but still credit (ops kill-switch). Default reject. */
  WALLET_REQUIRE_AMOUNT_MATCH: z
    .union([z.boolean(), z.string()])
    .transform((v) => !(v === false || v === 'false'))
    .default(true),

  /**
   * Quarantine enforcement for falco-reported security events.
   *  - `enforce` (default): suspend the instance, stop its container, and notify
   *    the owner with the appeal window.
   *  - `dry-run`: record the event + alert admins, but DO NOT suspend the
   *    instance or notify its owner. Set this only while validating a new rule
   *    set; production runs enforce.
   */
  SECURITY_QUARANTINE_MODE: z.enum(['dry-run', 'enforce']).default('enforce'),

  GROQ_API_KEY: z.string().optional().default(''),
  GROQ_MODEL: z.string().optional().default('qwen/qwen3.8-27b'),

  // ── Customer migration ────────────────────────────────────────────────────
  /** Feature kill-switch. When false, migration endpoints return 503. */
  MIGRATION_ENABLED: z
    .union([z.boolean(), z.string()])
    .transform((v) => !(v === false || v === 'false'))
    .default(true),
  /** SSH connect/exec timeout for source servers. */
  MIGRATION_SSH_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).default(30_000),
  /** Largest single file/database archive transferred through the control plane. */
  MIGRATION_MAX_TRANSFER_BYTES: z.coerce
    .number()
    .int()
    .min(1024 * 1024)
    .default(2 * 1024 * 1024 * 1024),
  /** Temporary source credentials expire and are wiped after this window. */
  MIGRATION_CREDENTIAL_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  /** Scratch directory on the control-plane host for staged archives. */
  MIGRATION_WORK_DIR: z.string().default('/tmp/nairacloud-migrations'),
  /**
   * Allow source hosts that resolve to private/loopback/link-local addresses.
   * Only enable in controlled dev/test environments — it weakens SSRF defence.
   */
  MIGRATION_ALLOW_PRIVATE_SOURCE: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === 'true')
    .default(false),

  /**
   * Optional bootstrap CS-agent API key (raw `nc_agent_…` secret).
   * Prefer creating keys via Admin → cs-agent-keys; this env var is for initial n8n wiring.
   */
  CS_AGENT_API_KEY: z.string().optional().default(''),
});

export type Env = z.infer<typeof envSchema>;

const PLACEHOLDER_SECRETS = {
  jwt_access: 'change-me-access-secret-min-32-chars-long',
  jwt_refresh: 'change-me-refresh-secret-min-32-chars-long',
  agent_hmac: 'change-me-agent-hmac-secret-min-32',
  paystack_secret: 'sk_test_xxx',
  paystack_public: 'pk_test_xxx',
};

export function validateEnv(config: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment variables:\n${formatted}`);
  }
  const data = parsed.data;
  const warnings: string[] = [];
  if (data.JWT_ACCESS_SECRET === PLACEHOLDER_SECRETS.jwt_access) {
    warnings.push('JWT_ACCESS_SECRET matches the example default; rotate before launch.');
  }
  if (data.JWT_REFRESH_SECRET === PLACEHOLDER_SECRETS.jwt_refresh) {
    warnings.push('JWT_REFRESH_SECRET matches the example default; rotate before launch.');
  }
  if (data.AGENT_HMAC_SECRET === PLACEHOLDER_SECRETS.agent_hmac) {
    warnings.push('AGENT_HMAC_SECRET matches the example default; rotate before launch.');
  }
  if (data.PAYSTACK_SECRET_KEY === PLACEHOLDER_SECRETS.paystack_secret) {
    warnings.push(
      'PAYSTACK_SECRET_KEY matches the example default — card checkout will fail with 401 Invalid key. Set a real sk_test_/sk_live_ key.',
    );
  }
  if (data.PAYSTACK_PUBLIC_KEY === PLACEHOLDER_SECRETS.paystack_public) {
    warnings.push(
      'PAYSTACK_PUBLIC_KEY matches the example default — the Paystack checkout popup cannot be shown until it is set.',
    );
  }
  if (warnings.length > 0) {
    console.warn(`⚠️  Environment secret warnings (rotate before launch):`);
    for (const w of warnings) console.warn(`  - ${w}`);
  }
  return data;
}

export function corsOrigins(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
