import { Controller, Get } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';

@ApiTags('infrastructure-control-plane')
@ApiCookieAuth('deplogram_session')
@Controller('v1/infrastructure/control-plane')
export class InfrastructureControlPlaneController {
  constructor(private readonly controlPlane: NairaCloudControlPlaneClient) {}

  @Get('status')
  @ApiOperation({ summary: 'Check the private Deplogram-to-NairaCloud control-plane connection' })
  @ApiResponse({ status: 200, description: 'Connection configuration and reachability; credentials are never returned' })
  status() {
    return this.controlPlane.status();
  }
}
