import { Schema, model, models, type Model } from 'mongoose';
import { genCuid } from './cuid';
import {
  AbuseStatus,
  AgentJobStatus,
  BackupStatus,
  ClusterStatus,
  DomainRequestStatus,
  InstanceStatus,
  InvoiceStatus,
  MigrationCredentialKind,
  MigrationLogLevel,
  MigrationStage,
  MigrationStatus,
  MigrationTaskStatus,
  NodeStatus,
  OrgMemberRole,
  PaymentStatus,
  PlanStatus,
  ReferralStatus,
  Role,
  SubStatus,
  UserStatus,
} from './enums';

const mixed = Schema.Types.Mixed;

function jsonTransform(_doc: unknown, ret: Record<string, any>): void {
  if (ret._id != null) {
    ret.id = String(ret._id);
    delete ret._id;
  }
}

const baseOpts = {
  versionKey: false as const,
  autoIndex: false as const,
  toJSON: { transform: jsonTransform },
  toObject: { transform: jsonTransform },
};

const stringId = { type: String, default: genCuid };

// ── Identity ─────────────────────────────────────────────────────────────────

const userSchema = new Schema(
  {
    _id: stringId,
    email: { type: String, required: true },
    passwordHash: { type: String },
    name: { type: String },
    avatarUrl: { type: String },
    googleId: { type: String, unique: true, sparse: true },
    role: { type: String, enum: Object.values(Role), default: Role.CUSTOMER },
    status: {
      type: String,
      enum: Object.values(UserStatus),
      default: UserStatus.PENDING_VERIFICATION,
    },
    emailVerifiedAt: { type: Date },
    twoFactorEnabled: { type: Boolean, default: false },
    twoFactorSecret: { type: String },
    lastLoginAt: { type: Date },
    lastLoginIp: { type: String },
    referredByUserId: { type: String },
    deletedAt: { type: Date },
    terminatedAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const refreshTokenSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String },
    hashedToken: { type: String },
    expiresAt: { type: Date },
    revokedAt: { type: Date },
    /** Set only when revoked *by rotation* — lets a racing double-refresh retry. */
    rotatedAt: { type: Date },
    userAgent: { type: String },
    ip: { type: String },
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const organizationSchema = new Schema(
  {
    _id: stringId,
    name: { type: String },
    ownerId: { type: String },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const organizationMemberSchema = new Schema(
  {
    _id: stringId,
    organizationId: { type: String },
    userId: { type: String },
    role: { type: String, enum: Object.values(OrgMemberRole), default: OrgMemberRole.owner },
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const workspaceSchema = new Schema(
  {
    _id: stringId,
    organizationId: { type: String, required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    slug: { type: String, required: true, trim: true, lowercase: true },
    createdBy: { type: String, required: true },
    isDefault: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);
workspaceSchema.index({ organizationId: 1, slug: 1 }, { unique: true });
workspaceSchema.index({ organizationId: 1, createdAt: 1 });

const sshKeySchema = new Schema(
  {
    _id: stringId,
    userId: { type: String },
    name: { type: String },
    publicKey: { type: String },
    fingerprint: { type: String },
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const apiKeySchema = new Schema(
  {
    _id: stringId,
    userId: { type: String },
    name: { type: String },
    prefix: { type: String },
    hashedKey: { type: String },
    lastUsedAt: { type: Date },
    revokedAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

/**
 * Support / CS-AI service credentials (`nc_agent_…`).
 * Used by n8n (and similar) to look up a customer then call existing /v1 routes
 * scoped to that customer via X-NairaCloud-Customer-Id|Email.
 */
const serviceAgentKeySchema = new Schema(
  {
    _id: stringId,
    name: { type: String, required: true },
    prefix: { type: String, required: true, index: true },
    hashedKey: { type: String, required: true },
    createdBy: { type: String },
    lastUsedAt: { type: Date },
    revokedAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

// ── Catalog / inventory ──────────────────────────────────────────────────────

const planSchema = new Schema(
  {
    _id: stringId,
    name: { type: String },
    slug: { type: String },
    description: { type: String },
    cpu: { type: Number },
    ramMb: { type: Number },
    storageGb: { type: Number },
    priceNgn: { type: Number },
    /**
     * Usage-aware pricing.
     *
     * The base price includes the provisioned compute plus the allowances
     * below. Anything above an allowance is billed at the matching unit rate
     * per month. A zero rate means "do not meter this dimension" — legacy
     * plans therefore keep today's flat-price behaviour.
     */
    includedActiveUsers: { type: Number, default: 0 },
    perActiveUserNgn: { type: Number, default: 0 },
    includedTrafficGb: { type: Number, default: 0 },
    perTrafficGbNgn: { type: Number, default: 0 },
    perExtraCpuNgn: { type: Number, default: 0 },
    perExtraRamGbNgn: { type: Number, default: 0 },
    perExtraStorageGbNgn: { type: Number, default: 0 },
    /**
     * Per-region NGN prices keyed by node region (e.g. "eu-central").
     * Resolved at read time: a region with no entry falls back to `priceNgn`,
     * which is the base/default price. (Values are naira/month; format with
     * formatNaira.)
     */
    regionPrices: { type: Map, of: Number, default: {} },

    status: { type: String, enum: Object.values(PlanStatus), default: PlanStatus.ACTIVE },
    sortOrder: { type: Number, default: 0 },
    /**
     * Capability profile granted to instances on this plan.
     * "minimal" — strict baseline caps only (default; least privilege).
     * "docker"   — baseline + Docker-in-Docker caps (opt in for DinD plans).
     * "full"     — --privileged (dedicated/single-tenant plans only).
     */
    capSet: { type: String, enum: ['minimal', 'docker', 'full'], default: 'minimal' },
    // Whether instances on this plan are dedicated (single-tenant, --privileged allowed).
    dedicated: { type: Boolean, default: false },
    /**
     * How instances on this plan get a node after payment.
     * "automatic" — scheduler picks a node (shared pool).
     * "manual"    — stays waitlisted until an admin pairs the order to a cluster.
     * When unset, dedicated plans resolve to manual and shared to automatic.
     */
    allocationMode: { type: String, enum: ['automatic', 'manual'] },
    /**
     * Additional port mappings for services-only plans (beyond SSH).
     * e.g. [{hostPort: 80, containerPort: 80}, {hostPort: 443, containerPort: 443}]
     * The agent auto-allocates host ports when hostPort is 0.
     */
    portMappings: [
      {
        hostPort: { type: Number },
        containerPort: { type: Number },
      },
    ],
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const nodeSchema = new Schema(
  {
    _id: stringId,
    name: { type: String },
    provider: { type: String },
    region: { type: String },
    hostname: { type: String },
    agentVersion: { type: String },
    agentTargetVersion: { type: String },
    ip: { type: String },
    /** Public IPv6 address of the node, if any. */
    ipv6: { type: String },
    agentUrl: { type: String },
    agentHmacSecret: { type: String },
    sshUser: { type: String },
    sshPort: { type: Number },
    sshPasswordEnc: { type: String },
    sshKeyPrivateEnc: { type: String },
    /** OpenSSH public key line paired with sshKeyPrivateEnc (authorized_keys). */
    sshKeyPublic: { type: String },
    /** Passphrase for sshKeyPrivateEnc when the private key is encrypted. */
    sshKeyPassphraseEnc: { type: String },
    /**
     * OpenSSH known_hosts line(s) for this node's SSH host key.
     * When set, worker SSH uses StrictHostKeyChecking=yes against a pinned file.
     */
    sshKnownHosts: { type: String },
    /** SHA256 fingerprint of the node SSH host key (informational). */
    sshHostKeyFingerprint: { type: String },
    onboardError: { type: String },
    onboardedAt: { type: Date },
    /**
     * Compute runtime on this node.
     * "docker" — existing DinD / Docker path (default).
     * "incus"  — secure controlled system containers (Ubuntu LTS host only).
     */
    runtime: { type: String, enum: ['docker', 'incus'], default: 'docker' },
    totalCpu: { type: Number },
    totalRamMb: { type: Number },
    totalStorageGb: { type: Number },
    reservedCpu: { type: Number },
    reservedRamMb: { type: Number },
    reservedStorageGb: { type: Number },
    sellPlan: mixed,
    allocatedCpu: { type: Number, default: 0 },
    allocatedRamMb: { type: Number, default: 0 },
    allocatedStorageGb: { type: Number, default: 0 },
    commandLog: mixed,
    status: { type: String, enum: Object.values(NodeStatus), default: NodeStatus.ONLINE },
    isPrivate: { type: Boolean, default: false },
    /** When isPrivate, only these user IDs may be auto-scheduled onto the node. */
    privateAllowUserIds: { type: [String], default: [] },
    /**
     * Administrative purpose label for the node.
     * "public"     — general pool; any customer may be scheduled here (default)
     * "partner"    — reserved for partner users; instances tagged with partnerId
     * "private"    — reserved for platform's own users (allowlisted)
     * "dedicated"  — single customer; privileged plans allowed
     */
    purpose: {
      type: String,
      enum: ['public', 'partner', 'private', 'dedicated'],
      default: 'public',
    },
    /**
     * Docker/DinD pool flag. When true, only docker/full (DinD) clusters
     * schedule here. When false, only minimal (no nested Docker) clusters.
     * Docker and no-Docker workloads never share a node.
     */
    allowsContainerization: { type: Boolean, default: false },
    lastHeartbeatAt: { type: Date },
    lastHeartbeatMeta: mixed,
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const instanceSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String },
    organizationId: { type: String },
    /** Organization workspace owning this instance. */
    workspaceId: { type: String, index: true },
    partnerId: { type: String }, // partner program that this instance was provisioned for
    nodeId: { type: String },
    planId: { type: String },
    deploymentId: { type: String }, // partner's deployment reference this instance serves
    partnerBuild: { type: Boolean, default: false }, // provisioned by a partner build (billed later, not at provision time)
    branch: { type: String }, // git branch being built/hosted
    ref: { type: String }, // git commit ref being built/hosted
    hostname: { type: String },
    ip: { type: String },
    sshPort: { type: Number },
    /** Published port mappings for services-only instances (SSH + extras). */
    portMappings: [
      {
        hostPort: { type: Number },
        containerPort: { type: Number },
      },
    ],
    image: { type: String },
    /** Extra hostnames this instance claims on the node edge (Caddy Host match). */
    customDomains: { type: [String], default: [] },
    /** Guest port Caddy reverse-proxies for the website (default 80). */
    webOriginPort: { type: Number, default: 80 },
    /**
     * HTTP sites on this instance. Each route gets
     * `{label}-{hostname}.nairacloud.xyz` → guest originPort via the node edge.
     */
    routes: {
      type: [
        {
          label: { type: String },
          originPort: { type: Number },
          customDomains: { type: [String], default: [] },
        },
      ],
      // Every instance starts with one "web" site on guest :80.
      default: [{ label: 'web', originPort: 80, customDomains: [] }],
    },
    /** One Deplogram project owns this instance's default production route. */
    deplogramProjectId: { type: String, default: null },
    /** Deplogram release pointer. Updated only after a candidate passes health checks and edge activation succeeds. */
    deplogramActiveReleaseId: { type: String, default: null },
    deplogramActiveReleasePort: { type: Number, default: null },
    /** Per-instance activation lock; prevents concurrent release cutovers. */
    deplogramPendingReleaseId: { type: String, default: null },
    sshKeyId: { type: String },
    authMethod: {
      type: String,
      enum: ['ssh-key', 'password'],
      default: 'ssh-key',
    },
    rootPasswordEnc: { type: String },
    status: { type: String, enum: Object.values(InstanceStatus), default: InstanceStatus.CREATING },
    providerRef: { type: String },
    errorMessage: { type: String },
    /**
     * Security/AUP quarantine. When active, the instance is suspended and the
     * container stopped on its node; the reason is surfaced on the customer
     * dashboard. `appealDeadline` is null/absent for indefinite (admin-lifted)
     * quarantines. `source` records who initiated it.
     */
    quarantine: {
      active: { type: Boolean, default: false },
      reason: { type: String },
      quarantinedAt: { type: Date },
      appealDeadline: { type: Date },
      source: { type: String, enum: ['security', 'admin', 'abuse'], default: 'admin' },
      securityEventId: { type: String },
    },
    autoRenew: { type: Boolean, default: true },
    /**
     * Opt-in pay-as-you-go: platform autoscales CPU/RAM and renewals charge
     * plan base + .env overage rates for peak CPU/RAM/egress above the plan.
     * Requires a paid (non-zero) plan. Off = flat plan price only.
     */
    payAsYouGoEnabled: { type: Boolean, default: false },
    /**
     * Opt-in weekly auto-backup add-on (₦1500/mo). Retains one auto backup.
     * Manual backups stay separate (max 3).
     */
    autoBackupEnabled: { type: Boolean, default: false },
    /**
     * Monthly active users reported by the customer (dashboard or API).
     * Used for usage-aware renewal quotes; 0 when never reported.
     */
    activeUsersCount: { type: Number, default: 0 },
    activeUsersUpdatedAt: { type: Date },
    /**
     * Live allocation above the plan (autoscaler / manual scale).
     * With PAYG, renewal bills max(plan, peak usage) — allocated is the docker cap.
     * Without PAYG, allocated rank-up can still bill when plan meter rates are set.
     */
    allocatedCpu: { type: Number },
    allocatedRamMb: { type: Number },
    allocatedStorageGb: { type: Number },
    /** Customer-supplied app secrets / dependency values, AES-256-GCM encrypted. */
    envEnc: { type: mixed, default: {} },
    /** Dependency keys NairaCloud provisions for the customer (billed extra). */
    managedServices: { type: [String], default: [] },
    /** USD/month added by managed dependencies, on top of the plan price. */
    monthlyExtraUsd: { type: Number, default: 0 },
    /**
     * Marketplace app installed into this cluster. Null = empty cluster.
     * App URL is `{installId}-{hostname}.nairacloud.xyz` (short id); main site
     * stays `{hostname}.nairacloud.xyz` on the `web` route.
     */
    installedApp: {
      type: {
        slug: { type: String },
        name: { type: String },
        installId: { type: String },
        routeLabel: { type: String },
        originPort: { type: Number },
        installedAt: { type: Date },
      },
      default: null,
    },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
    deletedAt: { type: Date },
  },
  baseOpts,
);

/**
 * A hosting platform partnership: an external platform company that hosts its
 * customers' deployments on NairaCloud infrastructure (compute + build logs
 * + hosting), billed wholesale. Admin-only; a program owns one partner API
 * token (nc_partner_<token>) used by the platform to provision instances
 * and upload build logs for its deployments.
 */
const partnerProgramSchema = new Schema(
  {
    _id: stringId,
    companyName: { type: String, required: true },
    contactEmail: { type: String, required: true },
    website: { type: String },
    tier: { type: String, enum: ['standard', 'premium', 'enterprise'], default: 'standard' },
    wholesaleDiscount: { type: Number, min: 0, max: 1, default: 0 }, // 0.0-1.0 applied to plan prices
    rateCard: { type: Map, of: Number }, // planSlug -> custom price override
    isActive: { type: Boolean, default: true },
    apiTokenPrefix: { type: String, required: true }, // nc_partner_ prefix
    apiToken: { type: String, required: true }, // argon2 hash of the raw secret
    maxInstances: { type: Number, default: 0 }, // 0 = unlimited
    createdBy: { type: String }, // admin user id
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

/**
 * Aggregated usage/metrics for a partner program (per-instance rollups +
 * totals), used for partner billing and reporting.
 */
const partnerUsageSchema = new Schema(
  {
    _id: stringId,
    partnerId: { type: String, required: true, index: true },
    instanceId: { type: String },
    period: { type: String }, // daily | monthly
    periodStart: { type: Date },
    instanceCount: { type: Number, default: 0 },
    cpuPct: { type: Number, default: 0 },
    ramMb: { type: Number, default: 0 },
    diskGb: { type: Number, default: 0 },
    networkMb: { type: Number, default: 0 },
    instancesBilled: { type: Number, default: 0 },
    totalNgn: { type: Number, default: 0 },
    samples: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

/**
 * Build / deployment logs stored for partners (hosts compute + build-logs
 * for partner platforms, similar to a Vercel-like integration). Partner id
 * scopes visibility; instance/deployment id link a log to a deployment.
 */
const buildLogSchema = new Schema(
  {
    _id: stringId,
    partnerId: { type: String, index: true }, // who owns this log
    instanceId: { type: String }, // instance the build ran on (optional)
    deploymentId: { type: String }, // deployment reference (optional)
    kind: { type: String, enum: ['build', 'deploy', 'runtime'], default: 'build' },
    title: { type: String },
    logText: { type: String, maxlength: 2_000_000 }, // up to 2MB inline
    sizeBytes: { type: Number, default: 0 },
    metadata: mixed, // git ref / branch / trigger info
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

/**
 * Per-deployment charge for a hosting-platform partner: one record per
 * deployment (instance) that the platform provisions, auto-charged against the
 * partner's card on file. Pay-per-deployment for infrastructure usage.
 */
const partnerDeploymentBillingSchema = new Schema(
  {
    _id: stringId,
    partnerId: { type: String, index: true }, // hosting-platform program id
    instanceId: { type: String }, // instance this charge belongs to
    deploymentId: { type: String }, // deployment ref from the partner (optional)
    planName: { type: String },
    cpu: { type: Number },
    ramMb: { type: Number },
    storageGb: { type: Number },
    priceNgn: { type: Number }, // wholesale price charged
    amountNgn: { type: Number }, // actual amount charged
    status: {
      type: String,
      enum: ['PENDING', 'CHARGED', 'FAILED', 'REFUNDED'],
      default: 'PENDING',
    },
    paystackReference: { type: String },
    authorizationCode: { type: String },
    failureReason: { type: String },
    paidAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

/**
 * Live build-log streaming sessions for hosting partners. A session streams
 * log chunks to the partner's customer dashboard in real time via SSE.
 */
const buildLogStreamSchema = new Schema(
  {
    _id: stringId,
    streamId: { type: String, unique: true, index: true }, // public session id
    deploymentId: { type: String }, // deployment the stream belongs to (optional)
    partnerId: { type: String, index: true }, // partner program id
    title: { type: String },
    status: { type: String, enum: ['active', 'closed', 'expired'], default: 'active' },
    startedAt: { type: Date, default: Date.now },
    closedAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

/**
 * Individual chunks of a live build-log stream. Stored so reconnections can
 * replay the beginning; chunks are also served live via SSE.
 */
const buildLogStreamChunkSchema = new Schema(
  {
    _id: stringId,
    streamId: { type: String, index: true },
    chunkNumber: { type: Number, index: true }, // monotonically increasing
    content: { type: String, maxlength: 65_536 }, // up to 64KB per chunk
    step: { type: String, enum: ['clone', 'install', 'build', 'deploy', 'runtime'] },
    stream: { type: String, enum: ['stdout', 'stderr'], default: 'stdout' },
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

/**
 * A build triggered by a hosting-platform partner for one of their end-users.
 * Builds run concurrently on provisioned instances; build output is streamed
 * live to the partner's customer dashboards via SSE. Pay-per-deployment
 * billing applies per completed build.
 */
const buildJobSchema = new Schema(
  {
    _id: stringId,
    partnerId: { type: String, index: true }, // hosting-platform program id
    deploymentId: { type: String }, // partner's deployment reference
    userId: { type: String }, // partner's end-user id (from partner)
    instanceId: { type: String }, // instance this build runs on
    branch: { type: String },
    ref: { type: String },
    command: { type: String }, // build/deploy command (default: plan build cmd)
    status: {
      type: String,
      enum: ['PENDING', 'QUEUED', 'RUNNING', 'SUCCESS', 'FAILED', 'CANCELED'],
      default: 'PENDING',
    },
    logStreamId: { type: String }, // live SSE stream for build output
    stdout: { type: String, maxlength: 2_000_000 }, // accumulated build output
    exitCode: { type: Number },
    error: { type: String },
    startedAt: { type: Date },
    completedAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const waitlistEntrySchema = new Schema(
  {
    _id: stringId,
    userId: { type: String },
    instanceId: { type: String },
    planId: { type: String },
    status: { type: String, default: 'waiting' },
    createdAt: { type: Date, default: Date.now },
    fulfilledAt: { type: Date },
  },
  baseOpts,
);

const ipAllocationSchema = new Schema(
  {
    _id: stringId,
    ip: { type: String, required: true, unique: true, index: true },
    cidr: { type: String, required: true },
    gatewayIp: { type: String, required: true },
    nodeId: { type: String, default: '' },
    instanceId: { type: String, default: '' },
    status: { type: String, enum: ['free', 'reserved', 'allocated'], default: 'free', index: true },
    reservedAt: { type: Date },
    allocatedAt: { type: Date },
    releasedAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const agentJobSchema = new Schema(
  {
    _id: stringId,
    nodeId: { type: String },
    instanceId: { type: String },
    type: { type: String },
    payload: mixed,
    status: { type: String, enum: Object.values(AgentJobStatus), default: AgentJobStatus.PENDING },
    attempts: { type: Number, default: 0 },
    error: { type: String },
    createdAt: { type: Date, default: Date.now },
    ackedAt: { type: Date },
    completedAt: { type: Date },
  },
  baseOpts,
);

// ── Billing ──────────────────────────────────────────────────────────────────

const subscriptionSchema = new Schema(
  {
    _id: stringId,
    /** Organization is the billing principal; userId remains the initiating actor/legacy payer. */
    organizationId: { type: String, index: true },
    workspaceId: { type: String, index: true },
    userId: { type: String },
    instanceId: { type: String },
    planId: { type: String },
    status: { type: String, enum: Object.values(SubStatus), default: SubStatus.ACTIVE },
    nextBillingDate: { type: Date },
    graceEndsAt: { type: Date },
    cancelledAt: { type: Date },
    /** When the last expiry reminder email was sent (to avoid duplicates). */
    expiryReminderSentAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const paymentSchema = new Schema(
  {
    _id: stringId,
    organizationId: { type: String, index: true },
    workspaceId: { type: String, index: true },
    userId: { type: String },
    subscriptionId: { type: String },
    instanceId: { type: String },
    provider: { type: String, default: 'paystack' },
    reference: { type: String },
    amountNgn: { type: Number },
    currency: { type: String, default: 'NGN' },
    status: { type: String, enum: Object.values(PaymentStatus), default: PaymentStatus.PENDING },
    authorizationCode: { type: String },
    rawPayload: mixed,
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const invoiceSchema = new Schema(
  {
    _id: stringId,
    organizationId: { type: String, index: true },
    workspaceId: { type: String, index: true },
    instanceId: { type: String, index: true },
    userId: { type: String },
    partnerId: { type: String }, // partner program this invoice is billed to
    subscriptionId: { type: String },
    paymentId: { type: String },
    amountNgn: { type: Number },
    currency: { type: String, default: 'NGN' },
    status: { type: String, enum: Object.values(InvoiceStatus), default: InvoiceStatus.DUE },
    dueDate: { type: Date },
    paidAt: { type: Date },
    pdfUrl: { type: String },
    number: { type: String },
    lineItems: [
      {
        /** Legacy partner-invoice shape: plan name + seat count. */
        plan: { type: String },
        count: { type: Number },
        /** Usage-aware renewal lines (base / users / traffic / …). */
        code: { type: String },
        label: { type: String },
        quantity: { type: Number },
        unit: { type: String },
        unitPriceNgn: { type: Number },
        amountNgn: { type: Number },
      },
    ],
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const paymentMethodSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String },
    provider: { type: String, default: 'paystack' },
    authorizationCode: { type: String },
    last4: { type: String },
    cardType: { type: String },
    bank: { type: String },
    expMonth: { type: String },
    expYear: { type: String },
    reusable: { type: Boolean, default: true },
    isDefault: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const referralSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String },
    code: { type: String },
    totalSignups: { type: Number, default: 0 },
    totalEarned: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const referralHistorySchema = new Schema(
  {
    _id: stringId,
    referralId: { type: String },
    referredId: { type: String },
    email: { type: String },
    amount: { type: Number },
    status: { type: String, enum: Object.values(ReferralStatus), default: ReferralStatus.PENDING },
    // Set when the referred customer's first paid purchase releases the reward.
    paidAt: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

// ── Usage / ops ──────────────────────────────────────────────────────────────

const usageMetricSchema = new Schema(
  {
    _id: stringId,
    instanceId: { type: String },
    cpuPct: { type: Number },
    ramMb: { type: Number },
    diskGb: { type: Number },
    networkMb: { type: Number },
    networkInMb: { type: Number },
    networkOutMb: { type: Number },
    networkOutBytes: { type: Number },
    networkCounterId: { type: String },
    diskIoMb: { type: Number },
    pids: { type: Number },
    timestamp: { type: Date, default: Date.now },
  },
  baseOpts,
);

const usageRollupSchema = new Schema(
  {
    _id: stringId,
    instanceId: { type: String },
    period: { type: String },
    periodStart: { type: Date },
    avgCpuPct: { type: Number },
    avgRamMb: { type: Number },
    avgDiskGb: { type: Number },
    avgNetworkMb: { type: Number },
    avgNetworkInMb: { type: Number },
    avgNetworkOutMb: { type: Number },
    avgDiskIoMb: { type: Number },
    avgPids: { type: Number },
    samples: { type: Number },
  },
  baseOpts,
);

const auditLogSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String },
    action: { type: String },
    resource: { type: String },
    metadata: mixed,
    ip: { type: String },
    userAgent: { type: String },
    timestamp: { type: Date, default: Date.now },
  },
  baseOpts,
);

const supportTicketSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String },
    category: { type: String },
    subject: { type: String },
    status: { type: String, default: 'open' },
    priority: { type: String, enum: ['low', 'normal', 'high', 'urgent'], default: 'normal' },
    assigneeId: { type: String },
    assignedAt: { type: Date },
    dueAt: { type: Date },
    slaBreachedAt: { type: Date },
    firstResponseAt: { type: Date },
    resolvedAt: { type: Date },
    metadata: mixed,
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const supportMessageSchema = new Schema(
  {
    _id: stringId,
    ticketId: { type: String },
    authorId: { type: String },
    body: { type: String },
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const supportMacroSchema = new Schema(
  {
    _id: stringId,
    name: { type: String, required: true },
    body: { type: String, required: true },
    category: { type: String },
    createdBy: { type: String },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

/**
 * Customer request to raise the custom-domain cap on an instance beyond the
 * default MAX_DOMAINS_PER_INSTANCE. Reviewed by admins in the admin dashboard.
 */
const domainRequestSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    instanceId: { type: String, required: true, index: true },
    hostname: { type: String, required: true }, // instance hostname for context
    requestedDomains: { type: [String], default: [] }, // domains the customer wants to attach
    amount: { type: Number, default: 1 }, // how many additional domains the customer wants
    reason: { type: String },
    status: {
      type: String,
      enum: Object.values(DomainRequestStatus),
      default: DomainRequestStatus.PENDING,
      index: true,
    },
    reviewedBy: { type: String },
    reviewedAt: { type: Date },
    reviewNote: { type: String },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const incidentSchema = new Schema(
  {
    _id: stringId,
    title: { type: String },
    component: { type: String },
    status: { type: String },
    message: { type: String },
    startedAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const notificationSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String },
    type: { type: String },
    title: { type: String },
    body: { type: String },
    readAt: { type: Date },
    metadata: mixed,
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const notificationSettingsSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String },
    emailInstanceAlerts: { type: Boolean, default: true },
    emailBillingAlerts: { type: Boolean, default: true },
    emailMarketing: { type: Boolean, default: false },
    inAppAlerts: { type: Boolean, default: true },
  },
  baseOpts,
);

const abuseCaseSchema = new Schema(
  {
    _id: stringId,
    instanceId: { type: String },
    userId: { type: String },
    reason: { type: String },
    status: { type: String, enum: Object.values(AbuseStatus), default: AbuseStatus.OPEN },
    evidence: mixed,
    createdAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date },
    resolvedBy: { type: String },
  },
  baseOpts,
);

/**
 * A security event reported by a node's security daemons. Two kinds:
 *  - 'quarantine'    : falco detected a breakout and the node watchdog killed
 *                      the container + blocked its network (auto-contained).
 *  - 'egress_breach' : the node agent's egress monitor saw a denied destination
 *                      (alert-only, no container kill).
 * Surfaced on the admin Security/Quarantine dashboard; resolved (acknowledged)
 * by an operator.
 */
const securityEventSchema = new Schema(
  {
    _id: stringId,
    nodeId: { type: String },
    nodeName: { type: String },
    instanceId: { type: String },
    instanceHostname: { type: String },
    userId: { type: String },
    kind: { type: String, enum: ['quarantine', 'egress_breach'], default: 'egress_breach' },
    status: { type: String, enum: ['OPEN', 'RESOLVED'], default: 'OPEN' },
    rule: { type: String },
    priority: { type: String },
    reason: { type: String },
    output: { type: String },
    containerIp: { type: String },
    dstIp: { type: String },
    dstPort: { type: String },
    occurredAt: { type: Date },
    appealDeadline: { type: Date },
    /** True when the event was recorded but NOT enforced (alert-only mode). */
    dryRun: { type: Boolean, default: false },
    /** When the instance was actually suspended (enforced events only). */
    enforcedAt: { type: Date },
    resolvedAt: { type: Date },
    resolvedBy: { type: String },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const systemSettingSchema = new Schema(
  {
    _id: stringId,
    key: { type: String },
    value: mixed,
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const alertEmailCooldownSchema = new Schema(
  {
    _id: stringId,
    key: { type: String, required: true, unique: true },
    sentCount: { type: Number, default: 0 },
    lastSentAt: { type: Date },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

// ── Legal Compliance ───────────────────────────────────────────────────────────

const legalAcceptanceSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    documentType: {
      type: String,
      enum: ['terms', 'privacy', 'cookies', 'acceptable-use', 'dpa'],
      required: true,
    },
    version: { type: String, required: true },
    acceptedAt: { type: Date, default: Date.now },
    ip: { type: String },
    userAgent: { type: String },
    method: {
      type: String,
      enum: ['signup', 'login', 'settings', 'forced', 'api'],
      default: 'signup',
    },
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const cookieConsentSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, index: true },
    sessionId: { type: String, index: true },
    essential: { type: Boolean, default: true },
    analytics: { type: Boolean, default: false },
    preferences: { type: Boolean, default: false },
    marketing: { type: Boolean, default: false },
    bannerVersion: { type: String },
    ipHash: { type: String },
    userAgent: { type: String },
    consentAt: { type: Date, default: Date.now },
    withdrawnAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const dataSubjectRequestSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    type: {
      type: String,
      enum: [
        'access',
        'rectification',
        'erasure',
        'portability',
        'restriction',
        'objection',
        'withdraw-consent',
      ],
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'verifying', 'processing', 'completed', 'rejected', 'cancelled'],
      default: 'pending',
    },
    requestData: { type: mixed },
    responseData: { type: mixed },
    verificationToken: { type: String },
    verificationExpiresAt: { type: Date },
    verifiedAt: { type: Date },
    completedAt: { type: Date },
    rejectedReason: { type: String },
    assignedTo: { type: String },
    ip: { type: String },
    userAgent: { type: String },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const breachNotificationSchema = new Schema(
  {
    _id: stringId,
    incidentId: { type: String, required: true, index: true },
    title: { type: String, required: true },
    description: { type: String },
    severity: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium' },
    status: {
      type: String,
      enum: [
        'detected',
        'contained',
        'investigating',
        'notified-dpa',
        'notified-users',
        'resolved',
      ],
      default: 'detected',
    },
    personalDataAffected: { type: Boolean, default: false },
    dataCategories: [{ type: String }],
    estimatedSubjects: { type: Number },
    dpaNotifiedAt: { type: Date },
    dpaReference: { type: String },
    usersNotifiedAt: { type: Date },
    notificationChannels: [{ type: String }],
    containmentActions: [{ type: String }],
    rootCause: { type: String },
    preventionMeasures: [{ type: String }],
    detectedAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const subprocessorSchema = new Schema(
  {
    _id: stringId,
    name: { type: String, required: true },
    legalEntity: { type: String },
    purpose: { type: String, required: true },
    location: { type: String },
    transferMechanism: { type: String },
    certifications: [{ type: String }],
    dpAddendumSigned: { type: Boolean, default: false },
    dpAddendumDate: { type: Date },
    isActive: { type: Boolean, default: true },
    addedAt: { type: Date, default: Date.now },
    removedAt: { type: Date },
    noticeSentAt: { type: Date },
    objectionDeadline: { type: Date },
    metadata: mixed,
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const subprocessorObjectionSchema = new Schema(
  {
    _id: stringId,
    subprocessorId: { type: String, required: true, index: true },
    userId: { type: String, required: true, index: true },
    reason: { type: String },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'rejected', 'resolved'],
      default: 'pending',
    },
    resolvedAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const legalAuditLogSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, index: true },
    eventType: {
      type: String,
      enum: [
        'terms_accepted',
        'privacy_accepted',
        'cookies_accepted',
        'cookies_withdrawn',
        'dsar_submitted',
        'dsar_verified',
        'dsar_completed',
        'dsar_rejected',
        'breach_detected',
        'breach_notified_dpa',
        'breach_notified_users',
        'breach_resolved',
        'subprocessor_added',
        'subprocessor_removed',
        'subprocessor_objection',
        'legal_version_changed',
        'data_exported',
        'data_deleted',
        'rectification_requested',
        'restriction_requested',
        'objection_processed',
      ],
      required: true,
    },
    documentType: { type: String },
    documentVersion: { type: String },
    details: mixed,
    ip: { type: String },
    userAgent: { type: String },
    requestId: { type: String },
    correlationId: { type: String },
    timestamp: { type: Date, default: Date.now },
  },
  { ...baseOpts, autoIndex: true },
);

const legalVersionSchema = new Schema(
  {
    _id: stringId,
    documentType: {
      type: String,
      enum: ['terms', 'privacy', 'cookies', 'acceptable-use', 'dpa'],
      required: true,
      unique: true,
    },
    version: { type: String, required: true },
    effectiveDate: { type: Date, required: true },
    changeSummary: { type: String },
    requiresReacceptance: { type: Boolean, default: false },
    publishedAt: { type: Date, default: Date.now },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const agentReleaseSchema = new Schema(
  {
    _id: stringId,
    version: { type: String, required: true },
    sha256: { type: String, required: true },
    sizeBytes: { type: Number },
    fileName: { type: String },
    notes: { type: String },
    uploadedBy: { type: String },
    active: { type: Boolean, default: false },
    data: { type: Buffer },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const identityVerificationSessionSchema = new Schema(
  {
    _id: stringId,
    email: { type: String, required: true, lowercase: true, trim: true },
    sessionId: { type: String, required: true, unique: true, index: true },
    codeHash: { type: String, required: true },
    status: {
      type: String,
      enum: ['pending', 'verified', 'expired', 'failed'],
      default: 'pending',
    },
    attempts: { type: Number, default: 0 },
    userId: { type: String },
    expiresAt: { type: Date, required: true },
    verifiedAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

// ── Customer migration (bring workloads from another provider) ───────────────

/**
 * A customer-initiated migration. `source` holds only non-secret connection
 * metadata; credentials live in `MigrationCredential` (AES-256-GCM encrypted)
 * and are deleted when the migration finishes, fails permanently or is canceled.
 */
const migrationSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    organizationId: { type: String },
    name: { type: String },
    source: {
      host: { type: String, required: true },
      port: { type: Number, default: 22 },
      username: { type: String, required: true },
      authMethod: { type: String, enum: ['ssh-key', 'ssh-password'], default: 'ssh-key' },
      /** SHA256 host-key fingerprint confirmed by the customer (TOFU pin). */
      hostKeyFingerprint: { type: String },
      /** Fingerprint captured on first probe; must be confirmed before discovery continues. */
      hostKeyFingerprintPending: { type: String },
      hostKeyConfirmedAt: { type: Date },
      /** Last DNS-safe address pinned immediately before SSH connect. */
      resolvedIp: { type: String },
      label: { type: String },
    },
    destinationInstanceId: { type: String, index: true },
    destinationPlanId: { type: String },
    status: {
      type: String,
      enum: Object.values(MigrationStatus),
      default: MigrationStatus.DRAFT,
      index: true,
    },
    stage: { type: String, enum: Object.values(MigrationStage), default: MigrationStage.CONNECT },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    manifestId: { type: String },
    selectedApplicationIds: { type: [String], default: [] },
    selectedDatabaseIds: { type: [String], default: [] },
    approvedAt: { type: Date },
    startedAt: { type: Date },
    completedAt: { type: Date },
    verification: {
      confirmed: { type: Boolean, default: false },
      notes: { type: String },
      verifiedAt: { type: Date },
    },
    cutover: {
      confirmed: { type: Boolean, default: false },
      confirmedAt: { type: Date },
      /** Customer states they updated DNS/traffic themselves; we never do it. */
      dnsChangedByCustomer: { type: Boolean, default: false },
    },
    error: {
      stage: { type: String },
      code: { type: String },
      message: { type: String },
      retryable: { type: Boolean, default: false },
      at: { type: Date },
    },
    warnings: { type: [String], default: [] },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
    deletedAt: { type: Date },
  },
  baseOpts,
);
migrationSchema.index({ userId: 1, createdAt: -1 });

/** Structured, secret-free inventory produced by read-only source discovery. */
const migrationManifestSchema = new Schema(
  {
    _id: stringId,
    migrationId: { type: String, required: true, index: true },
    userId: { type: String, required: true, index: true },
    source: mixed,
    runtimes: mixed,
    applications: { type: [mixed], default: [] },
    databases: { type: [mixed], default: [] },
    containers: { type: [mixed], default: [] },
    volumes: { type: [mixed], default: [] },
    networking: mixed,
    cron: { type: [mixed], default: [] },
    requirements: mixed,
    compatibility: mixed,
    /** Optional Groq enrichment of the secret-free inventory (summary + tips). */
    aiInsights: mixed,
    warnings: { type: [String], default: [] },
    discoveredAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);
migrationManifestSchema.index({ migrationId: 1 }, { unique: true });

/** One persisted unit of work inside a migration (resumable + retryable). */
const migrationTaskSchema = new Schema(
  {
    _id: stringId,
    migrationId: { type: String, required: true, index: true },
    userId: { type: String, required: true, index: true },
    stage: { type: String, enum: Object.values(MigrationStage), required: true },
    type: { type: String, required: true },
    status: {
      type: String,
      enum: Object.values(MigrationTaskStatus),
      default: MigrationTaskStatus.PENDING,
    },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 3 },
    startedAt: { type: Date },
    completedAt: { type: Date },
    error: { type: String },
    metadata: mixed,
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);
migrationTaskSchema.index({ migrationId: 1, createdAt: 1 });

/**
 * Encrypted migration credential. `encrypted` is an AES-256-GCM payload; it is
 * never returned by any API. Rows expire and are wiped when the migration ends.
 */
const migrationCredentialSchema = new Schema(
  {
    _id: stringId,
    migrationId: { type: String, required: true, index: true },
    userId: { type: String, required: true, index: true },
    kind: { type: String, enum: Object.values(MigrationCredentialKind), required: true },
    label: { type: String },
    encrypted: { type: String, required: true },
    fingerprint: { type: String },
    expiresAt: { type: Date },
    lastUsedAt: { type: Date },
    accessCount: { type: Number, default: 0 },
    revokedAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);
migrationCredentialSchema.index({ migrationId: 1, kind: 1 });

/** Scrubbed migration log line (credentials are redacted before persistence). */
const migrationLogSchema = new Schema(
  {
    _id: stringId,
    migrationId: { type: String, required: true, index: true },
    userId: { type: String, required: true, index: true },
    stage: { type: String },
    level: {
      type: String,
      enum: Object.values(MigrationLogLevel),
      default: MigrationLogLevel.INFO,
    },
    message: { type: String, maxlength: 4000 },
    createdAt: { type: Date, default: Date.now },
  },
  baseOpts,
);
migrationLogSchema.index({ migrationId: 1, createdAt: 1 });

export function getModel(name: string, schema: Schema): Model<any> {
  // Collection names in the live DB match Prisma model names exactly
  // (e.g. `Node`, `Instance`) — Mongoose pluralizes by default, so pin it.
  return (models[name] as Model<any>) ?? model<any>(name, schema, name);
}

export type DocumentLike = any;

const UserModel = getModel('User', userSchema);
const RefreshTokenModel = getModel('RefreshToken', refreshTokenSchema);
const OrganizationModel = getModel('Organization', organizationSchema);
const OrganizationMemberModel = getModel('OrganizationMember', organizationMemberSchema);
const WorkspaceModel = getModel('Workspace', workspaceSchema);
const SshKeyModel = getModel('SshKey', sshKeySchema);
const ApiKeyModel = getModel('ApiKey', apiKeySchema);
const ServiceAgentKeyModel = getModel('ServiceAgentKey', serviceAgentKeySchema);
const PlanModel = getModel('Plan', planSchema);
const NodeModel = getModel('Node', nodeSchema);
const InstanceModel = getModel('Instance', instanceSchema);
const IpAllocationModel = getModel('IpAllocation', ipAllocationSchema);
const WaitlistEntryModel = getModel('WaitlistEntry', waitlistEntrySchema);
const PartnerProgramModel = getModel('PartnerProgram', partnerProgramSchema);
const PartnerUsageModel = getModel('PartnerUsage', partnerUsageSchema);
const AgentJobModel = getModel('AgentJob', agentJobSchema);
const BuildLogModel = getModel('BuildLog', buildLogSchema);
const PartnerDeploymentBillingModel = getModel(
  'PartnerDeploymentBilling',
  partnerDeploymentBillingSchema,
);
const BuildLogStreamModel = getModel('BuildLogStream', buildLogStreamSchema);
const BuildLogStreamChunkModel = getModel('BuildLogStreamChunk', buildLogStreamChunkSchema);
const BuildJobModel = getModel('BuildJob', buildJobSchema);
const SubscriptionModel = getModel('Subscription', subscriptionSchema);
const PaymentModel = getModel('Payment', paymentSchema);
const InvoiceModel = getModel('Invoice', invoiceSchema);
const PaymentMethodModel = getModel('PaymentMethod', paymentMethodSchema);
const ReferralModel = getModel('Referral', referralSchema);
const ReferralHistoryModel = getModel('ReferralHistory', referralHistorySchema);
const UsageMetricModel = getModel('UsageMetric', usageMetricSchema);
const UsageRollupModel = getModel('UsageRollup', usageRollupSchema);
const AuditLogModel = getModel('AuditLog', auditLogSchema);
const SupportTicketModel = getModel('SupportTicket', supportTicketSchema);
const SupportMessageModel = getModel('SupportMessage', supportMessageSchema);
const SupportMacroModel = getModel('SupportMacro', supportMacroSchema);
const IncidentModel = getModel('Incident', incidentSchema);
const NotificationModel = getModel('Notification', notificationSchema);
const NotificationSettingsModel = getModel('NotificationSettings', notificationSettingsSchema);
const AbuseCaseModel = getModel('AbuseCase', abuseCaseSchema);
const SecurityEventModel = getModel('SecurityEvent', securityEventSchema);
const SystemSettingModel = getModel('SystemSetting', systemSettingSchema);
const AlertEmailCooldownModel = getModel('AlertEmailCooldown', alertEmailCooldownSchema);
const LegalAcceptanceModel = getModel('LegalAcceptance', legalAcceptanceSchema);
const CookieConsentModel = getModel('CookieConsent', cookieConsentSchema);
const DataSubjectRequestModel = getModel('DataSubjectRequest', dataSubjectRequestSchema);
const BreachNotificationModel = getModel('BreachNotification', breachNotificationSchema);
const SubprocessorModel = getModel('Subprocessor', subprocessorSchema);
const SubprocessorObjectionModel = getModel('SubprocessorObjection', subprocessorObjectionSchema);
const LegalAuditLogModel = getModel('LegalAuditLog', legalAuditLogSchema);
const LegalVersionModel = getModel('LegalVersion', legalVersionSchema);
const AgentReleaseModel = getModel('AgentRelease', agentReleaseSchema);
const IdentityVerificationSessionModel = getModel(
  'IdentityVerificationSession',
  identityVerificationSessionSchema,
);

const MigrationModel = getModel('Migration', migrationSchema);
const MigrationManifestModel = getModel('MigrationManifest', migrationManifestSchema);
const MigrationTaskModel = getModel('MigrationTask', migrationTaskSchema);
const MigrationCredentialModel = getModel('MigrationCredential', migrationCredentialSchema);
const MigrationLogModel = getModel('MigrationLog', migrationLogSchema);
const DomainRequestModel = getModel('DomainRequest', domainRequestSchema);

// ── App Marketplace (PRD v2) ─────────────────────────────────────────────

const appSchema = new Schema(
  {
    _id: stringId,
    name: { type: String, required: true },
    slug: { type: String, required: true, unique: true, index: true },
    category: {
      type: String,
      enum: ['support', 'dev-tool', 'ai', 'website'],
      required: true,
    },
    icon: { type: String },
    description: { type: String },
    dockerCompose: { type: String },
    minRam: { type: Number, required: true },
    recommendedRam: { type: Number, required: true },
    minDisk: { type: Number, required: true },
    defaultPort: { type: Number, required: true },
    envVars: { type: mixed, default: [] },
    /**
     * Extra services the app needs beyond its own containers (databases,
     * caches). Each entry is `{ key, label, envKey, required, managed,
     * managedPriceUsd, hint }` — see AppDependency in types.ts. Drives the
     * deploy wizard's "bring your own or let us host it" prompt.
     */
    dependencies: { type: mixed, default: [] },
    status: {
      // DRAFT = admin-only (test before publish); ACTIVE = customer marketplace; DISABLED = hidden
      type: String,
      enum: ['DRAFT', 'ACTIVE', 'DISABLED'],
      default: 'ACTIVE',
    },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

// ── Cluster (PRD v2) ─────────────────────────────────────────────────────

const clusterSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    appId: { type: String, required: true, index: true },
    planId: { type: String, required: true },
    image: { type: String, default: 'ubuntu-24.04' },
    status: {
      type: String,
      enum: Object.values(ClusterStatus),
      default: ClusterStatus.PROVISIONING,
      index: true,
    },
    incusName: { type: String },
    domain: { type: String },
    ipv4: { type: String },
    port: { type: Number },
    /** Customer-supplied dependency values, AES-256-GCM encrypted at rest. */
    envEnc: { type: mixed, default: {} },
    /** Dependency keys NairaCloud provisions for the customer (billed extra). */
    managedServices: { type: [String], default: [] },
    /** USD/month added by managed dependencies, on top of the plan price. */
    monthlyExtraUsd: { type: Number, default: 0 },
    /** Plan price + managed dependencies, USD/month. */
    monthlyTotalUsd: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);

const AppModel = getModel('App', appSchema);
const ClusterModel = getModel('Cluster', clusterSchema);

/** Customer instance filesystem backup stored on the control-plane host. */
const backupSchema = new Schema(
  {
    _id: stringId,
    instanceId: { type: String, required: true, index: true },
    userId: { type: String, required: true, index: true },
    organizationId: { type: String },
    /** Node the guest lived on when the archive was taken (audit only). */
    nodeIdAtBackup: { type: String },
    hostname: { type: String },
    image: { type: String },
    status: {
      type: String,
      enum: Object.values(BackupStatus),
      default: BackupStatus.PENDING,
      index: true,
    },
    trigger: { type: String, enum: ['manual', 'auto'], default: 'manual' },
    bytes: { type: Number },
    sha256: { type: String },
    /** Path relative to BACKUP_ROOT, e.g. `{instanceId}/{backupId}.tar.gz`. */
    relPath: { type: String },
    absPathHint: { type: String },
    errorMessage: { type: String },
    startedAt: { type: Date },
    completedAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  baseOpts,
);
backupSchema.index({ instanceId: 1, createdAt: -1 });
backupSchema.index({ userId: 1, createdAt: -1 });

const BackupModel = getModel('Backup', backupSchema);

export {
  AbuseCaseModel,
  AgentJobModel,
  AgentReleaseModel,
  AlertEmailCooldownModel,
  ApiKeyModel,
  AppModel,
  BackupModel,
  ClusterModel,
  ServiceAgentKeyModel,
  AuditLogModel,
  BreachNotificationModel,
  BuildLogModel,
  BuildLogStreamModel,
  BuildLogStreamChunkModel,
  BuildJobModel,
  CookieConsentModel,
  DataSubjectRequestModel,
  DomainRequestModel,
  IdentityVerificationSessionModel,
  IncidentModel,
  InstanceModel,
  InvoiceModel,
  IpAllocationModel,
  LegalAcceptanceModel,
  LegalAuditLogModel,
  LegalVersionModel,
  MigrationCredentialModel,
  MigrationLogModel,
  MigrationManifestModel,
  MigrationModel,
  MigrationTaskModel,
  NodeModel,
  NotificationModel,
  NotificationSettingsModel,
  OrganizationMemberModel,
  OrganizationModel,
  WorkspaceModel,
  PaymentMethodModel,
  PaymentModel,
  PlanModel,
  PartnerDeploymentBillingModel,
  PartnerProgramModel,
  PartnerUsageModel,
  ReferralHistoryModel,
  ReferralModel,
  RefreshTokenModel,
  SecurityEventModel,
  SshKeyModel,
  SubprocessorModel,
  SubprocessorObjectionModel,
  SubscriptionModel,
  SupportMacroModel,
  SupportMessageModel,
  SupportTicketModel,
  SystemSettingModel,
  UsageMetricModel,
  UsageRollupModel,
  UserModel,
  WaitlistEntryModel,
};

export type UserDocument = typeof UserModel extends Model<infer D> ? D : never;
export type SecurityEventDocument = typeof SecurityEventModel extends Model<infer D> ? D : never;
export type OrganizationDocument = typeof OrganizationModel extends Model<infer D> ? D : never;
export type InstanceDocument = typeof InstanceModel extends Model<infer D> ? D : never;
export type AuditLogDocument = typeof AuditLogModel extends Model<infer D> ? D : never;
export type BuildLogDocument = typeof BuildLogModel extends Model<infer D> ? D : never;
export type LegalAcceptanceDocument =
  typeof LegalAcceptanceModel extends Model<infer D> ? D : never;
export type LegalVersionDocument = typeof LegalVersionModel extends Model<infer D> ? D : never;
export type CookieConsentDocument = typeof CookieConsentModel extends Model<infer D> ? D : never;
export type DataSubjectRequestDocument =
  typeof DataSubjectRequestModel extends Model<infer D> ? D : never;
export type BreachNotificationDocument =
  typeof BreachNotificationModel extends Model<infer D> ? D : never;
export type SubprocessorDocument = typeof SubprocessorModel extends Model<infer D> ? D : never;
export type SubprocessorObjectionDocument =
  typeof SubprocessorObjectionModel extends Model<infer D> ? D : never;
export type LegalAuditLogDocument = typeof LegalAuditLogModel extends Model<infer D> ? D : never;
export type PartnerProgramDocument = typeof PartnerProgramModel extends Model<infer D> ? D : never;
export type PartnerUsageDocument = typeof PartnerUsageModel extends Model<infer D> ? D : never;
export type PartnerDeploymentBillingDocument =
  typeof PartnerDeploymentBillingModel extends Model<infer D> ? D : never;
export type BuildLogStreamDocument = typeof BuildLogStreamModel extends Model<infer D> ? D : never;
export type BuildLogStreamChunkDocument =
  typeof BuildLogStreamChunkModel extends Model<infer D> ? D : never;
export type BuildJobDocument = typeof BuildJobModel extends Model<infer D> ? D : never;
export type IdentityVerificationSessionDocument =
  typeof IdentityVerificationSessionModel extends Model<infer D> ? D : never;
export type MigrationDocument = typeof MigrationModel extends Model<infer D> ? D : never;
export type MigrationManifestDocument =
  typeof MigrationManifestModel extends Model<infer D> ? D : never;
export type MigrationTaskDocument = typeof MigrationTaskModel extends Model<infer D> ? D : never;
export type MigrationCredentialDocument =
  typeof MigrationCredentialModel extends Model<infer D> ? D : never;
export type MigrationLogDocument = typeof MigrationLogModel extends Model<infer D> ? D : never;
export type DomainRequestDocument = typeof DomainRequestModel extends Model<infer D> ? D : never;
