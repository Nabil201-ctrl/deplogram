import { resolveRateCardPrice, wholesalePlanPrice } from './rate-card';

describe('resolveRateCardPrice', () => {
  it('reads a Mongoose Map rate card', () => {
    expect(resolveRateCardPrice(new Map([['starter', 1500]]), 'starter')).toBe(1500);
  });

  it('reads a plain object returned by .lean()', () => {
    expect(resolveRateCardPrice({ starter: 1500 }, 'starter')).toBe(1500);
  });

  it('returns undefined for a plan missing from the rate card', () => {
    expect(resolveRateCardPrice({ starter: 1500 }, 'growth')).toBeUndefined();
  });

  it('returns undefined for empty, null and malformed rate cards', () => {
    expect(resolveRateCardPrice({}, 'starter')).toBeUndefined();
    expect(resolveRateCardPrice(null, 'starter')).toBeUndefined();
    expect(resolveRateCardPrice(undefined, 'starter')).toBeUndefined();
    expect(resolveRateCardPrice({ starter: 'not-a-price' }, 'starter')).toBeUndefined();
    expect(resolveRateCardPrice({ starter: -5 }, 'starter')).toBeUndefined();
  });

  it('returns undefined without a plan slug', () => {
    expect(resolveRateCardPrice({ starter: 1500 }, undefined)).toBeUndefined();
    expect(resolveRateCardPrice(new Map([['starter', 1500]]), '')).toBeUndefined();
  });
});

describe('wholesalePlanPrice', () => {
  it('applies the partner discount', () => {
    expect(wholesalePlanPrice(2000, 0.2)).toBe(1600);
  });

  it('treats a missing discount as zero', () => {
    expect(wholesalePlanPrice(2000, undefined)).toBe(2000);
    expect(wholesalePlanPrice(2000, null)).toBe(2000);
  });

  it('clamps out-of-range and invalid discounts', () => {
    expect(wholesalePlanPrice(2000, 2)).toBe(0);
    expect(wholesalePlanPrice(2000, -1)).toBe(2000);
    expect(wholesalePlanPrice(2000, '0.5')).toBe(2000);
    expect(wholesalePlanPrice(2000, Number.NaN)).toBe(2000);
  });
});
