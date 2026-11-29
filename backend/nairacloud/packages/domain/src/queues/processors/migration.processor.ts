import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';
import { MigrationsService } from '../../migrations/migrations.service';
import { MigrationExecutor } from '../../migrations/migration.executor';

@Processor(QUEUES.MIGRATIONS, { concurrency: 2 })
export class MigrationProcessor extends WorkerHost {
  private readonly logger = new Logger(MigrationProcessor.name);

  constructor(
    private readonly migrations: MigrationsService,
    private readonly executor: MigrationExecutor,
  ) {
    super();
  }

  async process(job: Job<{ migrationId: string }>): Promise<void> {
    this.logger.log(`job=${job.name} migration=${job.data.migrationId}`);
    if (job.name === JOBS.MIGRATION_DISCOVER) {
      await this.migrations.runDiscoveryJob(job.data.migrationId);
      return;
    }
    if (job.name === JOBS.MIGRATION_EXECUTE) {
      await this.executor.run(job.data.migrationId);
      return;
    }
    this.logger.warn(`unknown migrations job ${job.name}`);
  }
}
