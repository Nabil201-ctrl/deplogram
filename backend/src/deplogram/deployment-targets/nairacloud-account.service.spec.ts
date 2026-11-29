import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NairaCloudAccountService } from './nairacloud-account.service.js';

describe('NairaCloudAccountService', () => {
  const previous = {
    apiUrl: process.env.NAIRACLOUD_API_URL,
    encryptionKey: process.env.NAIRACLOUD_CREDENTIAL_ENCRYPTION_KEY,
    nodeEnv: process.env.NODE_ENV,
  };

  beforeEach(() => {
    process.env.NAIRACLOUD_API_URL = 'https://api.nairacloud.xyz';
    process.env.NAIRACLOUD_CREDENTIAL_ENCRYPTION_KEY = 'a'.repeat(64);
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    if (previous.apiUrl === undefined) delete process.env.NAIRACLOUD_API_URL;
    else process.env.NAIRACLOUD_API_URL = previous.apiUrl;
    if (previous.encryptionKey === undefined) delete process.env.NAIRACLOUD_CREDENTIAL_ENCRYPTION_KEY;
    else process.env.NAIRACLOUD_CREDENTIAL_ENCRYPTION_KEY = previous.encryptionKey;
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous.nodeEnv;
    vi.unstubAllGlobals();
  });

  it('verifies the customer key and persists only authenticated encrypted material', async () => {
    const key = 'nc_live_' + 'x'.repeat(40);
    const stored = new Map<string, any>();
    const db = {
      saveNairaCloudConnection: vi.fn(async (value) => stored.set(value.userId, value)),
      getNairaCloudConnection: vi.fn(async (userId: string) => stored.get(userId)),
      deleteNairaCloudConnection: vi.fn(async (userId: string) => { stored.delete(userId); }),
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, data: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new NairaCloudAccountService(db as never);

    const result = await service.connect('user_1', key);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0].toString()).toBe('https://api.nairacloud.xyz/v1/instances?page=1&limit=1');
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe(`Bearer ${key}`);
    expect(result).toMatchObject({ connected: true, keyHint: 'nc_live_xxxx…' });
    expect(stored.get('user_1').ciphertext).not.toContain(key);
    expect(JSON.stringify(stored.get('user_1'))).not.toContain(key);
    expect(JSON.stringify(result)).not.toContain(key);
  });

  it('does not persist a key rejected by NairaCloud', async () => {
    const db = {
      saveNairaCloudConnection: vi.fn(),
      getNairaCloudConnection: vi.fn(),
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    const service = new NairaCloudAccountService(db as never);

    await expect(service.connect('user_1', 'nc_live_' + 'x'.repeat(40))).rejects.toMatchObject({ status: 401 });
    expect(db.saveNairaCloudConnection).not.toHaveBeenCalled();
  });

  it('rejects an invalid key format before making an upstream request', async () => {
    const db = { saveNairaCloudConnection: vi.fn(), getNairaCloudConnection: vi.fn() };
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const service = new NairaCloudAccountService(db as never);

    await expect(service.connect('user_1', 'not-a-nairacloud-key')).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates a customer-owned pending instance using checkout rather than charging immediately', async () => {
    const key = 'nc_live_' + 'x'.repeat(40);
    const stored = new Map<string, any>();
    const db = {
      saveNairaCloudConnection: vi.fn(async (value) => stored.set(value.userId, value)),
      getNairaCloudConnection: vi.fn(async (userId: string) => stored.get(userId)),
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: { items: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        data: { instance: { id: 'inst_123', hostname: 'api-prod', status: 'CREATING', userId: 'should-not-leak' }, next: { action: 'checkout' } },
      }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new NairaCloudAccountService(db as never);
    await service.connect('user_1', key);

    const result = await service.createInstance('user_1', {
      planId: 'plan_starter',
      hostname: 'api-prod',
      image: 'ubuntu-24.04',
      region: 'eu-central',
      sshKeyId: 'ssh_123',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].method).toBe('POST');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      planId: 'plan_starter',
      hostname: 'api-prod',
      image: 'ubuntu-24.04',
      region: 'eu-central',
      sshKeyId: 'ssh_123',
      payWith: 'checkout',
    });
    expect(result).toEqual({
      instance: { id: 'inst_123', hostname: 'api-prod', status: 'CREATING', planId: 'plan_starter', image: 'ubuntu-24.04' },
      next: { action: 'checkout', message: null },
    });
    expect(JSON.stringify(result)).not.toContain('should-not-leak');
  });

  it('rejects checkout URLs outside Paystack HTTPS domains', async () => {
    const key = 'nc_live_' + 'x'.repeat(40);
    const stored = new Map<string, any>();
    const db = {
      saveNairaCloudConnection: vi.fn(async (value) => stored.set(value.userId, value)),
      getNairaCloudConnection: vi.fn(async (userId: string) => stored.get(userId)),
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: { items: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: { authorization_url: 'https://evil.example/steal', reference: 'ref_1' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new NairaCloudAccountService(db as never);
    await service.connect('user_1', key);

    await expect(service.createCheckout('user_1', 'inst_123')).rejects.toMatchObject({ status: 503 });
  });

  it('returns only safe fields from the linked customer instance list', async () => {
    const key = 'nc_live_' + 'x'.repeat(40);
    const stored = new Map<string, any>();
    const db = {
      saveNairaCloudConnection: vi.fn(async (value) => stored.set(value.userId, value)),
      getNairaCloudConnection: vi.fn(async (userId: string) => stored.get(userId)),
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: { items: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        data: { items: [{
          id: 'inst_123', hostname: 'api-prod', status: 'RUNNING', ip: '203.0.113.4',
          sshPort: 22, image: 'ubuntu-24.04', userId: 'private-user-id',
          plan: { id: 'plan_small', name: 'Small', cpu: 1, ramMb: 1024, storageGb: 20, priceNgn: 4000 },
          node: { region: 'eu-central', provider: 'private-provider' },
        }] },
      }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new NairaCloudAccountService(db as never);
    await service.connect('user_1', key);

    const result = await service.listInstances('user_1');

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: 'inst_123',
      hostname: 'api-prod',
      status: 'RUNNING',
      plan: { name: 'Small', cpu: 1 },
      region: 'eu-central',
    });
    expect(JSON.stringify(result)).not.toContain('private-user-id');
    expect(JSON.stringify(result)).not.toContain('private-provider');
  });

  it('returns a validated Paystack checkout URL for a customer-owned instance', async () => {
    const key = 'nc_live_' + 'x'.repeat(40);
    const stored = new Map<string, any>();
    const db = {
      saveNairaCloudConnection: vi.fn(async (value) => stored.set(value.userId, value)),
      getNairaCloudConnection: vi.fn(async (userId: string) => stored.get(userId)),
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: { items: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        data: { authorization_url: 'https://paystack.com/bc/session_123', reference: 'ref_123' },
      }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new NairaCloudAccountService(db as never);
    await service.connect('user_1', key);

    await expect(service.createCheckout('user_1', 'inst_123')).resolves.toEqual({
      authorizationUrl: 'https://paystack.com/bc/session_123',
      reference: 'ref_123',
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ instanceId: 'inst_123' });
  });

  it('disconnects only the requesting user’s linked account', async () => {
    const db = {
      deleteNairaCloudConnection: vi.fn(),
    };
    const service = new NairaCloudAccountService(db as never);

    await expect(service.disconnect('user_1')).resolves.toEqual({ connected: false });
    expect(db.deleteNairaCloudConnection).toHaveBeenCalledWith('user_1');
  });

  it('requires a dedicated encryption key before contacting NairaCloud', async () => {
    delete process.env.NAIRACLOUD_CREDENTIAL_ENCRYPTION_KEY;
    const db = { saveNairaCloudConnection: vi.fn(), getNairaCloudConnection: vi.fn() };
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const service = new NairaCloudAccountService(db as never);

    await expect(service.connect('user_1', 'nc_live_' + 'x'.repeat(40))).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
