# Runtime provisioning on account creation

Deplogram deployments used to install their language runtime on the first
deploy. That made the first deployment slow and fragile: Ubuntu 24.04 ships
Node 18, while Next.js 16 needs Node 20.9+, so a deploy-time `apt install nodejs`
produced an unusable runtime.

This change pre-installs the supported runtimes into a workspace's NairaCloud
cluster **when the account is created** (and on any later allocation), so a
deployment finds Node.js already present instead of installing it.

## What gets installed

| Runtime | Source | Why |
| --- | --- | --- |
| Node.js 22 LTS + npm + corepack | NodeSource `setup_22.x` | Next.js 16 / Vite / Node apps; distro Node 18 is too old |
| Python 3, pip, venv, dev headers | Ubuntu packages | Python build commands use `pip install` |
| Go | Ubuntu `golang-go` | Go projects |
| PHP CLI + composer | Ubuntu packages | PHP projects |
| build-essential, pkg-config, git, curl, unzip, xz-utils | Ubuntu packages | Native modules, source builds |

The bootstrap also writes `/etc/pip.conf` with
`break-system-packages = true`, because Deplogram's detected Python build
command is a plain `pip install` and Ubuntu marks the system Python as
externally managed (PEP 668).

## Flow

1. **Sign-up** — `POST /v1/auth/sign-up` creates the account and starts
   `FreeTierAllocationService.allocate(...)` in the background, so the HTTP
   response is not blocked by cluster provisioning.
2. **Allocation** — `allocate` finds or provisions the workspace's shared
   NairaCloud cluster.
3. **Warm-up** — allocation calls `withRuntimeWarmup(...)`, which starts
   `ensureRuntimes(...)` without awaiting it. The user keeps working while the
   toolchain installs.
4. **Execution** — `ensureRuntimes` waits for the cluster to be `running`, then
   runs the bootstrap script inside the guest through the existing NairaCloud
   platform exec API (`execInstanceStart` / `execInstanceLogs`). No new
   control-plane endpoint is required.
5. **Idempotency** — the script writes a version marker to
   `/opt/nairacloud/.deplogram-runtimes`. A later allocation sees the matching
   version and exits immediately. Concurrent calls in one API process share a
   single in-flight promise.
6. **Deployment deferral** — while a warm-up is still running,
   `NairaCloudDeploymentService` returns `PROVISIONING` instead of submitting the
   deployment, so its installer cannot race `apt`/`dpkg`. The deployment queue
   retries automatically once warm-up settles.

## Files to edit (already changed in this repo)

### New files

| File | Purpose |
| --- | --- |
| `backend/src/deplogram/infrastructure/runtime-bootstrap.ts` | The bootstrap shell script, version marker, command wrapper, timeout constants, and `DEPLOGRAM_RUNTIME_BOOTSTRAP` toggle. |
| `backend/src/deplogram/infrastructure/runtime-bootstrap.spec.ts` | Tests that the script installs every supported runtime, uses Node 22, is idempotent, and remote execution is quoted correctly. |
| `backend/src/deplogram/infrastructure/free-tier-allocation.service.spec.ts` | Tests that warm-up waits for `running`, coalesces concurrent requests, tolerates failure, and skips failed clusters. |

### Modified files

| File | Change |
| --- | --- |
| `backend/src/deplogram/infrastructure/free-tier-allocation.service.ts` | `allocate` now calls `withRuntimeWarmup` for existing and newly provisioned clusters. Adds `ensureRuntimes`, `waitForRuntimes`, and `runtimeWarmupPending`, with in-memory coalescing and status/log polling. |
| `backend/src/deplogram/infrastructure/nairacloud-deployment.service.ts` | Defers deployment submission while `runtimeWarmupPending(workspaceId, instanceId)` is true. |
| `backend/src/deplogram/infrastructure/nairacloud-deployment.service.spec.ts` | Mock gains `runtimeWarmupPending: () => false`. |
| `backend/.env.example` | Documents `DEPLOGRAM_RUNTIME_BOOTSTRAP`. |

No database schema, API contract, or frontend change is required. The sign-up
response is unchanged.

## Configuration

```bash
# Default: enabled. Set to false to skip the guest-side warm-up.
DEPLOGRAM_RUNTIME_BOOTSTRAP=true
```

Timeouts are defined in `runtime-bootstrap.ts`:

- `RUNTIME_BOOTSTRAP_TIMEOUT_MS` — 15 minutes per install (cold apt cache and
  NodeSource download can take several minutes).
- `RUNTIME_STATUS_POLL_MS` — 5 seconds while waiting for the cluster to boot.
- `RUNTIME_LOG_POLL_MS` — 2 seconds while tailing exec logs.

Warm-up failures are logged as warnings and never block account creation or
allocation. The deployment path keeps its on-demand installer as a fallback.

## Deploying this change

1. Rebuild and restart the API:

   ```bash
   cd backend
   npm run build
   systemctl restart deplogram-api
   ```

2. Create a new account (or force a new allocation) and watch the API log for:

   ```
   [FreeTierAllocationService] Runtime toolchain ready for workspace ... cluster ...
   ```

3. Inside the cluster, verify the toolchain:

   ```bash
   node --version    # v22.x
   npm --version
   python3 --version
   go version
   php --version
   cat /opt/nairacloud/.deplogram-runtimes   # 1
   ```

## Important limitations

- **Existing clusters** provisioned before this change never ran the warm-up.
  They keep using NairaCloud's deploy-time installer until allocation runs
  again for that workspace (for example the next project creation) or the
  marker script is run manually.
- **API restarts** clear the in-memory `runtimeReady`/`runtimeWarmups` state.
  The guest-side version marker still makes the next run a fast no-op, but a
  deployment submitted immediately after a restart may not see a pending
  warm-up.
- **Production NairaCloud** runs from `/root/nairacloud`. Until the vendored
  control-plane fixes (for example the rate-card fix in
  `backend/nairacloud/...`) are mirrored there, the live API runs the older
  code. Mirror the relevant changes when edits outside `/root/deplogram` are
  allowed.
- The warm-up uses the existing platform exec API, so the NairaCloud node agent
  must be reachable and the instance must be `running`. A `FAILED` or
  `DELETING` cluster is skipped.

## Verification commands

```bash
cd backend
npx vitest run src/deplogram/infrastructure/
npm test
npm run build
npm run lint
```
