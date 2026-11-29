import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import {
  AppError,
  randomToken,
  timingSafeEqualStr,
  type AuthenticatedUser,
} from '@nairacloud/common';
import {
  InstanceModel,
  InstanceStatus,
  OrganizationMemberModel,
  ServiceAgentKeyModel,
  SubscriptionModel,
  UserModel,
  UserStatus,
} from '@nairacloud/mongoose';

export const AGENT_TOKEN_PREFIX = 'nc_agent_';

export type AgentKeyMeta = {
  keyId: string;
  name: string;
};

@Injectable()
export class AgentAuthService {
  private readonly logger = new Logger(AgentAuthService.name);

  constructor(private readonly config: ConfigService) {}

  async create(name: string, createdBy?: string) {
    const raw = AGENT_TOKEN_PREFIX + randomToken(24);
    const hashedKey = await argon2.hash(raw);
    const prefix = raw.slice(0, 12);
    const row = await ServiceAgentKeyModel.create({
      name: name.trim(),
      prefix,
      hashedKey,
      createdBy: createdBy ?? null,
    });
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      key: raw,
      createdAt: row.createdAt,
      warning: 'Store this key now. It will not be shown again.',
    };
  }

  async list() {
    return ServiceAgentKeyModel.find({ revokedAt: null })
      .sort({ createdAt: -1 })
      .select({ id: 1, name: 1, prefix: 1, lastUsedAt: 1, createdBy: 1, createdAt: 1 });
  }

  async revoke(id: string) {
    const key = await ServiceAgentKeyModel.findOne({ _id: id, revokedAt: null });
    if (!key) throw new AppError('NOT_FOUND', 'CS agent key not found', 404);
    await ServiceAgentKeyModel.updateOne({ _id: id }, { $set: { revokedAt: new Date() } });
    return { message: 'CS agent key revoked' };
  }

  /**
   * Authenticate a raw `nc_agent_…` key from DB or the optional CS_AGENT_API_KEY env bootstrap.
   */
  async authenticate(raw: string): Promise<AgentKeyMeta> {
    if (!raw.startsWith(AGENT_TOKEN_PREFIX)) {
      throw new AppError('UNAUTHORIZED', 'Invalid CS agent key', 401);
    }

    const envKey = (this.config.get<string>('CS_AGENT_API_KEY') ?? '').trim();
    if (envKey && timingSafeEqualStr(raw, envKey)) {
      return { keyId: 'env', name: 'env-bootstrap' };
    }

    const prefix = raw.slice(0, 12);
    const candidates = await ServiceAgentKeyModel.find({ prefix, revokedAt: null });
    for (const candidate of candidates) {
      const match = await argon2.verify(candidate.hashedKey, raw);
      if (!match) continue;
      await ServiceAgentKeyModel.updateOne(
        { _id: candidate.id },
        { $set: { lastUsedAt: new Date() } },
      );
      return { keyId: candidate.id, name: candidate.name };
    }

    this.logger.warn('CS agent key authentication failed');
    throw new AppError('UNAUTHORIZED', 'Invalid CS agent key', 401);
  }

  /** Synthetic principal used only on cs-agent lookup routes (no customer context yet). */
  toBootstrapUser(meta: AgentKeyMeta): AuthenticatedUser {
    return {
      id: `agent:${meta.keyId}`,
      email: 'cs-agent@nairacloud.internal',
      role: 'SUPPORT',
      orgId: '',
      name: meta.name,
      status: UserStatus.ACTIVE,
      authMethod: 'agent_key',
      agentKeyId: meta.keyId,
      agentKeyName: meta.name,
      mfa: false,
    };
  }

  async resolveCustomer(customerId?: string, customerEmail?: string): Promise<AuthenticatedUser> {
    const id = customerId?.trim();
    const email = customerEmail?.trim().toLowerCase();
    if (!id && !email) {
      throw new AppError(
        'CUSTOMER_CONTEXT_REQUIRED',
        'Provide X-NairaCloud-Customer-Id or X-NairaCloud-Customer-Email',
        400,
      );
    }

    const user = id ? await UserModel.findOne({ _id: id }) : await UserModel.findOne({ email });
    if (!user) throw new AppError('NOT_FOUND', 'Customer not found', 404);
    if (user.role !== 'CUSTOMER') {
      throw new AppError('FORBIDDEN', 'Target account is not a customer', 403);
    }
    if (user.status === UserStatus.DELETED || user.status === UserStatus.TERMINATED) {
      throw new AppError('ACCOUNT_SUSPENDED', 'Customer account is not available', 403);
    }

    const member = await OrganizationMemberModel.findOne({ userId: user.id }).sort({
      createdAt: 1,
    });
    return {
      id: user.id,
      email: user.email,
      role: 'CUSTOMER',
      orgId: member?.organizationId ?? '',
      name: user.name ?? null,
      status: user.status,
      authMethod: 'agent_key',
      mfa: false,
    };
  }

  async lookupCustomer(query: { id?: string; email?: string }) {
    const id = query.id?.trim();
    const email = query.email?.trim().toLowerCase();
    if (!id && !email) {
      throw new AppError('VALIDATION_ERROR', 'Provide id or email query parameter', 400);
    }
    const user = id ? await UserModel.findOne({ _id: id }) : await UserModel.findOne({ email });
    if (!user || user.role !== 'CUSTOMER') {
      throw new AppError('NOT_FOUND', 'Customer not found', 404);
    }
    return this.customerSummary(user.id);
  }

  async customerSummary(userId: string) {
    const user = await UserModel.findOne({ _id: userId });
    if (!user || user.role !== 'CUSTOMER') {
      throw new AppError('NOT_FOUND', 'Customer not found', 404);
    }
    const activeStatuses = [
      InstanceStatus.RUNNING,
      InstanceStatus.BOOTING,
      InstanceStatus.CREATING,
      InstanceStatus.REBUILDING,
      InstanceStatus.RESTARTING,
      InstanceStatus.DEGRADED,
      InstanceStatus.STOPPED,
      InstanceStatus.STOPPING,
      InstanceStatus.SUSPENDED,
      InstanceStatus.ERROR,
    ];
    const [instanceCount, activeInstanceCount, subscriptionCount] = await Promise.all([
      InstanceModel.countDocuments({
        userId,
        deletedAt: null,
        status: { $ne: InstanceStatus.DELETED },
      }),
      InstanceModel.countDocuments({
        userId,
        deletedAt: null,
        status: { $in: activeStatuses },
      }),
      SubscriptionModel.countDocuments({ userId, status: { $in: ['ACTIVE', 'GRACE'] } }),
    ]);
    return {
      id: user.id,
      email: user.email,
      name: user.name ?? null,
      status: user.status,
      createdAt: user.createdAt,
      activeServices: {
        instances: activeInstanceCount,
        subscriptions: subscriptionCount,
        totalInstances: instanceCount,
      },
    };
  }
}
