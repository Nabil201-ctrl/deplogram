import { Module } from '@nestjs/common';
import { BuildsController } from './builds.controller';
import { BuildsService } from './builds.service';
import { BuildQueueProcessor } from './build-queue.processor';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { LogsModule } from '../logs/logs.module';
import { BillingModule } from '../billing/billing.module';

@Module({
  imports: [ProvisioningModule, LogsModule, BillingModule],
  controllers: [BuildsController],
  providers: [BuildsService, BuildQueueProcessor],
  exports: [BuildsService],
})
export class BuildsModule {}
