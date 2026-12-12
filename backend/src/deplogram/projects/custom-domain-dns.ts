import { resolve4, resolve6, resolveCname, resolveTxt } from 'node:dns/promises';
import { isIP } from 'node:net';

export function validDomain(domain: string): boolean {
  return domain.length <= 253 && !isIP(domain) &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain);
}

export async function ownsDomain(domain: string, projectId: string): Promise<boolean> {
  if (!validDomain(domain)) return false;
  const records = await resolveTxt(`_deplogram.${domain}`).catch(() => []);
  return records.some(parts => parts.join('') === `deplogram-project=${projectId}`);
}

export async function pointsToHost(domain: string, host: string): Promise<boolean> {
  if (!validDomain(domain) || !validDomain(host) || domain === host) return false;
  const aliases = await resolveCname(domain).catch(() => []);
  if (aliases.some(alias => alias.toLowerCase().replace(/\.$/, '') === host)) return true;
  const addresses = async (name: string) => (await Promise.all([
    resolve4(name).catch(() => []), resolve6(name).catch(() => []),
  ])).flat();
  const [actual, expected] = await Promise.all([addresses(domain), addresses(host)]);
  return actual.length > 0 && actual.every(ip => expected.includes(ip));
}
