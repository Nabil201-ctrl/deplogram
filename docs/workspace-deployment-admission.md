# Fair deployment capacity across workspaces

The release worker admits at most two concurrent deployments per workspace by
default. It derives the owner from the target instance read from MongoDB
(`workspaceId`, or legacy `userId`, or the partner as a conservative fallback),
scoped to the partner. The limit applies across worker replicas sharing the same
MongoDB database, not just to each individual worker. Queue-supplied tenant
identity cannot bypass it.

An occupied workspace returns its release job to BullMQ's delayed queue for a
random 5–10 seconds without consuming a failure attempt or waiting in an active
worker slot. The existing per-instance lock remains in place. This policy
limits concurrently executing release deployments; it does not rate-limit
submissions or provide strict round-robin fairness, and does not cap legacy
build jobs, running applications, or VM CPU/RAM usage.

## Rollout

- Set `BUILD_WORKSPACE_CONCURRENCY` to an integer from 1–20 (default 2).
  Set the same value on all API and worker replicas. Use a controlled restart
  of all workers when changing the limit; mixed versions/configurations do not
  enforce one consistent cap.
- Keep the existing worker/global build concurrency settings within the
  measured capacity of the infrastructure. Per-workspace admission is not a
  substitute for a global cap or compute resource limits.
- MongoDB creates the `deplogramReleaseAdmissionSlots` collection and a TTL
  index during service startup. Workers must have read/write and index
  creation permissions in the configured database. Each held slot is renewed
  every 30 seconds and expires after five minutes if not renewed. Completed
  jobs release their slot conditionally using their unique lease token.
- Monitor worker warning logs for admission renewal/release failures, MongoDB
  latency, queue wait time, and active releases per workspace. Keep node clocks
  synchronized. This is an admission lease, not a fencing mechanism: a worker
  suspended or partitioned for longer than the expiry might continue its
  deployment after the slot is reclaimed. The existing per-instance activation
  protection still applies; this is not a hard safety guarantee under partitions.
- On a staging environment with at least three eligible instances and
  sufficient global concurrency, submit at least three deployments belonging
  to one workspace and one belonging to another. Confirm the first workspace
  never exceeds two simultaneously active releases in normal operation,
  the other workspace can deploy, delayed jobs retain their retry budget, and
  all releases eventually complete. Repeat with two build-worker replicas and
  terminate a worker to validate slot expiry. Measure end-to-end P50/P95
  deployment duration and queue wait separately.

No production configuration change is required to use the default after rollout.
