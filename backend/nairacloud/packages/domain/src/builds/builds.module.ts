import { Module } from '@nestjs/common';
import { BuildsController } from './builds.controller';
import { BuildsService } from './builds.service';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { LogsModule } from '../logs/logs.module';
import { BillingModule } from '../billing/billing.module';
import { ReleaseDeploymentsService } from './release-deployments.service';
import { RELEASE_JOB_DISPATCHER, BullMqReleaseJobDispatcher } from './release-job-dispatcher';

@Module({
  imports: [ProvisioningModule, LogsModule, BillingModule],
  controllers: [BuildsController],
  providers: [BuildsService, ReleaseDeploymentsService, BullMqReleaseJobDispatcher, { provide: RELEASE_JOB_DISPATCHER, useExisting: BullMqReleaseJobDispatcher }],
  exports: [BuildsService, ReleaseDeploymentsService],
})
export class BuildsModule {}
