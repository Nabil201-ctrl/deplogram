# Production deployment rollback

## Goal

Restore a previously successful release without rebuilding it, while keeping the currently serving release live until the replacement has been activated and verified healthy.

## Release invariants

1. A deployment is an immutable release record. Its source commit, source archive digest, build/runtime configuration, encrypted environment snapshot, built artifact digest, and target are captured when it is created.
2. A rollback creates a new deployment event referencing the selected release. It does not mutate the historical deployment or rewrite the project's current configuration.
3. A rollback request never updates the production/live pointer merely because the API request succeeded.
4. The executor restores the selected artifact to an isolated candidate port, starts it, and runs an HTTP readiness check.
5. Only after readiness succeeds may NairaCloud replace the instance's edge route and Deplogram update its live deployment pointer.
6. If restore, startup, readiness, or route activation fails, NairaCloud attempts to restore the previous route. It does not stop the previous process before successful activation.
7. If compensation cannot be confirmed, the release is marked `RECOVERY_REQUIRED` and the candidate process is left running rather than risking a dead production route.
8. Every release is scoped to a NairaCloud partner and one partner-owned running instance. Every Deplogram project and deployment remains workspace-scoped.

## Implemented flow

### Deplogram

- `POST /v1/deployments/:id/rollback` creates a new rollback deployment using the selected deployment's saved configuration and provider release ID.
- Project creation and redeploy obtain the exact Git commit archive from the connected GitHub integration.
- Deplogram sends the source archive, SHA-256 digest, build/start commands, root directory, port, and environment snapshot to NairaCloud's partner release API.
- The NairaCloud release ID is persisted against the Deplogram deployment.
- Deplogram reconciles deployment state from NairaCloud. A release becomes live only when NairaCloud reports both `ACTIVE` and `isActive: true`.
- Superseded provider releases are kept as successful history but have their stale Deplogram live flag cleared.

### NairaCloud

- `POST /v1/partner/releases` accepts a base64 gzip-tar source archive (25 MiB compressed limit), verifies its SHA-256, stores it in MongoDB GridFS, and enqueues a BullMQ release job with a deterministic job ID. Retried API submissions re-enqueue pending records if Redis was unavailable after the database write.
- The worker checks that the instance belongs to the authenticated partner and is running.
- It decrypts the stored environment snapshot, stages the source in a release-specific directory, runs the configured build command, then freezes the resulting filesystem as a second SHA-256-verified GridFS artifact (512 MiB limit).
- Retries and rollback restore the frozen built artifact; they do not rerun the build command once that artifact has been persisted.
- The candidate starts on a separate high port. NairaCloud probes the configured local HTTP health path before touching the production route.
- The worker calls the node adapter's multi-site route API. The Docker and Incus agents validate and atomically replace their generated Caddy configuration.
- Only after the route update succeeds does NairaCloud persist the active release pointer and mark the previous release superseded.
- `POST /v1/partner/releases/:id/rollback` creates a new release record pointing at the old built artifact. It does not download source or rebuild.
- `GET /v1/partner/releases/:id` exposes status and whether the release is currently active, without exposing environment values.

## Current API contract

NairaCloud partner authentication uses the server-side `nc_partner_*` bearer token. Deplogram's `NAIRACLOUD_PARTNER_TOKEN` must be configured only on the Deplogram backend; it must never be sent to a browser.

- `POST /v1/partner/releases`
- `GET /v1/partner/releases/:id`
- `POST /v1/partner/releases/:id/rollback`

The release API is for existing running NairaCloud instances. New-instance provisioning is not part of this release worker.

## Remaining production hardening

- Add an operator-controlled artifact retention policy and garbage collection that protects active releases and releases referenced by rollback history.
- Replace the current retry-safe database-plus-queue dispatch with a formal transactional outbox/reconciler if release throughput or recovery requirements outgrow the existing idempotent queue repair.
- Add configurable readiness policies (multiple paths, expected status/body, startup grace period, and optional TCP checks).
- Add release cleanup for inactive candidate directories, old environment files, and orphaned GridFS artifacts.
- Add an operator recovery workflow for `RECOVERY_REQUIRED` releases that verifies the actual edge route before clearing the recovery state.
- Add automated end-to-end tests against both Docker and Incus node agents, including route reload failures, worker restarts, concurrent activation, artifact corruption, and rollback after a later release.
- Run repository typechecks, unit tests, Go tests, and the deployment-agent integration suite before merging.

## Safety constraints

- Never treat a database `live` flag as proof that traffic is serving that release; NairaCloud's active release pointer and route state are authoritative.
- Never activate a release whose stored artifact digest cannot be verified.
- Never extract symlinks, hard links, special files, absolute paths, or parent-traversal paths from customer archives.
- Never expose environment variable values in logs, API responses, or release metadata.
- Never stop the previous process until the new edge route has been accepted and the active pointer has been persisted.
- Keep `RECOVERY_REQUIRED` releases visible for operator intervention; do not silently report success or discard the candidate.
