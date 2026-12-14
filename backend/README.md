# nairacloud-backend

> Full architecture, API contract, data model, deployment-engine notes, frontend
> integration status and known gaps: see
> [`docs/BACKEND_ARCHITECTURE_AND_API_CONTRACT.txt`](docs/BACKEND_ARCHITECTURE_AND_API_CONTRACT.txt).

A [NestJS](https://docs.nestjs.com) backend for NairaCloud. It serves two kinds of routes:

- the platform's `/v1/*` API — the contract the web frontend (`nairacloud-web`) talks to, and
- a handful of `/utils/*` and `/auth/*` routes used by the browser's developer tools.

## Running

```bash
npm run start:dev   # watch mode on http://localhost:3000
npm test            # unit tests (vitest)
npm run test:e2e    # end-to-end tests (vitest, supertest)
```

The database is an in-memory store (`src/deplogram/store.ts`), seeded on boot with a demo
account (`owner@deplogram.app` / `password`), a personal workspace and a couple of sample
projects. Sessions and all data live exactly as long as the process does. Set `DATABASE_URL`
to use Postgres instead and keep data across restarts (see below).

### Third-party services for local development

The repo-root `docker-compose.yml` provides the two services the backend can talk to:

```bash
docker compose up -d              # Postgres + Mailpit
docker compose up -d postgres     # just the database
docker compose down              # stop (data stays in the volume)
docker compose down -v           # stop and wipe the database
```

- **Postgres** — uncomment `DATABASE_URL=postgres://postgres:postgres@localhost:5432/deplogram`
  in `.env`. Tables are created on first connect. The Postgres engine starts **empty** (no demo
  seed), so sign up once after switching.
- **Mailpit** — set `EMAIL_HOST=localhost`, `EMAIL_PORT=1025`, `EMAIL_SECURE=false`; every
  message sent through `POST /email/send` shows up at http://localhost:8025.
- **GitHub OAuth** — create an OAuth App (callback URL `http://localhost:3001/v1/git/callback`)
  and set `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`. Without them the connection flow stays in
  demo mode.

## Configuration

Copy `.env.example` to `.env` for local development; `src/load-env.ts` loads it with
Node's built-in loader (variables already set in the environment win). When running
next to the frontend, keep `PORT=3001` and set
`CORS_ORIGIN=http://localhost:3000` so the session cookie is accepted.

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port the API listens on (default `3000`). |
| `JWT_SECRET` | Secret used by the legacy JWT utilities (`/utils/jwt/*`). |
| `DATABASE_URL` | Postgres connection string. Unset = seeded in-memory store; set = persistent Postgres (tables auto-created). |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth App credentials. Unset = demo connection flow. |
| `GITHUB_CALLBACK_URL` / `FRONTEND_ORIGIN` | OAuth redirect target and where the callback sends the browser afterwards. |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_SECURE`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM` | SMTP settings for `/email/send`. Auth is skipped when user/pass are unset (Mailpit, local relays). |
| `SIGN_IN_ENABLED` | Whether `/v1/auth/sign-in` accepts credentials (default `true`). |
| `CORS_ORIGIN` | Comma-separated frontend origins allowed to send the session cookie. Defaults to reflecting the request origin. |
| `NAIRACLOUD_API_URL` | Optional HTTPS origin for the read-only NairaCloud `/health` check. HTTP localhost is accepted outside production. No provisioning is performed by this integration check. |
| `DEPLOGRAM_RUNTIME_BOOTSTRAP` | Default `true`. On account creation, pre-install Node.js 22, Python, Go and PHP in the workspace cluster so deployments do not install a runtime. Set to `false` to skip. See [`docs/RUNTIME_PROVISIONING.md`](../docs/RUNTIME_PROVISIONING.md). |

## The `/v1/*` API

Everything the frontend needs is grouped by feature. Date-time strings are ISO 8601; nullable
fields are `null` when they do not apply.

### Workspace & usage

| Method & path | Description |
| --- | --- |
| `GET /v1/workspace` | The signed-in user's workspace: `{ id, name, kind, plan }`. |
| `GET /v1/usage` | Plan usage for the current period: limits, per-day requests and builds, traffic by hour, uptime. |
| `GET /v1/traffic` | The last ~65 seconds of requests across live projects: `{ requests, liveProjects }`. |

### Accounts

| Method & path | Description |
| --- | --- |
| `POST /v1/auth/sign-up` | Create an account and start a session. Body: `{ name, email, password }` (8+ characters). Returns the viewer; 409 if the email is taken. |
| `POST /v1/auth/sign-in` | Sign in with `{ email, password }`. Returns the viewer; 401 for bad credentials. |
| `POST /v1/auth/sign-out` | End the session and clear the cookie (204). |
| `GET /v1/me` | The signed-in user: `{ id, name, email, image }` (401 when signed out). |
| `GET /v1/me/settings` | The account settings: `{ name, email, preferences }`. |
| `PATCH /v1/me/settings` | Update name and preferences. |
| `DELETE /v1/me` | Permanently delete the account; everything cached is dropped. |

### Projects

| Method & path | Description |
| --- --- | --- |
| `GET /v1/projects` | All projects, each with its latest deployment state. |
| `POST /v1/projects` | Create a project (and start its first deployment). Body: `{ name, repositoryId, branch, runtime, config, env }`. |
| `GET /v1/projects/:id` | A project, with its configuration and variables. |
| `PATCH /v1/projects/:id` | Rename, retarget the branch, or change build/start settings. |
| `DELETE /v1/projects/:id` | Take the project offline and delete its deployments, logs and variables. |
| `GET /v1/projects/:id/env` | The saved variables as `{ key, updatedAt }` — values are never sent back. |
| `PUT /v1/projects/:id/env` | Save the whole variable set: `{ key, value }[]` where `value: null` keeps the saved value. |
| `GET /v1/projects/:id/logs` | The live deployment's runtime log: `{ lines, live }`. `?after=n` appends after line *n*. |
| `GET /v1/projects/:id/metrics` | Traffic, latency and resources for the live deployment. `?range=1h \| 24h \| 7d`. |
| `GET /v1/projects/name-availability?name=` | Is the name (and its URL) free? |

### Deployments

| Method & path | Description |
| --- | --- |
| `GET /v1/deployments` | The deployment list, newest first. Supports `?status=`, `?project=`, `?branch=`, `?trigger=`, `?q=`, `?sort=`, `?page=`, `?pageSize=`. |
| `GET /v1/deployments/:id` | One deployment, with its commit, trigger and live URL. |
| `GET /v1/deployments/:id/logs` | The build log: `{ lines, steps, done }`. `?after=n` appends after line *n*. |
| `POST /v1/deployments/:id/redeploy` | Build the same commit again. Returns the new deployment. |
| `POST /v1/deployments/:id/rollback` | Make the earlier deployment that was live before `:id` live again (no new build). Returns `{ deployment, previousLiveId }`. |

Deployments move through `QUEUED → BUILDING → (BUILD_FAILED \| DEPLOY_FAILED) → RUNNING`, or end in
`CRASHED`. A running build is simulated with timers, so the frontend can watch it happen.

### Deployment providers (integration foundation)

| Method & path | Description |
| --- | --- |
| `GET /v1/deployment-targets/providers` | Authenticated, read-only readiness status for external SSH and managed NairaCloud targets. |

Set `NAIRACLOUD_API_URL` to the NairaCloud API origin (for example `https://api.nairacloud.xyz`). The backend checks only the configured origin's `/health` endpoint with a three-second timeout. It rejects non-HTTPS remote URLs and does not accept a URL from the request, so this endpoint is not an arbitrary URL fetcher. A healthy response means only that the control plane is reachable; provisioning and deployment remain disabled until service authentication, tenant/resource ownership mapping, and real deployment runners are implemented. SSH is reported as not implemented until host-key verification, credential protection, and an isolated runner are available.

### Git (simulated)

The UI offers a Git account to connect and repositories to import. These endpoints behave as
if they talked to GitHub; in this build they are driven by the seeded store.

| Method & path | Description |
| --- | --- |
| `GET /v1/git/connection` | Which Git account is connected: `{ provider, connected, account }`. |
| `GET /v1/git/repositories?q=` | Importable repositories, searched by name. |
| `GET /v1/git/repositories/:id/branches` | The branches with their head commit. |
| `GET /v1/git/repositories/:id/detect?branch=` | Detect the runtime from the repository contents. |

### Activity

| Method & path | Description |
| --- | --- |
| `GET /v1/activity` | The audit log, newest first, cursor-paginated: `{ items, nextCursor }`. Supports `?type=` and `?project=`. |
| `GET /v1/activity?limit=` | The most recent events, for the Overview. |

Every mutation (project created, deployment started, variable saved, account settings changed,
…) writes an event here, so the feed doubles as a history.

## Developer utility endpoints

These predate the `/v1` API and are handy while working on the platform itself:

- `POST /auth/otp/send` & `POST /auth/otp/verify` — one-time passwords for sign-in (demo only).
- `POST /email/send` — send a transactional email.
- `POST /utils/json/formatter`, `/utils/json/validate`, `/utils/json/minify`
- `POST /utils/jwt/decode`, `/utils/jwt/expiry`, `/utils/jwt/validate`
- `POST /utils/base64/encode`, `/utils/base64/decode`
- `POST /utils/regex/test`, `/utils/regex/validate`
- `POST /utils/cron/parse` and `POST /utils/cron/readable`
- `POST /utils/webhook/test`, `/utils/webhook/received`, `/utils/webhook/clear`
- `POST /utils/image/transform`, `/utils/image/compress`, `/utils/image/convert`
- `POST /utils/qr/generate` (a PNG buffer)

## Cluster file storage

Workspace uploads, deployment source archives, and built release artifacts are
stored under `/opt/nairacloud/storage` inside the assigned workspace guest. The
provider uses each guest's own SSH endpoint and credentials. A workspace
needs a running guest with SFTP and
OpenSSH hard-link support. The upload limit is 128 MiB per file.

Run the migration previews against the intended database with the target
guests running. On Deplogram, build the backend and run
`node dist/deplogram/storage/migrate-uploads.js`. On NairaCloud, run
`npx ts-node -r tsconfig-paths/register scripts/migrate-release-artifacts.ts` from the backend directory.
After deploying the new readers to the API and workers and draining in-flight
legacy reads, append `--apply`. The scripts verify the stored bytes before
removing MongoDB payloads. Workspaces without a running guest and artifacts
with ambiguous ownership are skipped. These scripts cover MongoDB payloads.
Older S3-backed files require a separate transfer before retiring S3.

Files follow their original guest. Stopping that guest temporarily makes
them unavailable. Before a same-node rebuild, the updated agent copies the
workspace storage tree to a private recovery archive on that node and
restores it before reporting success. If restoration fails, the archive is
kept for retry. This covers Docker and Incus rebuilds and does not provide
cross-node replication.

Docker instance backup archives are written under
`/var/lib/nairacloud/workspace-backups` on the instance's compute node.
Downloads stream from that node and restores verify the archive checksum
before asking the node agent to rebuild. An archive can only be restored to
its original node. Incus instance backup and restore are unavailable.

See the [production verification checklist](../README.md#production-verification)
for rollout order and live staging checks.
