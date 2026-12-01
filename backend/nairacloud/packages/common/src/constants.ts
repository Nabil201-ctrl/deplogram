export const API_PREFIX = 'v1';

export const COOKIE = {
  ACCESS: 'nc_access',
  REFRESH: 'nc_refresh',
  CSRF: 'nc_csrf',
} as const;

export const REDIS_KEYS = {
  emailOtp: (email: string) => `otp:email:${email.toLowerCase()}`,
  emailOtpAttempts: (email: string) => `otp:attempts:${email.toLowerCase()}`,
  emailVerify: (token: string) => `verify:email:${token}`,
  emailVerifyAttempts: (email: string) => `verify:attempts:${email.toLowerCase()}`,
  loginAttemptsEmail: (email: string) => `login:attempts:email:${email.toLowerCase()}`,
  loginAttemptsIp: (ip: string) => `login:attempts:ip:${ip}`,
  signupIp: (ip: string) => `signup:ip:${ip}`,
  passwordReset: (token: string) => `pwdreset:${token}`,
  webhookLock: (reference: string) => `lock:webhook:${reference}`,
  idempotent: (key: string) => `idem:${key}`,
  consoleToken: (token: string) => `console:token:${token}`,
  identitySession: (sessionId: string) => `identity:session:${sessionId}`,
  identityOtp: (email: string) => `identity:otp:${email.toLowerCase()}`,
  identityOtpAttempts: (email: string) => `identity:otp:attempts:${email.toLowerCase()}`,
  mfaAttempts: (userId: string) => `mfa:attempts:${userId}`,
  statusPage: 'cache:public:status',
  publicStats: 'cache:public:stats',
  adminOverview: 'cache:admin:overview',
  csrf: (userId: string) => `csrf:${userId}`,
  instanceUsageAlert: (userId: string) => `usage:alert:${userId}`,
  port: (hostPort: string) => `port:${hostPort}`,
} as const;

export const QUEUES = {
  PROVISIONING: 'provisioning',
  BILLING_WEBHOOKS: 'billing.webhooks',
  BILLING: 'billing',
  SUBSCRIPTION_CRON: 'subscription.cron',
  NOTIFICATIONS: 'notifications',
  METRICS_ROLLUP: 'metrics.rollup',
  NODE_HEARTBEAT_WATCHDOG: 'node.heartbeat.watchdog',
  NODE_ONBOARDING: 'node.onboarding',
  ABUSE: 'abuse',
  SUPPORT: 'support',
  BUILDS: 'builds',
  CLUSTERS: 'clusters',
  BACKUPS: 'backups',
  MIGRATIONS: 'migrations',
  NAMESPACE_CLEANUP: 'namespace.cleanup',
} as const;

export const JOBS = {
  PROVISION_INSTANCE: 'provision-instance',
  DELETE_INSTANCE: 'delete-instance',
  REBUILD_INSTANCE: 'rebuild-instance',
  LIFECYCLE_SWEEP: 'lifecycle-sweep',
  SEND_EMAIL: 'send-email',
  SEND_IN_APP: 'send-in-app',
  PROCESS_WEBHOOK: 'process-webhook',
  ROLLUP_METRICS: 'rollup-metrics',
  HEARTBEAT_WATCHDOG: 'heartbeat-watchdog',
  WAITLIST_SWEEP: 'waitlist-sweep',
  CREATING_SWEEP: 'creating-sweep',
  DELETING_SWEEP: 'deleting-sweep',
  EXPIRE_WALLET_PENDING: 'expire-wallet-pending',
  NODE_ONBOARD: 'node-onboard',
  ABUSE_SCAN: 'abuse-scan',
  TERMINATION_SWEEP: 'termination-sweep',
  QUARANTINE_SWEEP: 'quarantine-sweep',
  SLA_CHECK: 'sla-check',
  SLA_BREACH_ALERT: 'sla-breach-alert',
  AUTO_ASSIGN_TICKET: 'auto-assign-ticket',
  BUILD_RUN: 'build-run',
  DEPLOY_RELEASE: 'deplogram-release-deploy',
  RECOVER_PENDING_RELEASES: 'recover-pending-deplogram-releases',
  RECONCILE_RUNNING_RELEASES: 'reconcile-running-deplogram-releases',
  PAYMENT_RECONCILE: 'payment-reconcile',
  VERIFY_PAYMENT: 'verify-payment',
  CLUSTER_PROVISION: 'cluster-provision',
  BACKUP_INSTANCE: 'backup-instance',
  RESTORE_BACKUP: 'restore-backup',
  AUTO_BACKUP_SWEEP: 'auto-backup-sweep',
  MIGRATION_DISCOVER: 'migration-discover',
  MIGRATION_EXECUTE: 'migration-execute',
  NAMESPACE_CLEANUP: 'namespace-cleanup',
} as const;

/** Migration limits (overridable via env). */
export const MIGRATION_DEFAULTS = {
  credentialTtlHours: 24,
  maxTransferBytes: 2 * 1024 * 1024 * 1024,
  sshTimeoutMs: 30_000,
  maxLogLines: 500,
} as const;

/** Max retained manual backups per instance (oldest READY/FAILED pruned on create). */
export const MAX_INSTANCE_BACKUPS = 3;

/** Weekly auto-backup add-on: ₦/month per instance; retain one auto backup. */
export const AUTO_BACKUP_PRICE_NGN = 1500;
export const MAX_AUTO_INSTANCE_BACKUPS = 1;

/** Pending wallet funding older than this is marked FAILED (expired). */
export const WALLET_PENDING_EXPIRY_HOURS = 24;

export const ALLOWED_IMAGES = ['ubuntu-22.04', 'ubuntu-24.04', 'debian-12', 'almalinux-9'] as const;

/**
 * App images the instance API accepts. Each slug mirrors an `App.slug` in the
 * marketplace catalog (see scripts/seed-paas.ts). Kept in lockstep with the
 * seeded apps so an app can never be requested without a catalog entry.
 */
export const ALLOWED_APP_IMAGES = [
  'chatwoot',
  'n8n',
  'wordpress',
  'nextcloud',
  'mattermost',
  'gitea',
  'appwrite',
  'supabase',
  'jenkins',
  'plane',
  'rakazo',
] as const;

export const ALL_IMAGES = [...ALLOWED_IMAGES, ...ALLOWED_APP_IMAGES] as const;

/**
 * Referrer reward, credited to the referrer's wallet. It is paid once the
 * customer they referred has actually *bought* from us (their first paid
 * instance purchase) — signing up alone pays nothing.
 */
export const REFERRAL_BONUS_NGN = 500;
export const REFERRAL_CODE_LENGTH = 8;

/** Minimum Paystack wallet top-up in whole Naira (aligns with dashboard UI). */
export const MIN_WALLET_FUND_NGN = 1000;

export const SUPPORT_CATEGORIES = ['billing', 'technical', 'network', 'abuse', 'account'] as const;

export const INCIDENT_COMPONENTS = [
  'control-plane',
  'api',
  'payments',
  'compute',
  'networking',
  'dashboard',
] as const;

export const INCIDENT_STATUSES = ['investigating', 'identified', 'monitoring', 'resolved'] as const;

export const OTP_TTL_SECONDS = 10 * 60;
export const OTP_MAX_ATTEMPTS = 5;
export const LOGIN_MAX_ATTEMPTS = 8;
export const LOGIN_LOCK_SECONDS = 15 * 60;
/**
 * How long a console subscribe token stays valid. It is fetched over HTTP
 * (where the SPA can silently rotate the session) and presented once per
 * socket connect, so it must comfortably outlive a reconnect cycle. 60s was
 * too short: any reconnect more than a minute after page load re-subscribed
 * with a dead token and the console died with "Console token expired".
 */
export const CONSOLE_TOKEN_TTL_SECONDS = 15 * 60;
export const STATUS_CACHE_TTL_SECONDS = 30;

export const WS_EVENTS = {
  PING: 'ping',
  PONG: 'pong',
  INSTANCE_STATUS_CHANGED: 'instance.status.changed',
  INSTANCE_PROVISIONING_PROGRESS: 'instance.provisioning.progress',
  NODE_STATUS_CHANGED: 'node.status.changed',
  ALERT_NEW: 'alert.new',
  CONSOLE_SUBSCRIBE: 'console.subscribe',
  CONSOLE_DATA: 'console.data',
  CONSOLE_INPUT: 'console.input',
  CONSOLE_RESIZE: 'console.resize',
} as const;

export const SLA_CONFIG = {
  low: { firstResponseHours: 24, resolutionHours: 72 },
  normal: { firstResponseHours: 8, resolutionHours: 24 },
  high: { firstResponseHours: 4, resolutionHours: 12 },
  urgent: { firstResponseHours: 1, resolutionHours: 4 },
} as const;

export const SUPPORT_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
