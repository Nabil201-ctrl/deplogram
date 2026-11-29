import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@nairacloud/common';
import { StatusPageService } from './status-page.service';

@ApiTags('Public')
@Controller('public')
export class StatusPageController {
  constructor(private readonly status: StatusPageService) {}

  @Public()
  @Get('status')
  @ApiOperation({ summary: 'Cached component health for the public status page (30s TTL)' })
  getStatus() {
    return this.status.publicStatus();
  }

  @Public()
  @Get('incidents')
  incidents() {
    return this.status.incidents();
  }

  @Public()
  @Get('stats')
  @ApiOperation({ summary: 'Homepage aggregate: active instances, customers, online nodes' })
  stats() {
    return this.status.stats();
  }
}
