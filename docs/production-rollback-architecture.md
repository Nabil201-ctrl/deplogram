# Production deployment rollback

## Goal

Restore a previously successful release without rebuilding it, while keeping the currently serving release live until the replacement has been activated and verified healthy.

## Release invariants

1. A deployment is an immutable release record. Its source commit, root directory, build/runtime configuration, environment revision reference, artifact digest, and target are captured when it is created.
2. A rollback creates a new deployment event referencing the selected release. It does not mutate the historical deployment or rewrite the project's current configuration.
3. A rollback request must never update the production/live pointer merely because the API request succeeded.
4. The executor restores the selected artifact to an isolated candidate, starts it, and runs configured readiness checks.
5. Only after readiness succeeds may the platform atomically promote the candidate and update the project's live deployment pointer.
6. If restore, startup, or readiness fails, the candidate is discarded and the previous live release continues serving traffic.
7. Every promotion and rollback is auditable, including actor, source release, prior live release, timestamps, and outcome.

## Current implementation status

The API already exposes `POST /v1/deployments/:id/rollback` and the UI offers rollback for an earlier successful deployment.

This first implementation slice changes the request semantics:

- The rollback deployment copies the selected deployment's saved configuration rather than reading today's project configuration.
- It records the deployment that was live when the request was made.
- It remains queued and does not mark itself live at request time.
- The UI explains that production traffic remains on the current release until activation succeeds.

This is deliberately safer than the previous behavior, which marked a newly created queued deployment as live immediately. It is not yet a production rollback executor: the repository's deployment build flow is still a simulation, and there is no durable artifact store / release activator / readiness gate connected to NairaCloud compute.

## Next implementation phases

### 1. Artifact and release persistence

- Persist immutable build artifacts in object storage or a content-addressed artifact store.
- Store artifact digest, size, runtime, build metadata, root directory, environment revision identifier, and target resource.
- Add retention and garbage-collection rules that never delete the current release or a release referenced by an in-progress rollback.
- Do not store plaintext secrets in release metadata or build artifacts.

### 2. Deployment executor on NairaCloud

- Add a durable queue/outbox so deployment requests survive process restarts.
- Have a worker claim jobs with leases and idempotency keys.
- Restore an artifact to an isolated release directory/container on the selected NairaCloud instance.
- Keep the currently active release untouched while the candidate starts.

### 3. Health-gated activation

- Run configurable HTTP/TCP readiness checks with bounded timeout and retry policy.
- Promote the candidate through an atomic symlink/reverse-proxy or container-routing switch.
- Persist the new live pointer only after the traffic switch succeeds.
- If activation or health checks fail, keep or restore the previous release and mark the candidate failed.

### 4. Rollback UX and operations

- Show release history, artifact availability, current live release, and rollback eligibility.
- Show rollback progress and readiness-check results.
- Support rolling forward to the previous live release as a new rollback event.
- Add audit events, concurrency protection, and tests for simultaneous deploy/rollback requests.

## Safety constraints

- Never treat a database `live` flag as proof that traffic is serving that release.
- Never activate a release whose artifact digest cannot be verified.
- Never roll back to a release whose artifact has expired or whose target is no longer available without an explicit recovery path.
- Never expose environment variable values in logs, API responses, or release metadata.
- Use workspace-scoped authorization for every release and rollback operation.
