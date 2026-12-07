import { Controller, Get, HttpCode } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PlansService } from './plans.service.js';

@ApiTags('plans')
@Controller('v1/plans')
export class PlansController {
  constructor(private readonly plans: PlansService) {}

  @Get()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Public plan catalog',
    description: 'Deplogram monthly plans in naira. Each price is NairaClouds base price plus a NGN 1,000 setup uplift.',
  })
  @ApiResponse({ status: 200, description: 'The list of sellable plans.', type: [Object] })
  list() {
    return { plans: this.plans.listPublic() };
  }
}
