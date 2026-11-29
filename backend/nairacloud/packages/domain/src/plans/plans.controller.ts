import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@nairacloud/common';
import { PlansService } from './plans.service';

@ApiTags('Plans')
@Controller('plans')
export class PlansController {
  constructor(private readonly plans: PlansService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Public catalog of sellable plans (per-region pricing)' })
  list(@Query('region') region?: string) {
    return this.plans.listPublic(region);
  }

  @Public()
  @Get(':id')
  get(@Param('id') id: string, @Query('region') region?: string) {
    return this.plans.get(id, region);
  }
}
