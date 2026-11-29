/**
 * Usage-aware pricing.
 *
 * A plan is still the unit of provisioning: it owns the CPU, RAM and storage
 * caps. On top of that, every plan can carry a monthly user allowance and a
 * traffic allowance, plus unit rates for anything used beyond those
 * allowances. A zero rate means "do not meter this dimension", which keeps
 * legacy plans fully backwards compatible.
 */

export type PricingDimension = 'users' | 'traffic' | 'cpu' | 'ram' | 'storage';

export interface PlanPricingConfig {
  id?: string;
  _id?: unknown;
  name?: string | null;
  slug?: string | null;
  status?: string | null;
  sortOrder?: number | null;
  cpu?: number | null;
  ramMb?: number | null;
  storageGb?: number | null;
  priceNgn?: number | null;
  /** Monthly active users included in the base price. */
  includedActiveUsers?: number | null;
  /** NGN per active user above the allowance, per month. 0 = not metered. */
  perActiveUserNgn?: number | null;
  /** GB of traffic included in the base price, per month. */
  includedTrafficGb?: number | null;
  /** NGN per GB above the traffic allowance. 0 = unmetered. */
  perTrafficGbNgn?: number | null;
  /** NGN per vCPU above the plan allocation, per month. */
  perExtraCpuNgn?: number | null;
  /** NGN per GB of RAM above the plan allocation, per month. */
  perExtraRamGbNgn?: number | null;
  /** NGN per GB of storage above the plan allocation, per month. */
  perExtraStorageGbNgn?: number | null;
}

export interface NormalizedPlanPricing {
  id: string;
  name: string;
  slug: string;
  status: string;
  sortOrder: number;
  cpu: number;
  ramMb: number;
  storageGb: number;
  priceNgn: number;
  includedActiveUsers: number;
  perActiveUserNgn: number;
  includedTrafficGb: number;
  perTrafficGbNgn: number;
  perExtraCpuNgn: number;
  perExtraRamGbNgn: number;
  perExtraStorageGbNgn: number;
}

export interface PricingRequest {
  /** Monthly active users of the hosted app. */
  activeUsers?: number;
  /** GB of network traffic per month. */
  trafficGb?: number;
  /** Requested vCPU allocation. */
  cpu?: number;
  /** Requested RAM in GB. */
  ramGb?: number;
  /** Requested storage in GB. */
  storageGb?: number;
}

export interface PricingLine {
  code: 'base' | 'users' | 'traffic' | 'cpu' | 'ram' | 'storage' | 'auto_backup';
  label: string;
  quantity: number;
  unit: string;
  unitPriceNgn: number;
  amountNgn: number;
}

export interface PlanFit {
  users: boolean;
  traffic: boolean;
  cpu: boolean;
  ram: boolean;
  storage: boolean;
  /** Users and compute fit; traffic may still be metered. */
  provisionable: boolean;
}

export interface PlanQuote {
  plan: {
    id: string;
    name: string;
    slug: string;
    status: string;
    cpu: number;
    ramMb: number;
    storageGb: number;
    priceNgn: number;
  };
  requested: {
    activeUsers: number;
    trafficGb: number;
    cpu: number;
    ramGb: number;
    storageGb: number;
  };
  included: {
    activeUsers: number;
    trafficGb: number;
    cpu: number;
    ramGb: number;
    storageGb: number;
  };
  overage: {
    activeUsers: number;
    trafficGb: number;
    cpu: number;
    ramGb: number;
    storageGb: number;
  };
  lines: PricingLine[];
  totalNgn: number;
  /** total / activeUsers, useful for unit economics. 0 when there are no users. */
  effectivePerUserNgn: number;
  fits: PlanFit;
  warnings: string[];
}

export interface RecommendedQuote extends PlanQuote {
  recommended: boolean;
  alternatives: Array<{
    planId: string;
    name: string;
    slug: string;
    totalNgn: number;
    fits: PlanFit;
  }>;
}

export interface PricingQuoteResult {
  requested: PlanQuote['requested'];
  quote: RecommendedQuote;
  /** Plans considered for this quote, in recommendation order. */
  consideredPlanIds: string[];
}
