import { AppError, aes256GcmDecrypt, aes256GcmEncrypt } from '@nairacloud/common';
import { MigrationCredentialModel, MigrationCredentialKind } from '@nairacloud/mongoose';

export type SourceSecret = {
  password?: string;
  privateKey?: string;
  passphrase?: string;
};

export function encryptSourceSecret(secret: SourceSecret, encKey: string): string {
  if (!encKey) {
    throw new AppError(
      'MIGRATION_ENCRYPTION_UNAVAILABLE',
      'Migration credentials cannot be stored until encryption is configured',
      503,
    );
  }
  return aes256GcmEncrypt(JSON.stringify(secret), encKey);
}

export function decryptSourceSecret(encrypted: string, encKey: string): SourceSecret {
  try {
    const parsed = JSON.parse(aes256GcmDecrypt(encrypted, encKey));
    return {
      password: typeof parsed.password === 'string' ? parsed.password : undefined,
      privateKey: typeof parsed.privateKey === 'string' ? parsed.privateKey : undefined,
      passphrase: typeof parsed.passphrase === 'string' ? parsed.passphrase : undefined,
    };
  } catch {
    throw new AppError(
      'MIGRATION_CREDENTIAL_INVALID',
      'Stored source credentials could not be read. Re-enter them to continue.',
      409,
    );
  }
}

export async function loadSourceSecret(
  migrationId: string,
  userId: string,
  encKey: string,
  kind: MigrationCredentialKind,
): Promise<SourceSecret> {
  const row = await MigrationCredentialModel.findOne({
    migrationId,
    userId,
    kind,
    revokedAt: null,
  });
  if (!row) {
    throw new AppError(
      'MIGRATION_CREDENTIAL_MISSING',
      'Source credentials are no longer available. Re-enter them to continue.',
      409,
    );
  }
  if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
    throw new AppError(
      'MIGRATION_CREDENTIAL_EXPIRED',
      'Source credentials have expired. Re-enter them to continue.',
      409,
    );
  }
  await MigrationCredentialModel.updateOne(
    { _id: row.id },
    { $set: { lastUsedAt: new Date() }, $inc: { accessCount: 1 } },
  );
  return decryptSourceSecret(String(row.encrypted), encKey);
}

export async function wipeSourceCredentials(migrationId: string): Promise<void> {
  await MigrationCredentialModel.updateMany(
    { migrationId },
    { $set: { revokedAt: new Date(), encrypted: '', updatedAt: new Date() } },
  );
}
