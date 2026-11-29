import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { JOBS, QUEUES } from '@nairacloud/common';
import { ProvisioningService } from '../../provisioning/provisioning.service';

@Processor(QUEUES.PROVISIONING)
export class ProvisioningProcessor extends WorkerHost {
  private readonly logger = new Logger(ProvisioningProcessor.name);

  constructor(private readonly provisioning: ProvisioningService) {
    super();
  }

  async process(
    job: Job<{
      instanceId: string;
      image?: string;
      authMethod?: string;
      rootPassword?: string;
      sshKeyId?: string;
      env?: Record<string, string>;
      managedServices?: string[];
    }>,
  ): Promise<void> {
    this.logger.log(`job=${job.name} instance=${job.data.instanceId}`);
    switch (job.name) {
      case JOBS.DELETE_INSTANCE:
        await this.provisioning.destroy(job.data.instanceId);
        return;
      case JOBS.REBUILD_INSTANCE:
        await this.provisioning.rebuild(
          job.data.instanceId,
          job.data.image ?? 'ubuntu-22.04',
          job.data.authMethod as 'ssh-key' | 'password' | undefined,
          job.data.rootPassword,
          job.data.sshKeyId,
          job.data.env,
          job.data.managedServices,
        );
        return;
      case JOBS.WAITLIST_SWEEP:
        await this.provisioning.sweepWaitlist();
        return;
      case JOBS.CREATING_SWEEP:
        await this.provisioning.sweepCreating();
        return;
      case JOBS.DELETING_SWEEP:
        await this.provisioning.sweepDeleting();
        return;
      default:
        await this.provisioning.provision(job.data.instanceId);
    }
  }
}
