#!/bin/bash
# NairaCloud Host Provisioning Script
#
# Sets up the production host infrastructure stack:
#   1. Removes Docker (no more Docker on the host)
#   2. Installs Incus + ZFS storage pool
#   3. Configures UFW (22/80/443 only) + Fail2Ban
#   4. Installs Falco + eBPF (host IDS)
#   5. Installs host watchdog (auto-stops Incus container on CRITICAL)
#   6. Enables unattended-upgrades
#   7. AppArmor (already on Ubuntu by default)
#
# Run as root on the control-plane VPS.
# Usage: curl -sSL ... | bash   or   ./scripts/host-setup.sh
#
set -euo pipefail

[ "$EUID" -eq 0 ] || { echo "must run as root"; exit 1; }

log() { echo "[host-setup] $*"; }

# ---------------------------------------------------------------------------
# 0. Preflight: confirm Ubuntu 24.04 LTS
# ---------------------------------------------------------------------------
. /etc/os-release
if [ "$VERSION_ID" != "24.04" ]; then
    log "WARN: expected Ubuntu 24.04 LTS, found $PRETTY_NAME"
fi
log "OS: $PRETTY_NAME ($(uname -r))"

# ---------------------------------------------------------------------------
# 0.5 Standard toolkit on every host (sudo, nodejs, python3, golang, curl)
# ---------------------------------------------------------------------------
log "Installing standard toolkit..."
DEBIAN_FRONTEND=noninteractive apt-get update -qq 2>&1 | tail -1
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends sudo python3 python3-pip golang-go curl ca-certificates libatomic1 build-essential 2>&1 | tail -3

# --- Node.js 22 LTS (host toolchain) ---
# Ubuntu's nodejs package is old. Use NodeSource for current LTS.
if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; then
  log "Installing Node.js 22 LTS on host..."
  if curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource-setup.sh 2>/dev/null; then
    bash /tmp/nodesource-setup.sh 2>/dev/null && \
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends nodejs 2>&1 | tail -3 || \
      warn "NodeSource install failed; falling back to Ubuntu nodejs package"
    rm -f /tmp/nodesource-setup.sh
  fi
  if ! command -v node >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends nodejs npm 2>&1 | tail -3 || warn "Ubuntu nodejs package install failed"
  fi
fi
command -v node >/dev/null 2>&1 && log "Host Node.js: $(node --version)" || warn "Node.js not available on host"
log "Toolkit: $(command -v sudo) $(command -v node) $(command -v python3) $(command -v go) $(command -v curl)"

# ---------------------------------------------------------------------------
# 0.6 Swap: 512MB instance plans need headroom for npm/MySQL.
# ---------------------------------------------------------------------------
log "Ensuring 2G swap..."
if ! swapon --show=NAME --noheadings 2>/dev/null | awk '{print $1}' | grep -qx /swapfile; then
    if [ ! -f /swapfile ]; then
        fallocate -l 2G /swapfile 2>/dev/null \
            || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
        chmod 600 /swapfile
        mkswap /swapfile >/dev/null
    fi
    swapon /swapfile
fi
grep -qE '^/swapfile[[:space:]]' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
log "Swap: $(free -h | awk '/^Swap:/{print $2}')"

# ---------------------------------------------------------------------------
# 1. Remove Docker (no more Docker on the host)
# ---------------------------------------------------------------------------
log "Removing Docker..."
systemctl stop docker docker.socket containerd 2>/dev/null || true
systemctl disable docker docker.socket containerd 2>/dev/null || true
apt-get purge -y docker-ce docker-ce-cli docker-buildx-plugin docker-compose-plugin \
    docker-ce-rootless-extras docker.io containerd.io 2>/dev/null || true
apt-get autoremove -y 2>/dev/null || true
log "Docker removed"

# ---------------------------------------------------------------------------
# 2. Install Incus + ZFS utilities
# ---------------------------------------------------------------------------
log "Installing Incus + ZFS..."
DEBIAN_FRONTEND=noninteractive apt-get install -y incus zfsutils-linux 2>&1 | tail -3

# Initialize Incus with preseed (ZFS pool, incusbr0 network)
if ! incus storage list 2>/dev/null | grep -q default; then
    log "Initializing Incus (ZFS storage pool + incusbr0)..."
    incus admin init --preseed < /root/nairacloud/backend/deploy/incus/preseed.yaml
fi
log "Incus ready: $(incus storage list 2>/dev/null | awk '/default/{print $2}') pool, $(incus network list 2>/dev/null | awk '/incusbr0/{print $2}') network"

# ---------------------------------------------------------------------------
# 3. Firewall: UFW (22/80/443 only) + Fail2Ban
# ---------------------------------------------------------------------------
log "Configuring UFW + Fail2Ban..."
DEBIAN_FRONTEND=noninteractive apt-get install -y ufw fail2ban 2>&1 | tail -3

ufw --force reset 2>/dev/null || true
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow in on incusbr0 2>/dev/null || true
ufw allow out on incusbr0 2>/dev/null || true
ufw allow in on lo 2>/dev/null || true
ufw allow out on lo 2>/dev/null || true
echo "y" | ufw enable 2>/dev/null || true
log "UFW active: $(ufw status 2>/dev/null | grep -cE '22/tcp|80/tcp|443/tcp') public ports open"

# Fail2Ban SSH jail
cp /root/nairacloud/backend/deploy/fail2ban/jail.local /etc/fail2ban/jail.local
systemctl enable fail2ban 2>/dev/null || true
systemctl restart fail2ban 2>/dev/null || true
log "Fail2Ban: $(fail2ban-client status 2>/dev/null | grep -c jail) jail(s)"

# ---------------------------------------------------------------------------
# 4. Falco + eBPF (host IDS)
# ---------------------------------------------------------------------------
log "Installing Falco..."
if ! command -v falco >/dev/null 2>&1; then
    curl -fsSL https://falco.org/repo/falcosecurity-packages.asc \
        | gpg --batch --yes --dearmor -o /usr/share/keyrings/falco-archive-keyring.gpg
    echo "deb [signed-by=/usr/share/keyrings/falco-archive-keyring.gpg] https://download.falco.org/packages/deb stable main" \
        > /etc/apt/sources.list.d/falcosecurity.list
    DEBIAN_FRONTEND=noninteractive apt-get update -qq 2>&1 | tail -1
    DEBIAN_FRONTEND=noninteractive apt-get install -y falco 2>&1 | tail -3
fi

# Disable package units; use our NairaCloud units instead
systemctl disable --now falco falco-modern-bpf falco-bpf falco-kmod falco-custom \
    falcoctl-artifact-follow 2>/dev/null || true
rm -f /etc/systemd/system/falco.service

mkdir -p /opt/nairacloud/falco /run/falco /var/log/falco /var/lib/nairacloud/quarantine /run/nairacloud
cp /root/nairacloud/backend/deploy/falco/falco.yaml /opt/nairacloud/falco/falco.yaml
cp /root/nairacloud/backend/apps/node-agent/internal/runtime/falco/nairacloud-rules.yaml \
    /opt/nairacloud/falco/nairacloud-rules.yaml
cp /root/nairacloud/backend/deploy/falco/logrotate.conf /etc/logrotate.d/falco

# Watchdog env (HMAC secret must match backend AGENT_HMAC_SECRET)
cat > /var/lib/nairacloud/watchdog.env <<ENVEOF
NODE_ID=host-$(hostname -s)
NAIRACLOUD_API_URL=https://api.nairacloud.xyz
NAIRACLOUD_HMAC_SECRET=${AGENT_HMAC_SECRET:?set AGENT_HMAC_SECRET (from backend/.env) — the node watchdog must share the control-plane secret}
NAIRACLOUD_MFA_SECRET=${NAIRACLOUD_MFA_SECRET:?set NAIRACLOUD_MFA_SECRET to a base32 TOTP seed}
ENVEOF
chmod 600 /var/lib/nairacloud/watchdog.env

# Watchdog script + systemd units
cp /root/nairacloud/backend/deploy/systemd/nairacloud-host-watchdog.sh \
    /opt/nairacloud/falco/nairacloud-host-watchdog.sh
chmod +x /opt/nairacloud/falco/nairacloud-host-watchdog.sh

cp /root/nairacloud/backend/deploy/systemd/nairacloud-falco.service \
    /etc/systemd/system/falco.service
cp /root/nairacloud/backend/deploy/systemd/nairacloud-watchdog.service \
    /etc/systemd/system/nairacloud-watchdog.service

systemctl daemon-reload
systemctl enable falco nairacloud-watchdog
systemctl start falco
sleep 3
systemctl start nairacloud-watchdog
log "Falco: $(systemctl is-active falco) | Watchdog: $(systemctl is-active nairacloud-watchdog)"

# ---------------------------------------------------------------------------
# 5. Kernel hardening: unattended-upgrades (AppArmor already on)
# ---------------------------------------------------------------------------
log "Ensuring unattended-upgrades..."
DEBIAN_FRONTEND=noninteractive apt-get install -y unattended-upgrades 2>&1 | tail -2
dpkg-reconfigure -f noninteractive unattended-upgrades 2>/dev/null || true
log "unattended-upgrades: $(systemctl is-enabled unattended-upgrades)"

# ---------------------------------------------------------------------------
# Done
# ---------------------------------------------------------------------------
log "=== Host provisioning complete ==="
log "Verify: ufw status verbose | fail2ban-client status | incus list | systemctl status falco nairacloud-watchdog"
