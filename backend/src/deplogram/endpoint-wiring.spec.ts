import type { Request } from 'express';
import { InMemoryDatabase } from './database/in-memory-database.js';
import type { DatabaseService } from './database/database.service.js';
import { StorageService } from './storage/storage.service.js';
import { WebhooksService } from './webhooks/webhooks.service.js';
import { CodePadService } from './codepad/codepad.service.js';
import type { TerminalService } from './codepad/terminal.service.js';
import { ApisService } from './apis/apis.service.js';

describe('Deplogram endpoint wiring', () => {
  let db: DatabaseService;
  let owner: string;
  let other: string;

  beforeEach(async () => {
    const engine = new InMemoryDatabase();
    db = engine as unknown as DatabaseService;
    owner = (await engine.signUp({ name: 'Owner', email: 'owner@example.test', password: 'Endpoint-test-1' })).viewer.id;
    other = (await engine.signUp({ name: 'Other', email: 'other@example.test', password: 'Endpoint-test-2' })).viewer.id;
  });

  it('scopes upload tokens and lets recipients download from a share URL', async () => {
    const storage = new StorageService(db);
    const { uploadUrl } = await storage.requestUpload(owner, 'file.txt', 5, 'text/plain');
    const token = uploadUrl.split('/').pop()!;
    const req = { body: Buffer.from('hello') } as Request;
    await expect(storage.completeUpload(other, token, req)).rejects.toMatchObject({ status: 410 });
    await expect(storage.completeUpload(owner, token, { body: Buffer.from('too long') } as Request)).rejects.toMatchObject({ status: 410 });
    await storage.completeUpload(owner, token, req);
    await expect(storage.completeUpload(owner, token, req)).rejects.toMatchObject({ status: 410 });
    await expect(storage.download(other, 'file.txt')).rejects.toMatchObject({ status: 404 });

    const share = await storage.createLink(owner, 'file.txt', '1h');
    const shareToken = share.url.split('/').pop()!;
    expect((await storage.downloadShared(shareToken))?.bytes?.toString()).toBe('hello');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(share.expiresAt));
      await expect(storage.downloadShared(shareToken)).rejects.toMatchObject({ status: 404 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('captures real payloads under the owning workspace and revokes the old URL on rotation', async () => {
    const webhooks = new WebhooksService(db);
    const req = {
      protocol: 'https',
      get: (name: string) => name === 'host' ? 'api.example.test' : 'application/json',
      method: 'POST',
      ip: '192.0.2.1',
      rawHeaders: ['Content-Type', 'application/json'],
      body: Buffer.from('{ "keep": "formatting" }'),
    } as Request;
    const endpoint = await webhooks.endpoint(owner, req);
    expect(await webhooks.endpoint(owner, req)).toEqual(endpoint);
    expect((await webhooks.endpoint(other, req)).url).not.toBe(endpoint.url);

    const path = new URL(endpoint.url).pathname;
    const token = path.split('/').pop()!;
    req.originalUrl = `${path}/event?tag=a&tag=b`;
    await webhooks.capture(token, req);
    const { items } = await webhooks.list(owner);
    expect(items).toMatchObject([{
      body: '{ "keep": "formatting" }',
      path: '/event',
      query: [['tag', 'a'], ['tag', 'b']],
    }]);
    expect(await webhooks.list(other)).toEqual({ items: [] });
    await expect(webhooks.replay(other, items[0].id, 'https://example.test/')).rejects.toMatchObject({ status: 404 });
    await expect(webhooks.replay(owner, items[0].id, 'http://127.0.0.1/')).rejects.toMatchObject({ status: 422 });
    await webhooks.rotate(owner, req);
    await expect(webhooks.capture(token, req)).rejects.toMatchObject({ status: 404 });
    await webhooks.clear(owner);
    expect(await webhooks.list(owner)).toEqual({ items: [] });
  });

  it('routes static run logs through the owning pad', async () => {
    const terminal = { getTerminalLogs: vi.fn().mockResolvedValue(undefined) };
    const pads = new CodePadService(db, terminal as unknown as TerminalService);
    const pad = await pads.createPad(owner, 'Static pad', 'static');
    const run = await pads.startRun(owner, pad.id);
    await expect(pads.getRunLogs(owner, run.id, 0)).resolves.toHaveProperty('lines');
    await expect(pads.getRunLogs(other, run.id, 0)).rejects.toMatchObject({ status: 404 });
  });

  it('renders QR codes in the workbench and returns an error for unwired routes', async () => {
    const apis = new ApisService(db);
    const response = await apis.try({ method: 'POST', path: '/v1/qr', body: { data: 'Deplogram', format: 'svg' } });
    expect(response).toMatchObject({ status: 200, body: { format: 'svg', size: 320 } });
    expect((response.body as { url: string }).url).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(await apis.try({ method: 'POST', path: '/v1/email/send' })).toMatchObject({ status: 501 });
  });

  it('only lets the owner revoke an API key', async () => {
    const apis = new ApisService(db);
    const key = await apis.createKey(owner, 'Test', 'test', ['otp']);
    await expect(apis.revokeKey(other, key.id)).rejects.toMatchObject({ status: 404 });
    await apis.revokeKey(owner, key.id);
    expect(await apis.keys(owner)).toEqual({ items: [] });
  });
});
