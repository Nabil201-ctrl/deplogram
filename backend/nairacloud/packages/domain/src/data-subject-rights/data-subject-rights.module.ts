import { Module } from '@nestjs/common';
import { DataSubjectRightsController } from './data-subject-rights.controller';
import { DataSubjectRightsService } from './data-subject-rights.service';

@Module({
  controllers: [DataSubjectRightsController],
  providers: [DataSubjectRightsService],
  exports: [DataSubjectRightsService],
})
export class DataSubjectRightsModule {}
