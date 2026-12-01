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

The Deplogram API currently has customer-facing infrastructure controllers and a `NairaCloudControlPlaneClient`. Deployment and instance operations still cross an HTTP partner-API boundary. The NairaCloud worker owns the durable release queue, artifact storage, health gate, and route activation.

This is a transitional integration, not yet a native in-process module integration. The two backend applications also have materially different dependency stacks (Deplogram uses NestJS 12 and the MongoDB driver; the embedded NairaCloud service uses NestJS 11 and Mongoose). Blindly importing the NairaCloud Nest modules into Deplogram's Nest application would create dependency and lifecycle conflicts.

## Required consolidation sequence

### 1. Preserve the infrastructure execution plane

Keep the existing NairaCloud domain packages, provider adapters, worker, and Go node agent as the source implementation. Do not replace them with a second deployment engine. Keep existing compute nodes and customer data intact during the migration.

### 2. Establish one identity and tenant boundary

Deplogram's authenticated session and workspace membership must be the only customer identity boundary. Every project, deployment, instance, volume, domain, secret, and usage record must resolve to the same workspace ID.

The partner bearer token and `x-nairacloud-workspace-id` header are transitional service-to-service credentials, not a customer authorization mechanism. The final internal command path must receive a verified workspace context from Deplogram and re-check project/resource ownership before performing privileged operations.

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

Once the infrastructure domain packages are dependency-compatible, Deplogram's deployment and infrastructure services should call application ports directly and enqueue jobs on the shared durable queue. Remove `NAIRACLOUD_API_URL` and `NAIRACLOUD_PARTNER_TOKEN` from the customer deployment path only after the direct path has passed integration tests.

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

The deployment service now requires the real NairaCloud release service and no longer falls back to the in-memory simulated build path for redeploy and rollback. This is an intentional fail-closed step: it prevents the UI from presenting a fake deployment as if it had reached production.

The remaining work is the native infrastructure module extraction and replacement of the transitional partner API boundary. Those changes require dependency and persistence integration tests; they must not be represented as complete merely because both codebases live in one Git repository.
