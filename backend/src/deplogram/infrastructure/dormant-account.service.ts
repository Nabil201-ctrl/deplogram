import { Injectable, Logger } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import { EmailService } from '../../email.service.js';
import { NairaCloudControlPlaneClient } from '../infrastructure/nairacloud-control-plane.client.js';

const DORMANT_DAYS = 5;
const WARNING_1_DAYS = 3; // 2 days before closing
const WARNING_2_DAYS = 4; // 1 day before closing

@Injectable()
export class DormantAccountService {
  private readonly logger = new Logger(DormantAccountService.name);
  private interval?: NodeJS.Timeout;

  constructor(
    private readonly database: DatabaseService,
    private readonly email: EmailService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

  onModuleInit() {
    // Run immediately on startup, then every 24 hours.
    void this.checkDormantAccounts().catch((err) => {
      this.logger.error(`Initial dormant account check failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    });
    this.interval = setInterval(() => {
      void this.checkDormantAccounts().catch((err) => {
        this.logger.error(`Dormant account check failed: ${err instanceof Error ? err.message : 'unknown error'}`);
      });
    }, 24 * 60 * 60 * 1000);
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval);
  }

  private async checkDormantAccounts() {
    this.logger.log('Starting dormant account check');

    const workspaces = await this.database.listAllWorkspaces();
    const now = new Date();

    for (const workspace of workspaces) {
      if (workspace.plan !== 'free') continue;
      if (workspace.clusterClosedAt) continue;

      // Skip workspaces that have projects (active users)
      const projects = await this.database.listProjects(workspace.id);
      if (projects.length > 0) continue;

      const lastActive = workspace.lastActiveAt ? new Date(workspace.lastActiveAt) : new Date();
      const daysDormant = Math.floor((now.getTime() - lastActive.getTime()) / (24 * 60 * 60 * 1000));

      if (daysDormant >= DORMANT_DAYS) {
        // Deleting the guest also deletes its local storage. Fail closed if usage cannot be checked.
        const [file, pending, upload, artifacts] = await Promise.all([
          this.database.getCollection('storage_items').findOne({ kind: 'file', path: { $regex: `^${workspace.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/` } }),
          this.database.getCollection('storage_object_gc').findOne({ workspaceId: workspace.id }),
          this.database.getCollection('storage_links').findOne({
            storageInstanceId: { $type: 'string' },
            path: { $regex: `^${workspace.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/` },
            expiresAt: { $gt: now.toISOString() },
          }),
          this.controlPlane.getArtifactStorage(workspace.id).catch(() => undefined),
        ]);
        if (file || pending || upload || artifacts?.bytes !== 0) continue;
        await this.closeCluster(workspace);
      } else if (daysDormant >= WARNING_2_DAYS && !workspace.dormantWarning2SentAt) {
        // Second warning: 1 day before closing
        await this.sendWarningEmail(workspace, 1);
        await this.database.updateWorkspace(workspace.id, { dormantWarning2SentAt: isoNow() });
      } else if (daysDormant >= WARNING_1_DAYS && !workspace.dormantWarningSentAt) {
        // First warning: 2 days before closing
        await this.sendWarningEmail(workspace, 2);
        await this.database.updateWorkspace(workspace.id, { dormantWarningSentAt: isoNow() });
      }
    }

    this.logger.log('Dormant account check complete');
  }

  private async closeCluster(workspace: import('../types.js').Workspace) {
    this.logger.log(`Closing cluster for dormant workspace ${workspace.id} (${workspace.ownerId})`);

    // Delete the NairaCloud instance
    const resources = await this.database.listInfrastructureResources(workspace.id, 'instance');
    for (const resource of resources) {
      if (resource.provider === 'nairacloud' && resource.legacyResourceId && resource.status !== 'deleting') {
        try {
          await this.controlPlane.deleteInstance(resource.legacyResourceId, workspace.id);
          this.logger.log(`Queued deletion of instance ${resource.legacyResourceId} for workspace ${workspace.id}`);
        } catch (err) {
          this.logger.warn(`Failed to delete instance ${resource.legacyResourceId}: ${err instanceof Error ? err.message : 'unknown error'}`);
          return;
        }
        await this.database.updateInfrastructureResourceStatus(workspace.id, resource.id, 'deleting');
      }
    }

    // Mark workspace as cluster closed
    await this.database.updateWorkspace(workspace.id, { clusterClosedAt: isoNow() });

    // Send closure email
    try {
      const user = await this.database.getUser(workspace.ownerId);
      if (user) {
        await this.email.sendTransactionalEmail(
          user.email,
          'Your free cluster has been closed',
          `<p>Hello ${user.name},</p><p>Your free compute cluster has been closed due to inactivity (no projects created for ${DORMANT_DAYS} days).</p><p>When you are ready to deploy again, a new cluster will be provisioned for you. Note that the first deployment after cluster closure will take longer as we set up the cluster properly.</p>`,
        );
      }
    } catch (err) {
      this.logger.warn(`Failed to send closure email to ${workspace.ownerId}: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
  }

  private async sendWarningEmail(workspace: import('../types.js').Workspace, daysUntilClose: number) {
    this.logger.log(`Sending warning email (${daysUntilClose} days) to workspace ${workspace.id}`);

    const user = await this.database.getUser(workspace.ownerId);
    if (!user) return;

    const subject = daysUntilClose === 2
      ? 'Your free cluster will be closed in 2 days'
      : 'Your free cluster will be closed in 1 day';

    await this.email.sendTransactionalEmail(
      user.email,
      subject,
      `<p>Hello ${user.name},</p><p>Your free compute cluster will be closed in ${daysUntilClose} day${daysUntilClose > 1 ? 's' : ''} due to inactivity (no projects created for ${DORMANT_DAYS} days).</p><p>Create a project or deploy to keep your cluster active.</p><p>If your cluster is already closed, your next deployment will take longer as we provision a new cluster for you.</p>`,
    );
  }
}

function isoNow(): string {
  return new Date().toISOString();
}
