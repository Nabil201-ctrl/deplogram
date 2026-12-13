import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { GridFSBucket } from 'mongodb';
import { ObjectStoreError } from '../packages/domain/src/cluster-object-store';
import { clusterStorageForInstance } from '../packages/domain/src/guest-cluster-storage';

async function main() {
  const uri = process.env.DATABASE_URL;
  if (!uri) throw new Error('DATABASE_URL is required.');
  await mongoose.connect(uri);
  try {
    const db = mongoose.connection.db!;
    const bucketName = 'deplogramReleaseArtifacts';
    const files = db.collection(`${bucketName}.files`);
    const filter = { 'metadata.immutable': true, 'metadata.artifactKind': { $in: ['source', 'release'] } };
    if (!process.argv.includes('--apply')) {
      console.log(`Legacy artifact records: ${await files.countDocuments(filter)}. Pass --apply to migrate their payloads.`);
      return;
    }

    const chunks = db.collection(`${bucketName}.chunks`);
    const grid = new GridFSBucket(db, { bucketName });
    let migrated = 0;
    for await (const file of files.find(filter)) {
      const partnerId = file.metadata?.partnerId;
      if (typeof partnerId !== 'string') throw new Error('Artifact has no recorded owner.');
      const id = String(file._id);
      const placements = await db.collection('deplogramReleases').distinct('instanceId', {
        partnerId, $or: [{ artifactFileId: id }, { sourceArtifactFileId: id }],
      });
      if (placements.length !== 1 || typeof placements[0] !== 'string') {
        console.warn(`Skipped artifact ${id}: it has no unambiguous owning cluster.`);
        continue;
      }
      const objects = await clusterStorageForInstance(placements[0], 'CLUSTER_ARTIFACT_BUCKET', { partnerId });
      const checksum = file.metadata?.sha256;
      if (typeof checksum !== 'string' || !/^[a-f0-9]{64}$/.test(checksum)) {
        throw new Error(`Legacy artifact ${file._id} has no valid SHA-256 checksum.`);
      }
      const size = Number(file.length);
      if (!Number.isSafeInteger(size) || size <= 0) throw new Error('Invalid legacy artifact size.');
      const key = `artifacts/legacy/${file._id}.tar.gz`;
      if (file.metadata?.clusterObjectKey) {
        if (file.metadata.clusterObjectKey !== key) throw new Error('Unexpected artifact migration key.');
        if (!(await chunks.findOne({ files_id: file._id }, { projection: { _id: 1 } }))) continue;
      } else {
        const parts: Buffer[] = [];
        for await (const part of grid.openDownloadStream(file._id)) parts.push(Buffer.from(part));
        const bytes = Buffer.concat(parts);
        if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== checksum) {
          throw new Error(`Legacy artifact ${file._id} failed verification.`);
        }
        try {
          await objects.put(key, bytes, checksum);
        } catch (error) {
          if (!(error instanceof ObjectStoreError) || ![409, 412].includes(error.status)) throw error;
        }
      }

      await objects.verify(key, checksum, size);
      const updated = await files.updateOne(
        { _id: file._id, 'metadata.sha256': checksum },
        { $set: { 'metadata.clusterObjectKey': key } },
      );
      if (updated.matchedCount !== 1) throw new Error('Legacy artifact metadata changed during migration.');
      await chunks.deleteMany({ files_id: file._id });
      migrated++;
    }
    console.log(`Migrated ${migrated} legacy artifact payloads to cluster storage.`);
  } finally {
    await mongoose.disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Artifact migration failed.');
  process.exitCode = 1;
});
