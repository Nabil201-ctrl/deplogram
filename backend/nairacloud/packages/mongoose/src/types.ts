import {
  AbuseStatus,
  AgentJobStatus,
  ClusterStatus,
  InstanceStatus,
  InvoiceStatus,
  NodeStatus,
  OrgMemberRole,
  PaymentStatus,
  PlanStatus,
  ReferralStatus,
  Role,
  SubStatus,
  UserStatus,
} from './enums';

export interface User {
  id: string;
  email: string;
  passwordHash: string;
  name?: string | null;
  role: Role;
  status: UserStatus;
  emailVerifiedAt?: Date | null;
  twoFactorEnabled: boolean;
  twoFactorSecret?: string | null;
  lastLoginAt?: Date | null;
  lastLoginIp?: string | null;
  referredByUserId?: string | null;
  deletedAt?: Date | null;
  terminatedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RefreshToken {
  id: string;
  userId: string;
  hashedToken: string;
  expiresAt: Date;
  revokedAt?: Date | null;
  userAgent?: string | null;
  ip?: string | null;
  createdAt: Date;
}

export interface Organization {
  id: string;
  name: string;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrganizationMember {
  id: string;
  organizationId: string;
  userId: string;
  role: OrgMemberRole;
  createdAt: Date;
}

export interface Workspace {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  createdBy: string;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface SshKey {
  id: string;
  userId: string;
  name: string;
  publicKey: string;
  fingerprint: string;
  createdAt: Date;
}

export interface ApiKey {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  hashedKey: string;
  lastUsedAt?: Date | null;
  revokedAt?: Date | null;
  createdAt: Date;
}

export interface Plan {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  cpu: number;
  ramMb: number;
  storageGb: number;
  priceNgn: number;
  /** Usage-aware pricing (0 = dimension not metered). */
  includedActiveUsers?: number;
  perActiveUserNgn?: number;
  includedTrafficGb?: number;
  perTrafficGbNgn?: number;
  perExtraCpuNgn?: number;
  perExtraRamGbNgn?: number;
  perExtraStorageGbNgn?: number;
  status: PlanStatus;
  sortOrder: number;
  capSet?: 'minimal' | 'docker' | 'full' | string;
  dedicated?: boolean;
  /** When unset, dedicated → manual and shared → automatic at read time. */
  allocationMode?: 'automatic' | 'manual' | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Node {
  id: string;
  name: string;
  provider: string;
  region: string;
  hostname?: string | null;
  agentVersion?: string | null;
  ip?: string | null;
  /** Public IPv6 address of the node, if any. */
  ipv6?: string | null;
  agentUrl?: string | null;
  agentHmacSecret?: string | null;
  sshUser?: string | null;
  sshPort?: number | null;
  sshPasswordEnc?: string | null;
  sshKeyPrivateEnc?: string | null;
  sshKeyPublic?: string | null;
  sshKeyPassphraseEnc?: string | null;
  onboardError?: string | null;
  onboardedAt?: Date | null;
  totalCpu: number;
  totalRamMb: number;
  totalStorageGb: number;
  reservedCpu: number;
  reservedRamMb: number;
  reservedStorageGb: number;
  sellPlan?: any;
  allocatedCpu: number;
  allocatedRamMb: number;
  allocatedStorageGb: number;
  commandLog?: any;
  status: NodeStatus;
  isPrivate?: boolean;
  /** When isPrivate, only these user IDs may be auto-scheduled onto the node. */
  privateAllowUserIds?: string[];
  /** Administrative purpose label for the node. */
  purpose?: 'public' | 'partner' | 'private' | 'dedicated';
  /**
   * When true, only docker/full clusters land here.
   * When false, only minimal (no nested Docker) clusters.
   */
  allowsContainerization?: boolean;
  lastHeartbeatAt?: Date | null;
  lastHeartbeatMeta?: any;
  createdAt: Date;
  updatedAt: Date;
}

export interface Instance {
  id: string;
  userId: string;
  organizationId: string;
  workspaceId?: string | null;
  nodeId?: string | null;
  planId: string;
  hostname: string;
  ip?: string | null;
  sshPort?: number | null;
  image: string;
  customDomains?: string[];
  webOriginPort?: number;
  routes?: Array<{ label: string; originPort: number; customDomains?: string[] }>;
  deplogramProjectId?: string | null;
  deplogramActiveReleaseId?: string | null;
  deplogramActiveReleasePort?: number | null;
  deplogramPendingReleaseId?: string | null;
  sshKeyId?: string | null;
  authMethod?: 'ssh-key' | 'password';
  rootPasswordEnc?: string | null;
  status: InstanceStatus;
  providerRef?: string | null;
  errorMessage?: string | null;
  autoRenew: boolean;
  /** Opt-in pay-as-you-go (autoscaling + .env overage rates). */
  payAsYouGoEnabled?: boolean;
  /** Opt-in weekly auto-backup add-on (₦1500/mo, retain 1). */
  autoBackupEnabled?: boolean;
  /** Monthly active users reported for metered billing. */
  activeUsersCount?: number;
  activeUsersUpdatedAt?: Date | null;
  /** Rank-up / autoscale size above the plan (optional). */
  allocatedCpu?: number | null;
  allocatedRamMb?: number | null;
  allocatedStorageGb?: number | null;
  /** Customer-supplied app secrets / dependency values, AES-256-GCM encrypted. */
  envEnc?: Record<string, string> | null;
  /** Dependency keys NairaCloud provisions for the customer (billed extra). */
  managedServices?: string[];
  /** USD/month added by managed dependencies, on top of the plan price. */
  monthlyExtraUsd?: number;
  /**
   * Marketplace app on this cluster. Null = empty cluster.
   * Public app URL uses short `installId` as the route label.
   */
  installedApp?: {
    slug: string;
    name?: string | null;
    installId: string;
    routeLabel: string;
    originPort: number;
    installedAt?: Date | null;
  } | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date | null;
}

export interface WaitlistEntry {
  id: string;
  userId: string;
  instanceId: string;
  planId: string;
  status: string;
  createdAt: Date;
  fulfilledAt?: Date | null;
}

export interface AgentJob {
  id: string;
  nodeId: string;
  instanceId?: string | null;
  type: string;
  payload: any;
  status: AgentJobStatus;
  attempts: number;
  error?: string | null;
  createdAt: Date;
  ackedAt?: Date | null;
  completedAt?: Date | null;
}

export interface Subscription {
  id: string;
  organizationId?: string | null;
  workspaceId?: string | null;
  userId: string;
  instanceId: string;
  planId: string;
  status: SubStatus;
  nextBillingDate: Date;
  graceEndsAt?: Date | null;
  cancelledAt?: Date | null;
  /** When the last expiry reminder email was sent (to avoid duplicates). */
  expiryReminderSentAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Payment {
  id: string;
  organizationId?: string | null;
  workspaceId?: string | null;
  userId: string;
  subscriptionId?: string | null;
  instanceId?: string | null;
  provider: string;
  reference: string;
  amountNgn: number;
  currency: string;
  status: PaymentStatus;
  authorizationCode?: string | null;
  rawPayload?: any;
  createdAt: Date;
  updatedAt: Date;
}

export interface Invoice {
  id: string;
  organizationId?: string | null;
  workspaceId?: string | null;
  instanceId?: string | null;
  userId: string;
  subscriptionId?: string | null;
  paymentId?: string | null;
  amountNgn: number;
  currency: string;
  status: InvoiceStatus;
  dueDate: Date;
  paidAt?: Date | null;
  pdfUrl?: string | null;
  number: string;
  createdAt: Date;
}

export interface PaymentMethod {
  id: string;
  userId: string;
  provider: string;
  authorizationCode: string;
  last4: string;
  cardType: string;
  bank?: string | null;
  expMonth?: string | null;
  expYear?: string | null;
  reusable: boolean;
  isDefault: boolean;
  createdAt: Date;
}

export interface Referral {
  id: string;
  userId: string;
  code: string;
  totalSignups: number;
  totalEarned: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReferralHistory {
  id: string;
  referralId: string;
  referredId?: string | null;
  email?: string | null;
  amount: number;
  status: ReferralStatus;
  createdAt: Date;
}

export interface UsageMetric {
  id: string;
  instanceId: string;
  cpuPct: number;
  ramMb: number;
  diskGb: number;
  networkMb: number;
  networkInMb?: number;
  networkOutMb?: number;
  diskIoMb?: number;
  pids?: number;
  timestamp: Date;
}

export interface UsageRollup {
  id: string;
  instanceId: string;
  period: string;
  periodStart: Date;
  avgCpuPct: number;
  avgRamMb: number;
  avgDiskGb: number;
  avgNetworkMb: number;
  avgNetworkInMb?: number;
  avgNetworkOutMb?: number;
  avgDiskIoMb?: number;
  avgPids?: number;
  samples: number;
}

export interface AuditLog {
  id: string;
  userId?: string | null;
  action: string;
  resource: string;
  metadata?: any;
  ip?: string | null;
  userAgent?: string | null;
  timestamp: Date;
}

export interface SupportTicket {
  id: string;
  userId: string;
  category: string;
  subject: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SupportMessage {
  id: string;
  ticketId: string;
  authorId: string;
  body: string;
  createdAt: Date;
}

export interface Incident {
  id: string;
  title: string;
  component: string;
  status: string;
  message?: string | null;
  startedAt: Date;
  resolvedAt?: Date | null;
  updatedAt: Date;
}

export interface Notification {
  id: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  readAt?: Date | null;
  metadata?: any;
  createdAt: Date;
}

export interface NotificationSettings {
  id: string;
  userId: string;
  emailInstanceAlerts: boolean;
  emailBillingAlerts: boolean;
  emailMarketing: boolean;
  inAppAlerts: boolean;
}

export interface AbuseCase {
  id: string;
  instanceId?: string | null;
  userId?: string | null;
  reason: string;
  status: AbuseStatus;
  evidence?: any;
  createdAt: Date;
  resolvedAt?: Date | null;
  resolvedBy?: string | null;
}

export interface SystemSetting {
  id: string;
  key: string;
  value: any;
  updatedAt: Date;
}

export interface IdentityVerificationSession {
  id: string;
  email: string;
  sessionId: string;
  status: 'pending' | 'verified' | 'expired' | 'failed';
  userId?: string | null;
  verifiedAt?: Date | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A service an app needs beyond its own containers — typically a database
 * (PostgreSQL, MySQL) or a cache (Redis). The deploy wizard asks the customer
 * for each one: either they supply the connection string themselves
 * (`envKey`), or NairaCloud provisions it for `managedPriceUsd` / month.
 */
export interface AppDependency {
  /** Stable id, also the value sent in `managedServices` ("postgres"). */
  key: string;
  /** Human label shown in the deploy wizard ("PostgreSQL"). */
  label: string;
  /** Env var the app reads this value from (e.g. "DATABASE_URL"). */
  envKey: string;
  /** When false the app can run without it (e.g. SQLite fallback). */
  required: boolean;
  /** True when NairaCloud can provision it instead of the customer. */
  managed: boolean;
  /** USD/month charged when NairaCloud hosts this service. */
  managedPriceUsd?: number;
  /** Short guidance shown next to the prompt. */
  hint?: string;
  /** Input placeholder shown in the deploy wizard. */
  placeholder?: string;
}

export interface App {
  id: string;
  name: string;
  slug: string;
  category: 'support' | 'dev-tool' | 'ai' | 'website';
  icon?: string | null;
  description?: string | null;
  dockerCompose?: string | null;
  minRam: number;
  recommendedRam: number;
  minDisk: number;
  defaultPort: number;
  envVars: Array<{ key: string; required: boolean }>;
  /** Extra services this app needs; drives the deploy prompt. */
  dependencies: AppDependency[];
  status: 'DRAFT' | 'ACTIVE' | 'DISABLED';
  createdAt: Date;
  updatedAt: Date;
}

export interface Cluster {
  id: string;
  userId: string;
  appId: string;
  planId: string;
  image: string;
  status: ClusterStatus;
  incusName?: string | null;
  domain?: string | null;
  ipv4?: string | null;
  port?: number | null;
  /** Customer-supplied dependency values, AES-256-GCM encrypted at rest. */
  envEnc?: Record<string, string> | null;
  /** Dependency keys NairaCloud provisions for the customer (billed extra). */
  managedServices?: string[];
  /** USD/month added by managed dependencies, on top of the plan price. */
  monthlyExtraUsd?: number;
  /** Plan price + managed dependencies, USD/month. */
  monthlyTotalUsd?: number;
  createdAt: Date;
  updatedAt: Date;
}
