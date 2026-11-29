import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { validateEnv } from '@nairacloud/common';
import { MongooseModule } from '@nairacloud/mongoose';
import { ProviderAdapterModule } from '@nairacloud/provider-adapter';
import { RolesGuard } from '@nairacloud/common';
import { MfaGuard } from '@nairacloud/common';
import { AdminModule } from './admin/admin.module';
import { AlertsModule } from './alerts/alerts.module';
import { ApiKeysModule } from './api-keys/api-keys.module';
import { AuditLogModule } from './audit-log/audit-log.module';
import { AuthModule } from './auth/auth.module';
import { CombinedAuthGuard } from './auth/combined-auth.guard';
import { CsrfGuard } from './auth/csrf.guard';
import { BillingModule } from './billing/billing.module';
import { HealthModule } from './health/health.module';
import { InstancesModule } from './instances/instances.module';
import { InternalModule } from './internal/internal.module';
import { MailModule } from './mail/mail.module';
import { NodesModule } from './nodes/nodes.module';
import { NodeOnboardingModule } from './nodes/onboarding/node-onboarding.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { PlansModule } from './plans/plans.module';
import { PricingModule } from './pricing/pricing.module';
import { PlatformDnsModule } from './platform-dns/platform-dns.module';
import { ProvisioningModule } from './provisioning/provisioning.module';
import { QueueModule } from './queues/queue.module';
import { RealtimeModule } from './realtime/realtime.module';
import { RedisModule } from './redis/redis.module';
import { SchedulerModule } from './scheduler/scheduler.module';
import { SshKeysModule } from './ssh-keys/ssh-keys.module';
import { StatusPageModule } from './status-page/status-page.module';
import { SupportModule } from './support/support.module';
import { UsageModule } from './usage/usage.module';
import { UsersModule } from './users/users.module';
import { ReferralsModule } from './referrals/referrals.module';
import { AbuseModule } from './abuse/abuse.module';

import { LegalModule } from './legal/legal.module';
import { LegalAcceptanceModule } from './legal-acceptance/legal-acceptance.module';
import { CookieConsentModule } from './cookie-consent/cookie-consent.module';
import { DataSubjectRightsModule } from './data-subject-rights/data-subject-rights.module';
import { BreachNotificationModule } from './breach-notification/breach-notification.module';
import { SubprocessorManagementModule } from './subprocessor-management/subprocessor-management.module';
import { LegalAuditLogModule } from './legal-audit/legal-audit.module';

import { PartnersModule } from './partners/partners.module';
import { LogsModule } from './logs/logs.module';
import { BuildsModule } from './builds/builds.module';
import { ClustersModule } from './clusters/clusters.module';
import { BackupsModule } from './backups/backups.module';
import { MigrationsModule } from './migrations/migrations.module';
import { CsAgentModule } from './cs-agent/cs-agent.module';
import { AgentMutationGuard } from './cs-agent/agent-mutation.guard';
import { IdentityVerificationModule } from './identity/identity.module';
import { SecurityModule } from './security/security.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
      envFilePath: ['.env', '../../.env'],
    }),
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: 60 }],
    }),
    MongooseModule,
    RedisModule,
    MailModule,
    QueueModule,
    RealtimeModule,
    ProviderAdapterModule,
    AuditLogModule,
    AuthModule,
    ApiKeysModule,
    UsersModule,
    OrganizationsModule,
    SshKeysModule,
    PlansModule,
    PricingModule,
    InstancesModule,
    NodesModule,
    NodeOnboardingModule,
    SchedulerModule,
    PlatformDnsModule,
    ProvisioningModule,
    BillingModule,
    UsageModule,
    AlertsModule,
    SupportModule,
    UsersModule,
    ReferralsModule,
    AdminModule,
    StatusPageModule,
    HealthModule,
    InternalModule,
    NotificationsModule,
    AbuseModule,
    SecurityModule,

    LegalModule,
    LegalAcceptanceModule,
    CookieConsentModule,
    DataSubjectRightsModule,
    BreachNotificationModule,
    SubprocessorManagementModule,
    LegalAuditLogModule,
    PartnersModule,
    LogsModule,
    BuildsModule,
    ClustersModule,
    BackupsModule,
    MigrationsModule,
    CsAgentModule,
    IdentityVerificationModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: CombinedAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: MfaGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: AgentMutationGuard },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class CoreModule {}
