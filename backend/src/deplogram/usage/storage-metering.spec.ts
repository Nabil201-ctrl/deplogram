import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DatabaseService } from '../database/database.service.js';
import { MongoDatabase } from '../database/mongo-database.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import { PlansService } from '../plans/plans.service.js';
import { StorageService } from '../storage/storage.service.js';
import { UsageService } from './usage.service.js';

type FileRecord = {
  _id: string;
  path: string;
  kind: 'file' | 'folder';
  size: number;
  public?: boolean;
  objectKey?: string;
  storageInstanceId?: string;
};

type UploadLink = { _id: string; token: string; path: string; size: number; contentType: string };

function storageDatabase(workspaceId: string) {
  const workspace = { id: workspaceId, name: 'Test workspace', plan: 'starter', kind: 'personal', ownerId: 'owner' };
  const files: FileRecord[] = [
    { _id: 'root', path: workspaceId, kind: 'folder', size: 0 },
    { _id: 'other', path: 'ws_other/file.txt', kind: 'file', size: 900 },
  ];
  const links = new Map<string, UploadLink>();
  const session = { withTransaction: (operation: () => Promise<unknown>) => operation() };
  const collection = (name: string) => {
    switch (name) {
      case 'workspaces':
        return { findOne: async () => workspace, findOneAndUpdate: async () => workspace };
      case 'projects':
      case 'deployments':
        return { find: () => {
          const toArray = async () => [];
          return { toArray, sort: () => ({ toArray }) };
        } };
      case 'infrastructureResources':
        return { find: () => ({ sort: () => ({ toArray: async () => [
          { _id: 'guest_resource', workspaceId, kind: 'instance', provider: 'nairacloud', status: 'running', legacyResourceId: 'guest_1' },
        ] }) }) };
      case 'storage_items':
        return {
          findOne: async (filter: Partial<FileRecord>) =>
            files.find((file) => Object.entries(filter).every(([key, value]) => file[key as keyof FileRecord] === value)),
          find: ({ path }: { path: { $regex: string } }) =>
            ({ toArray: async () => files.filter((file) => new RegExp(path.$regex).test(file.path)) }),
          insertOne: async (file: FileRecord) => { files.push(file); },
          aggregate: ([{ $match }]: [{ $match: { kind: string; path: { $regex: string } } }]) => ({
            toArray: async () => [{
              total: files.filter((file) => file.kind === $match.kind && new RegExp($match.path.$regex).test(file.path))
                .reduce((sum, file) => sum + file.size, 0),
            }],
          }),
        };
      case 'storage_links':
        return {
          insertOne: async (link: UploadLink) => { links.set(link.token, link); },
          findOne: async (filter: { token: string; size: number; path: { $regex: string } }) => {
            const link = links.get(filter.token);
            return link && link.size === filter.size && new RegExp(filter.path.$regex).test(link.path) ? link : null;
          },
          deleteOne: async ({ _id }: { _id: string }) => {
            for (const [token, link] of links) if (link._id === _id) links.delete(token);
          },
        };
      case 'storage_object_gc':
        return {
          find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }) }),
          insertOne: async () => ({}),
          deleteOne: async () => ({ deletedCount: 1 }),
        };
      default:
        throw new Error(`Unexpected fixture collection: ${name}`);
    }
  };
  const mongo = new MongoDatabase(new NairaCloudControlPlaneClient());
  Object.assign(mongo, {
    db: { collection },
    client: { withSession: (operation: (value: typeof session) => Promise<unknown>) => operation(session) },
  });
  const database = Object.create(DatabaseService.prototype) as DatabaseService;
  Object.assign(database, { db: mongo });
  return { database, files };
}

describe('storage metering across storage and usage services', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('counts completed uploads and scoped provider build artifacts in their own meters', async () => {
    const workspaceId = 'ws_meter';
    const file = Buffer.from([0x00, 0x7f, 0x80, 0xff]);
    const artifactBytes = 321;
    const organizationId = `dplg_${createHash('sha256').update(workspaceId).digest('hex').slice(0, 40)}`;
    const providerRoute = `/internal/v1/platform/workspaces/${workspaceId}/organizations/${organizationId}`;
    const objects = new Map<string, { payload: Buffer; checksum: string }>();
    let built = false;
    vi.stubEnv('NAIRACLOUD_API_URL', 'https://control-plane.test');
    vi.stubEnv('DEPLOGRAM_SERVICE_ID', 'fixture-service');
    vi.stubEnv('DEPLOGRAM_SERVICE_SECRET', 'fixture-service-secret');
    const fetch = vi.fn(async (target: URL, init: RequestInit) => {
      const url = new URL(target);
      expect(url.hostname).toBe('control-plane.test');
      expect(new Headers(init.headers).get('x-nairacloud-service-id')).toBe('fixture-service');
      if (url.pathname === `${providerRoute}/storage/artifacts`) {
        return Response.json({ data: { bytes: built ? artifactBytes : 0 } });
      }
      if (url.pathname === `${providerRoute}/telemetry/usage/series`) return Response.json({ points: [] });
      if (url.pathname === `${providerRoute}/telemetry/egress`) return new Response(null, { status: 404 });
      expect(url.pathname.startsWith(`${providerRoute}/instances/guest_1/storage/uploads/`)).toBe(true);
      if (init.method === 'POST') {
        expect(new Headers(init.headers).get('content-type')).toBe('application/octet-stream');
        const payload = Buffer.from(init.body as Buffer);
        const checksum = createHash('sha256').update(payload).digest('hex');
        objects.set(url.pathname, { payload, checksum });
        return Response.json({ size: payload.length, checksum });
      }
      const object = objects.get(url.pathname);
      if (!object) return new Response(null, { status: 404 });
      if (init.method === 'GET') {
        expect(new Headers(init.headers).get('accept')).toBe('application/octet-stream');
        return new Response(new Uint8Array(object.payload));
      }
      throw new Error(`Unexpected storage operation: ${init.method}`);
    });
    vi.stubGlobal('fetch', fetch);

    const { database, files } = storageDatabase(workspaceId);
    const storage = new StorageService(database);
    const usage = new UsageService(database, new NairaCloudControlPlaneClient(), new PlansService());
    const sizes = async () => (await usage.current('owner')).limits
      .filter(({ id }) => id === 'build_artifact_storage' || id === 'object_storage')
      .map(({ id, used }) => [id, used]);

    expect(await sizes()).toEqual([['build_artifact_storage', 0], ['object_storage', 0]]);
    const { uploadUrl } = await storage.requestUpload('owner', 'report.txt', file.length, 'text/plain');
    const token = uploadUrl.split('/').at(-1)!;
    expect(await sizes()).toEqual([['build_artifact_storage', 0], ['object_storage', 0]]);
    await storage.completeUpload('owner', token, { body: file } as Parameters<StorageService['completeUpload']>[2]);
    expect(await sizes()).toEqual([['build_artifact_storage', 0], ['object_storage', file.length]]);
    expect(await storage.download('owner', 'report.txt')).toMatchObject({ bytes: file });
    expect(files.find(({ path }) => path === `${workspaceId}/report.txt`)).not.toHaveProperty('bytes');

    built = true;
    expect(await sizes()).toEqual([['build_artifact_storage', artifactBytes], ['object_storage', file.length]]);
  });
});
