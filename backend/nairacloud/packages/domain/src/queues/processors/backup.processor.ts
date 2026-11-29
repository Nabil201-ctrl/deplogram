import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';
import { BackupsService } from '../../backups/backups.service';

@Processor(QUEUES.BACKUPS, { concurrency: 2 })
export class BackupProcessor extends WorkerHost {
  private readonly logger = new Logger(BackupProcessor.name);

  constructor(private readonly backups: BackupsService) {
    super();
  }

  async process(job: Job<{ backupId?: string; instanceId?: string }>): Promise<void> {
    this.logger.log(`job=${job.name} backup=${job.data?.backupId ?? '-'}`);
    if (job.name === JOBS.AUTO_BACKUP_SWEEP) {
      await this.backups.runAutoBackupSweep();
      return;
    }
    if (job.name === JOBS.BACKUP_INSTANCE) {
      if (!job.data?.backupId) throw new Error('backup job missing backupId');
      await this.backups.runBackupJob(job.data.backupId);
      return;
    }
    if (job.name === JOBS.RESTORE_BACKUP) {
      const instanceId = job.data?.instanceId;
      const backupId = job.data?.backupId;
      if (!instanceId || !backupId) throw new Error('restore job missing instanceId/backupId');
      await this.backups.runRestoreJob(backupId, instanceId);
      return;
    }
    this.logger.warn(`unknown backups job ${job.name}`);
  }
}
