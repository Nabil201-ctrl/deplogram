import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { QUEUES, JOBS } from '@nairacloud/common';
import { InstancesService } from '../../instances/instances.service';

@Processor(QUEUES.NAMESPACE_CLEANUP)
export class NamespaceCleanupProcessor extends WorkerHost {
  private readonly logger = new Logger(NamespaceCleanupProcessor.name);

  constructor(private readonly instances: InstancesService) {
    super();
  }

  async process(): Promise<void> {
    const result = await this.instances.cleanupDeletedInstances();
    this.logger.log(
      `namespace cleanup: deleted=${result.deleted} skipped=${result.skipped} failed=${result.failed}`,
    );
  }
}
