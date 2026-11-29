# Deplogram Unified Platform

## Product decision

Deplogram and NairaCloud are being merged into **one product, one application, one user experience, and one platform backend**.

NairaCloud is not an external provider that customers must connect to. It is the infrastructure and compute system being integrated into Deplogram. Do not build an API-key linking flow, a second customer identity, or a separate NairaCloud dashboard as the customer-facing integration.

The repositories may remain separate during development, but the shipped product must not expose them as separate platforms.

## Non-negotiable user experience

A customer must be able to perform the complete workflow from Deplogram:

1. Create one Deplogram account and sign in once.
2. Create or select a project and connect a GitHub repository.
3. Create/manage clusters and compute instances from the same dashboard.
4. Configure instance resources, operating system, SSH keys, networking, and access.
5. Choose a deployment destination: managed Deplogram compute or an external Linux server over SSH.
6. Configure build/runtime commands and environment variables, then deploy.
7. Monitor build output, deployment events, application logs, resource metrics, and instance health.
8. Manage instance lifecycle, backups, billing, invoices, and account settings without leaving the platform.

There must be no customer-facing NairaCloud account-linking step, API key prompt, second sign-in, or requirement to visit a separate NairaCloud dashboard.

## Unified architecture

- **Identity and tenancy:** one canonical user, workspace/organization, role, session, and authorization model. Map existing NairaCloud records to this identity model; do not create parallel customer accounts.
- **Application/API:** Deplogram's product API exposes a unified surface for projects, deployments, clusters, instances, networking, keys, billing, logs, metrics, and account operations.
- **Infrastructure domain:** integrate NairaCloud's existing cluster/instance lifecycle, scheduler, queue workers, node-agent protocol, Docker/Incus providers, security controls, and operational services. Preserve proven infrastructure behavior; do not replace it with a simplified mock.
- **Deployment domain:** integrate real source checkout, isolated build execution, artifact handling, target resolution, deployment lifecycle, logs, health checks, and rollback.
- **Frontend:** merge the NairaCloud infrastructure screens and Deplogram deployment experience into the Deplogram application navigation and design system. Reuse components where practical; do not iframe or link out to a second dashboard.
- **Billing:** one customer billing area and one identity. Preserve NairaCloud's authoritative compute billing and Paystack verification while making invoices, subscriptions, compute charges, and deployment charges visible in the unified interface.

## Internal service boundaries

The first release can be a modular monolith plus the existing worker and node-agent processes. "One platform" does not require forcing every process into one executable. It does require shared identity, shared authorization, coherent APIs, and one customer-facing application.

Keep infrastructure operations behind domain services. The browser must never talk directly to node agents, hosts, Docker, Incus, or privileged infrastructure endpoints.

## Deployment destinations

1. **Managed compute:** a customer selects or creates a cluster/instance within the unified Deplogram account. The platform provisions and operates it through the integrated NairaCloud infrastructure domain.
2. **External SSH:** a customer registers a server they control. Use pinned host keys, encrypted credentials, restricted deploy users, tenant-scoped authorization, and auditable connection/deployment actions.

These are target choices within one deployment workflow, not separate products or separate accounts.

## Migration and security requirements

- Define a canonical identity mapping before moving customer data or enabling production writes.
- Preserve existing users, workspace membership, roles, projects, instance ownership, billing history, and resource IDs.
- Resolve identity collisions explicitly; never merge accounts by email alone without a verified ownership process.
- Enforce workspace/tenant authorization in every API and worker operation.
- Preserve NairaCloud's node-agent HMAC authentication, queue boundaries, resource isolation, and host security controls.
- Keep secrets encrypted at rest, redact them from logs, and never expose infrastructure credentials to the browser.
- Make migrations idempotent, backed up, observable, and reversible.
- Do not switch production traffic or remove either platform's existing safeguards until parity and rollback are tested.

## Implementation status

The earlier customer-owned NairaCloud API-key linking approach is superseded and must not be treated as the final architecture. Any temporary adapter or account-linking code on the integration branch must be removed or replaced as the unified identity and infrastructure domains are merged.

The current project target selector is only a partial UI/API slice. It does not constitute a complete unified platform.

The deployment engine is not production-ready while build execution is simulated. Real GitHub checkout, isolated builds, artifact delivery, managed-compute execution, external SSH execution, streaming logs, runtime health, and rollback must be implemented and tested before claiming users can deploy production workloads.

## Delivery sequence

1. **Repository and domain audit:** map Deplogram and NairaCloud modules, schemas, queues, workers, auth, billing, APIs, frontend routes, and node-agent contracts. Identify duplicate concepts and choose canonical models.
2. **Unified identity and data model:** establish shared users/workspaces/roles and map existing NairaCloud ownership without losing records.
3. **Infrastructure backend integration:** bring cluster/instance lifecycle, scheduler, workers, networking, SSH-key management, billing, logs, metrics, and node-agent operations under the unified API and authorization layer.
4. **Frontend consolidation:** merge all required NairaCloud infrastructure screens into Deplogram navigation and shared UI. Remove account linking and second-dashboard assumptions.
5. **Real deployment engine:** implement source checkout, isolated build, artifact storage/delivery, managed compute and SSH runners, environment secrets, logs, health checks, cancellation, and rollback.
6. **Billing and operational parity:** verify payment, invoices, resource metering, quotas, alerts, backups, audit events, and support workflows.
7. **Migration, tests, and launch:** run unit/integration/security/e2e tests, migrate data in staging, validate rollback, then progressively move production traffic.

## What the repositories currently contain

### Deplogram

- Next.js 16 / React 19 frontend.
- NestJS 12 backend.
- Project and deployment concepts, deployment history, logs, metrics, environment-variable management, rollback UI/API contracts.
- PostgreSQL support is documented, but the README also describes an in-memory seeded store. Persistence and production readiness must be verified in code before migration.
- The README explicitly describes deployment execution as simulated with timers. Real build and runtime execution must be implemented and tested; the current UI/API contract must not be mistaken for a production deployment engine.

### NairaCloud

- NestJS control-plane API, BullMQ worker, Socket.IO gateway and Go node agent.
- Compute hosts managed through Docker or Incus.
- Instance lifecycle, resource allocation, node operations, billing and operational/security workflows.
- Paystack billing and Naira-denominated instance pricing.

The NairaCloud repository remains the source of truth for managed compute and host lifecycle. Deplogram remains the source of truth for the deployment product experience and project/deployment workflow until the integration deliberately moves a capability.

## Target architecture

```text
                         Deplogram web app
                                |
                       Unified product API
                                |
             +------------------+------------------+
             |                  |                  |
        Projects/Auth      Deployment service   Billing view
                                |
                         Target resolver
                         /             \
                        /               \
                 SSH adapter       NairaCloud adapter
                      |                  |
              Customer Linux host   NairaCloud control plane
                                         |
                                  Queue / scheduler
                                         |
                                     Node agent
                                         |
                                  Docker / Incus
```

The diagram is a logical boundary, not a mandate to split everything into microservices. Keep the initial implementation modular and reuse the existing NestJS applications where safe.

### Core responsibilities

- **Deplogram product layer:** accounts, projects, Git integration, deployment configuration, build/deployment history, logs, and deployment UX.
- **Deployment orchestrator:** validates a deployment request, resolves the selected target, creates an auditable deployment record, queues work, streams status/logs, and handles cancellation/rollback where supported.
- **SSH target adapter:** connects to customer-authorized external Linux servers using verified host keys and scoped deploy credentials.
- **NairaCloud target adapter:** requests compute through the NairaCloud control plane and uses its supported instance lifecycle and node-agent flow. Do not call node agents directly from the browser or expose host credentials to Deplogram.
- **NairaCloud infrastructure layer:** remains responsible for host scheduling, isolation, resource limits, node health, instance lifecycle, and managed-compute billing.
- **Shared product experience:** one account, project list, deployment history, notifications, and clear billing presentation.

## Deployment target contract

Every project must select an explicit target. The target type must be persisted and validated server-side.

### SSH target

Store a reference to a server connection, not a plaintext private key. Requirements:

- Accept only supported Linux targets and document prerequisites.
- Verify and pin the SSH host fingerprint; never silently accept a changed host key.
- Encrypt credentials at rest using a managed application key and support rotation/revocation.
- Prefer a dedicated, restricted deploy user; do not require root for routine deploys.
- Scope credentials to the selected project/server and enforce tenant ownership on every request.
- Record connection creation, credential rotation, deployment start/result, and revocation in the audit trail.
- Keep build execution isolated from the API process. Do not interpolate user-controlled values into shell commands.
- Provide explicit timeout, cancellation, retry, and cleanup behavior.

### Managed NairaCloud target

- Provision and operate compute only through authenticated, authorized NairaCloud control-plane interfaces.
- Reuse the existing NairaCloud instance/provider lifecycle instead of creating a second host scheduler.
- Persist the relationship between the Deplogram project, deployment, and NairaCloud resource IDs.
- Enforce resource quotas and tenant ownership at the control plane.
- Surface provisioning, deployment, runtime, and failure states consistently.
- Keep compute charges distinct from any Deplogram product/build charges. Never imply external SSH deployments incur NairaCloud compute charges.

## API boundary and integration strategy

Do not couple Deplogram to NairaCloud's internal database or directly share database tables. Use a versioned, authenticated service-to-service API contract.

The implemented NairaCloud adapter currently verifies linked customer credentials and supports the following account-scoped capabilities:

- list compute plans, SSH keys, and customer-owned instances;
- create a pending customer-owned instance using checkout billing;
- create a Paystack checkout session after an explicit customer action;
- verify target ownership and running state before binding an instance to a Deplogram project.

Instance lifecycle operations, payment-status reconciliation in Deplogram, deployment networking, and the build/deploy runner are not yet integrated.

Before implementing each operation, inspect the actual NairaCloud controller, DTO, authorization guard, worker, and agent path. Documentation alone is not proof that an endpoint is implemented or safe for this integration.

Use service credentials with least privilege, request IDs, idempotency keys for create/billing operations, bounded timeouts, and structured audit logs. Never put NairaCloud admin credentials or node-agent HMAC secrets in frontend variables.

### NairaCloud authentication finding

The current NairaCloud API accepts `nc_live_` API keys and authenticates each key as its owning NairaCloud user. `POST /v1/instances` uses that authenticated user for instance ownership and billing; `GET /v1/instances` lists that user's instances, and `GET /v1/instances/capacity/check` checks capacity for that account. API keys are created from the authenticated account's `/api-keys` endpoint and returned once. This means a single platform-owner API key must **not** be used for every Deplogram customer: it would centralize ownership and charges under the wrong account.

The linked-customer model is implemented for account-scoped API calls and the pending-instance checkout flow. It does not yet authorize Deplogram to run customer deployments on the instance. The integration must preserve these explicit ownership rules:

1. **Linked customer account (implemented first slice):** each Deplogram customer creates an API key in their own NairaCloud account, then links it to Deplogram. Deplogram verifies the key, stores it encrypted server-side, and uses it only for that customer's NairaCloud API calls. Customers can disconnect the link; account deletion removes the stored credential. Key rotation is performed by linking a replacement key and revoking the old key in NairaCloud.
2. **First-party delegated integration:** add a NairaCloud service identity/token with narrowly scoped, auditable customer delegation for instance provisioning and lifecycle operations. This is preferable long term and requires a corresponding NairaCloud API capability.

Do not treat the existing broad `nc_live_` key as a least-privilege service token. Do not store it in browser storage or return it after initial submission. Do not provision billable resources without a customer-initiated action and an explicit price/checkout step. The first implementation creates an unpaid pending instance using `payWith: 'checkout'`; the customer must separately open the verified Paystack checkout URL. NairaCloud remains authoritative for payment verification and provisioning status. A complete Deplogram deployment-to-instance link and runner are still required.

## Data model direction

This is a target model, not a migration script. Map it to the actual Deplogram schema before changing tables.

- `Project`: tenant/workspace owner, repository and branch, build/runtime configuration, and the selected NairaCloud deployment target (persisted as a JSONB field in Postgres and as a document field in MongoDB).
- `DeploymentTarget`: project owner, type (`ssh` or `nairacloud`), provider-specific resource reference, status and non-secret configuration.
- `ServerCredential`: encrypted secret material or secret-manager reference, fingerprint, scope, rotation/revocation metadata. Never return secret material from read APIs.
- `Deployment`: project, target, immutable source revision, status, timestamps, trigger, actor, and sanitized failure metadata.
- `DeploymentLog`: ordered, access-controlled log events with retention limits.
- `ManagedResourceLink`: Deplogram project/target to NairaCloud resource IDs and lifecycle state.
- `BillingReference`: provider transaction/resource references and idempotency metadata; no client-side balance authority.

All records must be tenant-scoped. Add database constraints and authorization tests, not only frontend filtering.

## Billing rules

- NairaCloud remains authoritative for managed compute usage and charges.
- External SSH deployment must not silently create NairaCloud compute charges.
- Any Deplogram build, deployment, or platform fee must be explicit before the customer confirms it.
- Verify Paystack transactions server-side; process webhooks idempotently and use transaction-safe accounting.
- Never provision billable resources solely because a browser redirect reports payment success.

## Security and reliability requirements

- Enforce tenant ownership at every API and background-job boundary.
- Keep secrets out of logs, error messages, analytics, and API responses.
- Validate repository input, build configuration, environment variables, target IDs, and resource requests.
- Treat application source code and build scripts as untrusted workloads.
- Isolate builds from control-plane credentials and other tenants' workloads.
- Apply outbound network restrictions and resource/time limits to build and runtime workloads.
- Use signed, short-lived service-to-service authentication and rotate credentials.
- Make provisioning/deployment jobs idempotent; retries must not create duplicate instances or charges.
- Define log retention, secret redaction, backup, restore, and incident-response procedures.
- Add tests for cross-tenant access, credential leakage, host-key changes, replayed requests, duplicate webhooks, and partial failures.

## Delivery plan

### Phase 0 — Repository and runtime audit

1. Trace Deplogram's actual auth/session, workspace, project, deployment, queue, database, Git provider, log and metrics implementations.
2. Trace NairaCloud's actual auth, instance APIs, worker jobs, provider adapters, node-agent protocol, billing and admin authorization.
3. Record which capabilities are implemented, simulated, incomplete, or production-only.
4. Identify the deployed services, environment variables, data stores and existing customers before any migration.
5. Produce an API contract and data mapping. No production data changes in this phase.

### Phase 1 — Deployment target foundation

1. Add a typed deployment-target model and migration with safe defaults for existing projects.
2. Add target selection and target-aware project settings to the Deplogram UI.
3. Add authorization, audit events, secret storage abstraction, and target status contracts.
4. Keep the existing deployment behavior available until the real runners pass tests.

### Phase 2 — External SSH deployments

1. Implement host verification and secure credential lifecycle.
2. Implement an isolated deploy runner with safe command execution, bounded resources and timeouts.
3. Implement build/deploy logs, status updates, cancellation and failure cleanup.
4. Test against disposable Linux hosts before enabling customer access.

### Phase 3 — NairaCloud managed deployments

1. Implement the service-to-service NairaCloud adapter against verified APIs.
2. Add managed resource provisioning and project/resource linkage.
3. Connect the deployment runner to the provisioned target without exposing node credentials.
4. Integrate usage, billing references, monitoring and lifecycle handling.
5. Test quota enforcement, duplicate requests, failed provisioning and cleanup.

### Phase 4 — Unified product experience and rollout

1. Present both targets in one project/deployment workflow.
2. Unify logs, status, notifications and activity history.
3. Make billing separation and customer consent clear.
4. Roll out behind feature flags to internal projects first.
5. Migrate existing projects incrementally with backups, reconciliation and rollback plans.

## Non-goals for the first integration

- Rewriting both applications into a new framework.
- Replacing NairaCloud's scheduler or node agent.
- Giving Deplogram direct access to compute hosts or node-agent secrets.
- Introducing Kubernetes, a new VM hypervisor, or a new billing provider as part of this integration.
- Destructive database consolidation before schemas, customers and production data have been mapped.

## Acceptance criteria for the first production release

- A customer can create a project and choose SSH or managed NairaCloud compute.
- The selected target is enforced by the backend, not trusted from the browser.
- A deployment runs on the selected target and exposes accurate build/runtime status and logs.
- Customers cannot access another tenant's projects, targets, credentials, deployments or logs.
- SSH host identity is verified and credentials are encrypted, scoped and revocable.
- Managed compute operations go through NairaCloud's authorized control plane.
- Retries do not duplicate deployments, resources or charges.
- Billing clearly distinguishes NairaCloud compute from any Deplogram fees.
- Existing Deplogram projects and NairaCloud customers remain intact through staged rollout and rollback.
- Automated tests cover authorization, security boundaries, failure paths and billing idempotency.
