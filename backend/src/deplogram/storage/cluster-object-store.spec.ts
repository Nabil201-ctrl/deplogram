import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClusterObjectStore } from './cluster-object-store.js';

describe('cluster object storage', () => {
  beforeEach(() => {
    vi.stubEnv('CLUSTER_S3_ENDPOINT', 'http://cluster.test:9000/private/');
    vi.stubEnv('CLUSTER_S3_REGION', 'us-east-1');
    vi.stubEnv('CLUSTER_S3_ACCESS_KEY_ID', 'fixture-access');
    vi.stubEnv('CLUSTER_S3_SECRET_ACCESS_KEY', 'fixture-secret');
    vi.stubEnv('CLUSTER_UPLOAD_BUCKET', 'deplogram-uploads');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('signs the binary payload and the conditional write against the encoded object path', async () => {
    vi.setSystemTime(new Date('2026-12-12T12:00:00.000Z'));
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await new ClusterObjectStore('CLUSTER_UPLOAD_BUCKET').put('uploads/ws_1/file A', Buffer.from('hello'));

    const [url, options] = fetch.mock.calls[0];
    expect(String(url)).toBe('http://cluster.test:9000/private/deplogram-uploads/uploads/ws_1/file%20A');
    expect(options).toMatchObject({
      method: 'PUT',
      body: Buffer.from('hello'),
      redirect: 'error',
      headers: {
        'if-none-match': '*',
        'x-amz-date': '20261212T120000Z',
        authorization: expect.stringMatching(/Signature=e28d82527dcfb47239eac0ac78f1de88e354dd1f78edb4f2c42b9c50efcc6f5e$/),
      },
    });
  });

  it('accepts a missing object during cleanup and rejects corrupt data during migration', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response('wrong'));
    vi.stubGlobal('fetch', fetch);
    const objects = new ClusterObjectStore('CLUSTER_UPLOAD_BUCKET');

    await expect(objects.delete('uploads/ws_1/file_1')).resolves.toBeUndefined();
    await expect(objects.verify('uploads/ws_1/file_1', '0'.repeat(64), 5)).rejects.toThrow('failed verification');
  });
});
