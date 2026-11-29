import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@nairacloud/common';
import { MongooseService } from '@nairacloud/mongoose';
import Redis from 'ioredis';
import { injectRedis } from '../redis/redis.module';

@ApiTags('Health')
@Controller()
export class HealthController {
  constructor(
    private readonly db: MongooseService,
    @injectRedis() private readonly redis: Redis,
  ) {}

  /**
   * Root path. Answers probes that check the API host itself, so `GET /`
   * never falls through to the Express default 404.
   */
  @Public()
  @Get()
  @ApiOperation({ summary: 'Service info; entry point for uptime probes' })
  root() {
    return {
      status: 'ok',
      service: 'nairacloud-api',
      endpoints: {
        health: '/health',
        ready: '/ready',
        metrics: '/metrics',
        docs: '/docs',
      },
    };
  }

  @Public()
  @Get('health')
  live() {
    return { status: 'ok', service: 'nairacloud-api' };
  }

  @Public()
  @Get('ready')
  async ready() {
    try {
      await this.db.runCommandRaw({ ping: 1 });
      const pong = await this.redis.ping();
      if (pong !== 'PONG') throw new Error('redis down');
      return { status: 'ok', mongodb: 'up', redis: 'up' };
    } catch {
      throw new ServiceUnavailableException({
        success: false,
        error: { code: 'NOT_READY', message: 'Dependency check failed' },
      });
    }
  }
}
