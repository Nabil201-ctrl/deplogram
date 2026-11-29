/**
 * Security layer for the instance platform — defense in depth, reusable by any
 * control-plane host. Reuses the Backend's actual patterns:
 *
 *  - Non-enumerable instance IDs (`cuid`-style) — see
 *    `backend/packages/mongoose/src/cuid.ts` (used to prevent ID enumeration).
 *  - Ownership checks that fail closed without leaking existence (IDOR) — see
 *    `backend/packages/domain/src/instances/instances.service.ts:get()`
 *  - Audit trail written for every security-relevant action — see
 *    `backend/packages/domain/src/audit-log/audit-log.service.ts`.
 *  - RBAC via RolesGuard —
 *    `backend/packages/common/src/guards/roles.guard.ts`.
 *
 * Layered to match the platform security model (tenant isolation, host
 * security, network, control-plane, API, node-agent, secrets, resource abuse).
 */

import type { Instance } from './instance';
import type { ProvisioningEngine } from './engine/provisioning';

/* ------------------------------------------------------------------ *
 * Identity & identifiers
 * ------------------------------------------------------------------ */

/** Non-enumerable instance/customer IDs (cuid-style) to prevent enumeration. */
export function genInstanceId(): string {
  const rand = (n: number): string => {
    let s = '';
    while (s.length < n) s += Math.random().toString(36).slice(2);
    return s.slice(0, n);
  };
  return `c${Date.now().toString(36)}${rand(13)}`;
}

/** Roles understood by authorization checks (NOT the only RBAC source). */
export type Role = 'CUSTOMER' | 'PARTNER' | 'SUPPORT' | 'ADMIN' | 'SYSTEM';

/** The authenticated principal making a request. */
export interface Requester {
  userId: string;
  role: Role;
  /** Org membership for org-scoped resources. */
  organizationId?: string;
  /** Request provenance, for the audit trail. */
  ip?: string;
  userAgent?: string;
}

/* ------------------------------------------------------------------ *
 * Audit trail
 * ------------------------------------------------------------------ */

export const AUDIT_ACTIONS = [
  'instance_created',
  'instance_deleted',
  'instance_rebuilt',
  'instance_started',
  'instance_stopped',
  'instance_restarted',
  'instance_suspended',
  'instance_migrated',
  'resources_changed',
  'port_opened',
  'port_closed',
  'domain_added',
  'credentials_changed',
  'admin_login',
  'permission_changed',
  'node_registered',
  'node_removed',
  'backup_restored',
  'auth_failure',
  'rate_limited',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditResource =
  | 'instance'
  | 'node'
  | 'port'
  | 'domain'
  | 'backup'
  | 'deployment'
  | 'credential'
  | 'auth'
  | 'setting';

/** Every auditable, security-relevant action. */
export interface AuditEvent {
  timestamp: string;
  actor: { userId?: string; role: Role };
  action: AuditAction;
  resource: AuditResource;
  resourceId?: string;
  instanceId?: string;
  metadata?: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
}

/** An append-only audit sink. The Backend backs this with the AuditLog model. */
export interface AuditLog {
  write(event: Omit<AuditEvent, 'timestamp'>): Promise<void> | void;
  query(q?: {
    userId?: string;
    resource?: AuditResource;
    instanceId?: string;
    action?: AuditAction;
  }): Promise<AuditEvent[]>;
}

/* ------------------------------------------------------------------ *
 * Authorization
 * ------------------------------------------------------------------ */

/**
 * Who may act on an instance. Mirrors the Backend's ownership check:
 * admins/support bypass ownership, everyone else must own it.
 */
export const ADMIN_ROLES: ReadonlySet<Role> = new Set(['ADMIN', 'SUPPORT', 'SYSTEM']);

/**
 * Fail-closed ownership check. A non-owner (who is not an admin) gets a
 * `SecurityError` so the caller can map it to 404 — never confirming whether
 * the resource exists. This is the core IDOR protection.
 */
export function assertOwnership(
  instance: Pick<Instance, 'ownerId' | 'organizationId'> | null,
  requester: Requester,
): void {
  if (!instance) throw new SecurityError('NOT_FOUND', 'Instance not found');
  const isAdmin = ADMIN_ROLES.has(requester.role);
  const isOwner =
    instance.ownerId === requester.userId ||
    (!!requester.organizationId && instance.organizationId === requester.organizationId);
  if (!isOwner && !isAdmin) throw new SecurityError('NOT_FOUND', 'Instance not found');
}

export class SecurityError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'SecurityError';
  }
}

/** RBAC gate for administrative actions. */
export function requireRole(requester: Requester, ...roles: Role[]): void {
  if (!roles.includes(requester.role)) {
    throw new SecurityError('FORBIDDEN', `Requires one of: ${roles.join(', ')}`);
  }
}

/** Node-agent → control-plane authentication (HMAC over request canonical form). */
export interface NodeAuth {
  nodeId: string;
  /** HMAC-SHA256(secret, timestamp + method + path + body). */
  signature: string;
  timestamp: number;
}

export interface NodeAuthenticator {
  /** Verify a node-agent request. Throws SecurityError on failure. */
  verify(nodeId: string, auth: NodeAuth, payload: unknown): Promise<void>;
}

/* ------------------------------------------------------------------ *
 * Resource abuse protection (layer 11)
 * ------------------------------------------------------------------ */

export type ResourceLimit =
  | { kind: 'cpu'; max: number }
  | { kind: 'ramMb'; max: number }
  | { kind: 'storageGb'; max: number }
  | { kind: 'processes'; max: number }
  | { kind: 'ports'; max: number }
  | { kind: 'bandwidthMbps'; max: number }
  | { kind: 'backups'; max: number }
  | { kind: 'deploymentsPerHour'; max: number }
  | { kind: 'apiRequestsPerMinute'; max: number };

export interface ResourceGovernor {
  /** True when the tenant is under all applicable limits. */
  checkLimits(
    requester: Requester,
    limits: ResourceLimit[],
    usage: Record<string, number>,
  ): boolean;
  recordUsage(requester: Requester, kind: ResourceLimit['kind'], n?: number): Promise<void>;
}

/* ------------------------------------------------------------------ *
 * Secure clean-up on delete (layer 15)
 * ------------------------------------------------------------------ */

/**
 * Operations the control plane expects the runtime/node to perform when an
 * instance is deleted, so no credentials/ports/volumes leak to a successor.
 * The node agent enforces these on deleteInstance; the control plane tracks
 * that they were issued.
 */
export interface InstanceCleanUp {
  /** Unpublish every port the instance owned. */
  releasePorts(instance: Instance): Promise<void>;
  /** Revoke / destroy per-instance credentials (SSH keys, passwords). */
  revokeCredentials(instance: Instance): Promise<void>;
  /** Detach and destroy the instance's persistent volume(s). */
  destroyVolumes(instance: Instance): Promise<void>;
  /** Revoke any domain/TLS bindings. */
  revokeDomains(instance: Instance): Promise<void>;
  /** Drop firewall rules that referenced this instance. */
  dropFirewallRules(instance: Instance): Promise<void>;
}

/* ------------------------------------------------------------------ *
 * Secure provisioning engine — authZ + audit around the orchestrator
 * ------------------------------------------------------------------ */

/**
 * Wraps the framework-agnostic ProvisioningEngine with authorization, audit,
 * and secure clean-up so that every customer action is ownership-checked,
 * every admin action is logged, and deletes always clean up.
 */
export class SecureProvisioningEngine {
  constructor(
    private readonly engine: ProvisioningEngine,
    private readonly audit: AuditLog,
    private readonly cleanup: InstanceCleanUp,
  ) {}

  async provision(requester: Requester, instanceId: string): Promise<void> {
    const instance = await this.engine.store.loadProvisionContext(instanceId);
    assertOwnership(instance, requester);
    await this.audit.write({
      actor: { userId: requester.userId, role: requester.role },
      action: 'instance_created',
      resource: 'instance',
      resourceId: instanceId,
      instanceId,
      ip: requester.ip,
      userAgent: requester.userAgent,
    });
    try {
      await this.engine.provision(instanceId);
    } catch (err: any) {
      await this.audit.write({
        actor: { userId: requester.userId, role: requester.role },
        action: 'instance_created',
        resource: 'instance',
        resourceId: instanceId,
        instanceId,
        metadata: { outcome: 'failed', error: err?.message ?? String(err) },
        ip: requester.ip,
      });
      throw err;
    }
  }

  async destroy(requester: Requester, instanceId: string): Promise<void> {
    const instance = await this.engine.store.loadProvisionContext(instanceId);
    assertOwnership(instance, requester);
    await this.audit.write({
      actor: { userId: requester.userId, role: requester.role },
      action: 'instance_deleted',
      resource: 'instance',
      resourceId: instanceId,
      instanceId,
      ip: requester.ip,
    });
    await this.engine.destroy(instanceId);
    // Secure clean-up: ports, credentials, volumes, domains, firewall.
    await this.cleanup.releasePorts(instance!);
    await this.cleanup.revokeCredentials(instance!);
    await this.cleanup.revokeDomains(instance!);
    await this.cleanup.dropFirewallRules(instance!);
    // destroyVolumes runs last and best-effort; audit even if it fails.
    try {
      await this.cleanup.destroyVolumes(instance!);
    } catch (err: any) {
      await this.audit.write({
        actor: { userId: requester.userId, role: requester.role },
        action: 'instance_deleted',
        resource: 'instance',
        resourceId: instanceId,
        metadata: { volumesCleanUpFailed: err?.message ?? String(err) },
        ip: requester.ip,
      });
    }
  }

  async rebuild(requester: Requester, instanceId: string, image: string): Promise<void> {
    const instance = await this.engine.store.loadProvisionContext(instanceId);
    assertOwnership(instance, requester);
    await this.audit.write({
      actor: { userId: requester.userId, role: requester.role },
      action: 'instance_rebuilt',
      resource: 'instance',
      resourceId: instanceId,
      instanceId,
      metadata: { image },
      ip: requester.ip,
    });
    await this.engine.rebuild(instanceId, image);
  }
}
