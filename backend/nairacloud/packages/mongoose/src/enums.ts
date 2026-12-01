export const Role = {
  CUSTOMER: 'CUSTOMER',
  ADMIN: 'ADMIN',
  SUPPORT: 'SUPPORT',
  PARTNER: 'PARTNER',
} as const;
export type Role = (typeof Role)[keyof typeof Role];

export const UserStatus = {
  PENDING_VERIFICATION: 'PENDING_VERIFICATION',
  ACTIVE: 'ACTIVE',
  SUSPENDED: 'SUSPENDED',
  TERMINATED: 'TERMINATED',
  DELETED: 'DELETED',
} as const;
export type UserStatus = (typeof UserStatus)[keyof typeof UserStatus];

export const PlanStatus = {
  ACTIVE: 'ACTIVE',
  LIMITED: 'LIMITED',
  DISABLED: 'DISABLED',
} as const;
export type PlanStatus = (typeof PlanStatus)[keyof typeof PlanStatus];

export const NodeStatus = {
  ONLINE: 'ONLINE',
  DEGRADED: 'DEGRADED',
  DRAINING: 'DRAINING',
  OFFLINE: 'OFFLINE',
  MAINTENANCE: 'MAINTENANCE',
  PROVISIONING: 'PROVISIONING',
  FAILED: 'FAILED',
} as const;
export type NodeStatus = (typeof NodeStatus)[keyof typeof NodeStatus];

export const InstanceStatus = {
  CREATING: 'CREATING',
  WAITLISTED: 'WAITLISTED',
  BOOTING: 'BOOTING',
  RUNNING: 'RUNNING',
  STOPPING: 'STOPPING',
  STOPPED: 'STOPPED',
  REBUILDING: 'REBUILDING',
  RESTARTING: 'RESTARTING',
  DEGRADED: 'DEGRADED',
  ERROR: 'ERROR',
  DELETING: 'DELETING',
  DELETED: 'DELETED',
  SUSPENDED: 'SUSPENDED',
} as const;
export type InstanceStatus = (typeof InstanceStatus)[keyof typeof InstanceStatus];

export const SubStatus = {
  ACTIVE: 'ACTIVE',
  GRACE: 'GRACE',
  SUSPENDED: 'SUSPENDED',
  CANCELLED: 'CANCELLED',
} as const;
export type SubStatus = (typeof SubStatus)[keyof typeof SubStatus];

export const PaymentStatus = {
  PENDING: 'PENDING',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
} as const;
export type PaymentStatus = (typeof PaymentStatus)[keyof typeof PaymentStatus];

export const InvoiceStatus = {
  PAID: 'PAID',
  DUE: 'DUE',
  FAILED: 'FAILED',
  VOID: 'VOID',
} as const;
export type InvoiceStatus = (typeof InvoiceStatus)[keyof typeof InvoiceStatus];

export const OrgMemberRole = {
  owner: 'owner',
  member: 'member',
} as const;
export type OrgMemberRole = (typeof OrgMemberRole)[keyof typeof OrgMemberRole];

export const AgentJobStatus = {
  PENDING: 'PENDING',
  ACKED: 'ACKED',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
} as const;
export type AgentJobStatus = (typeof AgentJobStatus)[keyof typeof AgentJobStatus];

export const AbuseStatus = {
  OPEN: 'OPEN',
  RESOLVED: 'RESOLVED',
  DISMISSED: 'DISMISSED',
} as const;
export type AbuseStatus = (typeof AbuseStatus)[keyof typeof AbuseStatus];

export const WalletTxnType = {
  CREDIT: 'CREDIT',
  DEBIT: 'DEBIT',
} as const;
export type WalletTxnType = (typeof WalletTxnType)[keyof typeof WalletTxnType];

export const WalletTxnStatus = {
  PENDING: 'PENDING',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
} as const;
export type WalletTxnStatus = (typeof WalletTxnStatus)[keyof typeof WalletTxnStatus];

export const ReferralStatus = {
  PENDING: 'PENDING',
  PAID_OUT: 'PAID_OUT',
  CANCELLED: 'CANCELLED',
} as const;
export type ReferralStatus = (typeof ReferralStatus)[keyof typeof ReferralStatus];

export const ClusterStatus = {
  PROVISIONING: 'PROVISIONING',
  RUNNING: 'RUNNING',
  STOPPED: 'STOPPED',
  FAILED: 'FAILED',
  DELETING: 'DELETING',
  DELETED: 'DELETED',
} as const;
export type ClusterStatus = (typeof ClusterStatus)[keyof typeof ClusterStatus];

export const BackupStatus = {
  PENDING: 'PENDING',
  RUNNING: 'RUNNING',
  UPLOADING: 'UPLOADING',
  READY: 'READY',
  FAILED: 'FAILED',
} as const;
export type BackupStatus = (typeof BackupStatus)[keyof typeof BackupStatus];

// ── Migration ────────────────────────────────────────────────────────────────

export const MigrationStatus = {
  DRAFT: 'DRAFT',
  DISCOVERING: 'DISCOVERING',
  DISCOVERED: 'DISCOVERED',
  ASSESSING: 'ASSESSING',
  ASSESSED: 'ASSESSED',
  AWAITING_APPROVAL: 'AWAITING_APPROVAL',
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  AWAITING_VERIFICATION: 'AWAITING_VERIFICATION',
  CUTOVER_PENDING: 'CUTOVER_PENDING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELED: 'CANCELED',
  ROLLED_BACK: 'ROLLED_BACK',
} as const;
export type MigrationStatus = (typeof MigrationStatus)[keyof typeof MigrationStatus];

/** Ordered stages of a migration. Persisted so a job can resume after a crash. */
export const MigrationStage = {
  CONNECT: 'connect',
  DISCOVERY: 'discovery',
  MANIFEST: 'manifest',
  COMPATIBILITY: 'compatibility',
  APPROVAL: 'approval',
  PROVISION_DESTINATION: 'provision_destination',
  BACKUP_SOURCE: 'backup_source',
  TRANSFER_FILES: 'transfer_files',
  TRANSFER_DATABASES: 'transfer_databases',
  RESTORE_DATABASES: 'restore_databases',
  RECREATE_ENV: 'recreate_env',
  INSTALL_DEPENDENCIES: 'install_dependencies',
  RECREATE_SERVICES: 'recreate_services',
  CONFIGURE_NETWORKING: 'configure_networking',
  HEALTH_CHECKS: 'health_checks',
  VERIFICATION: 'verification',
  CUTOVER: 'cutover',
  COMPLETE: 'complete',
} as const;
export type MigrationStage = (typeof MigrationStage)[keyof typeof MigrationStage];

/** Ordered list used by the executor and progress calculation. */
export const MIGRATION_STAGE_ORDER: MigrationStage[] = [
  MigrationStage.CONNECT,
  MigrationStage.DISCOVERY,
  MigrationStage.MANIFEST,
  MigrationStage.COMPATIBILITY,
  MigrationStage.APPROVAL,
  MigrationStage.PROVISION_DESTINATION,
  MigrationStage.BACKUP_SOURCE,
  MigrationStage.TRANSFER_FILES,
  MigrationStage.TRANSFER_DATABASES,
  MigrationStage.RESTORE_DATABASES,
  MigrationStage.RECREATE_ENV,
  MigrationStage.INSTALL_DEPENDENCIES,
  MigrationStage.RECREATE_SERVICES,
  MigrationStage.CONFIGURE_NETWORKING,
  MigrationStage.HEALTH_CHECKS,
  MigrationStage.VERIFICATION,
  MigrationStage.CUTOVER,
  MigrationStage.COMPLETE,
];

export const MigrationTaskStatus = {
  PENDING: 'PENDING',
  RUNNING: 'RUNNING',
  SUCCEEDED: 'SUCCEEDED',
  FAILED: 'FAILED',
  SKIPPED: 'SKIPPED',
} as const;
export type MigrationTaskStatus = (typeof MigrationTaskStatus)[keyof typeof MigrationTaskStatus];

export const MigrationCompatibility = {
  READY: 'READY',
  REQUIRES_INPUT: 'REQUIRES_INPUT',
  MANUAL: 'MANUAL',
  UNSUPPORTED: 'UNSUPPORTED',
} as const;
export type MigrationCompatibility =
  (typeof MigrationCompatibility)[keyof typeof MigrationCompatibility];

export const MigrationCredentialKind = {
  SSH_KEY: 'ssh-key',
  SSH_PASSWORD: 'ssh-password',
  DATABASE: 'database',
} as const;
export type MigrationCredentialKind =
  (typeof MigrationCredentialKind)[keyof typeof MigrationCredentialKind];

export const MigrationLogLevel = {
  INFO: 'info',
  WARN: 'warn',
  ERROR: 'error',
} as const;
export type MigrationLogLevel = (typeof MigrationLogLevel)[keyof typeof MigrationLogLevel];

export const LegalDocumentType = {
  TERMS: 'terms',
  PRIVACY: 'privacy',
  COOKIES: 'cookies',
  ACCEPTABLE_USE: 'acceptable-use',
  DPA: 'dpa',
} as const;
export type LegalDocumentType = (typeof LegalDocumentType)[keyof typeof LegalDocumentType];

export const LegalAcceptanceMethod = {
  SIGNUP: 'signup',
  LOGIN: 'login',
  SETTINGS: 'settings',
  FORCED: 'forced',
  API: 'api',
} as const;
export type LegalAcceptanceMethod =
  (typeof LegalAcceptanceMethod)[keyof typeof LegalAcceptanceMethod];

export const DataSubjectRequestType = {
  ACCESS: 'access',
  RECTIFICATION: 'rectification',
  ERASURE: 'erasure',
  PORTABILITY: 'portability',
  RESTRICTION: 'restriction',
  OBJECTION: 'objection',
  WITHDRAW_CONSENT: 'withdraw-consent',
} as const;
export type DataSubjectRequestType =
  (typeof DataSubjectRequestType)[keyof typeof DataSubjectRequestType];

export const DataSubjectRequestStatus = {
  PENDING: 'pending',
  VERIFYING: 'verifying',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
} as const;
export type DataSubjectRequestStatus =
  (typeof DataSubjectRequestStatus)[keyof typeof DataSubjectRequestStatus];

export const BreachSeverity = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  CRITICAL: 'critical',
} as const;
export type BreachSeverity = (typeof BreachSeverity)[keyof typeof BreachSeverity];

export const BreachStatus = {
  DETECTED: 'detected',
  CONTAINED: 'contained',
  INVESTIGATING: 'investigating',
  NOTIFIED_DPA: 'notified-dpa',
  NOTIFIED_USERS: 'notified-users',
  RESOLVED: 'resolved',
} as const;
export type BreachStatus = (typeof BreachStatus)[keyof typeof BreachStatus];

export const LegalAuditEventType = {
  TERMS_ACCEPTED: 'terms_accepted',
  PRIVACY_ACCEPTED: 'privacy_accepted',
  COOKIES_ACCEPTED: 'cookies_accepted',
  COOKIES_WITHDRAWN: 'cookies_withdrawn',
  DSAR_SUBMITTED: 'dsar_submitted',
  DSAR_VERIFIED: 'dsar_verified',
  DSAR_COMPLETED: 'dsar_completed',
  DSAR_REJECTED: 'dsar_rejected',
  BREACH_DETECTED: 'breach_detected',
  BREACH_NOTIFIED_DPA: 'breach_notified_dpa',
  BREACH_NOTIFIED_USERS: 'breach_notified_users',
  BREACH_RESOLVED: 'breach_resolved',
  SUBPROCESSOR_ADDED: 'subprocessor_added',
  SUBPROCESSOR_REMOVED: 'subprocessor_removed',
  SUBPROCESSOR_OBJECTION: 'subprocessor_objection',
  LEGAL_VERSION_CHANGED: 'legal_version_changed',
  DATA_EXPORTED: 'data_exported',
  DATA_DELETED: 'data_deleted',
  RECTIFICATION_REQUESTED: 'rectification_requested',
  RESTRICTION_REQUESTED: 'restriction_requested',
  OBJECTION_PROCESSED: 'objection_processed',
} as const;
export type LegalAuditEventType = (typeof LegalAuditEventType)[keyof typeof LegalAuditEventType];

export const DomainRequestStatus = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
} as const;
export type DomainRequestStatus =
  (typeof DomainRequestStatus)[keyof typeof DomainRequestStatus];
