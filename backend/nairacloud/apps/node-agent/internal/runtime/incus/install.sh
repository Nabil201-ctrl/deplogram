#!/usr/bin/env bash
# NairaCloud Incus stack installer for secure controlled nodes.
# Requires Ubuntu 22.04 or 24.04 LTS. Idempotent.
set -euo pipefail

log() { echo "[incus-install $(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }
fail() { echo "[incus-install ERROR] $*" >&2; exit 1; }
warn() { echo "[incus-install WARN] $*" >&2; }

export DEBIAN_FRONTEND=noninteractive

assert_ubuntu_lts() {
  # shellcheck disable=SC1091
  . /etc/os-release
  [ "${ID:-}" = "ubuntu" ] || fail "Incus nodes require Ubuntu (got ID=${ID:-unknown})"
  case "${VERSION_ID:-}" in
    22.04|24.04) log "Host OS OK: Ubuntu ${VERSION_ID} LTS" ;;
    *)
      fail "Incus nodes require Ubuntu 22.04 or 24.04 LTS (got ${VERSION_ID:-unknown}). Do not use 25.x beta for public nodes."
      ;;
  esac
}

install_incus_pkg() {
  if command -v incus >/dev/null 2>&1; then
    log "incus already installed: $(incus version 2>/dev/null | head -1 || echo ok)"
    return 0
  fi

  log "Installing Incus..."
  apt-get update -qq
  # Ubuntu 24.04 ships incus in universe; 22.04 often needs Zabbly.
  if apt-cache show incus >/dev/null 2>&1; then
    apt-get install -y --no-install-recommends incus incus-client || true
  fi

  if ! command -v incus >/dev/null 2>&1; then
    log "Installing Incus from Zabbly packages..."
    apt-get install -y --no-install-recommends curl ca-certificates gnupg
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://pkgs.zabbly.com/key.asc -o /etc/apt/keyrings/zabbly.asc
    chmod a+r /etc/apt/keyrings/zabbly.asc
    # shellcheck disable=SC1091
    . /etc/os-release
    cat >/etc/apt/sources.list.d/zabbly-incus-stable.sources <<EOF
Enabled: yes
Types: deb
URIs: https://pkgs.zabbly.com/incus/stable
Suites: ${VERSION_CODENAME}
Components: main
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/zabbly.asc
EOF
    apt-get update -qq
    apt-get install -y incus
  fi

  command -v incus >/dev/null 2>&1 || fail "incus binary missing after install"
  systemctl enable --now incus >/dev/null 2>&1 || systemctl enable --now incus.service >/dev/null 2>&1 || true
  # Fresh installs need the daemon socket; wait briefly.
  for _ in $(seq 1 30); do
    if incus info >/dev/null 2>&1; then break; fi
    sleep 1
  done
  incus info >/dev/null 2>&1 || fail "incus daemon not reachable after install"
}

ensure_storage() {
  if incus storage show default >/dev/null 2>&1; then
    log "Storage pool 'default' already exists"
    return 0
  fi

  log "Creating storage pool 'default' (ZFS preferred)..."
  apt-get install -y --no-install-recommends zfsutils-linux || warn "zfsutils-linux install failed; will try dir pool"

  # Prefer a loop-backed ZFS pool sized for multi-tenant disks. 100G loop is a
  # reasonable default on small VPS hosts; operators can replace with a real disk.
  if command -v zfs >/dev/null 2>&1; then
    if incus storage create default zfs --target "" 2>/dev/null \
      || incus storage create default zfs source="" size=100GiB 2>/dev/null \
      || incus admin init --storage-backend=zfs --storage-create-loop=100 --storage-pool=default --auto 2>/dev/null; then
      log "Created ZFS storage pool 'default'"
      return 0
    fi
    warn "ZFS pool create failed — falling back to dir"
  fi

  if ! incus storage show default >/dev/null 2>&1; then
    # dir pool: works everywhere; disk limits still applied via Incus volume size
    # but thin provisioning/quota strength is weaker than ZFS.
    if incus info >/dev/null 2>&1 && ! incus network list >/dev/null 2>&1; then
      :
    fi
    if ! incus storage list >/dev/null 2>&1; then
      incus admin init --storage-backend=dir --storage-pool=default --auto || \
        incus storage create default dir || fail "could not create dir storage pool"
    else
      incus storage create default dir || fail "could not create dir storage pool"
    fi
    warn "Using dir storage pool (install zfsutils-linux + free disk for stronger quotas)"
  fi
}

ensure_network() {
  if incus network show incusbr0 >/dev/null 2>&1; then
    log "Network incusbr0 present"
    return 0
  fi
  # admin init --auto usually creates the bridge; create if missing.
  if ! incus network list >/dev/null 2>&1; then
    incus admin init --auto || true
  fi
  if ! incus network show incusbr0 >/dev/null 2>&1; then
    incus network create incusbr0 || warn "could not create incusbr0 (may already be managed)"
  fi
}

pull_images() {
  log "Pulling Ubuntu LTS images..."
  # Incus image server aliases
  for img in ubuntu/22.04 ubuntu/24.04; do
    if incus image list "images:${img}" --format csv 2>/dev/null | grep -q .; then
      log "Image images:${img} already cached"
      continue
    fi
    # Prefer copy into local store so launch is offline-tolerant.
    incus image copy "images:${img}" local: --copy-aliases --auto-update || \
      warn "Failed to pre-copy ${img} (launch will pull on demand)"
  done
}

stamp_runtime() {
  mkdir -p /var/lib/nairacloud
  echo "incus" >/var/lib/nairacloud/runtime
  chmod 644 /var/lib/nairacloud/runtime
  log "Wrote /var/lib/nairacloud/runtime=incus"
}

main() {
  assert_ubuntu_lts
  install_incus_pkg
  # Initialize if never done (creates default profile + bridge when possible).
  if ! incus profile show default >/dev/null 2>&1; then
    log "Initializing Incus..."
    incus admin init --auto || true
  fi
  ensure_storage
  ensure_network
  pull_images
  stamp_runtime
  log "Incus stack ready. storage=$(incus storage list --format csv 2>/dev/null | head -3 || echo '?')"
}

main "$@"
