import { Module } from '@nestjs/common';
import { SchedulerModule } from '../scheduler/scheduler.module';
import { MigrationsController } from './migrations.controller';
import { MigrationsService } from './migrations.service';
import { MigrationCompatibilityService } from './compatibility.service';
import { MigrationExecutor } from './migration.executor';

@Module({
  imports: [SchedulerModule],
  controllers: [MigrationsController],
  providers: [MigrationsService, MigrationCompatibilityService, MigrationExecutor],
  exports: [MigrationsService],
})
export class MigrationsModule {}
