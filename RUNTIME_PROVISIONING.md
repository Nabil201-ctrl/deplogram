# Cluster runtime provisioning

Deplogram deployments used to install their language runtime on the first
deploy. That made the first deployment slow and fragile: Ubuntu 24.04 ships
Node 18, while Next.js 16 needs Node 20.9+, so a deploy-time `apt install nodejs`
produced an unusable runtime.

Managed NairaCloud guests provision the supported runtimes before builds.
Deplogram also prepares the workspace cluster on allocation and checks an
existing target before submitting deployments.

## What gets installed

| Runtime | Source | Why |
| --- | --- | --- |
| Node.js 22 LTS and npm | NodeSource `setup_22.x` | Next.js, Vite, and other Node.js apps |
| Python 3, pip, venv, dev headers | Ubuntu packages | Python build commands use `pip install` |
| Go | Ubuntu `golang-go` | Go projects |
| PHP CLI + composer | Ubuntu packages | PHP projects |
| Ruby | Ubuntu packages | Ruby projects |
| build-essential, pkg-config, git, curl, unzip, xz-utils | Ubuntu packages | Native modules, source builds |

The bootstrap also writes `/etc/pip.conf` with
`break-system-packages = true`, because Deplogram's detected Python build
command is a plain `pip install` and Ubuntu marks the system Python as
externally managed (PEP 668).

## Guest images

NairaCloud's managed Ubuntu and Debian Docker images bake in Node.js 22, npm,
Python and pip, Go, PHP and Composer, and Ruby. Incus installs the same
toolchain during guest creation before returning the instance as ready. This
requires deploying the updated node agent and regenerating Docker bootstrap
images on compute nodes that still have the older tags.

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
   `/opt/nairacloud/.deplogram-runtimes` after checking the actual executables.
   A guest that already has the tools skips the package manager. Concurrent
   calls in one API process share a promise, and a guest-side lock serializes
   attempts from different processes.
6. **Deployment deferral** — the deployment service also starts warm-up for
   an existing, explicitly selected target. It returns `PROVISIONING` while
   preparation runs. The deployment queue retries submission after warm-up.
   A failed warm-up backs off for one minute so the deployment fallback can
   run instead of starting another package install in a loop.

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
| `backend/src/deplogram/infrastructure/nairacloud-deployment.service.ts` | Calls `prepareRuntimes(workspaceId, instanceId)` and defers submission while preparation is active. |
| `backend/nairacloud/apps/node-agent/internal/runtime/incus/guest-runtimes.sh` | Installs the shared runtime packages in managed Docker images and during Incus guest creation. |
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

1. Deploy the updated NairaCloud node agent on Incus nodes. Rebuild the managed
   Ubuntu 22.04, Ubuntu 24.04, and Debian 12 bootstrap image tags on Docker nodes
   using the updated node onboarding image builder.

2. Rebuild and restart the API:

   ```bash
   cd backend
   npm run build
   systemctl restart deplogram-api
   ```

3. Create a new account (or force a new allocation) and watch the API log for:

   ```
   [FreeTierAllocationService] Runtime toolchain ready for workspace ... cluster ...
   ```

4. Inside the cluster, verify the toolchain:

   ```bash
   node --version    # v22.x
   npm --version
   python3 --version
   python3 -m pip --version
   go version
   php --version
   composer --version
   ruby --version
   cat /opt/nairacloud/.deplogram-runtimes   # 2 after Deplogram warm-up
   ```

## Important limitations

- **Existing Debian/Ubuntu clusters** use the guest-side check before deployment
  without requiring a rebuild. A missing toolchain is installed once.
- **API restarts** clear the in-memory cache. The existing guest installation
  is checked again and reused.
- **Other distributions and custom images** need their own package setup. The
  managed runtime package set targets Debian and Ubuntu guests.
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
