import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { PlatformDnsModule } from '../platform-dns/platform-dns.module';
import { QueueModule } from '../queues/queue.module';
import { SchedulerModule } from '../scheduler/scheduler.module';
import { ProvisioningService } from './provisioning.service';

@Module({
  imports: [SchedulerModule, NotificationsModule, PlatformDnsModule, QueueModule],
  providers: [ProvisioningService],
  exports: [ProvisioningService],
})
export class ProvisioningModule {}
