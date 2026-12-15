# Deployment scheduling and prepared images

## Shared instances
A release blocked by another release on the same instance relinquishes its BullMQ
worker slot and returns to the delayed queue for 3–6 seconds, with jitter.
These transitions do not consume a normal failed build attempt. The existing
MongoDB compare-and-set lock remains the authority for activation. Different
instances can make progress while a release is waiting; strict FIFO across
projects and tenant-level admission quotas are not implemented.

A quarantined route must still be recovered by an operator. In the bundled
Deplogram worker, releases waiting behind a quarantined lock remain queued;
the scheduler does not clear the lock or automatically replay side effects.
Watch the age of delayed jobs and investigate unusually old releases.

## Prepared Incus images
The operator can configure a fresh, trusted local Incus image on each compute
node with the node-agent environment settings:
- INCUS_IMAGE_UBUNTU_2404=nc-prepared-2404
- INCUS_IMAGE_UBUNTU_2204=nc-prepared-2204

These are optional; existing operator image references remain supported and
stock Ubuntu images are the fallback when no override is configured. Docker
image configuration is unchanged. The override must refer to an existing
image on that node. Never set it to a tenant-created image or an image copied
from a live customer instance. Build from a verified base and keep the image
updated. Before publishing, remove all tenant/application data, credentials,
SSH keys, logs, cloud-init instance state, machine identity and package caches.
Keep SSH inaccessible until guest-specific credentials are established.

Prepare the image with openssh-server, ca-certificates and curl installed (and,
where appropriate for the build runtime, Node.js/npm). Provisioning checks
package state and skips apt only when the three required packages are installed.
Missing or unconfigured packages fall back to apt. Guest SSH host keys are
regenerated and the previous authorized_keys file is removed during bootstrap.
CPU, memory, storage and route checks are not removed.

Validate the image on a staging node before configuring production: create two
new guests with different workspace keys, confirm distinct host fingerprints
and no inherited app/user data, confirm caps and egress policy, then run deploy
and rollback tests. Measure cold guest provisioning and warm release activation
separately. This is prepared-image support, not a running prewarmed guest pool;
it has not been activated on any production node.
