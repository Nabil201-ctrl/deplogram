import { Controller, ForbiddenException, Get, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { CurrentUser, type AuthenticatedUser } from '@nairacloud/common';
import { UsageService } from './usage.service';

function activeWorkspaceId(user: AuthenticatedUser): string | undefined {
  const workspaceId = (user as AuthenticatedUser & { workspaceId?: string }).workspaceId;
  if (user.role === 'PARTNER' && !workspaceId) {
    throw new ForbiddenException('Partner workspace context is required');
  }
  return workspaceId;
}

class HistoryQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(24)
  months = 6;
}

class SeriesQuery {
  @IsOptional()
  @IsIn(['realtime', '1h', '24h', '7d', '30d'])
  range: 'realtime' | '1h' | '24h' | '7d' | '30d' = '24h';
}

class PaygCostSeriesQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(7)
  @Max(90)
  days = 30;
}

@ApiTags('Usage')
@ApiCookieAuth('access-cookie')
@Controller('usage')
export class UsageController {
  constructor(private readonly usage: UsageService) {}

  @Get('summary')
  summary(@CurrentUser() user: AuthenticatedUser) {
    return this.usage.summary(user.id, activeWorkspaceId(user));
  }

  @Get('history')
  history(@CurrentUser() user: AuthenticatedUser, @Query() q: HistoryQuery) {
    return this.usage.history(user.id, q.months, activeWorkspaceId(user));
  }

  @Get('series')
  series(@CurrentUser() user: AuthenticatedUser, @Query() q: SeriesQuery) {
    return this.usage.series(user.id, q.range ?? '24h', activeWorkspaceId(user));
  }

  @Get('health')
  health(@CurrentUser() user: AuthenticatedUser) {
    return this.usage.health(user.id, activeWorkspaceId(user));
  }

  @Get('billing-estimate')
  @ApiOperation({
    summary:
      'Estimate the next renewal bill from plan base plus peak CPU/RAM and egress (PAYG resource usage)',
  })
  billingEstimate(@CurrentUser() user: AuthenticatedUser) {
    return this.usage.billingEstimate(user.id, activeWorkspaceId(user));
  }

  @Get('payg-rates')
  @ApiOperation({
    summary: 'Platform pay-as-you-go rates in NGN (from control-plane .env)',
  })
  paygRates() {
    return this.usage.paygRates();
  }

  @Get('payg-cost-series')
  @ApiOperation({
    summary:
      'Daily estimated NGN cost for PAYG instances (plan prorate + peak CPU/RAM/egress overages)',
  })
  paygCostSeries(@CurrentUser() user: AuthenticatedUser, @Query() q: PaygCostSeriesQuery) {
    return this.usage.paygCostSeries(user.id, q.days ?? 30, activeWorkspaceId(user));
  }
}
