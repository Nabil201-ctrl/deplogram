import { Controller, Get, HttpCode, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { requireUser } from '../auth/require-auth.js';
import { DeploymentTargetsService } from './deployment-targets.service.js';
import type { DeploymentProvidersResponse } from './deployment-targets.types.js';

@ApiTags('deployment-targets')
@ApiCookieAuth('deplogram_session')
@Controller('v1/deployment-targets')
export class DeploymentTargetsController {
  constructor(private readonly targets: DeploymentTargetsService) {}

  @Get('providers')
  @HttpCode(200)
  @ApiOperation({
    summary: 'List deployment providers and their current integration readiness',
      description:
        'Reports capabilities backed by the authenticated NairaCloud partner API. Deployment to existing instances is enabled when credentials are valid; provisioning is enabled when the partner API reports it as available.',
  })
  @ApiResponse({ status: 200, description: 'Provider readiness', type: Object })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  providers(@Req() request: Request): Promise<DeploymentProvidersResponse> {
    requireUser(request);
    return this.targets.providers();
  }
}
