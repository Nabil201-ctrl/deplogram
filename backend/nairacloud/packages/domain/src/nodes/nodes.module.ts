import { Module } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { NodesService } from './nodes.service';
import { NodeExportService } from '../node-export.service';

@Module({
  imports: [AlertsModule, NotificationsModule],
  providers: [NodesService, NodeExportService],
  exports: [NodesService, NodeExportService],
})
export class NodesModule {}
