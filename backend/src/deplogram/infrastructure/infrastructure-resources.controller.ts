import { Controller, Get, HttpCode, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApiCookieAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { requireUser } from '../auth/require-auth.js';
import { InfrastructureResourcesService } from './infrastructure-resources.service.js';

@ApiTags('infrastructure-resources')
@ApiCookieAuth('deplogram_session')
@Controller('v1/infrastructure/resources')
export class InfrastructureResourcesController {
  constructor(private readonly resources: InfrastructureResourcesService) {}

  @Get()
  @HttpCode(200)
  @ApiOperation({ summary: 'List compute resources in the current Deplogram workspace' })
  @ApiQuery({ name: 'kind', required: false, enum: ['instance', 'cluster', 'node'] })
  @ApiResponse({ status: 200, description: 'Workspace-owned infrastructure inventory' })
  list(@Req() request: Request, @Query('kind') kind?: string) {
    return this.resources.list(requireUser(request).id, kind);
  }
}