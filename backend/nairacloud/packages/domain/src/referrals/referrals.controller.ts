import { Controller, Get } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '@nairacloud/common';
import { ReferralService } from './referrals.service';

@ApiTags('Referrals')
@ApiCookieAuth('access-cookie')
@Controller('referrals')
export class ReferralsController {
  constructor(private readonly referrals: ReferralService) {}

  @Get()
  @ApiOperation({ summary: 'Get referral statistics, code, and payout history' })
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.referrals.getReferralStats(user.id);
  }
}
