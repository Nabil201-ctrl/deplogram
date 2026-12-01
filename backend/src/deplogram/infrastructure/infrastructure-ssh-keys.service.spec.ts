import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it } from 'vitest';

import { DatabaseService } from '../database/database.service.js';
import { InfrastructureSshKeysService } from './infrastructure-ssh-keys.service.js';

function makePublicKey(type = 'ssh-ed25519'): string {
  const typeBytes = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(typeBytes.length);
  const blob = Buffer.concat([length, typeBytes, Buffer.from('test-key-material')]);
  return `${type} ${blob.toString('base64')} test@example`;
}

describe('InfrastructureSshKeysService', () => {
  let db: DatabaseService;
  let service: InfrastructureSshKeysService;
  let firstUserId: string;
  let secondUserId: string;

  beforeEach(async () => {
    process.env.MONGODB_URI = `mongodb://127.0.0.1:27017/deplogram_test_${randomUUID()}`;
    db = new DatabaseService();
    await db.connect();
    service = new InfrastructureSshKeysService(db);
    const first = await db.signUp({ name: 'First Owner', email: 'ssh-first@example.test', password: 'test-password-123' });
    const second = await db.signUp({ name: 'Second Owner', email: 'ssh-second@example.test', password: 'test-password-123' });
    firstUserId = first.viewer.id;
    secondUserId = second.viewer.id;
  });

  it('stores a validated public key under the current workspace', async () => {
    const created = await service.create(firstUserId, { name: 'Laptop', publicKey: makePublicKey() });
    expect(created.workspaceId).toBe((await db.currentWorkspace(firstUserId)).id);
    expect(created.fingerprint).toMatch(/^SHA256:/);
    expect((await service.list(firstUserId)).map((key) => key.id)).toContain(created.id);
  });

  it('does not expose keys across workspaces', async () => {
    await service.create(firstUserId, { name: 'Laptop', publicKey: makePublicKey() });
    expect(await service.list(secondUserId)).toEqual([]);
  });

  it('deletes a key only from its owning workspace', async () => {
    const created = await service.create(firstUserId, { name: 'Laptop', publicKey: makePublicKey() });
    await expect(service.remove(secondUserId, created.id)).rejects.toBeInstanceOf(NotFoundException);
    expect((await service.list(firstUserId)).map((key) => key.id)).toContain(created.id);
    await service.remove(firstUserId, created.id);
    expect((await service.list(firstUserId)).map((key) => key.id)).not.toContain(created.id);
    await expect(service.remove(firstUserId, created.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects malformed and private keys', async () => {
    await expect(service.create(firstUserId, { name: 'Bad', publicKey: 'not-an-ssh-key' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create(firstUserId, { name: 'Private', publicKey: '-----BEGIN OPENSSH PRIVATE KEY-----' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects duplicate fingerprints within one workspace', async () => {
    const key = makePublicKey();
    await service.create(firstUserId, { name: 'Laptop', publicKey: key });
    await expect(service.create(firstUserId, { name: 'Laptop copy', publicKey: key })).rejects.toBeInstanceOf(ConflictException);
  });
});
