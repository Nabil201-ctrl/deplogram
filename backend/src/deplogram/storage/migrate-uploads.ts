import { createHash } from 'node:crypto';
import { Binary, MongoClient } from 'mongodb';
import { ClusterObjectStore, ObjectStoreError } from './cluster-object-store.js';

async function main() {
  const uri = process.env.MONGODB_URI || process.env.DATABASE_URL;
  if (!uri) throw new Error('MONGODB_URI or DATABASE_URL is required.');
  const client = await MongoClient.connect(uri);
  try {
    const files = client.db().collection<{ _id: string; kind: string; size: number; bytes: Binary }>('storage_items');
    const filter = { kind: 'file', bytes: { $type: 'binData' as const }, objectKey: { $exists: false } };
    if (!process.argv.includes('--apply')) {
      console.log(`Legacy upload records: ${await files.countDocuments(filter)}. Pass --apply to migrate their payloads.`);
      return;
    }

    const objects = new ClusterObjectStore('CLUSTER_UPLOAD_BUCKET', { host: 'localhost', port: 22, username: 'root', password: '' });
    let migrated = 0;
    for await (const file of files.find(filter).project<{ _id: string; size: number; bytes: Binary }>({ size: 1, bytes: 1 })) {
      const bytes = Buffer.from(file.bytes.value());
      if (bytes.length !== file.size) throw new Error(`Invalid legacy upload size for ${file._id}.`);
      const checksum = createHash('sha256').update(bytes).digest('hex');
      const key = `uploads/legacy/${createHash('sha256').update(file._id).digest('hex')}`;
      try {
        await objects.put(key, bytes, checksum);
      } catch (error) {
        if (!(error instanceof ObjectStoreError) || ![409, 412].includes(error.status)) throw error;
      }
      await objects.verify(key, checksum, bytes.length);
      const updated = await files.updateOne(
        { _id: file._id, objectKey: { $exists: false } },
        { $set: { objectKey: key }, $unset: { bytes: '' } },
      );
      if (updated.modifiedCount === 1) migrated++;
    }
    console.log(`Migrated ${migrated} legacy upload payloads to cluster storage.`);
  } finally {
    await client.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Upload migration failed.');
  process.exitCode = 1;
});
