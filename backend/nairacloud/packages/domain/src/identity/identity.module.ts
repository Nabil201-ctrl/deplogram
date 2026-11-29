import { Module } from '@nestjs/common';
import { IdentityController } from './identity.controller';
import { IdentityVerificationService } from './identity.service';

@Module({
  controllers: [IdentityController],
  providers: [IdentityVerificationService],
  exports: [IdentityVerificationService],
})
export class IdentityVerificationModule {}
