import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MongoDatabase } from './mongo-database.js';

describe('CodePad deployment archives', () => {
  it('archives every file reproducibly across submission retries', async () => {
    const files = [
      { path: 'src/index.js', content: 'console.log("ready")\n' },
      { path: 'archive.tar.gz', content: 'a user file with the old temporary archive name' },
    ];
    const findOne = vi.fn()
      .mockResolvedValueOnce({ files })
      .mockResolvedValueOnce({ files: [...files].reverse() });
    const db = new MongoDatabase({} as never);
    Object.assign(db, { db: { collection: () => ({ findOne }) } });

    const first = await db.getRepositoryArchive('owner', 'pad_example', 'revision');
    const retry = await db.getRepositoryArchive('owner', 'pad_example', 'revision');
    expect(retry).toEqual(first);
    expect(findOne).toHaveBeenCalledWith({ id: 'example', userId: 'owner' });
    const root = mkdtempSync(join(tmpdir(), 'codepad-archive-test-'));
    try {
      const archive = join(root, 'release.tgz');
      writeFileSync(archive, first);
      for (const file of files) {
        expect(execFileSync('tar', ['-xOzf', archive, './' + file.path], {
          encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000,
        })).toBe(file.content);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

const testMongoUri = process.env.TEST_MONGODB_URI;
it.skipIf(!testMongoUri)('keeps concurrent editor saves and deploys a fixed revision on one project', async () => {
  const client = await MongoClient.connect(testMongoUri!);
  const database = client.db(`codepad_deploy_contract_${randomUUID().replaceAll('-', '')}`);
  const root = mkdtempSync(join(tmpdir(), 'codepad-deploy-test-'));
  const store = new MongoDatabase({} as never);
  Object.assign(store, { db: database });
  try {
    await database.collection('workspaces').insertOne({ id: 'fixture-workspace', ownerId: 'owner' });
    const pad = await store.createPad('owner', 'canary', 'static');
    await Promise.all([
      store.savePadFile(pad.id, 'index.html', '<h1>first build</h1>'),
      store.savePadFile(pad.id, 'style.css', '$file-paths-are-literal'),
    ]);
    const first = (await store.deployPad(pad.id))!;
    await store.savePadFile(pad.id, 'index.html', '<h1>second build</h1>');
    const second = (await store.deployPad(pad.id))!;
    expect(second.project.id).toBe(first.project.id);
    expect(second.deployment.commit.sha).not.toBe(first.deployment.commit.sha);
    expect((await store.getPad(pad.id))?.projectId).toBe(first.project.id);

    const archive = join(root, 'first.tgz');
    const { id, repository } = first.project;
    const sha = first.deployment.commit.sha;
    writeFileSync(archive, await store.getRepositoryArchive('owner', repository, sha, id));
    expect(execFileSync('tar', ['-xOzf', archive, './index.html'], { encoding: 'utf8' })).toBe('<h1>first build</h1>');
    expect(execFileSync('tar', ['-xOzf', archive, './style.css'], { encoding: 'utf8' })).toBe('$file-paths-are-literal');
    await expect(store.getRepositoryArchive('other-user', repository, sha, id)).rejects.toThrow('revision is unavailable');
  } finally {
    rmSync(root, { recursive: true, force: true });
    try {
      await database.dropDatabase();
    } finally {
      await client.close();
    }
  }
}, 15_000);
