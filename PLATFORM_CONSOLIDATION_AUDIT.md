# NairaCloud + Deplogram Platform Consolidation Audit

**Audit date:** 2026-11-29  
**Scope:** Frontend routes/navigation, identity/organizations/workspaces, backend modules/APIs/persistence, billing/usage, instance provisioning/deployments, workers/agents/infrastructure.  
**Repositories audited:** [Deplogram](https://github.com/Nabil201-ctrl/deplogram) (default branch `master`; integration PR branch `feat/nairacloud-platform-integration`) and [NairaCloud](https://github.com/Nabil201-ctrl/nairacloud) (default branch `main`).  
**Audit-only change:** This document records findings and a consolidation plan. It does not merge branches, migrate production data, change production infrastructure, or deploy anything.

## Executive decision

The two codebases are complementary, but the current integration is not a platform merge. The existing Deplogram integration PR adds a server-side client that calls NairaCloud's partner API. It does not bring NairaCloud's domain services, persistence models, worker, WebSocket gateway, or Go node agent into a shared application boundary.

**Recommended technical system of record:**
- Keep NairaCloud's backend/control-plane as the source of truth for identity, organization membership, compute, provisioning, infrastructure state, billing, usage collection, queues, realtime events, and node agents. It already owns the live infrastructure lifecycle and the production customer/account model.
- Bring Deplogram's developer-product capabilities (projects, source integrations, build/deploy experience, deployment history, CodePad, storage, APIs, utilities) into the same customer application and backend domain.
- Consolidate the customer frontend into one app. NairaCloud's existing `frontend/apps/web` is the lower-risk destination because it already contains the live instance, billing, migration, SSH-key, support, and usage experiences. Port Deplogram product capabilities into it; do not keep a second customer dashboard.
- Keep the NairaCloud admin application as a separate privileged surface. It is not a second customer product.
- Product naming, public domain, and marketing identity are a separate decision from the technical system of record. Do not rename or redirect customer-facing domains as part of the first backend consolidation.

This is a recommendation based on current implementation ownership and operational maturity, not a claim that the merge is complete.

## 1. Repository and runtime inventory

| Area | Deplogram | NairaCloud |
|---|---|---|
| Repository shape | One frontend app + one NestJS API | Frontend monorepo (web + admin + shared packages); backend monorepo |
| Customer frontend | Next.js 16 / React 19 | Next.js 14 / React 18 |
| Backend framework | NestJS 12 | NestJS 11 |
| Persistence | Database abstraction with in-memory, PostgreSQL and Mongo adapters | Mongoose/MongoDB; Redis for queues, sessions/locks and realtime coordination |
| Main backend | Single API process | API, BullMQ worker, WebSocket gateway |
| Compute runtime | No equivalent host agent in this repository | Go node agent; Docker and Incus runtime paths |
| Deployment execution | Deployment state/build progression is currently simulated in the Deplogram service | Build jobs are processed by BullMQ and execute against provisioned compute |
| Infrastructure | Infrastructure feature/API layer added in the integration branch | Native instance, node, cluster, scheduler, provider-adapter and provisioning domains |

Repository snapshot from recursive Git trees:
- Deplogram default branch: 631 tracked tree entries; 92 files under `backend/src`; 51 Next.js page files.
- Deplogram integration PR head: 1,127 tracked tree entries. It adds infrastructure-facing UI/API work but does not include NairaCloud's backend domain package, worker, WebSocket gateway, or Go node-agent source.
- NairaCloud: 1,321 tracked tree entries; 283 files under `backend/packages/domain/src`; 53 Go node-agent files; 52 customer-web page files; separate `admin` and `web` frontend apps.

## 2. Frontend pages, navigation and duplicated interfaces

### Deplogram customer experience

Current feature groups include:
- Projects and project detail: deployments, environment variables, logs, metrics, settings.
- Deployments and deployment detail/history.
- CodePad.
- Storage browser.
- APIs and API keys.
- Usage.
- Activity and account/security/notification settings.
- Utilities (JSON, Base64, JWT, cron, regex, webhook tools).
- Infrastructure pages added on the integration branch: instances, resources, SSH keys.

### NairaCloud customer experience

Current feature groups include:
- Overview and instance inventory/detail/create.
- Migrations.
- SSH keys and API keys.
- Billing, plans, subscriptions/invoices and wallet/payment flows.
- Usage and resource health.
- Support and referrals.
- Account settings, MFA, password recovery, verification.
- Public marketing/docs/pricing/legal pages.

NairaCloud also has a separate admin app with customer, instance, node, plan, payment, usage, audit-log, incident, abuse and operational pages. Keep that app privileged and separate from customer navigation.

### Duplication and overlap

The two customer apps contain **19 matching App Router page paths** in the repository snapshot. These include the dashboard root/catch-all, settings, delete-account, usage, and a large set of marketing pages (about, blog, CodePad, contact, deploy, legal, roadmap, runtimes, storage, tools and waitlist).

Both apps also have their own:
- App shell, sidebar, header, workspace/account switcher and route/navigation logic.
- Auth/session guards and login/signup/verification flows.
- Usage dashboard and usage components.
- Account/settings and shared UI primitives.

The route overlap is not proof that every implementation is identical; it is evidence that keeping both apps as customer-facing products will create duplicate routes and maintenance paths.

### Consolidated navigation proposal

One customer sidebar and one route tree, grouped by user task:

1. **Overview**
2. **Build & Deploy**
   - Projects
   - Deployments
   - CodePad
   - Build logs
3. **Compute**
   - Instances
   - Clusters (where supported)
   - Networking/domains
   - SSH keys
   - Migrations
4. **Data & Storage**
   - Storage
   - Managed services/databases (only where backed by a real service)
5. **Developer Tools**
   - APIs/API keys
   - Utilities
6. **Usage & Billing**
   - Usage
   - Plans
   - Wallet/payments
   - Subscriptions/invoices
7. **Workspace**
   - Members/roles
   - Activity/audit history
   - Settings
   - Support

Do not expose duplicate "Usage", "Settings", "Overview", "Deployments" or "Workspace" surfaces. Public marketing/docs routes should have one canonical owner. Keep admin routes outside this customer navigation.

### Frontend compatibility blockers

- Deplogram uses Next.js 16 and React 19; NairaCloud web/admin currently use Next.js 14 and React 18.
- Deplogram's UI dependencies and app code are not yet packaged as NairaCloud workspace packages.
- NairaCloud already has shared `@nairacloud/ui` and `@nairacloud/api-client` workspaces; Deplogram currently has its own app-level component and API-client setup.

**Required action:** choose and test one supported Next/React baseline, then move Deplogram features into NairaCloud's web app using shared components and one typed API client. Do not copy both app shells and navigation systems into the final product.

## 3. Authentication, users, organizations and workspaces

### Deplogram

- Own user model and session handling.
- Email/password sign-in and session-cookie middleware.
- A `Workspace` domain type and workspace membership table.
- Project and deployment data are primarily scoped through the current workspace.
- Database abstraction exposes user, session, workspace and project operations.

### NairaCloud

- Existing `UserModel`, refresh-token model and organization/organization-member models.
- Signup creates a user, an organization, and an owner membership in a transaction.
- Authentication includes Argon2 password verification, email verification, access/refresh cookies, refresh-token rotation, Google auth, MFA, CSRF protection, login throttling and account status checks.
- The organization module is currently a placeholder; the customer frontend explicitly describes the signed-in account as its "workspace" and says NairaCloud has no workspace concept.
- Instance records carry both `userId` and `organizationId`, but many customer-facing instance queries still filter by `userId`. Organization membership is therefore not yet the universal authorization boundary.

### Recommended identity and tenancy model

Use NairaCloud's existing user IDs and authentication/session system as the identity source of truth. Do not create a second user table or ask users to link accounts.

Adopt this resource hierarchy:

`User → Organization → Workspace → Project → Environment → Service/Deployment`

Infrastructure instances and other billable resources must attach to the same workspace (and inherit its organization/billing principal). Membership and role checks must be enforced at the service/repository boundary, not only in the frontend or route handler.

Implementation requirements:
- Introduce a real workspace model and membership model under an organization, or explicitly promote the existing organization to the only workspace if product requirements do not need multiple workspaces. Do not maintain two competing concepts with unclear ownership.
- Make organization/workspace membership and role resolution a shared backend service/guard.
- Add `workspaceId` (and where appropriate `organizationId`) to projects, deployments, instances, usage events, build jobs, storage objects, API keys and other tenant-owned records.
- Refactor list/get/update/delete/action queries to include the authorized tenant scope. Existing user-only filters must be replaced by workspace authorization where team sharing is intended.
- Migrate existing NairaCloud users into a default personal workspace without changing their user IDs or losing instance ownership.
- Migrate Deplogram accounts by verified identity matching only. Do not silently merge unverified or conflicting email accounts. Preserve a mapping from old Deplogram user/workspace IDs to canonical NairaCloud IDs.
- Revoke or expire Deplogram-only sessions after migration and require a fresh NairaCloud session; never copy plaintext passwords or session tokens.

## 4. Backend modules, APIs and database schemas

### Deplogram backend

- One NestJS API app.
- Feature modules for auth/account, workspaces, projects, deployments, Git, storage, APIs, activity, traffic, usage, webhooks and infrastructure.
- A custom `Database` abstraction with in-memory, PostgreSQL and MongoDB implementations.
- PostgreSQL schema is created at runtime with `CREATE TABLE IF NOT EXISTS`; the repository does not currently present this as a versioned migration stream.
- Several service methods accept a resource ID without a workspace ID; verify every controller/service call path for tenant authorization before carrying them forward.

### NairaCloud backend

- API app imports the shared domain `CoreModule`.
- Separate worker app imports BullMQ processors, Redis, persistence, provider adapters and notification/realtime services.
- Separate WebSocket gateway app handles realtime events and console proxying.
- Shared packages include common contracts, domain modules, Mongoose schemas, instance-platform engine and provider adapters.
- The domain layer already contains auth, billing, subscriptions, instances, organizations, clusters, nodes, provisioning, usage, builds, migrations, support, notifications, abuse, backups and scheduler modules.

### API boundary recommendation

The merged product should expose one versioned customer API. Controllers should authenticate once and call shared application/domain services. Internal calls between deployment and compute domains should be direct service/queue contracts, not HTTP calls to the public API and not a partner-token loopback.

- Keep external API keys as an optional developer capability if needed; they are not required for the dashboard or normal customer operations.
- Keep node-agent authentication separate from customer authentication.
- Remove the partner API dependency from the internal Deplogram-to-NairaCloud execution path once native domain services are wired.
- Preserve stable public API routes only where customers or integrations already depend on them; route aliases/deprecations should be deliberate.

### Persistence recommendation

Keep NairaCloud's existing Mongo/Mongoose persistence as the initial system of record for infrastructure and customer identity to avoid rewriting the production compute control plane. Port Deplogram's domain records into explicit Mongoose schemas/repositories rather than operating a second independent user/workspace/project database in parallel.

If PostgreSQL is later selected for deployment/event workloads, make it an intentional bounded subsystem with a clear ownership contract and transactional/outbox design—not an accidental second source of truth. The in-memory Deplogram adapter must remain test-only.

A versioned migration plan is required before any production records are moved or re-keyed.

## 5. Billing, subscriptions and usage tracking

### Existing NairaCloud capability

- Paystack-backed checkout and webhook processing.
- Payment, invoice, subscription, plan and payment-method models.
- Usage metrics and rollups sourced from node/instance telemetry.
- PAYG resource rates and usage-aware pricing.
- Partner deployment billing records for partner-hosted workloads.

### Existing Deplogram capability

- Workspace plans (free/plus/pro/enterprise) and deployment/build/storage/bandwidth limits.
- Usage service derives some figures from deployment records.
- Some usage dimensions are placeholders: request counts return zero, bandwidth-by-project returns an empty list, and storage usage is not actual object-byte metering.

### Consolidation gaps

- NairaCloud billing is largely user/instance-oriented today; organization/workspace is not consistently the billing principal.
- Usage metric/rollup records are instance-oriented and do not themselves provide a durable workspace allocation ledger.
- Partner billing is not the same thing as native first-party workspace billing.
- Deplogram's plan names/limits and NairaCloud's NGN pricing catalog need a single product/pricing policy. Do not simply add both plan systems and show conflicting entitlements.

### Required unified billing model

The organization should own the billing account; workspace and resource IDs provide allocation and visibility. Implement a durable, idempotent usage ledger with:
- Stable event ID and idempotency key.
- Organization, workspace, project, deployment and/or instance attribution.
- Meter name, quantity, unit, timestamp/period and source.
- Price/rate version and currency.
- Reconciliation status and immutable source reference.
- Invoice line-item linkage and adjustment/refund trail.

Meter compute (CPU/RAM/storage/network and instance-hours) from NairaCloud telemetry; meter deployment/build minutes, artifact storage and deployment bandwidth from Deplogram's real execution/storage/proxy sources. Reconcile events before invoice generation. Never derive charges from UI counters or transient in-memory state.

## 6. Instance provisioning, deployments and compute orchestration

### NairaCloud owns real compute

NairaCloud already contains:
- Instance lifecycle and plan catalog.
- Capacity scheduler and node/cluster allocation.
- Provisioning queues and processors.
- Provider-adapter abstraction.
- Docker and Incus runtime implementations.
- Go node agent for create/delete/start/stop/restart/rebuild, metrics, health, port publishing, routing and console operations.
- Node heartbeat, watchdog, onboarding, security and recovery logic.

### Deplogram owns developer deployment experience

Deplogram has project/repository configuration, deployment records, build-step UI, logs/history, environment variables and deployment actions. However, its current `DeploymentService.startBuild()` only initializes an in-process map for build steps; it does not enqueue a real build. The service explicitly describes its progression as a simulation. Build-step state held only in a process-local Map is not durable across restarts.

NairaCloud already has a BullMQ build processor and partner build-log support. That is a better execution foundation than Deplogram's simulated lifecycle, but it must be generalized to native workspace-owned projects/deployments rather than retaining partner-specific ownership.

### Target lifecycle

1. Authenticated user creates a project in a workspace.
2. A deployment request is persisted with an idempotency key and tenant/resource ownership.
3. The API writes an outbox/job record and enqueues a build job.
4. A worker claims the job and obtains an isolated build environment through the compute orchestration domain.
5. Worker clones source, installs dependencies, builds, records durable logs and artifact metadata.
6. A successful artifact is released to the target runtime; health checks gate traffic cutover.
7. Deployment and instance state are updated from worker/agent events.
8. Usage events are emitted from measured resource consumption and actual build duration.
9. Rollback creates a new auditable release from a known-good artifact.

Compute lifecycle and deployment lifecycle should be separate domain state machines linked by IDs/events. A deployment must not be represented as an instance, and an instance must not be represented as a deployment.

## 7. Background workers, agents and infrastructure services

### NairaCloud runtime processes to retain

- API process: customer/admin API and domain orchestration.
- Worker process: BullMQ queues for provisioning, billing/webhooks, subscriptions, notifications, metrics rollups, heartbeat watchdog, onboarding, abuse, support, builds, clusters, backups, migrations and namespace cleanup.
- WebSocket gateway: realtime events and console proxy.
- Go node agent: host-side instance lifecycle, telemetry, networking and runtime operations.
- Redis: queue transport, locks and realtime coordination.
- MongoDB/Mongoose: persistent domain and infrastructure records.
- Provider adapters and Docker/Incus runtime implementations.

### Deplogram capabilities to port

- Git provider integration and repository/branch discovery.
- Deployment request/record and release history.
- Build configuration, environment variables and build/runtime log experience.
- Project settings, CodePad, storage, APIs, webhooks, traffic and developer utilities.

Port these as first-party modules and queue jobs. Do not create a second worker stack or second node-agent protocol.

### Worker and agent correctness gate

Before reusing the existing build worker as the unified deployment runner, add lifecycle tests around instance readiness and build execution. The inspected build processor contains status guards that use the `InstanceStatus.RUNNING` enum constant as a truthy value instead of comparing the instance's actual status. That can cause readiness checks to accept a non-running instance. Correct and test this as a separate blocker before the processor is trusted for customer deployments.

## 8. Dependency and operational compatibility

| Layer | Deplogram | NairaCloud | Consolidation requirement |
|---|---|---|---|
| NestJS | 12.x | 11.x | Align major version and test all modules before combining |
| Next.js | 16.x | 14.x | Select one app baseline and migrate deliberately |
| React | 19.x | 18.x | Align app and shared-package peer dependencies |
| TypeScript | 6.x | 5.x | Align compiler, decorators, module resolution and build config |
| Persistence | Postgres/Mongo/in-memory | Mongo/Mongoose + Redis | One canonical owner for customer/resource records |
| Build/deploy execution | Simulated lifecycle in current service | BullMQ build processor | Replace simulation with durable native jobs |
| Runtime agent | Not present as equivalent in Deplogram | Go node agent | Keep NairaCloud agent protocol and security model |

Do not combine package manifests by blindly copying dependencies. Build a compatibility branch and run backend build/typecheck/unit/e2e plus frontend typecheck/build/Playwright before each migration stage.

## 9. Current pull-request state and scope risk

- [Deplogram PR #1](https://github.com/Nabil201-ctrl/deplogram/pull/1) is still draft, based on `master`, with 404 changed files and approximately 61,109 additions. Its current implementation uses the NairaCloud partner API rather than a shared internal domain boundary. Keep it draft and use this audit to re-scope the work.
- [NairaCloud PR #15](https://github.com/Nabil201-ctrl/nairacloud/pull/15) is still draft and changes partner-token provisioning behavior. That is only needed for the temporary partner-API approach; it is not the final internal architecture.
- The observed Deplogram commit status was pending with no completed checks at the time of audit. NairaCloud PR #15 showed Vercel deployment statuses, not a complete backend validation result.
- No production deployment, data migration, PR merge or production resource modification was performed during this audit.

## 10. Recommended execution sequence

### Phase A — Architecture and contracts
- Freeze the temporary partner-API integration as an interim adapter.
- Confirm canonical product name/domain separately.
- Approve NairaCloud backend as the system of record and one customer frontend destination.
- Define Organization, Workspace, Project, Environment, Service, Deployment, Instance, BillingAccount and UsageEvent contracts.
- Publish API/event contracts and ownership rules before moving modules.

### Phase B — Identity and tenancy
- Add workspace/membership services and role checks.
- Add tenant ownership fields and indexes to deployment and infrastructure records.
- Migrate existing NairaCloud users/orgs into default workspaces.
- Build an explicit Deplogram user/workspace/project ID mapping.
- Test cross-workspace reads, writes, actions and background jobs.

### Phase C — Backend domain consolidation
- Port Deplogram project/Git/deployment/storage/API/webhook domains into the NairaCloud domain monorepo.
- Replace Deplogram's in-memory/Postgres/Mongo multi-adapter user/project persistence with the chosen canonical repository layer.
- Convert deployment operations into durable BullMQ jobs with outbox/idempotency and persistent logs.
- Wire deployment build jobs to NairaCloud compute services internally.
- Remove partner-token and partner billing assumptions from first-party deployment paths.

### Phase D — Billing and usage
- Establish one plan catalog and organization billing principal.
- Add usage ledger, metering producers, reconciliation, invoice line items and idempotent webhook handling.
- Backfill only from trustworthy source data; mark unrecoverable historical usage as unavailable rather than fabricating it.

### Phase E — Frontend consolidation
- Port Deplogram developer features into the one customer web app.
- Merge navigation and account/workspace context.
- Remove duplicate auth, dashboard, usage, settings, marketing routes and API clients.
- Keep NairaCloud admin as a separate privileged application.
- Align Next/React and shared UI packages.

### Phase F — Verification and cutover
- End-to-end tests for signup/login/MFA, workspace creation, deploy, compute create/action/delete, usage, billing and role isolation.
- Migration dry-run, backup, rollback rehearsal and reconciliation checks.
- Feature-flagged rollout; no production cutover until CI, security review, data migration and rollback gates pass.

## 11. Definition of done

The merge is complete only when:
- There is one customer login/session and one customer dashboard.
- There is one organization/workspace authorization model.
- Deployment and compute services call internal domain services/queues, not partner APIs.
- There is one durable customer/resource data model and a documented migration history.
- A project can deploy onto NairaCloud-managed compute with durable logs and health-gated release.
- Instances and deployments are visible only to authorized workspace members.
- Compute and build usage reconcile to one organization billing account without duplicate charges.
- One worker/agent infrastructure stack runs the required lifecycle.
- Duplicate customer routes and duplicated service implementations are removed.
- CI, E2E, security, backup and rollback checks pass.

**Bottom line:** retain NairaCloud's production control plane and infrastructure execution, bring Deplogram's developer deployment product into it as native modules, and expose both through one customer application. The existing partner-API PR is a temporary bridge, not the final architecture.
