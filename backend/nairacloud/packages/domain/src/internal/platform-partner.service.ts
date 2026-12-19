import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { PartnerProgramModel } from '@nairacloud/mongoose';

export const PLATFORM_PARTNER_COMPANY = 'Deplogram Platform';
const DEFAULT_PLATFORM_EMAIL = 'platform@deplogram.app';
const PARTNER_TOKEN_PREFIX = 'nc_partner_';

/**
 * Ensures the single wholesale partner program that Deplogram bills through
 * exists in this NairaCloud deployment. The partner token is intentionally
 * unusable; internal calls authenticate exclusively with the service HMAC.
 */
@Injectable()
export class PlatformPartnerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PlatformPartnerService.name);

  constructor(private readonly config: ConfigService) {}

  configuredPartnerId(): string | null {
    const id = this.config.get<string>('DEPLOGRAM_PARTNER_PROGRAM_ID')?.trim();
    return id || null;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.configuredPartnerId()) return;
    try {
      const partnerId = await this.ensureConfigured();
      this.logger.log(`Deplogram platform partner program ready: ${partnerId}`);
    } catch (error) {
      this.logger.error(
        `Deplogram platform partner program bootstrap failed: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }

  /**
   * Returns the configured partner program id, creating the record when it is
   * absent. An explicitly inactive program is never reactivated here.
   */
  async ensureConfigured(): Promise<string | null> {
    const partnerId = this.configuredPartnerId();
    if (!partnerId) return null;

    const existing = (await PartnerProgramModel.findOne({ _id: partnerId }).lean()) as
      | {
          companyName?: string;
          isActive?: boolean;
          apiToken?: string;
          apiTokenPrefix?: string;
        }
      | null;

    if (existing) {
      if (existing.isActive !== true) {
        throw new ServiceUnavailableException(
          `Configured Deplogram platform partner program ${partnerId} is inactive.`,
        );
      }
      if (
        !existing.apiToken ||
        !String(existing.apiToken).startsWith('$argon2') ||
        !existing.apiTokenPrefix
      ) {
        const unreachable = await this.unreachableTokenFields();
        await PartnerProgramModel.updateOne(
          { _id: partnerId },
          { $set: unreachable },
        );
      }
      return partnerId;
    }

    const contactEmail =
      this.config.get<string>('DEPLOGRAM_PLATFORM_EMAIL')?.trim() || DEFAULT_PLATFORM_EMAIL;
    const tokenFields = await this.unreachableTokenFields();
    try {
      await PartnerProgramModel.create({
        _id: partnerId,
        companyName: PLATFORM_PARTNER_COMPANY,
        contactEmail,
        tier: 'enterprise',
        wholesaleDiscount: 0,
        isActive: true,
        ...tokenFields,
      });
      this.logger.log(`Created Deplogram platform partner program ${partnerId}`);
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      // Another process created it first; validate the stored record instead.
      return this.ensureConfigured();
    }
    return partnerId;
  }

  private async unreachableTokenFields(): Promise<{
    apiTokenPrefix: string;
    apiToken: string;
  }> {
    const raw = `${PARTNER_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    return {
      apiTokenPrefix: raw.slice(0, 12),
      apiToken: await argon2.hash(raw),
    };
  }
}
