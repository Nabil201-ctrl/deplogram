import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public, SkipCsrf } from '@nairacloud/common';
import { PlatformServiceHmacGuard } from './platform-service-hmac.guard';

@ApiExcludeController()
@Public()
@SkipCsrf()
@UseGuards(PlatformServiceHmacGuard)
@Controller('internal/v1/platform')
export class PlatformInternalController {
  @Get('health')
  health() {
    return {
      status: 'ok',
      service: 'nairacloud-control-plane',
      timestamp: new Date().toISOString(),
    };
  }
}
