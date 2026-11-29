# Platform Resource and Identity Migration Matrix

Source audit for the unified Deplogram platform. This is a mapping contract, not permission to copy data or enable writes. No production records are changed by this document.

| NairaCloud source | Existing ownership | Deplogram destination | Required migration control |
|---|---|---|---|
| UserModel / refresh tokens | NairaCloud user ID; email; independent password/session lifecycle | Canonical Deplogram user/session | Match by verified email only after verification-state review; retain explicit legacy ID mapping; never merge on unverified email |
| OrganizationModel / organization members | NairaCloud organization owner and membership roles | Deplogram workspace and workspace_members | Preserve owner/member semantics; resolve users before assigning membership; reject orphan members |
| SshKeyModel | userId | Workspace-owned SSH credentials | Encrypt private material if present; preserve public key/fingerprint; authorize all reads and mutations by workspace |
| PlanModel | Platform catalog | First-party compute catalog | Import stable plan IDs and pricing versions; do not silently change active customer pricing |
| NodeModel | Platform inventory; provider/region/agent endpoint and HMAC secret | Internal infrastructure node registry | Never expose node secrets to customer APIs; retain HMAC identity and rotate only through a controlled procedure |
| ClusterModel | Node/cluster inventory and capacity | First-party cluster domain | Preserve stable IDs, node membership, capacity reservations, and lifecycle state |
| InstanceModel | userId, planId, nodeId/cluster references, lifecycle and network data | Workspace-owned compute instance | Map legacy user to exactly one canonical workspace; preserve IDs, IP/port assignments, and lifecycle history |
| SubscriptionModel / PaymentModel / InvoiceModel | userId and instance/plan references | Unified workspace billing ledger | Reconcile Paystack references and payment state; never infer paid status from redirect; preserve idempotency keys |
| UsageMetricModel | instanceId and timestamped metrics | Workspace-scoped usage/observability | Join through verified instance ownership; retain timestamps and source dimensions |
| AgentJobModel / agent heartbeat | Node and instance references | Internal worker/job orchestration | Preserve job IDs and delivery state; do not replay non-idempotent jobs during import |
| BackupModel / migration records | Instance and user references | Workspace backup and migration domains | Preserve object references, encryption metadata, and restore test evidence |

## Deplogram destination baseline

- Canonical user: Deplogram users table / user collection.
- Canonical tenant: Deplogram workspace and workspace_members.
- Existing project ownership: projects.workspace_id / workspaceId.
- Existing project deployment target: project deployment_target JSON / target field. This is transitional and should be normalized into a first-party compute resource relation when the compute schema lands.
- Existing NairaCloud connection storage (`nairacloud_connections`) is customer API-key storage from the superseded design. It is not a valid long-term identity or ownership mapping.

## Mandatory migration checks

1. Every imported resource resolves to one Deplogram workspace and one legacy NairaCloud owner mapping.
2. No user is merged solely because an email string matches; verify email status and handle collisions manually.
3. All resource IDs and provider/node/instance relationships are retained or have a reversible alias mapping.
4. Billing references reconcile against Paystack transaction references and verified webhook state.
5. Import runs are idempotent and produce before/after counts plus rejected-row reports.
6. A dry run and a restore/rollback rehearsal pass before the first production write.
7. Customer APIs cannot query another workspace's resource by guessing an ID.

## Known schema mismatch

NairaCloud uses Mongo/Mongoose models and is predominantly userId-owned. Deplogram currently supports separate in-memory, MongoDB, and PostgreSQL persistence and scopes projects to workspaces. A direct database copy is unsafe: identity, ownership, indexes, lifecycle state, and billing relationships must be mapped explicitly.