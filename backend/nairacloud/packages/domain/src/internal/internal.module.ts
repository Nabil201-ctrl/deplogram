import { Module } from '@nestjs/common';
import { NodesModule } from '../nodes/nodes.module';
import { UsageModule } from '../usage/usage.module';
import { AgentHmacGuard } from './agent-hmac.guard';
import { InternalController } from './internal.controller';
import { InternalPlatformController } from './internal-platform.controller';
import { DeplogramServiceHmacGuard } from './deplogram-service-hmac.guard';

@Module({
  imports: [NodesModule, UsageModule],
  controllers: [InternalController, InternalPlatformController],
  providers: [AgentHmacGuard, DeplogramServiceHmacGuard],
})
export class InternalModule {}
