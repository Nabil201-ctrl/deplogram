import { Controller, Get, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { CurrentUser, type AuthenticatedUser } from '@nairacloud/common';
import { UsageService } from './usage.service';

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
  @IsIn(['realtime', '24h', '7d', '30d'])
  range: 'realtime' | '24h' | '7d' | '30d' = '24h';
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
    return this.usage.summary(user.id);
  }

  @Get('history')
  history(@CurrentUser() user: AuthenticatedUser, @Query() q: HistoryQuery) {
    return this.usage.history(user.id, q.months);
  }

  @Get('series')
  series(@CurrentUser() user: AuthenticatedUser, @Query() q: SeriesQuery) {
    return this.usage.series(user.id, q.range ?? '24h');
  }

  @Get('health')
  health(@CurrentUser() user: AuthenticatedUser) {
    return this.usage.health(user.id);
  }

  @Get('billing-estimate')
  @ApiOperation({
    summary:
      'Estimate the next renewal bill from plan base plus peak CPU/RAM and egress (PAYG resource usage)',
  })
  billingEstimate(@CurrentUser() user: AuthenticatedUser) {
    return this.usage.billingEstimate(user.id);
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
    return this.usage.paygCostSeries(user.id, q.days ?? 30);
  }
}
