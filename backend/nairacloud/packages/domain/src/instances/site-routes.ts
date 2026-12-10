import { randomBytes } from 'crypto';

/** Phase 1 platform zone for guest Hosts (wildcard *.nairacloud.xyz → node IP). */
export const PLATFORM_SITE_ZONE = 'nairacloud.xyz';

// Shared Deplogram clusters need one route per project in addition to system routes.
export const MAX_ROUTES_PER_INSTANCE = 100;

const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;

/** Labels that must not be used as route prefixes (platform / confusing). */
const RESERVED_ROUTE_LABELS = new Set([
  'www',
  'mail',
  'ftp',
  'ns',
  'cdn',
  'admin',
  'nairacloud',
  'ssl',
  'smtp',
  'imap',
  'pop',
]);

const DENIED_ORIGIN_PORTS = new Set([22, 25, 53, 137, 138, 139, 445, 1900, 5353]);

/**
 * Instance hostnames become the bare default site hostname, so they must not
 * take over platform or marketing records that already exist on the zone.
 * Route labels are separate: a customer can still label a site `docs`.
 */
const RESERVED_INSTANCE_HOSTNAMES = new Set([
  'www',
  'web',
  'mail',
  'email',
  'webmail',
  'smtp',
  'imap',
  'pop',
  'ftp',
  'ns',
  'cdn',
  'admin',
  'nairacloud',
  'ssl',
  'docs',
  'api',
  'join',
  'support',
  'status',
  'dashboard',
  'console',
  'app',
  'blog',
  'send',
  'bot',
  'n8n',
  'typebot',
  'mt-link',
  'mt95',
  'dmarc',
  'autodiscover',
  'autoconfig',
]);

export type SiteRoute = {
  label: string;
  originPort: number;
  customDomains?: string[];
};

export type PublicSiteRoute = SiteRoute & {
  hostname: string;
  url: string;
  sslipHostname?: string | null;
  sslipUrl?: string | null;
};

function cleanLabel(value: string): string {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

/**
 * Primary Host for a site.
 *
 * The default `web` route gets the bare instance hostname, Vercel-style:
 * `my-site.nairacloud.xyz`. Additional routes get a label prefix:
 * `api-my-site.nairacloud.xyz`.
 */
export function platformRouteHostname(label: string, instanceHostname: string): string | null {
  const l = cleanLabel(label);
  const h = cleanLabel(instanceHostname);
  if (!l || !h) return null;
  const leaf = l === 'web' ? h : `${l}-${h}`;
  if (leaf.length > 63) return null;
  return `${leaf}.${PLATFORM_SITE_ZONE}`;
}

/** Legacy branded alias kept so old `web-<instance>` links keep working. */
export function legacyPlatformRouteHostname(
  label: string,
  instanceHostname: string,
): string | null {
  const l = cleanLabel(label);
  const h = cleanLabel(instanceHostname);
  if (l !== 'web' || !h) return null;
  const leaf = `web-${h}`;
  if (leaf.length > 63) return null;
  return `${leaf}.${PLATFORM_SITE_ZONE}`;
}

export function platformRouteHostnames(label: string, instanceHostname: string): string[] {
  return [
    platformRouteHostname(label, instanceHostname),
    legacyPlatformRouteHostname(label, instanceHostname),
  ].filter((host): host is string => Boolean(host));
}

export function platformHostsForRoute(routes: SiteRoute[], instanceHostname: string): Set<string> {
  const hosts = new Set<string>();
  for (const route of routes) {
    for (const host of platformRouteHostnames(route.label, instanceHostname)) {
      hosts.add(host);
    }
  }
  return hosts;
}

export function platformRouteUrl(label: string, instanceHostname: string): string | null {
  const host = platformRouteHostname(label, instanceHostname);
  return host ? `https://${host}` : null;
}

/**
 * Short install id used as the app route label so the public URL stays short:
 * `{installId}-{hostname}.nairacloud.xyz` (e.g. `a3f2-mybox.nairacloud.xyz`).
 * Distinct from the cluster main site `{hostname}.nairacloud.xyz`.
 */
export function newAppInstallId(): string {
  return randomBytes(2).toString('hex');
}

/** Digits-safe sslip.io fallback if the NairaCloud hostname is not resolving.
 * Supports both IPv4 (ip.<ipv4>.<leaf>.sslip.io) and IPv6 (ipv6.<ipv6-with-dashes>.sslip.io). */
export function sslipRouteHostname(
  label: string,
  instanceHostname: string,
  nodeIp?: string | null,
  nodeIpv6?: string | null,
): string | null {
  const l = cleanLabel(label);
  const h = cleanLabel(instanceHostname);
  const ipv4 = String(nodeIp ?? '').trim();
  const ipv6 = String(nodeIpv6 ?? '').trim();
  if (!l || !h || (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ipv4) && !/^[0-9a-fA-F:]+$/.test(ipv6)))
    return null;
  const leaf = l === 'web' ? h : `${l}-${h}`;
  if (leaf.length > 63) return null;
  // Prefer IPv4 sslip; fall back to IPv6 sslip when only IPv6 is available.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ipv4)) {
    return `${ipv4}.${leaf}.sslip.io`;
  }
  if (/^[0-9a-fA-F:]+$/.test(ipv6)) {
    return `ipv6.${ipv6.replace(/:/g, '-')}.${leaf}.sslip.io`;
  }
  return null;
}

/** Legacy sslip alias matching the old `web-<instance>` format. */
export function legacySslipRouteHostname(
  label: string,
  instanceHostname: string,
  nodeIp?: string | null,
  nodeIpv6?: string | null,
): string | null {
  const l = cleanLabel(label);
  const h = cleanLabel(instanceHostname);
  const ipv4 = String(nodeIp ?? '').trim();
  const ipv6 = String(nodeIpv6 ?? '').trim();
  if (l !== 'web' || !h || (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ipv4) && !/^[0-9a-fA-F:]+$/.test(ipv6)))
    return null;
  const leaf = `web-${h}`;
  if (leaf.length > 63) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ipv4)) {
    return `${ipv4}.${leaf}.sslip.io`;
  }
  if (/^[0-9a-fA-F:]+$/.test(ipv6)) {
    return `ipv6.${ipv6.replace(/:/g, '-')}.${leaf}.sslip.io`;
  }
  return null;
}

export function validateRouteLabel(label: string): string | null {
  const l = cleanLabel(label);
  if (!LABEL_RE.test(l)) {
    return 'label must be 1–32 chars: lowercase letters, digits, dashes';
  }
  if (RESERVED_ROUTE_LABELS.has(l)) {
    return `label "${l}" is reserved`;
  }
  return null;
}

export function validateInstanceHostname(hostname: string): string | null {
  const h = cleanLabel(hostname);
  if (!h) return 'hostname is required';
  if (RESERVED_INSTANCE_HOSTNAMES.has(h)) {
    return `hostname "${h}" is reserved`;
  }
  return null;
}

export function validateOriginPort(port: number): string | null {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return 'originPort must be 1–65535';
  }
  if (DENIED_ORIGIN_PORTS.has(port)) {
    return `origin port ${port} is not allowed for websites`;
  }
  return null;
}

export function normalizeRoutes(
  routes: unknown,
  fallback?: { webOriginPort?: number; customDomains?: string[] },
): SiteRoute[] {
  const out: SiteRoute[] = [];
  if (Array.isArray(routes)) {
    for (const raw of routes) {
      const r = raw as Partial<SiteRoute>;
      const label = String(r.label ?? '')
        .trim()
        .toLowerCase();
      const originPort = Number(r.originPort);
      if (validateRouteLabel(label) || validateOriginPort(originPort)) continue;
      const customDomains = Array.isArray(r.customDomains)
        ? r.customDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)
        : [];
      out.push({ label, originPort, customDomains });
    }
  }
  if (out.length > 0) return out;
  const port = fallback?.webOriginPort && fallback.webOriginPort > 0 ? fallback.webOriginPort : 80;
  return [
    {
      label: 'web',
      originPort: validateOriginPort(port) ? 80 : port,
      customDomains: Array.isArray(fallback?.customDomains)
        ? fallback!.customDomains!.map((d) => String(d).trim().toLowerCase()).filter(Boolean)
        : [],
    },
  ];
}

export function publicizeRoutes(
  routes: SiteRoute[],
  instanceHostname: string,
  nodeIp?: string | null,
  nodeIpv6?: string | null,
): PublicSiteRoute[] {
  return routes.map((r) => {
    const hostname = platformRouteHostname(r.label, instanceHostname) ?? '';
    const sslipHostname = sslipRouteHostname(r.label, instanceHostname, nodeIp, nodeIpv6);
    return {
      ...r,
      customDomains: r.customDomains ?? [],
      hostname,
      url: hostname ? `https://${hostname}` : '',
      sslipHostname,
      sslipUrl: sslipHostname ? `https://${sslipHostname}` : null,
    };
  });
}

/** Hosts the agent should put in the Caddyfile for one route. */
export function hostsForRoute(
  route: SiteRoute,
  instanceHostname: string,
  nodeIp?: string | null,
  nodeIpv6?: string | null,
): string[] {
  const hosts = platformRouteHostnames(route.label, instanceHostname);
  const sslip = sslipRouteHostname(route.label, instanceHostname, nodeIp, nodeIpv6);
  if (sslip) hosts.push(sslip);
  const legacySslip = legacySslipRouteHostname(route.label, instanceHostname, nodeIp, nodeIpv6);
  if (legacySslip) hosts.push(legacySslip);
  for (const d of route.customDomains ?? []) {
    const h = String(d).trim().toLowerCase();
    if (h) hosts.push(h);
  }
  return [...new Set(hosts)];
}
