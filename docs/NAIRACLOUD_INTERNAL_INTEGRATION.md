# Deplogram ↔ NairaCloud internal integration contract

**Status: integrated on the feature branch; production activation still requires shared-secret configuration and deployment verification.** Deplogram now resolves workspaces to NairaCloud organizations, calls workspace-scoped instance APIs, uses one NairaCloud partner billing principal, and reconciles monthly workspace usage. Customer identity and the dashboard remain Deplogram-only.

## Product boundary

- Deplogram owns customer identity, sessions, workspaces, authorization, and the customer-facing dashboard.
- NairaCloud is the internal compute engine. Its existing provider adapters, scheduler, provisioning queue, node agents, and instance lifecycle service execute compute operations.
- Customers do not receive a NairaCloud API key, create a second NairaCloud account, or switch dashboards.
- Every Deplogram workspace maps to one immutable NairaCloud organization. New workspaces receive a deterministic NairaCloud organization through the authenticated internal API; existing legacy mappings are retained.

## Service authentication protocol

The Deplogram client sends x-nairacloud-service-id, x-nairacloud-timestamp, x-nairacloud-nonce, and x-nairacloud-signature.

The signature is HMAC-SHA256 over this UTF-8 canonical string, with newline separators and no trailing newline:

    serviceId
    timestamp
    nonce
    HTTP_METHOD_UPPERCASE
    pathname + query
    sha256_hex(exact_request_body_bytes)

NairaCloud validates the service ID, a five-minute timestamp window, nonce shape, and the 64-character hexadecimal signature using constant-time comparison. Redis SET NX PX provides shared replay protection. The guard fails closed when Redis is unavailable. Redirects are rejected, HTTPS is required outside localhost, and the Deplogram client is restricted to same-origin /internal/v1/ paths.

## Workspace resolution and authorization

1. Deplogram obtains the authenticated user from its session cookie and resolves their current workspace server-side.
2. If no organization mapping exists, Deplogram calls the signed NairaCloud organization-ensure endpoint.
3. NairaCloud deterministically derives the organization ID from the workspace ID, creates the internal organization if needed, and binds it to the non-login Deplogram platform principal.
4. Deplogram persists the returned organization ID in its immutable organization mapping store.
5. Every subsequent request uses the persisted mapping. Customers cannot submit or override either identifier.
6. NairaCloud checks that the organization exists and scopes instance list/detail/action/delete queries by both platformWorkspaceId and platformLegacyOrganizationId.

The instance organizationId is the workspace organization; partnerId is the shared Deplogram billing principal. The platform attribution fields are set only by the signed internal API. A cross-workspace instance ID is returned as not found.

## Unified billing principal and usage reconciliation

NairaCloud derives a distinct non-login service user ID and email alias for each workspace from DEPLOGRAM_PLATFORM_USER_ID and DEPLOGRAM_PLATFORM_EMAIL. This keeps NairaCloud user-level quotas and ownership isolated per workspace. All of those service users use one active partner program (DEPLOGRAM_PARTNER_PROGRAM_ID), which is the single wholesale billing principal for Deplogram-managed compute. Its API token field is intentionally unusable; the HMAC service identity is the only permitted internal access path.

- Platform instance creation uses NairaCloud's existing partner provisioning path, so customers do not enter NairaCloud checkout or maintain a second NairaCloud wallet.
- NairaCloud's monthly reconciliation aggregates measured instance metrics and the active plan's wholesale rate for each workspace.
- The idempotent PartnerUsage monthly row is keyed by partner, workspace, and period. It records instance count, usage samples, resource measurements, and the estimated monthly NGN amount.
- Deplogram exposes that per-workspace reconciliation in its infrastructure usage API and dashboard.
- The estimate is a wholesale usage/chargeback record, not proof that an end customer has been charged. Deplogram customer invoicing/payment collection must be connected to this ledger before representing these amounts as collected revenue.

## Deplogram customer API

These routes use the normal Deplogram session and current workspace; no NairaCloud API key is accepted.

| Method | Route | Purpose |
|---|---|---|
| GET | /v1/infrastructure/instances/plans | List available compute plans |
| GET | /v1/infrastructure/instances | List instances in the current workspace |
| GET | /v1/infrastructure/instances/:id | Get a workspace-owned instance |
| POST | /v1/infrastructure/instances | Create an instance through the platform billing principal |
| POST | /v1/infrastructure/instances/:id/actions | Start, stop, or restart a workspace-owned instance |
| DELETE | /v1/infrastructure/instances/:id | Queue deletion of a workspace-owned instance |
| GET | /v1/usage/infrastructure | Reconcile and return monthly workspace usage |

A generated root password is returned once by the create response. The dashboard displays it once for the user to save. NairaCloud stores only its encrypted form.

## GitHub and release progression

Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `GITHUB_CALLBACK_URL` on Deplogram. Register the public API origin plus `/v1/git/callback` with the GitHub OAuth App. The frontend and the callback must use the same public API origin so they share the OAuth state cookie.

For push-to-deploy, configure a repository Push webhook with JSON content at the API's `/v1/git/webhook` and set `GITHUB_WEBHOOK_SECRET` to the same secret. Linking an OAuth account grants repository access.

Standalone Deplogram checks pending deployments in the background. Serverless deployments can call `POST /v1/deployments/internal/reconcile` on a schedule using `x-internal-key` set to Deplogram's `INTERNAL_API_KEY`. Each call claims one pending deployment. NairaCloud advances submitted releases through its existing worker and activates the route after health checks pass.

## NairaCloud private API

All routes below require the HMAC guard and are excluded from public API-key authentication.

| Method | Route |
|---|---|
| GET | /internal/v1/platform/health |
| POST | /internal/v1/platform/workspaces/:workspaceId/organization |
| GET | /internal/v1/platform/workspaces/:workspaceId/organizations/:organizationId/plans |
| GET | /internal/v1/platform/workspaces/:workspaceId/organizations/:organizationId/instances |
| GET | /internal/v1/platform/workspaces/:workspaceId/organizations/:organizationId/instances/:id |
| POST | /internal/v1/platform/workspaces/:workspaceId/organizations/:organizationId/instances |
| POST | /internal/v1/platform/workspaces/:workspaceId/organizations/:organizationId/instances/:id/actions |
| DELETE | /internal/v1/platform/workspaces/:workspaceId/organizations/:organizationId/instances/:id |
| GET | /internal/v1/platform/workspaces/:workspaceId/organizations/:organizationId/usage |
| POST | /internal/v1/platform/workspaces/:workspaceId/organizations/:organizationId/releases |
| GET | /internal/v1/platform/workspaces/:workspaceId/organizations/:organizationId/releases/:id |
| POST | /internal/v1/platform/workspaces/:workspaceId/organizations/:organizationId/releases/:id/rollback |

All mutations call the existing NairaCloud instance service and provisioning queue. No second scheduler or provider execution path was introduced.

## Environment configuration

Configure the same service ID and secret on both services. Generate a strong secret with openssl rand -hex 32.

Deplogram:

    NAIRACLOUD_API_URL=https://private-control-plane.example
    DEPLOGRAM_SERVICE_ID=deplogram-platform
    DEPLOGRAM_SERVICE_SECRET=<same-32-byte-or-stronger-secret>
    NAIRACLOUD_API_TIMEOUT_MS=8000

NairaCloud:

    DEPLOGRAM_SERVICE_ID=deplogram-platform
    DEPLOGRAM_SERVICE_SECRET=<same-32-byte-or-stronger-secret>
    DEPLOGRAM_PLATFORM_USER_ID=deplogram-platform-user
    DEPLOGRAM_PARTNER_PROGRAM_ID=deplogram-platform
    DEPLOGRAM_PLATFORM_EMAIL=platform@deplogram.internal
    DEPLOGRAM_PLATFORM_PROVISIONING_ENABLED=false

The NairaCloud API must have Redis, MongoDB, and its existing provisioning worker/node-agent infrastructure available. Keep DEPLOGRAM_PLATFORM_PROVISIONING_ENABLED=false until the wholesale billing and customer chargeback path is approved; enable it explicitly only after a non-production provisioning test. Keep the service secret out of frontend variables, logs, and repository commits.

## Remaining rollout checks

- [x] Implement HMAC verification, timestamp validation, constant-time comparison, and shared Redis nonce replay protection.
- [x] Persist and resolve workspace-to-organization ownership, including lazy creation for new workspaces.
- [x] Scope instance list/detail and lifecycle operations to workspace + organization.
- [x] Use one NairaCloud partner principal for platform provisioning.
- [x] Reconcile measured usage into idempotent per-workspace monthly partner usage records.
- [x] Expose plans, instance creation, list/detail, start/stop/restart/delete, and usage through Deplogram's authenticated API.
- [x] Add dashboard controls for managed instance operations.
- [ ] Run and pass both repository CI pipelines after the complete integration changes.
- [ ] Configure matching production secrets and verify health from the deployed Deplogram backend.
- [ ] Verify provider provisioning, agent heartbeat, lifecycle queue completion, and deletion against a non-production instance.
- [ ] Connect the per-workspace wholesale usage ledger to Deplogram's customer invoice/payment collection before displaying it as a collected charge.

The branch contains the integration implementation. Do not treat production provisioning as live until the environment and end-to-end rollout checks above have passed.
