import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';
import { MongoDatabase } from './mongo-database.js';
import { objectStorageLimitBytes } from '../plans/plans.service.js';

describe('Mongo workspace storage', () => {
  const emptyGarbageCursor = () => ({
    sort: () => ({ limit: () => ({ toArray: async () => [] }) }),
  });

  it('deletes the selected file and counts only bytes actually removed', async () => {
    const file = { _id: 'file_1', path: 'ws_1/build/logo.png' };
    const find = vi.fn().mockReturnValue([file]);
    const findOneAndDelete = vi.fn()
      .mockResolvedValueOnce({ kind: 'file', size: 23 })
      .mockResolvedValueOnce(null);
    const collection = vi.fn((name: string) => name === 'storage_object_gc'
      ? { find: emptyGarbageCursor }
      : { find, findOneAndDelete });
    const db = new MongoDatabase(new NairaCloudControlPlaneClient());
    Object.assign(db, { db: { collection } });

    await expect(db.deleteStorageItems([file.path, file.path])).resolves.toEqual({ deleted: 1, freed: 23 });

    expect(collection).toHaveBeenCalledWith('storage_items');
    expect(find).toHaveBeenCalledWith({
      $or: [{ path: file.path }, { path: { $regex: '^ws_1/build/logo\\.png/' } }],
    }, { projection: { _id: 1, path: 1, objectKey: 1, storageInstanceId: 1 } });
    expect(findOneAndDelete).toHaveBeenCalledWith(file, { projection: { kind: 1, size: 1 } });
  });

  it('rechecks the current plan in the upload transaction and preserves an over-quota token', async () => {
    const workspaceId = 'ws_1';
    const path = `${workspaceId}/file.txt`;
    const findOne = vi.fn().mockResolvedValue({ _id: 'link_1', path, size: 2, contentType: 'text/plain', storageInstanceId: 'instance_1' });
    const deleteOne = vi.fn().mockResolvedValue({ deletedCount: 1 });
    const findOneAndUpdate = vi.fn().mockResolvedValue({ plan: 'basic' });
    const insertOne = vi.fn().mockResolvedValue({ insertedId: 'file_1' });
    const existing = objectStorageLimitBytes('basic');
    const toArray = vi.fn()
      .mockResolvedValueOnce([{ total: existing - 1 }])
      .mockResolvedValueOnce([{ total: existing - 2 }]);
    const aggregate = vi.fn().mockReturnValue({ toArray });
    const uploadClusterStorage = vi.fn(async (_workspaceId: string, _instanceId: string, _key: string, bytes: Buffer) =>
      ({ size: bytes.length, checksum: createHash('sha256').update(bytes).digest('hex') }));
    const reserveObject = vi.fn().mockResolvedValue({ insertedId: 'reservation' });
    const finalizeObject = vi.fn().mockResolvedValue({ deletedCount: 1 });
    const collections = {
      storage_links: { findOne, deleteOne },
      workspaces: { findOneAndUpdate },
      storage_items: { aggregate, insertOne, findOne: vi.fn().mockResolvedValue({ _id: 'folder_1' }) },
      storage_object_gc: { find: emptyGarbageCursor, insertOne: reserveObject, deleteOne: finalizeObject },
    };
    const session = { withTransaction: vi.fn((work: () => Promise<unknown>) => work()) };
    const db = new MongoDatabase(new NairaCloudControlPlaneClient());
    Object.assign(db, {
      db: { collection: (name: keyof typeof collections) => collections[name] },
      client: { withSession: (work: (s: typeof session) => Promise<unknown>) => work(session) },
      controlPlane: { uploadClusterStorage },
    });

    uploadClusterStorage.mockResolvedValueOnce({ size: 1, checksum: 'unverified' });
    await expect(db.completeStorageUpload('token', new ArrayBuffer(2), workspaceId))
      .rejects.toMatchObject({ status: 502 });
    expect(session.withTransaction).not.toHaveBeenCalled();

    await expect(db.completeStorageUpload('token', new ArrayBuffer(2), workspaceId))
      .rejects.toMatchObject({ status: 422 });
    expect(insertOne).not.toHaveBeenCalled();
    expect(deleteOne).not.toHaveBeenCalled();
    expect(finalizeObject).not.toHaveBeenCalled();

    await expect(db.completeStorageUpload('token', new ArrayBuffer(2), workspaceId)).resolves.toMatchObject({ path, size: 2 });
    expect(findOneAndUpdate).toHaveBeenLastCalledWith(
      { id: workspaceId },
      { $inc: { storageQuotaRevision: 1 } },
      { session, projection: { plan: 1 } },
    );
    expect(aggregate).toHaveBeenLastCalledWith(expect.any(Array), { session });
    const key = uploadClusterStorage.mock.calls.at(-1)![2];
    expect(key).toMatch(/^uploads\/ws_1\/file_/);
    expect(uploadClusterStorage).toHaveBeenLastCalledWith(workspaceId, 'instance_1', key, Buffer.alloc(2));
    expect(insertOne).toHaveBeenCalledWith(expect.objectContaining({ path, objectKey: key, size: 2 }), { session });
    expect(insertOne.mock.calls[0][0]).not.toHaveProperty('bytes');
    expect(deleteOne).toHaveBeenCalledExactlyOnceWith({ _id: 'link_1' }, { session });
  });

  it('reads migrated uploads from the cluster and still supports inline legacy files', async () => {
    const bytes = Buffer.from('cluster payload');
    const downloadClusterStorage = vi.fn().mockResolvedValue(bytes);
    const findOne = vi.fn()
      .mockResolvedValueOnce({ path: 'ws_1/file.txt', storageInstanceId: 'instance_1', objectKey: 'uploads/ws_1/file_1', name: 'file.txt', contentType: 'text/plain' })
      .mockResolvedValueOnce({ bytes: Buffer.from('legacy'), name: 'old.txt' });
    const db = new MongoDatabase(new NairaCloudControlPlaneClient());
    Object.assign(db, { db: { collection: () => ({ findOne }) }, controlPlane: { downloadClusterStorage } });

    await expect(db.downloadStorage('ws_1/file.txt')).resolves.toMatchObject({ bytes });
    await expect(db.downloadStorage('ws_1/old.txt')).resolves.toMatchObject({ bytes: Buffer.from('legacy') });
    expect(downloadClusterStorage).toHaveBeenCalledExactlyOnceWith('ws_1', 'instance_1', 'uploads/ws_1/file_1');
  });
});
