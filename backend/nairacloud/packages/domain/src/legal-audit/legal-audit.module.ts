import { Module } from '@nestjs/common';
import { LegalAuditLogController } from './legal-audit.controller';
import { LegalAuditLogService } from './legal-audit.service';

@Module({
  controllers: [LegalAuditLogController],
  providers: [LegalAuditLogService],
  exports: [LegalAuditLogService],
})
export class LegalAuditLogModule {}
