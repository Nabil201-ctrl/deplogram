import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { AppError, randomToken, type AuthenticatedUser } from '@nairacloud/common';
import { ApiKeyModel, OrganizationMemberModel, UserModel, UserStatus } from '@nairacloud/mongoose';

const PREFIX_LIVE = 'nc_live_';

@Injectable()
export class ApiKeyService {
  async create(userId: string, name: string) {
    const raw = PREFIX_LIVE + randomToken(16);
    const hashedKey = await argon2.hash(raw);
    const prefix = raw.slice(0, 12);
    const row = await ApiKeyModel.create({ userId, name, prefix, hashedKey });
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      key: raw,
      createdAt: row.createdAt,
      warning: 'Store this key now. It will not be shown again.',
    };
  }

  async list(userId: string) {
    return ApiKeyModel.find({ userId, revokedAt: null })
      .sort({ createdAt: -1 })
      .select({ id: 1, name: 1, prefix: 1, lastUsedAt: 1, createdAt: 1 });
  }

  async revoke(userId: string, id: string) {
    const key = await ApiKeyModel.findOne({ _id: id, userId });
    if (!key) throw new AppError('NOT_FOUND', 'API key not found', 404);
    await ApiKeyModel.updateOne({ _id: id }, { $set: { revokedAt: new Date() } });
    return { message: 'API key revoked' };
  }

  async authenticate(raw: string): Promise<AuthenticatedUser> {
    if (!raw.startsWith(PREFIX_LIVE) && !raw.startsWith('nc_test_')) {
      throw new AppError('UNAUTHORIZED', 'Invalid API key', 401);
    }
    const prefix = raw.slice(0, 12);
    const candidates = await ApiKeyModel.find({ prefix, revokedAt: null });
    if (candidates.length === 0) {
      throw new AppError('UNAUTHORIZED', 'Invalid API key', 401);
    }
    const userIds = [...new Set(candidates.map((c) => c.userId))];
    const [users, members] = await Promise.all([
      UserModel.find({ _id: { $in: userIds } }),
      OrganizationMemberModel.find({ userId: { $in: userIds } }).sort({ createdAt: 1 }),
    ]);
    const userById = new Map(users.map((u) => [u.id, u]));
    const orgByUser = new Map<string, string>();
    for (const m of members) {
      if (!orgByUser.has(m.userId)) orgByUser.set(m.userId, m.organizationId);
    }
    for (const candidate of candidates) {
      const match = await argon2.verify(candidate.hashedKey, raw);
      if (!match) continue;
      const user = userById.get(candidate.userId);
      if (!user) continue;
      if (user.status !== UserStatus.ACTIVE) {
        throw new AppError('ACCOUNT_SUSPENDED', 'Account is not active', 403);
      }
      await ApiKeyModel.updateOne({ _id: candidate.id }, { $set: { lastUsedAt: new Date() } });
      return {
        id: user.id,
        email: user.email,
        role: user.role,
        orgId: orgByUser.get(user.id) ?? '',
        name: user.name ?? null,
        status: user.status,
        authMethod: 'api_key',
        mfa: false,
      };
    }
    throw new AppError('UNAUTHORIZED', 'Invalid API key', 401);
  }
}
