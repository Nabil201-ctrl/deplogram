# NairaCloud backend source staged inside Deplogram

This directory is the staged source transfer for the NairaCloud infrastructure domain. It is intentionally kept under a separate source root while the migration is performed in safe increments.

## Product boundary

Deplogram is the only customer-facing product. The source here is not a second customer product, and its legacy customer authentication/API-key flows must not be exposed in the Deplogram UI. The eventual integration must resolve every request through Deplogram's authenticated user and workspace.

## Imported source areas

- `packages/domain`: compute domain entrypoints and selected controllers/services for clusters, instances, SSH keys, plans, nodes, provisioning, scheduling, queues, billing, usage, backups, migrations, logs, and alerts.
- `packages/mongoose`: NairaCloud persistence schemas and model package entrypoints.
- `packages/provider-adapter`: provider adapter interfaces and Contabo/InterServer/manual/agent-backed adapters.
- `packages/instance-platform`: instance lifecycle, provisioning, scheduling, IPAM, networking, security, and control-plane primitives.
- `packages/common`: selected shared DTO, decorator, guard, logging, error, and security primitives.
- `apps/api`, `apps/worker`, `apps/ws-gateway`, and `apps/node-agent`: selected process entrypoints and node-agent runtime/security source.

## Important status

This remains a staged source mirror, not a second NairaCloud runtime inside Deplogram. Deplogram's application runtime integrates with the separately deployed NairaCloud API through the scoped partner bearer token and the release endpoints. The mirrored source is typechecked and built by Deplogram CI to catch drift in the release worker, artifact persistence, node-agent routing, and API contract; it is not registered as a second customer-facing application or worker process.

A separate first-party Deplogram infrastructure inventory boundary is now implemented outside this staged tree. It persists workspace-scoped instance/cluster/node resource summaries in Deplogram's native in-memory, MongoDB, and PostgreSQL adapters, exposes a read-only workspace inventory endpoint, and provides an internal legacy-resource import method that resolves ownership only through the immutable legacy identity mapping. This does not yet provision, start, stop, rebuild, or monitor compute resources.

The staged mirror must remain aligned with the NairaCloud source branch that implements the partner release API. Do not register its Nest modules in Deplogram's application module: the Deplogram runtime must call the deployed NairaCloud partner API so that one NairaCloud worker queue, MongoDB/GridFS artifact store, and node-agent control plane remain authoritative.