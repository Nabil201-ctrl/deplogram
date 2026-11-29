/**
 * Billing (control plane) — rate plans, resource accounting, and a prepaid
 * ledger. One of the three control-plane peers in the platform diagram
 * (Billing / IPAM / Scheduler).
 *
 * Mirrors the Backend's wallet ledger model but expressed runtime-agnostic:
 * money truth lives in the app ledger; payments are funding ingress.
 */

import type { Resources } from './instance';

/** What a customer pays for a plan, per unit time. */
export interface Plan {
  id: string;
  slug: string;
  name: string;
  cpu: number;
  ramMb: number;
  storageGb: number;
  /** NGN per billing period. */
  priceNgn: number;
  /** `shared` (basic, host port) or `routed` (dedicated public IPv4). */
  networkMode: 'shared' | 'routed';
  /** Capability profile granted to instances on this plan. */
  capSet: 'minimal' | 'docker' | 'full';
  /** Whether instances on this plan are dedicated (privileged allowed). */
  dedicated: boolean;
  /** Max instances this account may hold on the plan's org. */
  maxInstancesPerOrg: number;
}

/** A prepaid balance and the transactions that move it. */
export interface Wallet {
  balanceNgn: number;
  currency: 'NGN';
}

export type DebitResult =
  | { ok: true; balanceAfter: number }
  | { ok: false; reason: 'INSUFFICIENT_FUNDS' | 'PLAN_NOT_PAID' };

/** Minimal, prepaid-first billing ledger. */
export interface BillingLedger {
  /** Current balance for a tenant. */
  balance(userId: string): Promise<Wallet>;
  /** Transactional debit; fails the whole provision if underfunded. */
  debit(tx: {
    userId: string;
    amountNgn: number;
    reference: string;
    description: string;
  }): Promise<DebitResult>;
  /** Recurring charge (subscription renewal). */
  charge(tx: {
    userId: string;
    amountNgn: number;
    reference: string;
    description: string;
  }): Promise<DebitResult>;
}

/** Does this plan/resource combo require payment up front (nonzero cost)? */
export function requiresPayment(plan: Plan): boolean {
  return plan.priceNgn > 0;
}

/** Convert a plan into the resource ask the scheduler consumes. */
export function toResourceAsk(plan: Plan): Resources {
  return {
    cpu: plan.cpu,
    ramMb: plan.ramMb,
    storageGb: plan.storageGb,
    capSet: plan.capSet,
    networkMode: plan.networkMode,
  };
}
