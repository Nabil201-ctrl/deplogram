import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';

@Injectable()
export class RepeatableJobsBootstrap implements OnModuleInit {
  private readonly logger = new Logger(RepeatableJobsBootstrap.name);

  constructor(
    @InjectQueue(QUEUES.SUBSCRIPTION_CRON) private readonly subCron: Queue,
    @InjectQueue(QUEUES.NODE_HEARTBEAT_WATCHDOG) private readonly watchdog: Queue,
    @InjectQueue(QUEUES.METRICS_ROLLUP) private readonly rollup: Queue,
    @InjectQueue(QUEUES.PROVISIONING) private readonly provisioning: Queue,
    @InjectQueue(QUEUES.ABUSE) private readonly abuse: Queue,
    @InjectQueue(QUEUES.BILLING) private readonly billing: Queue,
    @InjectQueue(QUEUES.BACKUPS) private readonly backups: Queue,
    @InjectQueue(QUEUES.NAMESPACE_CLEANUP) private readonly namespaceCleanup: Queue,
    @InjectQueue(QUEUES.BUILDS) private readonly builds: Queue,
  ) {}

  async onModuleInit(): Promise<void> {
    // Remove repeatable billing jobs left behind by older releases. Keeping
    // an obsolete repeatable around causes the billing worker to log an
    // "unknown billing job" warning every time it fires.
    const supportedBillingRepeatables = new Set<string>([JOBS.PAYMENT_RECONCILE]);
    for (const repeatable of await this.billing.getRepeatableJobs()) {
      if (!supportedBillingRepeatables.has(repeatable.name)) {
        await this.billing.removeRepeatableByKey(repeatable.key);
        this.logger.warn(`Removed obsolete billing repeatable job ${repeatable.name}`);
      }
    }
    await this.subCron.add(
      JOBS.LIFECYCLE_SWEEP,
      {},
      { repeat: { pattern: '0 3 * * *' }, jobId: 'subscription-daily' },
    );
    await this.backups.add(
      JOBS.AUTO_BACKUP_SWEEP,
      {},
      { repeat: { pattern: '0 4 * * 0' }, jobId: 'auto-backup-weekly' },
    );
    await this.watchdog.add(
      JOBS.HEARTBEAT_WATCHDOG,
      {},
      { repeat: { every: 30_000 }, jobId: 'heartbeat-watchdog' },
    );
    await this.rollup.add(
      JOBS.ROLLUP_METRICS,
      {},
      { repeat: { every: 60 * 60 * 1000 }, jobId: 'metrics-hourly' },
    );
    await this.provisioning.add(
      JOBS.WAITLIST_SWEEP,
      {},
      { repeat: { every: 30_000 }, jobId: 'waitlist-sweep' },
    );
    await this.provisioning.add(
      JOBS.CREATING_SWEEP,
      {},
      { repeat: { every: 2 * 60 * 1000 }, jobId: 'creating-sweep' },
    );
    await this.provisioning.add(
      JOBS.DELETING_SWEEP,
      {},
      { repeat: { every: 5 * 60 * 1000 }, jobId: 'deleting-sweep' },
    );
    await this.abuse.add(
      JOBS.ABUSE_SCAN,
      {},
      { repeat: { every: 5 * 60 * 1000 }, jobId: 'abuse-detect' },
    );
    await this.abuse.add(
      JOBS.TERMINATION_SWEEP,
      {},
      { repeat: { every: 6 * 60 * 60 * 1000 }, jobId: 'termination-sweep' },
    );
    await this.abuse.add(
      JOBS.QUARANTINE_SWEEP,
      {},
      { repeat: { every: 6 * 60 * 60 * 1000 }, jobId: 'quarantine-sweep' },
    );
    await this.billing.add(
      JOBS.PAYMENT_RECONCILE,
      {},
      { repeat: { every: 5 * 60_000 }, jobId: 'payment-reconcile' },
    );
    await this.namespaceCleanup.add(
      JOBS.NAMESPACE_CLEANUP,
      {},
      { repeat: { pattern: '0 3 * * *' }, jobId: 'namespace-cleanup-daily' },
    );
    await this.builds.add(
      JOBS.RECOVER_PENDING_RELEASES,
      {},
      { repeat: { every: 30_000 }, jobId: 'deplogram-release-recovery' },
    );
    await this.builds.add(
      JOBS.RECONCILE_RUNNING_RELEASES,
      {},
      { repeat: { every: 60_000 }, jobId: 'deplogram-running-release-reconciliation' },
    );
    this.logger.log('Repeatable jobs registered');
  }
}
