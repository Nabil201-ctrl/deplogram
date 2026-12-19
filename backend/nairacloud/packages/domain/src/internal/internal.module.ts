import { Module } from '@nestjs/common';
import { NodesModule } from '../nodes/nodes.module';
import { UsageModule } from '../usage/usage.module';
import { InstancesModule } from '../instances/instances.module';
import { BuildsModule } from '../builds/builds.module';
import { AgentHmacGuard } from './agent-hmac.guard';
import { InternalController } from './internal.controller';
import { PlatformInternalController } from './platform-internal.controller';
import { PlatformCommandService } from './platform-command.service';
import { PlatformPartnerService } from './platform-partner.service';
import { LogsModule } from '../logs/logs.module';
import { PlatformServiceHmacGuard } from './platform-service-hmac.guard';

@Module({
  imports: [NodesModule, UsageModule, InstancesModule, BuildsModule, LogsModule],
  controllers: [InternalController, PlatformInternalController],
  providers: [AgentHmacGuard, PlatformServiceHmacGuard, PlatformCommandService, PlatformPartnerService],
})
export class InternalModule {}
