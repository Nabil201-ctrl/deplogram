import { Injectable, Logger } from '@nestjs/common';

type DnsRecord = {
  id: string;
  name: string;
  type: string;
  value: string;
  ttl?: number;
};

type InstanceRef = {
  id: string;
  hostname: string;
};

type SiteRoute = {
  label: string;
  originPort?: number;
  customDomains?: string[];
};

const PLATFORM_MANAGED_TYPES = new Set(['A', 'AAAA', 'CNAME', 'ALIAS']);

/**
 * DNS records must point at a publicly routable address. A node's guest
 * container IP (for example 172.17.0.2) is only reachable from the node
 * itself, so publishing it would make every deployment unreachable.
 */
function isPublicIpv4(value: string): boolean {
  const match = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((part) => part < 0 || part > 255)) return false;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

function platformHostsForRoute(routes: SiteRoute[], instanceHostname: string): Set<string> {
  const hosts = new Set<string>();
  // Route hostnames are `{label}-{instance}` (see NairaCloud's
  // platformRouteHostname); the bare instance hostname is the `web` route's
  // host and `web-{instance}` remains a legacy alias. Using a dot here would
  // create records the edge never serves.
  const instance = String(instanceHostname ?? '').trim().toLowerCase();
  if (!instance) return hosts;
  for (const route of routes) {
    const label = String(route.label ?? '').trim().toLowerCase();
    if (!label) continue;
    hosts.add(label === 'web' ? instance : `${label}-${instance}`);
    if (label === 'web') hosts.add(`web-${instance}`);
  }
  return hosts;
}

/**
 * Keeps the public DNS records for a Deplogram deployment's platform hostname
 * in sync with the control plane. Platform hostnames get explicit A records
 * (and AAAA records when the node has an IPv6 address), so a deployment on any
 * node works without moving the wildcard away from the Vercel marketing sites.
 *
 * All calls are best-effort. A DNS failure must never roll back a deployment
 * that is already live; the sslip alias remains available.
 */
@Injectable()
export class PlatformDnsService {
  private readonly logger = new Logger(PlatformDnsService.name);
  private readonly token: string;
  private readonly teamId: string;
  private readonly zone: string;

  constructor() {
    this.token = String(process.env.VERCEL_API_TOKEN ?? '').trim();
    this.teamId = String(process.env.VERCEL_TEAM_ID ?? '').trim();
    this.zone = String(process.env.PLATFORM_DNS_ZONE ?? 'deplogram.app')
      .trim()
      .toLowerCase();
  }

  get enabled(): boolean {
    return Boolean(this.token && this.zone);
  }

  async syncInstance(
    instance: InstanceRef,
    routes: SiteRoute[],
    nodeIp?: string | null,
    nodeIpv6?: string | null,
    previousRoutes: SiteRoute[] = [],
    previousHostname?: string,
  ): Promise<void> {
    if (!this.enabled) return;
    const ip = String(nodeIp ?? '').trim();
    const ipv6 = String(nodeIpv6 ?? '').trim();
    const looksLikeIpv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(ip);
    const hasIpv4 = looksLikeIpv4 && isPublicIpv4(ip);
    if (looksLikeIpv4 && !hasIpv4) {
      this.logger.warn(
        `DNS sync skipped private IPv4 ${ip} for ${instance.id}; use the node's public address`,
      );
    }
    const hasIpv6 = ipv6 !== '' && /^[0-9a-fA-F:]+$/.test(ipv6);
    if (!hasIpv4 && !hasIpv6) {
      this.logger.warn(`DNS sync skipped for ${instance.id}: node has no IPv4 or IPv6 address`);
      return;
    }

    const desired = platformHostsForRoute(routes, instance.hostname);
    const previous =
      previousRoutes.length > 0
        ? platformHostsForRoute(previousRoutes, previousHostname ?? instance.hostname)
        : new Set<string>();
    if (desired.size === 0 && previous.size === 0) return;

    try {
      const records = await this.listRecords();
      const byName = new Map<string, DnsRecord[]>();
      for (const record of records) {
        const name = this.relativeName(record.name);
        if (name === null) continue;
        const list = byName.get(name) ?? [];
        list.push(record);
        byName.set(name, list);
      }

      // Sync platform hostnames (A/AAAA records pointing to node IP)
      for (const host of desired) {
        await this.syncHostRecords(byName, host, hasIpv4 ? ip : null, hasIpv6 ? ipv6 : null);
      }

      // Sync custom domains (CNAME pointing to platform hostname, or A to node IP for root domains)
      for (const route of routes) {
        for (const customDomain of route.customDomains ?? []) {
          const h = String(customDomain).trim().toLowerCase();
          if (!h) continue;
          // Custom domain CNAME points to the platform hostname
          const cnameTarget = platformHostsForRoute([route], instance.hostname).values().next().value ?? h;
          const existing = byName.get(this.relativeName(h) ?? h) ?? [];
          const goodCname = existing.find((r) => r.type === 'CNAME' && r.value === cnameTarget);
          const conflicts = existing.filter(
            (r) => PLATFORM_MANAGED_TYPES.has(r.type) && r !== goodCname,
          );
          if (goodCname && conflicts.length === 0) continue;
          for (const record of conflicts) {
            await this.deleteRecord(record.id);
          }
          if (!goodCname) {
            await this.createRecord(this.relativeName(h) ?? h, cnameTarget, 'CNAME');
          }
        }
      }

      // Remove stale custom domains that are no longer configured
      for (const route of previousRoutes) {
        for (const customDomain of route.customDomains ?? []) {
          const h = String(customDomain).trim().toLowerCase();
          if (!h) continue;
          if (routes.some((r) => (r.customDomains ?? []).includes(customDomain))) continue;
          const name = this.relativeName(h);
          if (name === null) continue;
          const existing = byName.get(name) ?? [];
          for (const record of existing) {
            if (PLATFORM_MANAGED_TYPES.has(record.type)) {
              await this.deleteRecord(record.id);
            }
          }
        }
      }

      // Remove stale platform hostnames
      for (const host of previous) {
        if (desired.has(host)) continue;
        const name = this.relativeName(host);
        if (name === null) continue;
        const existing = byName.get(name) ?? [];
        for (const record of existing) {
          if (PLATFORM_MANAGED_TYPES.has(record.type)) {
            await this.deleteRecord(record.id);
          }
        }
      }
    } catch (err) {
      this.logger.warn(
        `DNS sync failed for ${instance.id} (${instance.hostname}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async syncHostRecords(
    byName: Map<string, DnsRecord[]>,
    host: string,
    ipv4?: string | null,
    ipv6?: string | null,
  ): Promise<void> {
    const name = this.relativeName(host);
    if (name === null) return;
    const existing = byName.get(name) ?? [];

    if (ipv4) {
      const goodA = existing.find((r) => r.type === 'A' && r.value === ipv4);
      const conflictsA = existing.filter(
        (r) => PLATFORM_MANAGED_TYPES.has(r.type) && r !== goodA && r.type !== 'AAAA',
      );
      if (goodA && conflictsA.length === 0) {
      } else {
        for (const record of conflictsA) {
          await this.deleteRecord(record.id);
        }
        if (!goodA) {
          await this.createRecord(name, ipv4, 'A');
          byName.set(name, [
            ...(byName.get(name) ?? []),
            { id: '', name, type: 'A', value: ipv4 },
          ]);
        }
      }
    }

    if (ipv6) {
      const goodAaaa = existing.find((r) => r.type === 'AAAA' && r.value === ipv6);
      const conflictsAaaa = existing.filter(
        (r) => PLATFORM_MANAGED_TYPES.has(r.type) && r !== goodAaaa && r.type !== 'A',
      );
      if (goodAaaa && conflictsAaaa.length === 0) {
      } else {
        for (const record of conflictsAaaa) {
          await this.deleteRecord(record.id);
        }
        if (!goodAaaa) {
          await this.createRecord(name, ipv6, 'AAAA');
          byName.set(name, [
            ...(byName.get(name) ?? []),
            { id: '', name, type: 'AAAA', value: ipv6 },
          ]);
        }
      }
    }
  }

  private async listRecords(): Promise<DnsRecord[]> {
    const data = await this.request<{ records?: DnsRecord[] }>(
      'GET',
      `/v5/domains/${encodeURIComponent(this.zone)}/records?limit=100`,
    );
    return data.records ?? [];
  }

  private async createRecord(name: string, value: string, type: 'A' | 'AAAA' | 'CNAME'): Promise<void> {
    await this.request('POST', `/v2/domains/${encodeURIComponent(this.zone)}/records`, {
      name,
      type,
      value,
      ttl: 60,
      comment: 'Deplogram site route',
    });
  }

  private async deleteRecord(id: string): Promise<void> {
    await this.request(
      'DELETE',
      `/v2/domains/${encodeURIComponent(this.zone)}/records/${encodeURIComponent(id)}`,
    );
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    data?: unknown,
  ): Promise<T> {
    const url = new URL(`https://api.vercel.com${path}`);
    if (this.teamId) url.searchParams.set('teamId', this.teamId);
    const res = await fetch(url.toString(), {
      method,
      body: data ? JSON.stringify(data) : undefined,
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`Vercel DNS API returned ${res.status}`);
    }
    return (await res.json()) as T;
  }

  private relativeName(host: string): string | null {
    const value = String(host ?? '')
      .trim()
      .toLowerCase()
      .replace(/\.$/, '');
    if (!value) return null;
    if (value === this.zone) return '';
    const suffix = `.${this.zone}`;
    if (value.endsWith(suffix)) return value.slice(0, -suffix.length);
    if (!value.includes('.')) return value;
    return null;
  }
}
