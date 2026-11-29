import { Injectable, Logger } from '@nestjs/common';
import * as argon2 from 'argon2';
import { AppError, type AuthenticatedUser } from '@nairacloud/common';
import {
  PartnerProgramDocument,
  PartnerProgramModel,
  Role,
  UserStatus,
} from '@nairacloud/mongoose';

const PARTNER_TOKEN_PREFIX = 'nc_partner_';
export { PARTNER_TOKEN_PREFIX };

@Injectable()
export class PartnerAuthService {
  private readonly logger = new Logger(PartnerAuthService.name);

  async authenticate(raw: string): Promise<AuthenticatedUser> {
    if (!raw.startsWith(PARTNER_TOKEN_PREFIX)) {
      throw new AppError('UNAUTHORIZED', 'Invalid partner token', 401);
    }

    const prefix = raw.slice(0, 12);
    const program = (await PartnerProgramModel.findOne({
      apiTokenPrefix: prefix,
    }).lean()) as unknown as PartnerProgramDocument | null;
    if (!program) {
      throw new AppError('UNAUTHORIZED', 'Invalid partner token', 401);
    }
    if (!program.isActive) {
      throw new AppError('ACCOUNT_SUSPENDED', 'Partner program is deactivated', 403);
    }
    const match = await argon2.verify(program.apiToken, raw);
    if (!match) {
      throw new AppError('UNAUTHORIZED', 'Invalid partner token', 401);
    }

    return {
      id: String(program._id),
      email: program.contactEmail,
      role: Role.PARTNER,
      orgId: String(program._id),
      name: program.companyName ?? null,
      status: UserStatus.ACTIVE,
      authMethod: 'partner_token',
      mfa: false,
    };
  }
}
