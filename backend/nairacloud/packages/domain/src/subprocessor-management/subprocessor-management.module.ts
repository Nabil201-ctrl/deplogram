import { Module } from '@nestjs/common';
import { SubprocessorManagementController } from './subprocessor-management.controller';
import { SubprocessorManagementService } from './subprocessor-management.service';

@Module({
  controllers: [SubprocessorManagementController],
  providers: [SubprocessorManagementService],
  exports: [SubprocessorManagementService],
})
export class SubprocessorManagementModule {}
