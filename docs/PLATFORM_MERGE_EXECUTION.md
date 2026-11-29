# Unified Platform Merge — Execution Record

This document is the implementation record for merging NairaCloud into Deplogram. It supersedes any earlier design that describes NairaCloud as a customer-connected provider.

## Product invariant

Deplogram is the single product. NairaCloud's compute, cluster, instance, networking, provisioning, node, billing, usage, logs, metrics, backup, migration, and operational capabilities become first-party Deplogram domains.

Customers must have:
- One Deplogram identity and session.
- One workspace and permission model.
- One dashboard and navigation system.
- One project-to-compute deployment workflow.
- One billing and usage experience.
- No NairaCloud API-key form, account-linking flow, second login, or second customer dashboard.

Internal workers and node agents may remain separate processes. They are platform internals, not separate customer products.

## Source inventory confirmed

NairaCloud is a NestJS monorepo. Its API imports @nairacloud/domain; its domain package includes modules for:
- Identity, users, organizations, and authentication.
- Instances, clusters, plans, SSH keys, nodes, and node onboarding.
- Provider adapters, provisioning, scheduler, and BullMQ queues.
- Billing, Paystack, subscriptions, invoices, and usage.
- Logs, builds, backups, migrations, alerts, and realtime events.
- Security, resource governance, audit, and support.

Its worker and WebSocket gateway are separate NestJS applications. Its Go node-agent has its own runtime, HMAC authentication, heartbeat, and edge/runtime packages.

Deplogram is a separate NestJS modular backend with its own session/authentication model, workspace model, persistence abstraction (in-memory, MongoDB, and PostgreSQL), projects, deployments, Git integration, storage, usage, and frontend.

## Migration rules

1. Do not copy NairaCloud's customer authentication or customer API-key model into Deplogram.
2. Do not expose node-agent credentials, provider credentials, internal service credentials, or raw infrastructure secrets to browsers.
3. Map existing NairaCloud customers and resources to canonical Deplogram users/workspaces before enabling writes. Preserve stable resource IDs and ownership.
4. All resource reads and mutations must be authorized against the active Deplogram workspace on the server.
5. Keep the existing NairaCloud production control plane operational during migration. Use staged imports, compatibility adapters, reconciliation, and rollback; do not perform destructive cutovers.
6. Do not enable provisioning, billing mutations, or deployments until their ownership checks, idempotency, audit events, and end-to-end tests are in place.
7. The deployment simulator is not a production runner. Never label simulated lifecycle transitions as a real deployment.

## Implementation sequence

### Phase 0 — Baseline and source audit
- [x] Confirm Deplogram PR branch and CI baseline.
- [x] Confirm NairaCloud backend module/package boundaries and worker/node-agent split.
- [ ] Map all persistence models and relationships on both sides.
- [ ] Map all frontend routes, shared components, and customer journeys on both sides.
- [ ] Produce a resource/identity migration matrix.

### Phase 1 — Canonical identity and tenancy
- [ ] Define canonical Deplogram user/workspace ownership for all imported resources.
- [ ] Implement non-destructive identity/resource mapping and reconciliation.
- [ ] Add authorization tests for cross-workspace access and legacy unmapped resources.
- [ ] Remove customer API-key linking only when the internal resource path is ready to replace it.

### Phase 2 — First-party compute domains
- [ ] Bring instance/cluster/plan/SSH-key/node models under the canonical tenancy model.
- [ ] Integrate provider adapters and provisioning into the platform backend.
- [ ] Integrate scheduler and workers without exposing their internal credentials.
- [ ] Preserve node-agent HMAC verification and isolate node operations from customer HTTP APIs.
- [ ] Bring billing, usage, logs, metrics, backups, and migrations under the unified workspace model.

### Phase 3 — Unified customer UI
- [ ] Move compute management screens into Deplogram's existing app shell and design system.
- [ ] Replace the API-key connection/settings flow with native compute navigation.
- [ ] Build cluster/instance creation, resource details, SSH keys, networking, logs, metrics, and billing screens.
- [ ] Remove duplicated NairaCloud customer navigation and second-dashboard journeys.

### Phase 4 — Real deployment execution
- [ ] Implement secure Git checkout and isolated build execution.
- [ ] Implement managed-compute and external-SSH deployment runners.
- [ ] Implement durable jobs, cancellation, retries, streaming logs, health checks, and rollback.
- [ ] Add resource limits, secrets redaction, host-key verification, and tenant isolation tests.

### Phase 5 — Cutover
- [ ] Run dry-run imports and reconcile counts/ownership.
- [ ] Test backup/restore and rollback.
- [ ] Migrate a controlled cohort, verify billing and resource access, then expand.
- [ ] Retire legacy customer surfaces only after parity and data validation.

## Current known blockers

- The existing PR branch still contains a customer API-key linking implementation. This is transitional and contradicts the target product architecture; it must be replaced, not presented as the final integration.
- The current Deplogram deployment lifecycle includes simulated execution. Real builds and deployments are not yet implemented.
- NairaCloud's existing data model is user-centric and uses its own auth/tenant concepts. A safe workspace mapping is required before importing resources.
- NairaCloud's instance and cluster services depend on shared packages (common, mongoose, provider adapters, Redis, BullMQ, billing, notifications, security, and DNS). Copying isolated service files would not constitute a working backend merge.

## Current branch safety

All implementation belongs in Nabil201-ctrl/deplogram on feat/nairacloud-platform-integration and PR #1. Keep master untouched and keep the PR in draft until the implementation and security checks are complete.

## Latest continuation — 2026-11-29

### Completed in this continuation
- Updated `/dashboard/usage` with direct workspace-scoped links to Projects, Deployments, Storage, and API usage. These links lead to the existing Deplogram resource pages rather than a separate NairaCloud dashboard.
- Confirmed the frontend CI workflow was triggered for the usage-page change; its final result is still pending at the time of this update.
- Confirmed backend CI passed for the same branch head before the frontend-only change.

### Backend composition finding

A direct import of NairaCloud's existing `CoreModule` into Deplogram would be unsafe and is not the backend merge:

- NairaCloud's `CoreModule` configures its own global `APP_GUARD` chain, including `CombinedAuthGuard`, `RolesGuard`, `MfaGuard`, `CsrfGuard`, `AgentMutationGuard`, and throttling.
- It imports NairaCloud's own `MongooseModule`, Redis, BullMQ queues, provider registry, and the complete customer-facing domain module graph.
- Deplogram already owns the canonical session middleware, user identity, workspace authorization, and persistence abstraction. Importing the full module would reintroduce a second customer auth/tenant boundary and a separate persistence authority.
- NairaCloud's instance-platform bridge also reads and writes Mongoose models directly and resolves ownership through NairaCloud `userId` / `organizationId`; it is not yet workspace-aware.

The correct one-backend implementation is a Deplogram NestJS modular composition: extract the compute domain services from NairaCloud's customer auth and global module wiring, replace user-centric persistence access with a Deplogram workspace-scoped repository/adapter, then register those compute modules in the existing Deplogram application. Internal worker and node-agent processes can remain separate operational processes, but they must consume authenticated, workspace-scoped jobs from this same platform control plane.

### Remaining blockers before the backend can be called merged
1. Complete a model-by-model mapping for NairaCloud users, organizations, instances, clusters, plans, nodes, SSH keys, subscriptions, invoices, usage metrics, and audit events to Deplogram workspace ownership.
2. Replace the Mongoose-specific bridge with a repository boundary that supports Deplogram's selected persistent database engine; preserve stable resource IDs and legacy data.
3. Remove NairaCloud's customer authentication and global guards from the extracted compute module graph. Keep node-agent HMAC authentication and internal service authorization.
4. Register the workspace-aware compute modules in Deplogram's existing `DeplogramModule` and expose first-party instance/cluster/SSH-key/usage APIs.
5. Migrate the NairaCloud compute UI into Deplogram routes and connect all pages to those first-party APIs.
6. Replace the current customer API-key connection UI only when the first-party resource APIs and migration path are operational; do not strand existing customers or resources.

No claim is made that managed compute provisioning, cluster management, or unified compute usage is live in Deplogram yet. The usage-page links added above navigate to existing Deplogram pages only; compute usage will be added to the same usage contract after the workspace-aware compute repository is available.


### Latest continuation — 2026-11-29 (workspace-native compute path)

#### Completed
- Removed the customer-facing NairaCloud API-key connection controller, service, hooks, settings component, and settings-page entry.
- Deployment target selection now reads instances from Deplogram's workspace-scoped `GET /v1/infrastructure/resources?kind=instance` endpoint.
- Project creation now resolves the selected instance using the authenticated user's current Deplogram workspace and accepts only a running resource of kind `instance`. A foreign, missing, stopped, or non-instance resource is rejected.
- The deployment target label is sourced from the canonical workspace resource record; no NairaCloud credential or second customer identity is involved.
- Updated project service tests to cover workspace-owned compute selection and rejection of stopped resources.

#### Explicit limitations
- This change establishes the first-party ownership and target-selection path; it does not yet provision instances or execute builds/deployments on them.
- Existing imported resource inventory remains read-only from the customer UI. Provisioning, lifecycle operations, node scheduling, real deployment execution, logs/metrics, and billing still require their own workspace-aware service adapters and tests.
- The legacy `nairacloud` discriminator remains in the stored project target type for compatibility during this staged migration. It is an internal compatibility value, not a customer account-linking mechanism.
- Existing legacy credential persistence methods are not used by the customer API after this change. Do not delete legacy credential records until the migration and retention plan has been reviewed.

#### Validation
- Backend CI was triggered for the latest change set and is pending at the time of this record.
- Frontend CI must also be confirmed against the latest branch head before this phase is considered validated.
