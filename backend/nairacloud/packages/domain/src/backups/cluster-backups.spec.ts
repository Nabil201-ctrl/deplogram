import { ConfigService } from '@nestjs/config';
import type { AdapterRegistry } from '@nairacloud/provider-adapter';
import { BackupModel, BackupStatus, InstanceModel, InstanceStatus, NodeModel, PlanModel } from '@nairacloud/mongoose';
import type { Queue } from 'bullmq';
import type { RealtimePublisher } from '../realtime/realtime.publisher';
import { BackupsService } from './backups.service';

describe('cluster backups', () => {
  const sha256 = 'a'.repeat(64);

  afterEach(() => jest.restoreAllMocks());

  function fixture(nodeId = 'node-1') {
    const row = { _id: 'backup-1', nodeIdAtBackup: 'node-1', instanceId: 'guest-1', status: BackupStatus.PENDING };
    const instance = { _id: 'guest-1', nodeId, planId: 'plan-1', userId: 'owner', providerRef: 'ref-1' };
    const node = { ip: '192.0.2.1', runtime: 'docker', agentUrl: 'https://node.example', provider: 'manual' };
    const rebuildInstance = jest.fn().mockResolvedValue({ externalId: 'ref-new', sshPort: 22100 });
    const getNodeCapacity = jest.fn().mockResolvedValue({ workspaceStorageRecovery: true });
    const adapters = { forNode: jest.fn().mockReturnValue({ getNodeCapacity, rebuildInstance }) };
    const service = new BackupsService(
      new ConfigService(), {} as Queue, { instanceStatus: jest.fn() } as unknown as RealtimePublisher, adapters as unknown as AdapterRegistry,
    );
    const replace = {
      nodeConnection: jest.fn().mockReturnValue({ host: node.ip }),
      sshOnNode: jest.fn().mockResolvedValue(`600\n${sha256}  /node/archive\n`),
      pruneToMaxBackups: jest.fn().mockResolvedValue(undefined),
    };
    Object.assign(service, replace);
    jest.spyOn(BackupModel, 'findOne').mockImplementation((() => row) as never);
    const update = jest.spyOn(BackupModel, 'updateOne').mockResolvedValue({} as never);
    const readInstance = jest.spyOn(InstanceModel, 'findOne').mockImplementation(((query: { nodeId?: string }) =>
      query.nodeId && query.nodeId !== nodeId ? null : instance) as never);
    jest.spyOn(NodeModel, 'findOne').mockReturnValue({ lean: async () => node } as never);
    jest.spyOn(PlanModel, 'findById').mockReturnValue({ lean: async () => ({ storageGb: 8 }) } as never);
    return { service, update, readInstance, row, rebuildInstance, getNodeCapacity, ...replace };
  }

  it('catalogs the verified archive on the owning compute node', async () => {
    const { service, update, readInstance, sshOnNode, pruneToMaxBackups } = fixture();
    await service.runBackupJob('backup-1');

    expect(readInstance).toHaveBeenCalledWith({
      _id: 'guest-1',
      nodeId: 'node-1',
      deletedAt: null,
      status: { $in: [InstanceStatus.RUNNING, InstanceStatus.STOPPED] },
    });
    expect(sshOnNode).toHaveBeenCalledWith({ host: '192.0.2.1' }, expect.stringContaining('docker export nc-guest-1'));
    expect(sshOnNode.mock.calls[0][1]).toContain('/var/lib/nairacloud/workspace-backups/guest-1/backup-1.tar.gz');
    expect(update).toHaveBeenLastCalledWith({ _id: 'backup-1' }, expect.objectContaining({ $set: expect.objectContaining({
      status: BackupStatus.READY,
      bytes: 600,
      sha256,
      relPath: 'node:guest-1/backup-1.tar.gz',
    }) }));
    expect(pruneToMaxBackups).toHaveBeenCalledWith('guest-1', 'manual', 'backup-1');
  });

  it('fails before opening SSH if the instance moved after the backup was queued', async () => {
    const { service, update, sshOnNode } = fixture('node-2');
    await service.runBackupJob('backup-1');

    expect(sshOnNode).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({ _id: 'backup-1' }, expect.objectContaining({ $set: expect.objectContaining({
      status: BackupStatus.FAILED,
    }) }));
  });

  it('keeps existing backups if the node returns invalid archive metadata', async () => {
    const { service, update, sshOnNode, pruneToMaxBackups } = fixture();
    sshOnNode.mockResolvedValueOnce('0 invalid');
    await expect(service.runBackupJob('backup-1')).rejects.toThrow('valid backup metadata');
    expect(pruneToMaxBackups).not.toHaveBeenCalled();
    expect(update).toHaveBeenLastCalledWith({ _id: 'backup-1' }, expect.objectContaining({ $set: expect.objectContaining({
      status: BackupStatus.FAILED,
    }) }));
  });

  it('rejects a restore before importing bytes on an old agent', async () => {
    const { service, row, getNodeCapacity, sshOnNode, rebuildInstance } = fixture();
    const backup = { ...row, status: BackupStatus.READY, relPath: 'node:guest-1/backup-1.tar.gz', sha256 };
    jest.spyOn(BackupModel, 'findOne').mockReturnValueOnce({ lean: async () => backup } as never);
    jest.spyOn(InstanceModel, 'updateOne').mockResolvedValue({ modifiedCount: 1 } as never);
    getNodeCapacity.mockResolvedValueOnce({});

    await expect(service.runRestoreJob('backup-1', 'guest-1')).rejects.toThrow('must be upgraded');
    expect(sshOnNode).not.toHaveBeenCalled();
    expect(rebuildInstance).not.toHaveBeenCalled();
  });

  it('verifies the node archive before asking the agent to restore it', async () => {
    const { service, row, sshOnNode, rebuildInstance } = fixture();
    const backup = { ...row, status: BackupStatus.READY, relPath: 'node:guest-1/backup-1.tar.gz', sha256 };
    jest.spyOn(BackupModel, 'findOne').mockReturnValueOnce({ lean: async () => backup } as never);
    const updateInstance = jest.spyOn(InstanceModel, 'updateOne').mockResolvedValue({ modifiedCount: 1 } as never);

    await service.runRestoreJob('backup-1', 'guest-1');

    expect(sshOnNode.mock.calls[0][1]).toContain(`printf '%s  %s\n' ${sha256}`);
    expect(sshOnNode.mock.calls[0][1]).toContain('sha256sum --check --status');
    expect(sshOnNode.mock.invocationCallOrder[0]).toBeLessThan(rebuildInstance.mock.invocationCallOrder[0]);
    expect(rebuildInstance).toHaveBeenCalledWith(
      expect.objectContaining({ instanceId: 'guest-1', nodeId: 'node-1' }),
      'nairacloud/restore-guest-1:backup-1',
    );
    expect(updateInstance).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'guest-1', nodeId: 'node-1', status: InstanceStatus.REBUILDING }),
      expect.objectContaining({ $set: expect.objectContaining({ status: InstanceStatus.RUNNING, providerRef: 'ref-new' }) }),
    );
  });
});
