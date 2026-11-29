import type {
  NormalizedPlanPricing,
  PlanPricingConfig,
  PlanQuote,
  PricingLine,
  PricingQuoteResult,
  PricingRequest,
  RecommendedQuote,
} from './pricing.types';

/** Money is stored in naira; keep kobo precision and round once at the end. */
export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * Normalise a mongoose document (or a plain object) into the shape the
 * calculator can trust. Missing fields are zero: an unconfigured plan keeps
 * today's behaviour (base price only, no metered overage).
 */
export function normalizePlanPricing(plan: PlanPricingConfig): NormalizedPlanPricing {
  const id = plan.id ?? plan._id;
  return {
    id: id === undefined || id === null ? '' : String(id),
    name: plan.name ?? '',
    slug: plan.slug ?? '',
    status: plan.status ?? 'ACTIVE',
    sortOrder: nonNegative(plan.sortOrder),
    cpu: nonNegative(plan.cpu),
    ramMb: nonNegative(plan.ramMb),
    storageGb: nonNegative(plan.storageGb),
    priceNgn: nonNegative(plan.priceNgn),
    includedActiveUsers: nonNegative(plan.includedActiveUsers),
    perActiveUserNgn: nonNegative(plan.perActiveUserNgn),
    includedTrafficGb: nonNegative(plan.includedTrafficGb),
    perTrafficGbNgn: nonNegative(plan.perTrafficGbNgn),
    perExtraCpuNgn: nonNegative(plan.perExtraCpuNgn),
    perExtraRamGbNgn: nonNegative(plan.perExtraRamGbNgn),
    perExtraStorageGbNgn: nonNegative(plan.perExtraStorageGbNgn),
  };
}

export function normalizePricingRequest(request: PricingRequest = {}): PlanQuote['requested'] {
  return {
    activeUsers: nonNegative(request.activeUsers),
    trafficGb: nonNegative(request.trafficGb),
    cpu: nonNegative(request.cpu),
    ramGb: nonNegative(request.ramGb),
    storageGb: nonNegative(request.storageGb),
  };
}

/**
 * Quote one plan for a workload.
 *
 * The base price always covers the plan's compute caps plus its user and
 * traffic allowances. Anything above an allowance is billed at the plan's
 * unit rate; a zero rate means that dimension is not metered.
 */
export function quotePlan(
  planInput: PlanPricingConfig,
  requestInput: PricingRequest = {},
): PlanQuote {
  const plan = normalizePlanPricing(planInput);
  const request = normalizePricingRequest(requestInput);

  const included = {
    activeUsers: plan.includedActiveUsers,
    trafficGb: plan.includedTrafficGb,
    cpu: plan.cpu,
    ramGb: plan.ramMb / 1024,
    storageGb: plan.storageGb,
  };
  const overage = {
    activeUsers: Math.max(0, request.activeUsers - included.activeUsers),
    trafficGb: Math.max(0, request.trafficGb - included.trafficGb),
    cpu: Math.max(0, request.cpu - included.cpu),
    ramGb: Math.max(0, request.ramGb - included.ramGb),
    storageGb: Math.max(0, request.storageGb - included.storageGb),
  };

  const lines: PricingLine[] = [
    {
      code: 'base',
      label: `${plan.name || 'Plan'} base`,
      quantity: 1,
      unit: 'month',
      unitPriceNgn: plan.priceNgn,
      amountNgn: plan.priceNgn,
    },
  ];

  const addLine = (
    code: PricingLine['code'],
    label: string,
    quantity: number,
    unit: string,
    unitPriceNgn: number,
  ) => {
    if (quantity <= 0 || unitPriceNgn <= 0) return;
    lines.push({
      code,
      label,
      quantity,
      unit,
      unitPriceNgn,
      amountNgn: roundMoney(quantity * unitPriceNgn),
    });
  };

  addLine(
    'users',
    'Additional active users',
    overage.activeUsers,
    'active user',
    plan.perActiveUserNgn,
  );
  addLine('traffic', 'Traffic overage', overage.trafficGb, 'GB', plan.perTrafficGbNgn);
  addLine('cpu', 'Extra vCPU', overage.cpu, 'vCPU', plan.perExtraCpuNgn);
  addLine('ram', 'Extra RAM', overage.ramGb, 'GB', plan.perExtraRamGbNgn);
  addLine('storage', 'Extra storage', overage.storageGb, 'GB', plan.perExtraStorageGbNgn);

  // A plan with no allowance and no rate for a dimension is "unlimited/free"
  // for that dimension. That is how every plan behaved before metering existed.
  const usersUnlimited = plan.includedActiveUsers === 0 && plan.perActiveUserNgn === 0;
  const fits = {
    users: usersUnlimited || request.activeUsers <= included.activeUsers,
    traffic: request.trafficGb <= included.trafficGb,
    cpu: request.cpu <= included.cpu,
    ram: request.ramGb <= included.ramGb,
    storage: request.storageGb <= included.storageGb,
    provisionable: false,
  };
  fits.provisionable = fits.users && fits.cpu && fits.ram && fits.storage;

  const warnings: string[] = [];

  if (overage.activeUsers > 0) {
    warnings.push(
      plan.perActiveUserNgn > 0
        ? `${overage.activeUsers.toLocaleString('en-NG')} additional active users are billed at NGN ${plan.perActiveUserNgn.toLocaleString('en-NG')} per user/month.`
        : `${overage.activeUsers.toLocaleString('en-NG')} additional active users are not billed — this plan has no per-user rate configured.`,
    );
  }
  if (overage.trafficGb > 0) {
    warnings.push(
      plan.perTrafficGbNgn > 0
        ? `${overage.trafficGb.toLocaleString('en-NG')} GB over the traffic allowance is billed at NGN ${plan.perTrafficGbNgn.toLocaleString('en-NG')} per GB.`
        : `${overage.trafficGb.toLocaleString('en-NG')} GB is over the traffic allowance — this plan is unmetered, so no overage is charged.`,
    );
  }

  const computeOverage = overage.cpu > 0 || overage.ramGb > 0 || overage.storageGb > 0;
  if (computeOverage) {
    const hasRate =
      (overage.cpu > 0 && plan.perExtraCpuNgn > 0) ||
      (overage.ramGb > 0 && plan.perExtraRamGbNgn > 0) ||
      (overage.storageGb > 0 && plan.perExtraStorageGbNgn > 0);
    warnings.push(
      hasRate
        ? 'Usage exceeds the plan allocation; overage is billed, but the hard resource cap still applies. Upgrade to provision more.'
        : 'Usage exceeds the plan allocation and no overage rate is configured. Upgrade to a larger plan for more capacity.',
    );
  }
  if (plan.status === 'LIMITED') {
    warnings.push('This plan is currently waitlisted; seats open in waves as capacity frees up.');
  }

  const totalNgn = roundMoney(lines.reduce((sum, line) => sum + line.amountNgn, 0));
  const effectivePerUserNgn =
    request.activeUsers > 0 ? roundMoney(totalNgn / request.activeUsers) : 0;

  return {
    plan: {
      id: plan.id,
      name: plan.name,
      slug: plan.slug,
      status: plan.status,
      cpu: plan.cpu,
      ramMb: plan.ramMb,
      storageGb: plan.storageGb,
      priceNgn: plan.priceNgn,
    },
    requested: request,
    included,
    overage,
    lines,
    totalNgn,
    effectivePerUserNgn,
    fits,
    warnings,
  };
}

/** Stable sort: equal totals keep the catalog order (sortOrder from the DB). */
function byPrice(a: PlanQuote, b: PlanQuote): number {
  return a.totalNgn - b.totalNgn;
}

/**
 * Pick the cheapest plan that can actually provision the requested users and
 * compute. If no plan fits, the cheapest metered quote wins and carries a
 * warning; that keeps the calculator useful for out-of-range workloads.
 */
export function recommendPlan(
  plans: PlanPricingConfig[],
  requestInput: PricingRequest = {},
): PricingQuoteResult {
  const request = normalizePricingRequest(requestInput);
  const quotes = plans.map((plan) => quotePlan(plan, request)).sort(byPrice);

  if (quotes.length === 0) {
    throw new Error('No plans available to quote');
  }

  const provisionable = quotes.filter((quote) => quote.fits.provisionable);
  const pool = provisionable.length > 0 ? provisionable : quotes;
  const best = pool[0];

  const warnings = [...best.warnings];
  if (provisionable.length === 0) {
    warnings.push(
      'No plan covers the requested users and compute. This estimate includes overage where rates are configured; contact support for a custom size.',
    );
  }

  const alternatives = quotes
    .filter((quote) => quote.plan.id !== best.plan.id)
    .slice(0, 3)
    .map((quote) => ({
      planId: quote.plan.id,
      name: quote.plan.name,
      slug: quote.plan.slug,
      totalNgn: quote.totalNgn,
      fits: quote.fits,
    }));

  return {
    requested: best.requested,
    quote: {
      ...best,
      recommended: true,
      warnings,
      alternatives,
    },
    consideredPlanIds: quotes.map((quote) => quote.plan.id),
  };
}
