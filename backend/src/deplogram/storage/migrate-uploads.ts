import { createHash } from 'node:crypto';
import { Binary, MongoClient } from 'mongodb';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';

async function main() {
  const uri = process.env.MONGODB_URI || process.env.DATABASE_URL;
  if (!uri) throw new Error('MONGODB_URI or DATABASE_URL is required.');
  const mongo = await MongoClient.connect(uri);
  try {
    const db = mongo.db();
    const files = db.collection<{ _id: string; kind: string; path: string; size: number; bytes: Binary }>('storage_items');
    const filter = { kind: 'file', bytes: { $type: 'binData' as const }, objectKey: { $exists: false } };
    if (!process.argv.includes('--apply')) {
      console.log(`Legacy upload records: ${await files.countDocuments(filter)}. Pass --apply to migrate their payloads.`);
      return;
    }

    const controlPlane = new NairaCloudControlPlaneClient();
    if (!controlPlane.isInternalConfigured()) throw new Error('The workspace control-plane connection is required.');
    let migrated = 0;
    for await (const file of files.find(filter).project<{ _id: string; path: string; size: number; bytes: Binary }>({ path: 1, size: 1, bytes: 1 })) {
      const bytes = Buffer.from(file.bytes.value());
      if (bytes.length !== file.size) throw new Error(`Invalid legacy upload size for ${file._id}.`);
      const checksum = createHash('sha256').update(bytes).digest('hex');
      const workspaceId = file.path.split('/')[0];
      const resource = await db.collection('infrastructureResources').find({
        workspaceId, kind: 'instance', provider: 'nairacloud', status: 'running', legacyResourceId: { $type: 'string' },
      }).sort({ createdAt: 1 }).limit(1).next();
      if (!resource) {
        console.warn(`Skipped upload ${file._id}: its workspace has no running cluster.`);
        continue;
      }
      const storageInstanceId = String(resource.legacyResourceId);
      const key = `uploads/${workspaceId}/legacy_${createHash('sha256').update(file._id).digest('hex')}`;
      const stored = await controlPlane.uploadClusterStorage(workspaceId, storageInstanceId, key, bytes);
      if (stored.size !== bytes.length || stored.checksum !== checksum) throw new Error('Cluster copy could not be verified.');
      const updated = await files.updateOne(
        { _id: file._id, objectKey: { $exists: false } },
        { $set: { objectKey: key, storageInstanceId }, $unset: { bytes: '' } },
      );
      if (updated.modifiedCount === 1) migrated++;
    }
    console.log(`Migrated ${migrated} legacy upload payloads to cluster storage.`);
  } finally {
    await mongo.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Upload migration failed.');
  process.exitCode = 1;
});
