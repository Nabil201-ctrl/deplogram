import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from './../src/app.module.js';
import { configureApp } from './../src/app-config.js';
import type { PublicPlan } from './../src/deplogram/plans/plans.service.js';

const testMongoUri = process.env.TEST_MONGODB_URI;
describe.skipIf(!testMongoUri)('NairaCloud dashboard API surface (frontend contract)', () => {
  let app: any;
  let agent: any;
  let module: TestingModule;
  let mongoUri: string | undefined;
  const previousMongoUri = process.env.MONGODB_URI;

  beforeAll(async () => {
    const uri = new URL(testMongoUri!);
    uri.pathname = `/deplogram_contract_${randomUUID().replaceAll('-', '')}`;
    mongoUri = uri.toString();
    process.env.MONGODB_URI = mongoUri;
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    agent = request.agent(app.getHttpServer());
  });

  afterAll(async () => {
    try {
      await app?.close();
      if (mongoUri) {
        const client = await MongoClient.connect(mongoUri);
        try {
          await client.db().dropDatabase();
        } finally {
          await client.close();
        }
      }
    } finally {
      if (previousMongoUri === undefined) delete process.env.MONGODB_URI;
      else process.env.MONGODB_URI = previousMongoUri;
    }
  });

  // ── unauthenticated ─────────────────────────────────────────────────────────

  it('GET /v1/me is 401 when signed out', async () => {
    await agent.get('/v1/me').expect(401);
  });

  it('GET /v1/workspace is 401 when signed out', async () => {
    await agent.get('/v1/workspace').expect(401);
  });

  it('GET /v1/projects is 401 when signed out', async () => {
    await agent.get('/v1/projects').expect(401);
  });

  it('GET /v1/traffic is 401 when signed out', async () => {
    await agent.get('/v1/traffic').expect(401);
  });

  it('GET /v1/usage is 401 when signed out', async () => {
    await agent.get('/v1/usage').expect(401);
  });

  it('GET /v1/activity is 401 when signed out', async () => {
    await agent.get('/v1/activity').expect(401);
  });

  it('GET /v1/git/connection is 401 when signed out', async () => {
    await agent.get('/v1/git/connection').expect(401);
  });

  it('GET /v1/pads is 401 when signed out', async () => {
    await agent.get('/v1/pads').expect(401);
  });

  it('GET /v1/storage/list is 401 when signed out', async () => {
    await agent.get('/v1/storage/list').expect(401);
  });

  it('GET /v1/apis/usage is 401 when signed out', async () => {
    await agent.get('/v1/apis/usage').expect(401);
  });

  it('GET /v1/api-keys is 401 when signed out', async () => {
    await agent.get('/v1/api-keys').expect(401);
  });

  // ── public ──────────────────────────────────────────────────────────────────

  it('GET /v1/plans returns the catalog without a session', async () => {
    const res = await agent.get('/v1/plans').expect(200);
    expect(res.body.plans.map((plan: PublicPlan) => [
      plan.slug,
      plan.priceNgn,
      plan.buildArtifactStorageGb,
      plan.objectStorageGb,
      plan.remainingStorageGb,
      plan.totalStorageGb,
      plan.bandwidthGb,
    ])).toEqual([
      ['free', 0, 2, 3, 0, 5, 0.5],
      ['starter', 5_000, 5, 10, 5, 20, 5],
      ['basic', 7_000, 10, 20, 10, 40, 50],
      ['standard', 14_000, 20, 40, 20, 80, 500],
      ['pro', 20_000, 25, 50, 25, 100, 500],
    ]);
  });

  it('GET /v1/settings is 401 when signed out', async () => {
    await agent.get('/v1/me/settings').expect(401);
  });

  // ── auth ────────────────────────────────────────────────────────────────────

  it('POST /v1/auth/sign-up creates the account, starts a session and returns the viewer', async () => {
    const res = await agent
      .post('/v1/auth/sign-up')
      .send({
        name: 'Ada Lovelace',
        email: 'Ada@Example.com',
        password: 'Analytical-Engine-1815',
      })
      .expect(201);

    expect(res.body).toMatchObject({
      id: expect.any(String),
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      image: null,
    });
    const cookies = res.headers['set-cookie'] ?? [];
    const cookieList = Array.isArray(cookies) ? cookies : [cookies];
    expect(
      cookieList.some((c: string) => c.startsWith('deplogram_session=')),
    ).toBe(true);

    const me = await agent.get('/v1/me').expect(200);
    expect(me.body.email).toBe('ada@example.com');
  });

  it('POST /v1/auth/sign-up creates an empty personal workspace with no projects', async () => {
    await agent
      .post('/v1/auth/sign-up')
      .send({
        name: 'Grace Hopper',
        email: 'grace@example.com',
        password: 'Hopper-1906-Cobol',
      })
      .expect(201);

    const workspace = await agent.get('/v1/workspace').expect(200);
    expect(workspace.body).toMatchObject({
      kind: 'personal',
      plan: 'free',
    });

    const projects = await agent.get('/v1/projects').expect(200);
    expect(projects.body).toEqual([]);

    const usage = await agent.get('/v1/usage').expect(200);
    expect(usage.body.limits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'active_deployments', used: 0 }),
      ]),
    );
  });

  it('POST /v1/auth/sign-up rejects a duplicate email with 409', async () => {
    await agent
      .post('/v1/auth/sign-up')
      .send({
        name: 'Ada Again',
        email: 'ada@example.com',
        password: 'Analytical-Engine-1815',
      })
      .expect(409);
  });

  it('POST /v1/auth/sign-up validates the sign-up form', async () => {
    await agent
      .post('/v1/auth/sign-up')
      .send({ name: 'Grace', email: 'grace@example.com', password: 'short' })
      .expect(400);
    await agent
      .post('/v1/auth/sign-up')
      .send({ name: 'Grace', email: 'not-an-email', password: 'hopper-1906' })
      .expect(400);
  });

  it('POST /v1/auth/sign-in sets the session cookie and returns the viewer', async () => {
    const res = await agent
      .post('/v1/auth/sign-in')
      .send({ email: 'ada@example.com', password: 'Analytical-Engine-1815' })
      .expect(200);
    expect(res.body.email).toBe('ada@example.com');
    const cookies = res.headers['set-cookie'] ?? [];
    const cookieList = Array.isArray(cookies) ? cookies : [cookies];
    expect(
      cookieList.some((c: string) => c.startsWith('deplogram_session=')),
    ).toBe(true);
  });

  it('POST /v1/auth/sign-in rejects bad credentials with 401', async () => {
    await agent
      .post('/v1/auth/sign-in')
      .send({ email: 'ada@example.com', password: 'wrong-password' })
      .expect(401);
  });

  it('session persists across requests after sign-in', async () => {
    await agent
      .post('/v1/auth/sign-in')
      .send({ email: 'ada@example.com', password: 'Analytical-Engine-1815' })
      .expect(200);
    await agent.get('/v1/me').expect(200);
    await agent.get('/v1/workspace').expect(200);
  });

  it('POST /v1/auth/sign-out clears the session', async () => {
    await agent.post('/v1/auth/sign-out').expect(204);
    await agent.get('/v1/me').expect(401);
  });

  // ── github oauth ────────────────────────────────────────────────────────────

  it('POST /v1/git/connection returns the GitHub authorization URL when OAuth is configured', async () => {
    await agent
      .post('/v1/auth/sign-in')
      .send({ email: 'ada@example.com', password: 'Analytical-Engine-1815' })
      .expect(200);
    const previousId = process.env.GITHUB_CLIENT_ID;
    const previousSecret = process.env.GITHUB_CLIENT_SECRET;
    process.env.GITHUB_CLIENT_ID = 'test-client-id';
    process.env.GITHUB_CLIENT_SECRET = 'test-client-secret';
    try {
      const res = await agent.post('/v1/git/connection').expect(200);
      expect(res.body.url).toContain('github.com/login/oauth/authorize');
      expect(res.body.url).toContain('client_id=test-client-id');
    } finally {
      if (previousId === undefined) delete process.env.GITHUB_CLIENT_ID;
      else process.env.GITHUB_CLIENT_ID = previousId;
      if (previousSecret === undefined) delete process.env.GITHUB_CLIENT_SECRET;
      else process.env.GITHUB_CLIENT_SECRET = previousSecret;
    }
  });

  it('POST /v1/git/connection answers 503 instead of inventing a demo connection', async () => {
    const previousId = process.env.GITHUB_CLIENT_ID;
    const previousSecret = process.env.GITHUB_CLIENT_SECRET;
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_SECRET;
    try {
      await agent.post('/v1/git/connection').expect(503);
    } finally {
      if (previousId !== undefined) process.env.GITHUB_CLIENT_ID = previousId;
      if (previousSecret !== undefined) process.env.GITHUB_CLIENT_SECRET = previousSecret;
    }
  });

  // ── cors ────────────────────────────────────────────────────────────────────

  it('reflects the frontend Origin for credentialed CORS requests', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/workspace')
      .set('Origin', 'https://deplogram.app')
      .expect(401);
    expect(res.headers['access-control-allow-origin']).toBe(
      'https://deplogram.app',
    );
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });
});
