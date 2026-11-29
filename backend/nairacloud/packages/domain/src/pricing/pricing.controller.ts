import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Public } from '@nairacloud/common';
import { PricingService } from './pricing.service';

export class PricingQuoteQueryDto {
  @ApiPropertyOptional({
    description: 'Monthly active users of the hosted app',
    minimum: 0,
    default: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(10_000_000)
  activeUsers?: number;

  @ApiPropertyOptional({
    description: 'Network traffic per month, in GB',
    minimum: 0,
    default: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  trafficGb?: number;

  @ApiPropertyOptional({ description: 'Requested vCPU', minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(256)
  cpu?: number;

  @ApiPropertyOptional({ description: 'Requested RAM in GB', minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(4096)
  ramGb?: number;

  @ApiPropertyOptional({ description: 'Requested storage in GB', minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100_000)
  storageGb?: number;

  @ApiPropertyOptional({ description: 'Pin the quote to a plan id or slug' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  planId?: string;
}

@ApiTags('Plans')
@Controller('pricing')
export class PricingController {
  constructor(private readonly pricing: PricingService) {}

  @Public()
  @Get('quote')
  @ApiOperation({
    summary: 'Estimate a monthly bill from active users, traffic, and compute',
    description:
      'Public pricing calculator. Prices the selected plan, or recommends the cheapest plan that fits the workload. Metered dimensions are explained in the returned line items and warnings.',
  })
  quote(@Query() query: PricingQuoteQueryDto) {
    return this.pricing.quote(query);
  }
}
