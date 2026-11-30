import { Inject, ConflictException, Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';

import { DatabaseService } from '../database/database.service.js';
import type { InfrastructureSshKey } from '../database/database.js';

const SUPPORTED_KEY_TYPES = new Set([
  'ssh-ed25519',
  'ssh-rsa',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'sk-ssh-ed25519@openssh.com',
  'sk-ecdsa-sha2-nistp256@openssh.com',
]);

function parseOpenSshPublicKey(value: string): { type: string; fingerprint: string } {
  const parts = value.trim().split(/\s+/);
  if (parts.length < 2 || parts.length > 3 || !SUPPORTED_KEY_TYPES.has(parts[0])) {
    throw new BadRequestException('Provide a valid OpenSSH public key (not a private key).');
  }

  let blob: Buffer;
  try {
    blob = Buffer.from(parts[1], 'base64');
  } catch {
    throw new BadRequestException('The SSH public key is not valid base64.');
  }
  if (blob.length < 8 || blob.toString('base64').replace(/=+$/, '') !== parts[1].replace(/=+$/, '')) {
    throw new BadRequestException('The SSH public key data is malformed.');
  }

  const typeLength = blob.readUInt32BE(0);
  if (typeLength < 1 || typeLength > blob.length - 4) {
    throw new BadRequestException('The SSH public key data is malformed.');
  }
  const embeddedType = blob.subarray(4, 4 + typeLength).toString('utf8');
  if (embeddedType !== parts[0]) {
    throw new BadRequestException('The SSH key type does not match its encoded key data.');
  }

  const digest = createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
  return { type: embeddedType, fingerprint: `SHA256:${digest}` };
}

@Injectable()
export class InfrastructureSshKeysService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async list(userId: string): Promise<InfrastructureSshKey[]> {
    const workspace = await this.db.currentWorkspace(userId);
    return this.db.listInfrastructureSshKeys(workspace.id);
  }

  async remove(userId: string, id: string): Promise<void> {
    const workspace = await this.db.currentWorkspace(userId);
    const deleted = await this.db.deleteInfrastructureSshKey(workspace.id, id);
    if (!deleted) throw new NotFoundException('SSH key not found in the current workspace.');
  }

  async create(userId: string, input: { name: string; publicKey: string }): Promise<InfrastructureSshKey> {
    const name = input.name?.trim();
    const publicKey = input.publicKey?.trim();
    if (!name || name.length > 64) {
      throw new BadRequestException('SSH key name must be between 1 and 64 characters.');
    }
    if (!publicKey || publicKey.length > 16_384 || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(publicKey)) {
      throw new BadRequestException('Provide a valid OpenSSH public key (not a private key).');
    }

    const { fingerprint } = parseOpenSshPublicKey(publicKey);
    const workspace = await this.db.currentWorkspace(userId);
    try {
      return await this.db.createInfrastructureSshKey({
        workspaceId: workspace.id,
        name,
        publicKey,
        fingerprint,
      });
    } catch (error) {
      const candidate = error as { code?: string; message?: string };
      if (candidate.code === '23505' || String(candidate.code) === '11000' || candidate.message?.includes('fingerprint already exists')) {
        throw new ConflictException('This SSH key is already registered in this workspace.');
      }
      throw error;
    }
  }
}
