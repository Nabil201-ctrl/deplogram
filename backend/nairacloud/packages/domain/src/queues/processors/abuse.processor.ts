import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';
import { AbuseService } from '../../abuse/abuse.service';
import { NodesService } from '../../nodes/nodes.service';

@Processor(QUEUES.ABUSE)
export class AbuseProcessor extends WorkerHost {
  private readonly logger = new Logger(AbuseProcessor.name);

  constructor(
    private readonly abuse: AbuseService,
    private readonly nodes: NodesService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case JOBS.ABUSE_SCAN:
        const flagged = await this.abuse.scan();
        if (flagged) this.logger.warn(`abuse scan: ${flagged} new case(s)`);
        return;
      case JOBS.TERMINATION_SWEEP:
        const removed = await this.abuse.sweepTerminations();
        if (removed) this.logger.warn(`termination sweep: removed data for ${removed} account(s)`);
        return;
      case JOBS.QUARANTINE_SWEEP:
        const closed = await this.nodes.sweepExpiredQuarantines();
        if (closed) this.logger.warn(`quarantine sweep: closed ${closed} unappealed case(s)`);
        return;
    }
  }
}
