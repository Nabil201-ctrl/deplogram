import { Injectable } from '@nestjs/common';
import { AppError } from '@nairacloud/common';
import {
  InstanceModel,
  MigrationCompatibility,
  NodeModel,
  NodeStatus,
  type Node,
} from '@nairacloud/mongoose';
import { SchedulerService } from '../scheduler/scheduler.service';
import type {
  ApplicationAssessment,
  DiscoveredApplication,
  MigrationCompatibilityReport,
  MigrationManifestData,
} from './migration.types';

const INCUS_IMAGES = new Set(['ubuntu-22.04', 'ubuntu-24.04']);
const TARGET_IMAGE = 'ubuntu-24.04';

@Injectable()
export class MigrationCompatibilityService {
  constructor(private readonly scheduler: SchedulerService) {}

  async assess(
    userId: string,
    manifest: MigrationManifestData,
    destinationInstanceId?: string,
  ): Promise<MigrationCompatibilityReport> {
    const needsDocker = manifest.requirements.needsDocker;
    const selectedCapSet: 'minimal' | 'docker' = needsDocker ? 'docker' : 'minimal';
    const blockers: string[] = [];
    const warnings = [...manifest.warnings];

    let node: Node | undefined;

    if (destinationInstanceId) {
      const instance = await InstanceModel.findOne({
        _id: destinationInstanceId,
        deletedAt: null,
      });
      if (!instance) {
        throw new AppError(
          'MIGRATION_DESTINATION_NOT_FOUND',
          'Destination instance not found',
          404,
        );
      }
      if (instance.userId !== userId) {
        throw new AppError(
          'MIGRATION_DESTINATION_FORBIDDEN',
          'That destination instance belongs to another account',
          403,
        );
      }
      if (!instance.nodeId) {
        throw new AppError(
          'MIGRATION_DESTINATION_NOT_READY',
          'Destination instance is not attached to a node yet',
          409,
        );
      }
      const found = await NodeModel.findOne({ _id: instance.nodeId });
      if (!found) {
        throw new AppError('MIGRATION_DESTINATION_NOT_READY', 'Destination node not found', 409);
      }
      node = found;
      if (found.status !== NodeStatus.ONLINE) {
        blockers.push(`Destination node ${found.name} is not online.`);
      }
      if (needsDocker && !nodeAllowsContainerization(found)) {
        blockers.push(
          `Destination node ${found.name} does not allow Docker workloads, but the source needs Docker.`,
        );
      }
      if (needsDocker && nodeRuntime(found) === 'incus') {
        blockers.push('Docker Compose workloads cannot run on an Incus destination node.');
      }
    } else {
      const result = await this.scheduler.selectNode(manifest.requirements, {
        userId,
        image: TARGET_IMAGE,
        capSet: selectedCapSet,
      });
      if (!result.ok) {
        blockers.push(`No destination node is currently available: ${result.detail}`);
      } else {
        node = result.node;
      }
    }

    const applications = manifest.applications.map((app) =>
      this.assessApplication(app, node, selectedCapSet),
    );
    if (manifest.applications.length > 1) {
      warnings.push(
        'Only the first web application can be wired to the destination HTTP route automatically; others need manual routing.',
      );
    }

    const databases = manifest.databases.map((db) => {
      const reasons: string[] = [];
      let compatibility: MigrationCompatibility = MigrationCompatibility.READY;
      if (db.engine === 'mongodb') {
        compatibility = MigrationCompatibility.MANUAL;
        reasons.push('MongoDB migration is not automated yet — export and import manually.');
      } else if (db.engine === 'unknown') {
        compatibility = MigrationCompatibility.MANUAL;
        reasons.push('Database engine could not be identified.');
      } else if (!db.envFile) {
        compatibility = MigrationCompatibility.REQUIRES_INPUT;
        reasons.push('Connection details were not found in a discovered .env file.');
      } else if (db.engine === 'redis') {
        compatibility = MigrationCompatibility.READY;
        reasons.push('Redis is treated as a cache and rebuilt on the destination.');
      } else {
        reasons.push(`${db.engine} can be dumped and restored automatically.`);
      }
      return { databaseId: db.id, engine: db.engine, compatibility, reasons };
    });

    if (manifest.applications.length === 0 && databases.length === 0) {
      blockers.push('Nothing was discovered that can be migrated automatically.');
    }
    if (
      manifest.applications.length > 0 &&
      applications.every((a) => a.compatibility === MigrationCompatibility.UNSUPPORTED)
    ) {
      blockers.push('None of the discovered applications can be migrated automatically.');
    }
    if (
      databases.length > 0 &&
      databases.every((d) => d.compatibility === MigrationCompatibility.MANUAL)
    ) {
      warnings.push('All discovered databases require manual migration.');
    }

    return {
      generatedAt: new Date().toISOString(),
      destinationInstanceId,
      destinationNodeId: node?.id,
      destinationNodeName: node?.name,
      targetCluster: node
        ? {
            nodeId: node.id,
            nodeName: node.name,
            runtime: nodeRuntime(node),
            allowsContainerization: nodeAllowsContainerization(node),
            region: (node as { region?: string }).region,
          }
        : undefined,
      selectedCapSet,
      applications,
      databases,
      requirements: manifest.requirements,
      ready: blockers.length === 0,
      blockers,
      warnings,
    };
  }

  private assessApplication(
    app: DiscoveredApplication,
    node: Node | undefined,
    selectedCapSet: 'minimal' | 'docker',
  ): ApplicationAssessment {
    const reasons: string[] = [];
    let compatibility: MigrationCompatibility = MigrationCompatibility.READY;
    let recommendedRuntime = 'systemd';

    if (app.requiresPrivileged) {
      return {
        applicationId: app.id,
        name: app.name,
        compatibility: MigrationCompatibility.UNSUPPORTED,
        requiresDocker: app.requiresDocker,
        requiresPrivileged: true,
        reasons: ['Privileged workloads are not supported on shared NairaCloud nodes.'],
        recommendedRuntime: 'unsupported',
      };
    }

    switch (app.kind) {
      case 'node':
      case 'python':
      case 'go':
        recommendedRuntime = app.manager === 'pm2' ? 'pm2' : 'systemd';
        reasons.push(
          `${app.kind} application files and dependencies can be recreated on the destination.`,
        );
        if (!app.rootPath) {
          compatibility = MigrationCompatibility.MANUAL;
          reasons.push('Application directory could not be determined.');
        }
        if (app.databaseIds.length > 0) {
          reasons.push('Linked database will be migrated separately.');
        }
        break;
      case 'php':
        recommendedRuntime = 'php-fpm';
        compatibility = MigrationCompatibility.MANUAL;
        reasons.push(
          'PHP needs a web-server configuration (nginx/php-fpm). Use a Docker Compose app or migrate PHP manually.',
        );
        break;
      case 'docker-compose':
        recommendedRuntime = 'docker-compose';
        if (selectedCapSet !== 'docker' || !node || !nodeAllowsContainerization(node)) {
          compatibility = MigrationCompatibility.UNSUPPORTED;
          reasons.push('No destination node with Docker support is available.');
        } else {
          reasons.push('Docker Compose project can be rebuilt on a Docker-capable node.');
        }
        if (!app.rootPath) {
          compatibility = MigrationCompatibility.MANUAL;
          reasons.push('Compose project directory could not be determined.');
        }
        break;
      case 'docker':
        recommendedRuntime = 'docker';
        compatibility = MigrationCompatibility.MANUAL;
        reasons.push('Standalone container migration is not automated in this release.');
        break;
      default:
        recommendedRuntime = 'unsupported';
        compatibility = MigrationCompatibility.MANUAL;
        reasons.push('Application type could not be identified.');
        break;
    }

    if (app.notes.length > 0) reasons.push(...app.notes);

    return {
      applicationId: app.id,
      name: app.name,
      compatibility,
      requiresDocker: app.requiresDocker,
      requiresPrivileged: app.requiresPrivileged,
      reasons,
      recommendedRuntime,
    };
  }
}

function nodeRuntime(node: Node): string {
  return ((node as { runtime?: string }).runtime || 'docker').toLowerCase();
}

function nodeAllowsContainerization(node: Node): boolean {
  const raw = (node as { allowsContainerization?: boolean }).allowsContainerization;
  if (typeof raw === 'boolean') return raw;
  return ((node as { purpose?: string }).purpose || 'public') === 'dedicated';
}

export function incusImageAllowed(image: string | undefined): boolean {
  return !image || INCUS_IMAGES.has(image.toLowerCase());
}
