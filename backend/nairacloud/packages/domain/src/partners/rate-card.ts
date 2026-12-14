/**
 * Partner rate cards are stored as a Mongoose `Map`, but `.lean()` queries
 * return them as plain objects. Treat both shapes the same so provisioning
 * never crashes on `rateCard.get`.
 */
export type RateCard = Map<string, unknown> | Record<string, unknown> | null | undefined;

/** Resolve a per-plan wholesale override from a Map or a plain object. */
export function resolveRateCardPrice(rateCard: RateCard, planSlug: string | null | undefined): number | undefined {
  if (!planSlug) return undefined;

  let raw: unknown;
  if (rateCard instanceof Map) {
    raw = rateCard.get(planSlug);
  } else if (rateCard && typeof rateCard === 'object') {
    raw = (rateCard as Record<string, unknown>)[planSlug];
  } else {
    return undefined;
  }

  const price = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof price === 'number' && Number.isFinite(price) && price >= 0 ? price : undefined;
}

/**
 * Wholesale price for a partner: the plan price minus the program discount.
 * A missing or invalid discount is treated as zero rather than producing NaN.
 */
export function wholesalePlanPrice(planPriceNgn: number, wholesaleDiscount: unknown): number {
  const base = Number.isFinite(planPriceNgn) ? planPriceNgn : 0;
  const discount =
    typeof wholesaleDiscount === 'number' && Number.isFinite(wholesaleDiscount)
      ? Math.min(Math.max(wholesaleDiscount, 0), 1)
      : 0;
  return base * (1 - discount);
}
