# Deplogram

Two apps live side by side in this folder:

| Folder | What it is | Stack | Port |
| --- | --- | --- | --- |
| `frontend/` | Marketing site + **Your Galley** dashboard | Next.js 16, React 19, Tailwind 4 | `3000` |
| `backend/` | `/v1/*` API + developer utilities | NestJS 12 | `3000` (use `3001` when running both) |

Each folder has its own `package.json`; the root `package.json` is just a thin
wrapper so you can run everything from here.

## First run

```bash
npm run install:all   # installs backend/ and frontend/ dependencies
npm run dev           # frontend at http://localhost:3000
```

The API is optional for the frontend: `frontend/.env.local` points
`NEXT_PUBLIC_API_URL` at a remote API and `NEXT_PUBLIC_API_MOCKING=partial`.
To run the API locally instead, start it and point that variable at
`http://localhost:3001`:

```bash
npm run dev:api       # NestJS watch mode on http://localhost:3001
```

## Optional local services

`docker-compose.yml` at the root starts Postgres and Mailpit for the backend:

```bash
docker compose up -d              # Postgres on 5432, Mailpit SMTP 1025 / UI 8025
docker compose down              # stop (database data survives)
docker compose down -v           # stop and wipe the database
```

Then uncomment the matching lines in `backend/.env`:

```bash
DATABASE_URL=postgres://postgres:postgres@localhost:5432/deplogram
EMAIL_HOST=localhost
EMAIL_PORT=1025
EMAIL_SECURE=false
```

Postgres starts empty (the demo seed only exists in memory), so sign up once after
switching. GitHub OAuth needs your own OAuth App credentials — see
[`backend/README.md`](backend/README.md#third-party-services-for-local-development).

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` / `dev:web` | Frontend dev server (port 3000) |
| `npm run dev:api` | Backend dev server (port 3001) |
| `npm run build` / `build:web` / `build:api` | Production builds |
| `npm start` / `start:api` | Start the production builds |
| `npm test` | Backend unit tests (vitest) |
| `npm run lint` | Backend lint (oxlint) |

Frontend-only docs: [`frontend/README.md`](frontend/README.md) and
[`frontend/docs/project-guide-for-ai.md`](frontend/docs/project-guide-for-ai.md).
Backend architecture/API contract: [`backend/README.md`](backend/README.md).
Runtime pre-installation on account creation:
[`docs/RUNTIME_PROVISIONING.md`](docs/RUNTIME_PROVISIONING.md).

## Production verification

1. Deploy the updated node agent to the target pool before updating the
   control plane. Verify its authenticated capacity endpoint reports
   `workspaceStorageRecovery: true`.
2. Run the authenticated API tests against a MongoDB staging server from
   the `backend` directory using
   `TEST_MONGODB_URI=... npm test -- test/deplogram-api.spec.ts`. For an
   authenticated URI, specify its `authSource` explicitly. The suite creates
   and drops a randomly named test database.
3. On a staging guest, upload a binary file, deploy twice, and roll back.
   Record the upload and artifact checksums and verify the corresponding
   object-storage, artifact-storage, and bandwidth usage.
4. Rebuild that guest on the same node. Verify the stored checksums, then
   repeat the rollback. On Docker, create a backup, download it, and restore
   it on the same node. Verify that the application boots and workspace
   objects remain readable. Repeat the rebuild check on Incus if that pool
   will serve production.

Recovery covers same-node guest replacement. Cross-node recovery and native
Incus backups are still open. See the [cluster storage documentation](backend/README.md#cluster-file-storage).
