import { createHash } from 'node:crypto';
import { InstanceModel } from '@nairacloud/mongoose';
import { ObjectStoreError } from '../cluster-object-store';
import { clusterStorageForInstance, guestSshEndpoint } from '../guest-cluster-storage';
import { ReleaseDeploymentsService } from './release-deployments.service';

describe('cluster release artifacts', () => {
  afterEach(() => jest.restoreAllMocks());

  it('uses the guest forwarding port and refuses a node management endpoint', () => {
    const node = { ip: '192.0.2.3', sshPort: 22 };
    expect(guestSshEndpoint({ ip: '10.0.0.4', sshPort: 22001 }, node)).toEqual({ host: node.ip, port: 22001 });
    expect(() => guestSshEndpoint({ ip: '10.0.0.4', sshPort: 22 }, node)).toThrow('no valid SSH endpoint');
    expect(() => guestSshEndpoint({ ip: '10.0.0.4' }, node)).toThrow('no valid SSH endpoint');
  });

  it('requires a running guest owned by the initiating workspace before opening storage', async () => {
    const lookup = jest.spyOn(InstanceModel, 'findOne').mockReturnValue({
      lean: async () => null,
    } as unknown as ReturnType<typeof InstanceModel.findOne>);
    await expect(clusterStorageForInstance('guest_other', 'CLUSTER_UPLOAD_BUCKET', { workspaceId: 'ws_1' }))
      .rejects.toThrow('workspace cluster is unavailable');
    expect(lookup).toHaveBeenCalledWith({
      _id: 'guest_other', workspaceId: 'ws_1', deletedAt: null, status: 'RUNNING',
    });
  });

  function fixture() {
    const bytes = Buffer.from('built filesystem');
    const checksum = createHash('sha256').update(bytes).digest('hex');
    const clusterObjects = {
      put: jest.fn().mockResolvedValue(undefined),
      get: jest.fn().mockResolvedValue(bytes),
      head: jest.fn().mockResolvedValue({ checksum, size: bytes.length }),
    };
    const update = jest.fn().mockResolvedValue(undefined);
    const service: ReleaseDeploymentsService = Object.assign(
      Object.create(ReleaseDeploymentsService.prototype),
      { artifactStore: jest.fn().mockResolvedValue(clusterObjects), update, legacyArtifact: jest.fn().mockResolvedValue(null) },
    );
    return { service, bytes, checksum, clusterObjects, update };
  }

  it('stores the payload in the cluster and only saves its reference in the release', async () => {
    const { service, bytes, checksum, clusterObjects, update } = fixture();
    const release = { _id: 'release_1', deploymentId: 'deployment_1', instanceId: 'guest_1', partnerId: 'partner_1' };
    const artifact = await service.storeBuiltArtifact(release, 'partner_1', bytes);
    const key = artifact.artifactFileId.slice('cluster:'.length);

    expect(artifact).toEqual({ artifactFileId: `cluster:${key}`, artifactSha256: checksum, artifactBytes: bytes.length });
    expect(clusterObjects.put).toHaveBeenCalledWith(key, bytes, checksum);
    expect(clusterObjects.head).toHaveBeenCalledWith(key);
    expect(update).toHaveBeenCalledWith(release._id, 'partner_1', artifact);
    await expect(service.getArtifact({ ...release, ...artifact })).resolves.toEqual(bytes);
    expect(Reflect.get(service, 'artifactStore')).toHaveBeenNthCalledWith(1, 'guest_1', 'partner_1');
    expect(Reflect.get(service, 'artifactStore')).toHaveBeenNthCalledWith(2, 'guest_1', 'partner_1');

    clusterObjects.get.mockResolvedValue(Buffer.from('corrupt'));
    await expect(service.getArtifact({ ...release, ...artifact })).rejects.toThrow('failed SHA-256 verification');
  });

  it('commits same-guest artifacts without transferring the archive and only writes verified metadata', async () => {
    const { service, bytes, checksum, clusterObjects, update } = fixture();
    const release = { _id: 'release_1', deploymentId: 'deployment_1', instanceId: 'guest_1', partnerId: 'partner_1' };
    const ssh = { exec: jest.fn().mockResolvedValue({ code: 0, out: `${bytes.length} ${checksum}\n` }), readFile: jest.fn(), writeFile: jest.fn() };
    const artifact = await service.storeBuiltArtifactOnGuest(release, 'partner_1', '/tmp/build.tar.gz', ssh as never);
    expect(artifact).toEqual({ artifactFileId: expect.stringMatching(/^cluster:artifacts\//), artifactSha256: checksum, artifactBytes: bytes.length });
    expect(update).toHaveBeenCalledWith(release._id, 'partner_1', artifact);
    expect(ssh.readFile).not.toHaveBeenCalled();
    expect(clusterObjects.put).not.toHaveBeenCalled();
    await service.restoreReleaseArtifactOnGuest({ ...release, ...artifact }, true, '/tmp/restore.tar.gz', ssh as never);
    expect(ssh.writeFile).not.toHaveBeenCalled();
    expect(clusterObjects.get).not.toHaveBeenCalled();
    ssh.exec.mockResolvedValueOnce({ code: 1, out: '' });
    await expect(service.storeBuiltArtifactOnGuest(release, 'partner_1', '/tmp/build.tar.gz', ssh as never)).rejects.toThrow('Could not commit');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('does not publish usage metadata when the object store reports a different byte count', async () => {
    const { service, bytes, checksum, clusterObjects, update } = fixture();
    clusterObjects.head.mockResolvedValue({ checksum, size: bytes.length - 1 });

    await expect(service.storeBuiltArtifact({ _id: 'release_1', deploymentId: 'deployment_1' }, 'partner_1', bytes))
      .rejects.toThrow('size or checksum metadata did not match');
    expect(update).not.toHaveBeenCalled();
  });

  it('resumes an identical write and rejects different bytes at the same immutable key', async () => {
    const { service, bytes, checksum, clusterObjects, update } = fixture();
    const release = { _id: 'release_1', deploymentId: 'deployment_1' };
    clusterObjects.put.mockRejectedValue(new ObjectStoreError(412, 'PUT'));
    await expect(service.storeBuiltArtifact(release, 'partner_1', bytes)).resolves.toMatchObject({ artifactSha256: checksum });

    await expect(service.storeBuiltArtifact(release, 'partner_1', Buffer.from('different')))
      .rejects.toThrow('different immutable artifact');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('meters stored build references once per workspace and excludes source archives', async () => {
    const { service, bytes } = fixture();
    const artifact = await service.storeBuiltArtifact(
      { _id: 'release_1', deploymentId: 'deployment_1' },
      'partner_1',
      bytes,
    );
    const find = jest.spyOn(InstanceModel, 'find').mockImplementation(() => ({
      select: () => ({ lean: async () => [{ _id: 'instance_1' }] }),
    }) as unknown as ReturnType<typeof InstanceModel.find>);
    const releases = [
      { instanceId: 'instance_1', ...artifact },
      { instanceId: 'instance_1', ...artifact }, // A rollback retains the same object.
      { instanceId: 'instance_1', sourceArtifactFileId: 'cluster:source-only', artifactBytes: 123 },
      { instanceId: 'instance_other', artifactFileId: 'cluster:other', artifactBytes: 456 },
    ];
    const aggregate = jest.fn(([match, group]) => {
      expect(match.$match.instanceId).toEqual({ $in: ['instance_1'] });
      expect(match.$match.artifactFileId).toEqual({ $type: 'string' });
      expect(group.$group).toEqual({ _id: '$artifactFileId', size: { $max: '$artifactBytes' } });
      const uniqueArtifacts = new Map(releases
        .filter((release) => match.$match.instanceId.$in.includes(release.instanceId) && 'artifactFileId' in release)
        .map((release) => [release.artifactFileId, release.artifactBytes]));
      return { toArray: async () => [{ bytes: [...uniqueArtifacts.values()].reduce((sum, size) => sum + size, 0) }] };
    });
    Object.assign(service, { db: () => ({ collection: () => ({ aggregate }) }) });

    await expect(service.storedArtifactBytesForOwner('partner_1', 'user_1')).resolves.toBe(bytes.length);
    expect(find).toHaveBeenCalledWith({ partnerId: 'partner_1', userId: 'user_1' });
  });
});
