import { buildWorkerConcurrency, globalBuildConcurrency } from './worker-capacity';

describe('build concurrency limits', () => {
  it('defaults to the existing local limit and does not change a shared limit by default', () => {
    expect(buildWorkerConcurrency()).toBe(10);
    expect(globalBuildConcurrency()).toBeUndefined();
  });
  it('allows operators to tune per-replica and shared limits independently', () => {
    expect(buildWorkerConcurrency('6')).toBe(6);
    expect(globalBuildConcurrency('24')).toBe(24);
  });
  it.each(['0', '-1', '1.5', 'NaN', 'Infinity', '501'])('rejects unsafe shared limits: %s', (value) => {
    expect(() => globalBuildConcurrency(value)).toThrow();
  });
  it.each(['0', '-1', '1.5', 'NaN', 'Infinity', '51'])('rejects unsafe replica limits: %s', (value) => {
    expect(() => buildWorkerConcurrency(value)).toThrow();
  });
});
