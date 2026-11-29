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