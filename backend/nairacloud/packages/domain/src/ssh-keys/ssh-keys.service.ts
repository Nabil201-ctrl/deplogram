import { Injectable } from '@nestjs/common';
import { AppError, sshFingerprint } from '@nairacloud/common';
import { InstanceModel, SshKeyModel } from '@nairacloud/mongoose';

const SSH_RE = /^(ssh-(rsa|ed25519)|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com)\s+/;

@Injectable()
export class SshKeysService {
  async create(userId: string, name: string, publicKey: string) {
    const trimmed = publicKey.trim();
    if (!SSH_RE.test(trimmed)) {
      throw new AppError('INVALID_SSH_KEY', 'Public key must be OpenSSH format', 400);
    }
    const fingerprint = sshFingerprint(trimmed);
    const existing = await SshKeyModel.findOne({ fingerprint });
    if (existing) {
      throw new AppError('SSH_KEY_EXISTS', 'This public key is already registered', 409);
    }
    return SshKeyModel.create({ userId, name, publicKey: trimmed, fingerprint });
  }

  list(userId: string) {
    return SshKeyModel.find({ userId }).sort({ createdAt: -1 }).select({
      id: 1,
      name: 1,
      fingerprint: 1,
      createdAt: 1,
    });
  }

  async remove(userId: string, id: string) {
    const key = await SshKeyModel.findOne({ _id: id, userId });
    if (!key) throw new AppError('NOT_FOUND', 'SSH key not found', 404);
    const inUse = await InstanceModel.countDocuments({
      sshKeyId: id,
      deletedAt: null,
      status: { $nin: ['DELETED', 'DELETING'] },
    });
    if (inUse > 0) {
      throw new AppError('SSH_KEY_IN_USE', 'Key is attached to an active instance', 409);
    }
    await SshKeyModel.deleteOne({ _id: id });
    return { message: 'SSH key deleted' };
  }
}
