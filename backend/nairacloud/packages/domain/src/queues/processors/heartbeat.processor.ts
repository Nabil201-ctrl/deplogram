import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { QUEUES } from '@nairacloud/common';
import { NodesService } from '../../nodes/nodes.service';

@Processor(QUEUES.NODE_HEARTBEAT_WATCHDOG)
export class HeartbeatWatchdogProcessor extends WorkerHost {
  private readonly logger = new Logger(HeartbeatWatchdogProcessor.name);

  constructor(private readonly nodes: NodesService) {
    super();
  }

  async process(): Promise<void> {
    const result = await this.nodes.watchdog();
    if (result.degraded || result.offline) {
      this.logger.warn(`watchdog ${JSON.stringify(result)}`);
    }
  }
}
