import { Module } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AbuseService } from './abuse.service';

@Module({
  imports: [AlertsModule, NotificationsModule],
  providers: [AbuseService],
  exports: [AbuseService],
})
export class AbuseModule {}
