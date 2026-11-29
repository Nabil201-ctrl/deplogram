/**
 * Compute node + control-plane composition.
 *
 * Two network planes are separated (per the platform architecture):
 *  - **management network** — platform ↔ node; customers cannot reach it.
 *  - **data network** — customer ↔ instance; isolated per tenant.
 *
 * The control plane composes Billing, IPAM, and the Scheduler as peers, and
 * delegates runtime work to compute nodes behind a ProviderAdapter.
 */

import type { BillingLedger, Plan } from './billing';
import type { IPAM } from './ipam';
import type { InstanceScheduler } from './engine/scheduler';
import type { ProvisioningEngine } from './engine/provisioning';
import type { IPv4 } from './network';

/** The two separated network planes on a node. */
export interface NodeNetworks {
  /** Management plane (platform → node). NEVER exposed to customers. */
  management: { cidr: string; gateway: string };
  /** Customer/data plane (customer → instance). Tenant-isolated segments. */
  data: { cidr: string; gateway: string };
}

/** A registered compute node known to the control plane. */
export interface ComputeNode {
  id: string;
  name: string;
  provider: string;
  region: string;
  /** Public IPv4 of the node (used for shared-networking / basic instances). */
  publicIp: IPv4;
  /** The separated network planes the node exposes. */
  networks: NodeNetworks;
  /** Live resource capacity the node reports. */
  capacity: { cpu: number; ramMb: number; storageGb: number };
  status: 'ONLINE' | 'DEGRADED' | 'OFFLINE';
}

/** The customer-facing address of a running instance. */
export interface InstanceAddress {
  instanceId: string;
  /** Public IPv4 (routed plans only). Undefined for shared/basic plans. */
  publicIp?: IPv4;
  privateIp: string;
  /** Shared/basic plans expose SSH on an allocated host port. */
  sshPort: number | null;
  networkMode: 'shared' | 'routed';
}

/**
 * The control plane orchestrator — the top-level component in the platform
 * diagram. It owns the customer-facing flow but never runs customer Workloads.
 *
 *  Customer → ControlPlane → Billing / IPAM / Scheduler → ComputeNode (adapter)
 *
 * The instance record is created in storage by the API layer before this runs;
 * provisioning is then a tracked job (`provisioner.provision(instanceId)`).
 * ControlPlane only adds the billing gate and exposes the composed peers.
 */
export class ControlPlane {
  constructor(
    readonly billing: BillingLedger,
    readonly ipam: IPAM,
    readonly scheduler: InstanceScheduler,
    readonly provisioner: ProvisioningEngine,
  ) {}

  /**
   * Billing gate for a plan: debit the prepaid wallet if the plan costs money.
   * Throws `ControlPlaneError` if the tenant cannot be charged; the instance
   * record stays in a pre-provision state and the customer is redirected to
   * checkout / funding. Mirrors the Backend's wallet-first debit.
   */
  async billOrDeny(plan: Plan, userId: string): Promise<void> {
    if (plan.priceNgn <= 0) return; // free plan
    const res = await this.billing.debit({
      userId,
      amountNgn: plan.priceNgn,
      reference: `plan_${plan.id}_${Date.now()}`,
      description: `Plan ${plan.name}`,
    });
    if (!res.ok) throw new ControlPlaneError('PAYMENT_REQUIRED', res.reason);
  }

  /** Delegate lifecycle to the provisioning engine. */
  provision(instanceId: string): Promise<void> {
    return this.provisioner.provision(instanceId);
  }
  destroy(instanceId: string): Promise<void> {
    return this.provisioner.destroy(instanceId);
  }
  rebuild(instanceId: string, image: string): Promise<void> {
    return this.provisioner.rebuild(instanceId, image);
  }

  async address(instanceId: string): Promise<InstanceAddress> {
    const ctx = await this.provisioner.store.loadProvisionContext(instanceId);
    if (!ctx) throw new ControlPlaneError('NOT_FOUND', 'Instance not found');
    return {
      instanceId,
      publicIp: ctx.network.publicIp,
      privateIp: ctx.network.privateIp,
      sshPort: ctx.resources.networkMode === 'routed' ? 22 : null,
      networkMode: ctx.resources.networkMode,
    };
  }
}

export class ControlPlaneError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'ControlPlaneError';
  }
}

// Re-export so consumers import the engine from one place.
export { InstanceScheduler, ProvisioningEngine };
