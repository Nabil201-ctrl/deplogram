import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ownsDomain, pointsToHost } from './custom-domain-dns.js';

const dns = vi.hoisted(() => ({
  resolveCname: vi.fn(), resolve4: vi.fn(), resolve6: vi.fn(), resolveTxt: vi.fn(),
}));
vi.mock('node:dns/promises', () => dns);

describe('custom-domain DNS', () => {
  const domain = 'shop.example.com';
  const host = 'project.node.example.net';

  beforeEach(() => {
    for (const lookup of Object.values(dns)) lookup.mockReset().mockResolvedValue([]);
  });

  it('requires the TXT record on this hostname to identify this project', async () => {
    dns.resolveTxt.mockResolvedValue([['deplogram-', 'project=p1']]);
    expect(await ownsDomain(domain, 'p1')).toBe(true);
    expect(dns.resolveTxt).toHaveBeenCalledWith('_deplogram.shop.example.com');
    expect(await ownsDomain(domain, 'p2')).toBe(false);
  });

  it('matches an exact canonical name and rejects lookalikes', async () => {
    dns.resolveCname.mockResolvedValue([host.toUpperCase() + '.']);
    expect(await pointsToHost(domain, host)).toBe(true);
    dns.resolveCname.mockResolvedValue([host + '.elsewhere.org']);
    expect(await pointsToHost(domain, host)).toBe(false);
  });

  it('requires every published address to point to the hosting target', async () => {
    dns.resolve4.mockResolvedValue(['192.0.2.1']);
    expect(await pointsToHost(domain, host)).toBe(true);
    dns.resolve6.mockImplementation(async name => name === domain ? ['2001:db8::1'] : []);
    expect(await pointsToHost(domain, host)).toBe(false);
  });

  it('reports unresolved DNS as unverified', async () => {
    dns.resolveTxt.mockRejectedValue(new Error('ENOTFOUND'));
    expect(await ownsDomain(domain, 'p1')).toBe(false);
    expect(await pointsToHost(domain, host)).toBe(false);
  });
});

it('returns separate ownership and hosting results for each configured project domain', async () => {
  const { ProjectsService } = await import('./projects.service.js');
  const db = {
    getProject: vi.fn().mockResolvedValue({
      id: 'p1', url: 'https://project.node.example.net', env: [],
      config: { customDomains: ['shop.example.com', 'blog.example.com'] },
    }),
    deploymentsOfProject: vi.fn().mockResolvedValue([{ live: true, state: 'RUNNING', commit: {} }]),
  };
  dns.resolveTxt.mockImplementation(async name => name === '_deplogram.shop.example.com' ? [['deplogram-project=p1']] : []);
  dns.resolveCname.mockResolvedValue(['project.node.example.net']);
  const result = await new ProjectsService(db as never, {} as never, {} as never).verifyCustomDomains('p1');
  expect(result.domainChecks).toEqual([
    { domain: 'shop.example.com', owned: true, routed: true },
    { domain: 'blog.example.com', owned: false, routed: true },
  ]);
});
