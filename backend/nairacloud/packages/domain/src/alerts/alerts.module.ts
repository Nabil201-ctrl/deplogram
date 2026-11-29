import { Module } from '@nestjs/common';
import { AlertsService } from './alerts.service';
import { SupportModule } from '../support/support.module';

@Module({
  imports: [SupportModule],
  providers: [AlertsService],
  exports: [AlertsService],
})
export class AlertsModule {}
