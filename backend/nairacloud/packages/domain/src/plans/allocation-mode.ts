/** How instances on a plan get a node after payment. */
export type AllocationMode = 'automatic' | 'manual';

/**
 * Resolve allocation mode for a plan.
 * Explicit `allocationMode` wins; otherwise dedicated plans wait for an
 * operator to pair the order to a cluster, shared plans schedule themselves.
 */
export function planAllocationMode(plan: {
  allocationMode?: string | null;
  dedicated?: boolean | null;
}): AllocationMode {
  if (plan.allocationMode === 'manual' || plan.allocationMode === 'automatic') {
    return plan.allocationMode;
  }
  return plan.dedicated ? 'manual' : 'automatic';
}

export function isManualAllocation(plan: {
  allocationMode?: string | null;
  dedicated?: boolean | null;
}): boolean {
  return planAllocationMode(plan) === 'manual';
}
