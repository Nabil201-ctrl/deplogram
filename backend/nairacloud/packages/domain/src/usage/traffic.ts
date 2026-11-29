import { roundMoney } from '../pricing/pricing.calculator';

/**
 * Convert cumulative docker Net I/O samples (MB) into period traffic (GB).
 * Counters reset on container restart — positive deltas are summed; a drop
 * adds the post-reset value.
 */
export function trafficGbFromCumulativeMb(samples: Array<{ networkMb?: number | null }>): number {
  if (samples.length === 0) return 0;
  let trafficMb = 0;
  let prev: number | null = null;
  for (const row of samples) {
    const cur =
      typeof row.networkMb === 'number' && Number.isFinite(row.networkMb) ? row.networkMb : 0;
    if (prev !== null) {
      const delta = cur - prev;
      if (delta >= 0) trafficMb += delta;
      else trafficMb += cur;
    }
    prev = cur;
  }
  return roundMoney(trafficMb / 1024);
}
