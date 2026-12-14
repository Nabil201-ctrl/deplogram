// Read-only staging smoke/load test. Never run against production by accident.
// Node 20+. Supply a session cookie for each test workspace via LOAD_COOKIES_JSON.
const base = new URL(process.env.LOAD_BASE_URL ?? 'http://localhost:3000');
if (process.env.LOAD_CONFIRM !== 'staging') throw new Error('Set LOAD_CONFIRM=staging after verifying the target is a staging environment');
const cookies = JSON.parse(process.env.LOAD_COOKIES_JSON ?? '[]');
if (!Array.isArray(cookies) || !cookies.length || cookies.some((value) => typeof value !== 'string' || !value)) {
  throw new Error('Supply LOAD_COOKIES_JSON as a JSON array of test session Cookie headers');
}
function integer(name, fallback, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error('Invalid ' + name);
  return value;
}
const concurrency = integer('LOAD_CONCURRENCY', 20, 500);
const seconds = integer('LOAD_SECONDS', 30, 600);
const path = new URL('/v1/deployments?page=1&pageSize=20&sort=-created', base);
const start = performance.now();
const deadline = start + seconds * 1000;
const timings = [];
let successful = 0;
let failed = 0;
const statuses = {};
await Promise.all(Array.from({ length: concurrency }, async (_, index) => {
  while (performance.now() < deadline) {
    const begun = performance.now();
    try {
      const response = await fetch(path, {
        headers: { cookie: cookies[index % cookies.length] },
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
      const result = await response.json();
      statuses[response.status] = (statuses[response.status] ?? 0) + 1;
      if (response.ok && Array.isArray(result.items) && result.items.length <= 20) successful++;
      else failed++;
    } catch { failed++; statuses.error = (statuses.error ?? 0) + 1; }
    timings.push(performance.now() - begun);
    // Avoid a tight hot loop during a provider/connection outage.
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}));
timings.sort((a, b) => a - b);
const percentile = (p) => Math.round(timings[Math.min(timings.length - 1, Math.ceil(timings.length * p) - 1)] ?? 0);
const summary = { concurrency, successful, failed, statuses, requestsPerSecond: Math.round(timings.length / ((performance.now() - start) / 1000)), p50Ms: percentile(.5), p95Ms: percentile(.95), p99Ms: percentile(.99) };
console.log(JSON.stringify(summary, null, 2));
if (failed / Math.max(1, timings.length) > .01 || summary.p95Ms > 500) process.exitCode = 1;
