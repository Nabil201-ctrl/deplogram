import { Module } from '@nestjs/common';
import { AbuseModule } from '../abuse/abuse.module';
import { BillingModule } from '../billing/billing.module';
import { InstancesModule } from '../instances/instances.module';
import { LogsModule } from '../logs/logs.module';
import { NodesModule } from '../nodes/nodes.module';
import { NodeOnboardingModule } from '../nodes/onboarding/node-onboarding.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PartnersModule } from '../partners/partners.module';
import { PlansModule } from '../plans/plans.module';
import { ClustersModule } from '../clusters/clusters.module';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { SchedulerModule } from '../scheduler/scheduler.module';
import { StatusPageModule } from '../status-page/status-page.module';
import { CsAgentModule } from '../cs-agent/cs-agent.module';
import { SettingsService } from '../settings/settings.service';
import { AdminController } from './admin.controller';

@Module({
  imports: [
    NodesModule,
    NodeOnboardingModule,
    InstancesModule,
    PlansModule,
    ClustersModule,
    BillingModule,
    StatusPageModule,
    AbuseModule,
    SchedulerModule,
    ProvisioningModule,
    NotificationsModule,
    PartnersModule,
    LogsModule,
    CsAgentModule,
  ],
  controllers: [AdminController],
  providers: [SettingsService],
})
export class AdminModule {}
