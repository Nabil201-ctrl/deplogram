import { Module } from '@nestjs/common';
import { LegalAcceptanceController } from './legal-acceptance.controller';
import { LegalAcceptanceService } from './legal-acceptance.service';

@Module({
  controllers: [LegalAcceptanceController],
  providers: [LegalAcceptanceService],
  exports: [LegalAcceptanceService],
})
export class LegalAcceptanceModule {}
