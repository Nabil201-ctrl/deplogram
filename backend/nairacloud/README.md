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

This remains a partial source transfer, not an activated NairaCloud backend integration. The original source tree is not imported into Deplogram's runtime because its package imports, runtime dependencies, Mongoose models, worker jobs, and node-agent processes still need reconciliation. Deplogram CI does not compile this staged directory.

A separate first-party Deplogram infrastructure inventory boundary is now implemented outside this staged tree. It persists workspace-scoped instance/cluster/node resource summaries in Deplogram's native in-memory, MongoDB, and PostgreSQL adapters, exposes a read-only workspace inventory endpoint, and provides an internal legacy-resource import method that resolves ownership only through the immutable legacy identity mapping. This does not yet provision, start, stop, rebuild, or monitor compute resources.

Before activation:
1. Complete the required source transfer and dependency manifests.
2. Replace legacy customer auth and userId ownership with Deplogram session/workspace context.
3. Adapt persistence to Deplogram's supported database strategy without creating an unowned second tenant database.
4. Add module-level and end-to-end tests, including cross-workspace isolation.
5. Only then register first-party compute modules in `backend/src/deplogram/deplogram.module.ts`.

Do not deploy or provision from this staged source until those gates pass.