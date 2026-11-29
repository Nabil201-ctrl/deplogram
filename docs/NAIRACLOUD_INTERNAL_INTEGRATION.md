# Deplogram ↔ NairaCloud internal integration contract

**Status: partial implementation.** Deplogram request signing and NairaCloud-side HMAC verification, timestamp validation, Redis-backed nonce replay protection, and an authenticated internal health route are implemented. Workspace-scoped compute routes, billing delegation, and provisioning mutations are not implemented. Do not enable compute mutations until every gate in this document is satisfied.

## Product boundary

- Deplogram owns customer identity, sessions, workspaces, project authorization, and the customer-facing dashboard.
- NairaCloud is an internal compute engine. Its existing provider adapters, scheduler, provisioning queue, node agents, and instance lifecycle service remain the execution path.
- Customers never receive a NairaCloud API key, create a second NairaCloud account, or switch dashboards.
- A Deplogram workspace is mapped to exactly one NairaCloud organization. Multiple legacy NairaCloud users may resolve to that same workspace; an organization must never be silently reassigned.

## Service authentication protocol

The current Deplogram client sends these headers:

- `x-nairacloud-service-id`
- `x-nairacloud-timestamp` — Unix epoch milliseconds as a decimal string
- `x-nairacloud-nonce` — UUID generated per request
- `x-nairacloud-signature` — lowercase hex HMAC-SHA256

The signature is calculated over the UTF-8 canonical string below, with newline separators and no trailing newline:

```text
serviceId
timestamp
nonce
HTTP_METHOD_UPPERCASE
pathname + query
sha256_hex(exact_request_body_bytes)
```

The HMAC key is the shared service secret. The body hash is the SHA-256 digest of the exact bytes sent; an empty request body hashes as SHA-256 of the empty byte sequence.

NairaCloud's `PlatformServiceHmacGuard` rejects requests unless all of the following hold:

1. The service ID is enabled and resolves to a configured secret.
2. The timestamp is a valid decimal integer and is within a small configured clock-skew window (recommended: 5 minutes).
3. The nonce is non-empty and has not previously been accepted for this service ID within the timestamp acceptance window.
4. The signature is exactly 64 hexadecimal characters and matches using a constant-time comparison.
5. The method, raw path plus query, and exact body bytes used for verification match the received request.
6. The request targets an explicitly registered `/internal/v1/*` route.

Nonce consumption is atomic and shared across NairaCloud API replicas through Redis `SET NX PX`. An in-memory nonce map is not sufficient. The guard fails closed if replay protection is unavailable. Configure `DEPLOGRAM_SERVICE_ID=deplogram-platform` and `DEPLOGRAM_SERVICE_SECRET` in NairaCloud; configure the matching `NAIRACLOUD_SERVICE_ID` and `NAIRACLOUD_SERVICE_SECRET` in Deplogram. Do not log signatures, secrets, authorization headers, or request bodies containing credentials.

The internal health endpoint must also require this authentication. It should return only service health metadata, never configuration values or secrets.

## Tenant and resource authorization

Authentication identifies the calling service; it does not authorize a workspace by itself.

For every request:
1. Resolve the supplied Deplogram workspace ID through the persisted organization mapping.
2. Reject unknown, disabled, or conflicting mappings.
3. Resolve the NairaCloud organization from that mapping on the server. Never trust a caller-supplied NairaCloud organization ID.
4. Scope every resource query and mutation by that resolved organization.
5. Verify that the requested instance belongs to that organization before any action.
6. Record the Deplogram workspace, NairaCloud organization, service identity, operation, resource ID, and correlation ID in the audit trail.

The mapping must be immutable during ordinary requests. Reassignment requires an explicit migration with ownership verification and an audit record.

## Billing and identity rules

The current NairaCloud instance service accepts a user ID and organization ID and contains account, plan, wallet, checkout, and subscription logic. Do not call it with a fabricated user ID, a global admin, or a user from another tenant.

Before enabling create or billable mutations, implement an explicit platform billing principal and define:
- which Deplogram workspace is charged;
- how NairaCloud plans and prices map to Deplogram billing;
- how payment confirmation and provisioning are coordinated;
- how usage, renewals, refunds, failed provisioning, and deletion are reconciled;
- how legacy subscriptions and customer-owned resources are preserved.

Until that model is implemented, expose read-only operations only where organization ownership can be proven. Return a clear unavailable response for create or billable actions; never report a resource as provisioned unless the existing provisioning queue and provider lifecycle confirm it.

## Internal API surface (version 1)

All routes are private, authenticated, workspace-scoped, and excluded from public customer API-key access.

| Method | Route | Initial policy |
|---|---|---|
| GET | `/internal/v1/platform/health` | Authenticated health only |
| GET | `/internal/v1/workspaces/:workspaceId/instances` | Read-only, organization-scoped list |
| GET | `/internal/v1/workspaces/:workspaceId/instances/:instanceId` | Read-only, ownership checked |
| POST | `/internal/v1/workspaces/:workspaceId/instances` | Disabled until billing principal and quota model exist |
| POST | `/internal/v1/workspaces/:workspaceId/instances/:instanceId/actions` | Disabled until billing/authorization policy exists |
| DELETE | `/internal/v1/workspaces/:workspaceId/instances/:instanceId` | Disabled until cancellation/refund/data-retention policy exists |

Use the existing NairaCloud instance service, scheduler, and provisioning queue after the identity and billing adapter is complete. Do not implement a parallel provider or scheduler path.

## Required rollout gates

- [ ] Complete the remaining NairaCloud source transfer and restore all modules imported by its API entrypoint.
- [ ] Reconcile package manifests, workspace dependencies, TypeScript aliases, and build/test configuration.
- [x] Implement HMAC verification, timestamp validation, constant-time comparison, and shared Redis nonce replay protection.
- [ ] Expand guard tests to cover stale timestamps, altered bodies, and path/method substitution; valid signature, invalid signature, replay, and Redis failure are covered.
- [ ] Implement persisted workspace-to-organization resolution and cross-tenant denial tests.
- [ ] Define and test the Deplogram billing principal before enabling create or billable actions.
- [ ] Implement read-only instance endpoints and verify tenant isolation.
- [ ] Add lifecycle, queue, provider, audit, and end-to-end tests before enabling mutations.
- [ ] Verify that all customer-facing infrastructure pages use the canonical Deplogram session and workspace.
- [ ] Keep production provisioning disabled until every preceding gate is green.

## Current implementation boundary

Implemented:
- Deplogram HMAC request signing with method, path/query, nonce, timestamp, and body hash.
- HTTPS enforcement for non-local origins, same-origin path validation, bounded timeout, and redirect rejection.
- NairaCloud `PlatformServiceHmacGuard`: service ID/secret validation, timestamp window, constant-time signature comparison, and Redis `SET NX PX` nonce replay protection.
- NairaCloud authenticated `GET /internal/v1/platform/health` endpoint.
- NairaCloud environment schema entries for `DEPLOGRAM_SERVICE_ID` and `DEPLOGRAM_SERVICE_SECRET`.
- A Deplogram status endpoint that does not expose credentials.

Not implemented:
- Workspace-to-NairaCloud organization lookup at the internal API boundary.
- Workspace-scoped instance list/detail endpoints.
- Platform billing principal and billing reconciliation.
- Create, action, delete, or other live provisioning operations through this connection.
- Full end-to-end integration tests against a running NairaCloud API and Redis instance.

This distinction is intentional: a signed outbound client is not proof that the remote control plane is ready or that a compute resource exists.
