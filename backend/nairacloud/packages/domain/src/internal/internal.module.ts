import { Module } from '@nestjs/common';
import { NodesModule } from '../nodes/nodes.module';
import { UsageModule } from '../usage/usage.module';
import { InstancesModule } from '../instances/instances.module';
import { AgentHmacGuard } from './agent-hmac.guard';
import { InternalController } from './internal.controller';
import { PlatformInternalController } from './platform-internal.controller';
import { PlatformServiceHmacGuard } from './platform-service-hmac.guard';

@Module({
  imports: [NodesModule, UsageModule, InstancesModule],
  controllers: [InternalController, PlatformInternalController],
  providers: [AgentHmacGuard, PlatformServiceHmacGuard],
})
export class InternalModule {}
