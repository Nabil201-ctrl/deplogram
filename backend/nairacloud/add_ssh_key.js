/**
 * Dev utility: generate an ed25519 key pair and register the public key as an
 * SSH key for a user in MongoDB.
 *
 * Secrets are never hardcoded — pass them via the environment (Node 20+):
 *
 *   node --env-file=.env add_ssh_key.js
 *
 * Required env:
 *   DATABASE_URL         MongoDB connection string
 *   SSH_KEY_USER_EMAIL   email of the user to attach the key to
 * Optional env:
 *   SSH_KEY_NAME         display name for the key (default "dev-key")
 *   SSH_KEY_PATH         where ssh-keygen writes the pair (default "/tmp/ssh_key")
 */
const { MongoClient } = require('mongodb');
const { createHash } = require('crypto');
const { execSync } = require('child_process');
const fs = require('fs');

const uri = process.env.DATABASE_URL;
const userEmail = process.env.SSH_KEY_USER_EMAIL;
const keyName = process.env.SSH_KEY_NAME || 'dev-key';
const keyPath = process.env.SSH_KEY_PATH || '/tmp/ssh_key';

if (!uri) {
  console.error('DATABASE_URL is required (e.g. node --env-file=.env add_ssh_key.js)');
  process.exit(1);
}
if (!userEmail) {
  console.error('SSH_KEY_USER_EMAIL is required');
  process.exit(1);
}

// Generate key pair using ssh-keygen.
execSync(`ssh-keygen -t ed25519 -f ${keyPath} -N "" -C "${keyName}"`, { stdio: 'inherit' });

const publicKey = fs.readFileSync(`${keyPath}.pub`, 'utf8').trim();

async function main() {
  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db();

    const user = await db.collection('users').findOne({ email: userEmail });
    if (!user) {
      console.log('USER NOT FOUND');
      return;
    }
    console.log('USER:', user.email, user._id);

    // Compute fingerprint (SHA256 of the base64-decoded key body).
    const parts = publicKey.trim().split(/\s+/);
    const keyB64 = parts[1];
    const keyBytes = Buffer.from(keyB64, 'base64');
    const digest = createHash('sha256').update(keyBytes).digest();
    const fingerprint = 'SHA256:' + digest.toString('base64').replace(/=+$/, '');
    console.log('FINGERPRINT:', fingerprint);

    // Replace any existing key with the same fingerprint.
    const existing = await db.collection('sshkeys').findOne({ fingerprint });
    if (existing) {
      console.log('KEY ALREADY EXISTS, deleting old...');
      await db.collection('sshkeys').deleteOne({ _id: existing._id });
    }

    const result = await db.collection('sshkeys').insertOne({
      userId: user._id,
      name: keyName,
      publicKey: publicKey.trim(),
      fingerprint,
      createdAt: new Date(),
    });
    console.log('SSH KEY INSERTED:', result.insertedId);

    const saved = await db.collection('sshkeys').findOne({ _id: result.insertedId });
    console.log(
      'VERIFIED:',
      JSON.stringify({ id: saved._id, name: saved.name, fingerprint: saved.fingerprint }, null, 2),
    );
  } finally {
    await client.close();
  }
}

main().catch((e) => {
  console.error('ERROR:', e.message);
  process.exit(1);
});
