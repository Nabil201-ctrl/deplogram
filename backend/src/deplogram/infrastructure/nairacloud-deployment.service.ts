import { Injectable, Logger, NotFoundException, Inject } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import { FreeTierAllocationService } from './free-tier-allocation.service.js';
import { INFRASTRUCTURE_EXECUTION_PORT } from './infrastructure-execution.port.js';
import type { InfrastructureExecutionPort } from './infrastructure-execution.port.js';
import type { Deployment, DeploymentState, ProjectDeploymentTarget, RuntimeLogLevel, RuntimeLogSource } from '../types.js';

@Injectable()
export class NairaCloudDeploymentService {
  private readonly logger = new Logger(NairaCloudDeploymentService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly freeTier: FreeTierAllocationService,
    @Inject(INFRASTRUCTURE_EXECUTION_PORT)
    private readonly execution: InfrastructureExecutionPort,
  ) {}

  /** Sync: allocate a shared compute instance for the project if it has no target yet. */
  async sync(
    deployment: Deployment,
    userId: string,
  ): Promise<void> {
    const project = await this.db.getProject(deployment.projectId);
    if (!project) throw new NotFoundException('Project not found.');

    // If project already has a nairacloud target, nothing to do
    if (project.target?.provider === 'nairacloud') return;

    // Allocate a free tier instance for this project
    const allocation = await this.freeTier.allocate(userId, project.name);

    // Link the project to the instance as its deployment target
    await this.db.updateProjectTarget(project.id, {
      provider: 'nairacloud',
      resourceId: allocation.resource.id,
      label: allocation.resource.name,
    });
  }

  /** Deploy a project to a NairaCloud instance, linking the project to that instance. */
  async deployProjectToInstance(
    userId: string,
    projectId: string,
    instanceId: string,
  ): Promise<void> {
    const workspace = await this.db.currentWorkspace(userId);
    const project = await this.db.getProject(projectId);
    if (!project) throw new NotFoundException('Project not found.');

    const instance = await this.execution.getInstance(instanceId);

    // Link the project to the instance as its deployment target
    await this.db.updateProjectTarget(projectId, {
      provider: 'nairacloud',
      resourceId: instanceId,
      label: instance.hostname,
    });

    this.logger.log(
      `Project ${projectId} deployed to NairaCloud instance ${instanceId}`,
    );
  }

  /** Stream runtime logs from a NairaCloud instance for a deployment. */
  async streamInstanceLogs(
    instanceId: string,
    after: number,
  ): Promise<{
    lines: Array<{ n: number; at: string; level: RuntimeLogLevel; source: RuntimeLogSource; text: string }>;
    end: number;
  }> {
    const result = await this.execution.tailInstanceLogs(instanceId, after);
    return {
      lines: result.lines.map((l: { n: number; at: string; level: string; source: string; text: string }) => ({
        n: l.n,
        at: l.at,
        level: (l.level ?? 'info') as RuntimeLogLevel,
        source: (l.source ?? 'app') as RuntimeLogSource,
        text: l.text,
      })),
      end: result.end,
    };
  }
}
