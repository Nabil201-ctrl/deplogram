import { createHash } from 'node:crypto';
import { AppError, aes256GcmDecrypt } from '@nairacloud/common';
import { effectiveNodeStatus, InstanceModel, NodeModel, NodeStatus } from '@nairacloud/mongoose';
import { ClusterObjectStore, type ClusterSshInfo, MAX_WORKSPACE_UPLOAD_BYTES, ObjectStoreError } from './cluster-object-store';

export function guestSshEndpoint(instance: { ip?: string; sshPort?: number }, node?: { ip?: string; sshPort?: number } | null) {
  const host = node?.ip ?? instance.ip;
  const port = Number(instance.sshPort);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 ||
      (node?.ip === host && port === Number(node?.sshPort ?? 22))) {
    throw new AppError('GUEST_SSH_UNAVAILABLE', 'The cluster guest has no valid SSH endpoint.', 503);
  }
  return { host, port };
}

export async function clusterStorageForInstance(
  instanceId: string,
  kind: ConstructorParameters<typeof ClusterObjectStore>[0],
  scope: Record<string, unknown>,
) {
  const instance = await InstanceModel.findOne({ ...scope, _id: instanceId, deletedAt: null, status: 'RUNNING' })
    .lean<{ ip?: string; sshPort?: number; nodeId?: string; rootPasswordEnc?: string } | null>();
  if (!instance) throw new AppError('CLUSTER_UNAVAILABLE', 'The workspace cluster is unavailable.', 409);
  const node = instance.nodeId ? await NodeModel.findById(instance.nodeId).lean<{ ip?: string; sshPort?: number; status?: string; lastHeartbeatAt?: Date } | null>() : null;
  if (instance.nodeId && !node) throw new AppError('CLUSTER_UNAVAILABLE', 'The workspace cluster node is unavailable.', 409);
  // The container record can still say RUNNING long after its node stopped
  // heartbeating. Trying SSH then wastes the whole request on a handshake
  // timeout and surfaces as an opaque 500, so reject it up front.
  if (node && effectiveNodeStatus(node) === NodeStatus.OFFLINE) {
    throw new AppError('CLUSTER_NODE_OFFLINE', 'The workspace cluster node is offline.', 409);
  }
  const endpoint = guestSshEndpoint(instance, node);
  const key = process.env.ONBOARD_ENC_KEY;
  if (!instance.rootPasswordEnc || !key) throw new AppError('GUEST_SSH_UNAVAILABLE', 'Cluster guest credentials are unavailable.', 503);
  const ssh: ClusterSshInfo = { ...endpoint, username: 'root', password: aes256GcmDecrypt(instance.rootPasswordEnc, key) };
  return new ClusterObjectStore(kind, ssh);
}

export async function workspaceUploadStorage(scope: Record<string, unknown>, workspaceId: string, instanceId: string, key: string) {
  const [kind, owner, filename, ...extra] = key.split('/');
  if (kind !== 'uploads' || owner !== workspaceId || !/^[a-zA-Z0-9_-]+$/.test(filename ?? '') || extra.length) {
    throw new AppError('INVALID_STORAGE_KEY', 'Invalid workspace upload key.', 400);
  }
  return clusterStorageForInstance(instanceId, 'CLUSTER_UPLOAD_BUCKET', scope);
}

export async function putWorkspaceUpload(store: ClusterObjectStore, key: string, body: unknown) {
  if (!Buffer.isBuffer(body) || body.length > MAX_WORKSPACE_UPLOAD_BYTES) {
    throw new AppError('INVALID_UPLOAD', 'Invalid cluster upload.', 400);
  }
  const bytes = body;
  const checksum = createHash('sha256').update(bytes).digest('hex');
  try {
    await store.put(key, bytes, checksum);
  } catch (error) {
    if (!(error instanceof ObjectStoreError) || error.status !== 412) throw error;
  }
  const stored = await store.head(key);
  if (stored?.size !== bytes.length || stored.checksum !== checksum) {
    throw new AppError('STORE_FAILED', 'Could not verify the cluster upload.', 502);
  }
  return stored;
}
