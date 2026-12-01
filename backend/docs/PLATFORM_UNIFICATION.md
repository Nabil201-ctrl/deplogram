# Deplogram + NairaCloud platform unification

## Product boundary

Deplogram is the only customer-facing product and the canonical application repository. NairaCloud's infrastructure implementation is an execution subsystem inside this platform, not a second customer product.

The intended customer flow is:

1. A customer connects a Git repository and creates a project in Deplogram.
2. Deplogram resolves the authenticated user, organization, and workspace.
3. A deployment request creates a durable deployment record and source snapshot.
4. The native infrastructure scheduler selects a healthy compute node and dispatches a durable build/release job.
5. The worker builds the project once and stores an immutable, content-addressed artifact.
6. A candidate release is started behind an isolated route and health-checked.
7. The edge route is atomically switched only after the candidate is healthy.
8. Deplogram records the active deployment and exposes logs, domains, metrics, and rollback controls.
9. Rollback reactivates the previous immutable artifact; it does not rebuild the source.

## Existing implementation in this repository

The repository already contains a copy of the NairaCloud control plane under `backend/nairacloud`, including its API, worker, WebSocket gateway, domain packages, provider adapters, and Go node agent.

The Deplogram API owns customer sessions, workspace authorization, projects, deployments, customer-facing infrastructure resources, and usage views. Its `NairaCloudControlPlaneClient` now calls a private workspace-scoped internal API signed with a replay-protected HMAC service identity. Release submission/status/rollback, compute plan discovery, instance provisioning/status/lifecycle/deletion, and usage reconciliation use this boundary; Deplogram no longer sends a partner bearer token.

The NairaCloud internal API resolves a deterministic service principal and organization per Deplogram workspace, verifies organization ownership, and checks instance ownership for release operations. The infrastructure worker still owns the durable release queue, immutable artifact storage, build execution, health gate, and route activation.

This remains a transitional service boundary, not yet a native in-process module integration. The two backend applications have materially different dependency stacks (Deplogram uses NestJS 12 and the MongoDB driver; the embedded NairaCloud service uses NestJS 11 and Mongoose). Blindly importing the NairaCloud Nest modules into Deplogram's Nest application would create dependency and lifecycle conflicts.

## Deplogram-owned release execution contract

The first application-port extraction is now in place at
`backend/src/deplogram/infrastructure/infrastructure-execution.port.ts`.
It defines the release operations Deplogram needs independently of the
transport: submit a release, restore a prior immutable release, and retrieve
the authoritative release snapshot and lifecycle events.

`NairaCloudControlPlaneClient` currently implements this contract over the
existing private HMAC API and is bound to the port through Nest dependency
injection. `NairaCloudDeploymentService` consumes the port for release
submission, rollback, and status reconciliation; instance readiness remains on
the existing control-plane adapter for now. A later native dispatcher can
implement the same contract and enqueue work directly without changing the
deployment orchestration API.

The release worker queue now has its own dispatch port at
`backend/nairacloud/packages/domain/src/builds/release-job-dispatcher.ts`.
Release orchestration depends on `ReleaseJobDispatcher`, with the current
`BullMqReleaseJobDispatcher` implementation registered by the builds module.
The job envelope is versioned and carries the release ID, workspace-bound
partner service principal, and deterministic idempotency key. The dispatcher
uses a deterministic BullMQ job ID, preserves active jobs on duplicate requests,
and configures three exponential-backoff attempts. A failed job can be removed
and re-enqueued when the release is explicitly retried.

The producer and consumer now share a runtime-validated envelope in
`backend/nairacloud/packages/domain/src/builds/release-job.contract.ts`.
The worker validates the queue job ID, release ID, workspace service principal,
schema version, and idempotency key before processing. It rejects malformed
payloads and unsupported versions, while temporarily accepting unversioned
legacy jobs already in Redis so a rolling deployment does not strand queued
releases. Unit tests cover valid version 1 messages, legacy compatibility,
wrong queue identities, unsupported versions, mismatched idempotency keys, and
malformed payloads.

### Pending release recovery

Release records are persisted before their BullMQ jobs are published. A process
crash or Redis outage between those operations can therefore leave a durable
release in `PENDING` without a queue message. The worker now schedules a
recovery sweep every 30 seconds on the existing builds queue. It scans at most
100 oldest pending records per run, ignores records younger than a 30-second
grace period, and republishes them through the same deterministic, idempotent
dispatcher. A compound `status/createdAt/_id` index supports the scan. The
dispatcher treats waiting or active jobs as already delivered and replaces
terminal queue records so pending releases can run again. This is deliberately
limited to `PENDING` records; it does not blindly replay `RUNNING` deployments
whose activation state must first be reconciled against the instance pointer
and edge routes. The sweep logs its scanned/dispatched counts and leaves records
in MongoDB as the source of truth. Resource lookups remain scoped by the partner service
principal, which is derived from the Deplogram workspace at the private API
boundary.

The contract does not move worker execution or persistence into the Deplogram
Nest process yet. The worker still owns durable queue processing, artifact
storage and verification, candidate health checks, and atomic route activation.
The HMAC adapter must remain enabled until a native implementation has durable
queue semantics, workspace authorization, idempotency, and end-to-end recovery
coverage.

## Required consolidation sequence

### 1. Preserve the infrastructure execution plane

Keep the existing NairaCloud domain packages, provider adapters, worker, and Go node agent as the source implementation. Do not replace them with a second deployment engine. Keep existing compute nodes and customer data intact during the migration.

### 2. Establish one identity and tenant boundary

Deplogram's authenticated session and workspace membership must be the only customer identity boundary. Every project, deployment, instance, volume, domain, secret, and usage record must resolve to the same workspace ID.

The Deplogram-to-NairaCloud boundary uses a private HMAC service identity with short-lived timestamps, unique nonces, exact request-path/body signing, constant-time signature verification, and Redis-backed replay prevention. The customer session is never forwarded. NairaCloud derives the service principal and organization from the authenticated workspace context and re-checks resource ownership before privileged release operations.

### 3. Extract infrastructure capabilities behind application ports

Move the reusable infrastructure domain logic behind explicit interfaces for:
- compute inventory and scheduling;
- instance lifecycle and provisioning;
- build queue submission and worker execution;
- immutable artifact storage and integrity verification;
- release staging, health checks, and atomic route activation;
- domains, edge routing, logs, metrics, and usage metering.

Keep the Go node agent as a separate host-side daemon. It is not part of the customer API process.

### 4. Replace partner HTTP calls with native internal dispatch

The current HMAC internal API is an interim boundary, not the final target. Once the infrastructure domain packages are dependency-compatible, Deplogram's deployment and infrastructure services should call application ports directly and enqueue jobs on the shared durable queue. The Deplogram partner bearer-token dependency has already been removed; `NAIRACLOUD_API_URL` remains as the private internal service origin until the native dispatch path is ready.

Do not make an HTTP request back into Deplogram or expose internal worker operations as public customer endpoints.

### 5. Make deployment lifecycle durable

A deployment must not be reported as successful from an in-memory timer or simulated state transition. Build steps, logs, status, artifact digest, activation result, and rollback lineage must be persisted and reconciled from the worker.

The production path must support:
- source snapshot and immutable artifact persistence;
- build-once and artifact reuse on retry;
- health checks before activation;
- atomic traffic switching with compensation on failure;
- rollback to a prior artifact without rebuilding;
- idempotent job handling and recovery after worker restarts.

### 6. Unify operations without duplicating stateful infrastructure

Run one customer API and one customer dashboard. Run the infrastructure worker and WebSocket/metrics processes as internal platform workloads where operationally needed. Share the canonical MongoDB and Redis deployments; do not start duplicate databases, queues, or customer auth systems. Keep node agents on compute hosts.

## Safety and cutover requirements

- No destructive migration or deletion of the standalone NairaCloud repository as part of code consolidation.
- No production cutover until workspace/resource mappings have been reconciled and backed up.
- No customer-facing success state until the worker confirms route activation.
- No rollback or retry that rebuilds an artifact when a verified immutable artifact already exists.
- No trust in client-supplied workspace IDs or partner headers as proof of ownership.
- Keep infrastructure administration privileges separate from ordinary project deployment permissions.

## Current change

The deployment service now requires the real NairaCloud release service and no longer falls back to the in-memory simulated build path. The Deplogram adapter uses the private HMAC API for release and compute lifecycle operations. The usage endpoint also reconciles workspace compute telemetry and maps provider instance identifiers back to Deplogram resource IDs before returning customer data.

The release worker now appends ordered deployment-stage events atomically to each release record. Deplogram's deployment log API merges those persisted events with local build-log records, derives step state and timestamps, and the deployment pipeline renders worker-confirmed build, health-check, and traffic-activation progress. Event history is bounded to the latest 250 entries per release. These are lifecycle/progress logs, not raw build stdout/stderr: arbitrary command output is intentionally withheld because it can contain customer secrets. A separate, secret-safe console-log design is still required before exposing raw process output.

The remaining work is native dispatcher wiring from Deplogram into the shared worker process, the shared persistence boundary, charge reconciliation in Deplogram's billing ledger, static/container runtime adapters, and end-to-end deployment/rollback validation. The API and worker are still separate processes; this must not be represented as a completed single-backend merge merely because both codebases live in one Git repository.


### Stuck release reconciliation

A repeatable worker job checks releases that have remained `RUNNING` without an update for ten minutes. Each persisted lifecycle event refreshes the release heartbeat timestamp, and a dedicated `{ status, updatedAt, _id }` index supports the sweep. The sweep is bounded to 100 records per run and uses conditional status updates so it cannot overwrite a worker that has resumed.

- If the instance is still running and its persisted `deplogramActiveReleaseId` already equals the release ID, the pointer proves that the edge accepted the candidate before the worker stopped. Reconciliation finalizes the release as `ACTIVE`, clears a matching pending pointer, and marks the previous active release `SUPERSEDED`.
- If the instance is missing, stopped, or points to a different release, reconciliation marks the release `RECOVERY_REQUIRED` with a diagnostic reason and an ordered deployment event. It does not enqueue the release again, kill candidate processes, change routes, or switch production traffic.
- The provider adapter currently exposes route writes but no route read-back, and the worker has no durable guest-process inspection result. Therefore a non-matching active pointer is insufficient evidence to safely infer edge or process state. Automatic replay/rollback is intentionally withheld until those read APIs exist.
- Recovery state, reason, and check timestamp are included in the release response so the dashboard/API can surface operator attention.

This is a fail-closed reconciliation step, not an automatic repair of unknown edge state. It prevents stale jobs from being blindly replayed while preserving production traffic.
