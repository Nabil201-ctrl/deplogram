import { Module } from '@nestjs/common';
import { AbuseModule } from '../abuse/abuse.module';
import { BillingModule } from '../billing/billing.module';
import { NodesModule } from '../nodes/nodes.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { NodeOnboardingModule } from '../nodes/onboarding/node-onboarding.module';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { UsageModule } from '../usage/usage.module';
import { SupportModule } from '../support/support.module';
import { AbuseProcessor } from './processors/abuse.processor';
import { BillingProcessor, BillingWebhookProcessor } from './processors/billing.processor';
import { HeartbeatWatchdogProcessor } from './processors/heartbeat.processor';
import { MetricsRollupProcessor } from './processors/metrics.processor';
import { NotificationsProcessor } from './processors/notifications.processor';
import { ProvisioningProcessor } from './processors/provisioning.processor';
import { SubscriptionCronProcessor } from './processors/subscription.processor';
import { SupportProcessor } from './processors/support.processor';
import { ClusterProcessor } from './processors/cluster.processor';
import { BackupProcessor } from './processors/backup.processor';
import { BackupsModule } from '../backups/backups.module';
import { MigrationsModule } from '../migrations/migrations.module';
import { MigrationProcessor } from './processors/migration.processor';

@Module({
  imports: [
    ProvisioningModule,
    BillingModule,
    SubscriptionsModule,
    NotificationsModule,
    UsageModule,
    NodesModule,
    NodeOnboardingModule,
    AbuseModule,
    SupportModule,
    BackupsModule,
    MigrationsModule,
  ],
  providers: [
    ProvisioningProcessor,
    BillingWebhookProcessor,
    BillingProcessor,
    SubscriptionCronProcessor,
    NotificationsProcessor,
    MetricsRollupProcessor,
    HeartbeatWatchdogProcessor,
    AbuseProcessor,
    SupportProcessor,
    ClusterProcessor,
    BackupProcessor,
    MigrationProcessor,
  ],
})
export class ProcessorsModule {}
