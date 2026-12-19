import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import { FreeTierAllocationService } from './free-tier-allocation.service.js';
import { NairaCloudControlPlaneClient } from './nairacloud-control-plane.client.js';

const HEARTBEAT_INTERVAL_MS = 3 * 60 * 1000;
/** Re-check runtimes every 2 weeks for existing clusters. */
const RUNTIME_RECHECK_INTERVAL_MS = 14 * 24 * 60 * 60 * 1000;

@Injectable()
export class ClusterHeartbeatService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ClusterHeartbeatService.name);
  private interval?: NodeJS.Timeout;
  /** Last runtime check timestamp per workspace. */
  private readonly lastRuntimeCheck = new Map<string, number>();

  constructor(
    private readonly database: DatabaseService,
    private readonly freeTier: FreeTierAllocationService,
    private readonly controlPlane: NairaCloudControlPlaneClient,
  ) {}

  onModuleInit() {
    this.interval = setInterval(() => this.checkAllClusters().catch((err) => {
      this.logger.error(`Cluster heartbeat failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    }), HEARTBEAT_INTERVAL_MS);
    // Run an immediate check on startup so newly started instances are verified right away.
    void this.checkAllClusters().catch((err) => {
      this.logger.error(`Initial cluster heartbeat failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    });
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval);
  }

  private async checkAllClusters() {
    const db = this.database.engine;
    const workspaces = await db.getCollection('workspaces').find({}).toArray();
    const resources = await db.getCollection('infrastructureResources').find({
      kind: 'instance',
      provider: 'nairacloud',
      status: { $nin: ['failed', 'deleting', 'deleted'] },
    }).toArray();

    this.logger.log(`Cluster heartbeat: checking ${resources.length} instance(s) across ${workspaces.length} workspace(s)`);

    for (const resource of resources) {
      const workspaceId = resource.workspaceId;
      const instanceId = resource.legacyResourceId ?? resource.id;

      let exists = false;
      try {
        await this.controlPlane.getInstance(instanceId, workspaceId);
        exists = true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const isNotFound = message.includes('404') || message.includes('NOT_FOUND') || message.includes('not found');
        if (isNotFound) {
          exists = false;
        } else {
          this.logger.warn(`Could not verify instance ${resource.id} (${instanceId}): ${message}`);
          continue;
        }
      }

      if (!exists) {
        await db.getCollection('infrastructureResources').updateOne(
          { _id: resource._id, workspaceId },
          { $set: { status: 'failed', updatedAt: new Date() } },
        );
        this.logger.warn(`Cluster heartbeat: instance ${resource.id} (${instanceId}) no longer exists on NairaCloud — marked failed`);
      }

      // Re-check runtimes every 2 weeks for existing clusters. New accounts
      // are covered immediately by allocate() → ensureRuntimes() during sign-up.
      const now = Date.now();
      const lastCheck = this.lastRuntimeCheck.get(workspaceId) ?? 0;
      if (now - lastCheck >= RUNTIME_RECHECK_INTERVAL_MS) {
        if (instanceId) {
          const ready = await this.freeTier.ensureRuntimes(workspaceId, instanceId).catch(() => false);
          if (!ready) {
            this.logger.warn(`Cluster heartbeat: runtimes not ready for workspace ${workspaceId} cluster ${instanceId}; will retry on next check.`);
          } else {
            this.lastRuntimeCheck.set(workspaceId, now);
            this.logger.log(`Cluster heartbeat: runtimes verified for workspace ${workspaceId} cluster ${instanceId}.`);
          }
        } else {
          this.lastRuntimeCheck.set(workspaceId, now);
        }
      }
    }

    this.logger.log('Cluster heartbeat: check complete');
  }
}
