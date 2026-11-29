import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '@nairacloud/common';
import { InstanceModel, NodeModel, PlanModel, UserModel } from '@nairacloud/mongoose';
import { createZip } from './zip';
import { s3PutObject, S3Config } from './s3-upload';

export type NodeExportResult = {
  zipUrl: string;
  zipKey: string;
  node: any;
  instanceCount: number;
  userCount: number;
};

@Injectable()
export class NodeExportService {
  private readonly logger = new Logger(NodeExportService.name);

  constructor(private readonly config: ConfigService) {}

  private getConfig(): S3Config {
    const bucket = this.config.get('NODE_EXPORT_S3_BUCKET');
    const region = this.config.get('NODE_EXPORT_S3_REGION', 'us-east-1');
    const accessKeyId = this.config.get('NODE_EXPORT_S3_ACCESS_KEY_ID');
    const secretAccessKey = this.config.get('NODE_EXPORT_S3_SECRET_ACCESS_KEY');
    const endpoint = this.config.get('NODE_EXPORT_S3_ENDPOINT');

    if (!bucket || !accessKeyId || !secretAccessKey) {
      throw new AppError(
        'S3_EXPORT_MISSING_CREDENTIALS',
        'S3 export is not configured. Set NODE_EXPORT_S3_BUCKET, NODE_EXPORT_S3_ACCESS_KEY_ID and NODE_EXPORT_S3_SECRET_ACCESS_KEY (optionally NODE_EXPORT_S3_REGION and NODE_EXPORT_S3_ENDPOINT for S3-compatible endpoints).',
        500,
      );
    }

    return { bucket, region, accessKeyId, secretAccessKey, endpoint };
  }

  /**
   * Export a node that is down or misbehaving: its instance metadata, all users
   * tied to those instances, and the referenced plans, then zip and upload to S3.
   *
   * The instances' container data lives on the node and is unreachable while it
   * is down; this backup captures everything the control plane knows so the
   * admin has a consistent snapshot for triage.
   */
  async exportNodeForSupport(nodeId: string): Promise<NodeExportResult> {
    const nodeDoc = await NodeModel.findById(nodeId).lean();
    if (!nodeDoc) {
      throw new AppError('NODE_NOT_FOUND', 'Node not found', 404);
    }

    const node: any = nodeDoc;

    const instances: any[] = await InstanceModel.find({ nodeId }).lean();
    const userIds = Array.from(new Set(instances.map((i) => i.userId)));
    const users: any[] = await UserModel.find({ _id: { $in: userIds } }).lean();

    const planIds = Array.from(new Set(instances.map((i) => i.planId)));
    const plans: any[] = await PlanModel.find({ _id: { $in: planIds } })
      .select({ name: 1, price: 1 })
      .lean();

    const now = new Date();
    const timestamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);

    const readme =
      `Node export snapshot\n` +
      `===================\n\n` +
      `Node: ${node.name} (${nodeId})\n` +
      `Node status: ${node.status}\n` +
      `Node IP: ${node.ip ?? '—'}\n` +
      `Exported at: ${timestamp}\n\n` +
      `Instances on node: ${instances.length}\n` +
      `Users tied to instances: ${users.length}\n` +
      `Plans referenced: ${plans.length}\n\n` +
      `Purpose: diagnostic / support snapshot taken because the node went down.\n` +
      `Contents: node.json, instances.json, users.json, plans.json\n\n` +
      `Note: container-level data lives on the node itself and is not captured\n` +
      `here — only control-plane metadata. Restore / investigate on the node\n` +
      `after it is back online.\n`;

    const entries = [
      { name: `node-${timestamp}.json`, data: JSON.stringify(node, null, 2) },
      { name: `instances-${timestamp}.json`, data: JSON.stringify(instances, null, 2) },
      { name: `users-${timestamp}.json`, data: JSON.stringify(users, null, 2) },
      { name: `plans-${timestamp}.json`, data: JSON.stringify(plans, null, 2) },
      { name: 'README.txt', data: readme },
    ];

    const zipBuffer = createZip(entries);
    const zipKey = `nairacloud-node-snapshots/${timestamp}-${node.name.replace(/[^a-z0-9]/gi, '-')}.zip`;
    const config = this.getConfig();
    const zipUrl = await s3PutObject(config, zipKey, zipBuffer);

    this.logger.log(
      `Node export for ${node.name}: ${instances.length} instances, ${users.length} users -> ${zipUrl}`,
    );

    return { zipUrl, zipKey, node, instanceCount: instances.length, userCount: users.length };
  }
}
