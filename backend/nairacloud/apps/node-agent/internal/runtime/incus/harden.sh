#!/usr/bin/env bash
# NairaCloud host hardening for secure controlled (Incus) nodes.
# Idempotent. Safe to re-run. Always allows OpenSSH before enabling UFW.
set -euo pipefail

log() { echo "[harden $(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }
fail() { echo "[harden ERROR] $*" >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive

log "Installing ufw fail2ban unattended-upgrades..."
apt-get update -qq
apt-get install -y --no-install-recommends ufw fail2ban unattended-upgrades apt-listchanges sudo python3 golang-go curl

# --- Node.js 22 LTS (host toolchain) ---
# Ubuntu's nodejs package is old (Node 12/14). Use NodeSource for current LTS.
if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; then
  log "Installing Node.js 22 LTS on host..."
  if curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource-setup.sh 2>/dev/null; then
    bash /tmp/nodesource-setup.sh 2>/dev/null && \
      apt-get install -y -qq --no-install-recommends nodejs 2>/dev/null || \
      warn "NodeSource install failed; falling back to Ubuntu nodejs package"
    rm -f /tmp/nodesource-setup.sh
  fi
  if ! command -v node >/dev/null 2>&1; then
    apt-get install -y --no-install-recommends nodejs npm 2>/dev/null || warn "Ubuntu nodejs package install failed"
  fi
fi
command -v node >/dev/null 2>&1 && log "Host Node.js: $(node --version)" || warn "Node.js not available on host"

# --- UFW: allow SSH first, then web, then enable ---
log "Configuring UFW (22/80/443 only by default)..."
ufw --force reset >/dev/null 2>&1 || true
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
# Noninteractive enable
echo "y" | ufw enable >/dev/null
ufw status | head -20

# --- Fail2Ban ---
log "Enabling fail2ban..."
systemctl enable --now fail2ban >/dev/null 2>&1 || service fail2ban start || true
# Stock sshd jail is enough for MVP; ensure jail.local exists so upgrades keep it.
if [ ! -f /etc/fail2ban/jail.local ]; then
  cat >/etc/fail2ban/jail.local <<'EOF'
[DEFAULT]
bantime = 1h
findtime = 10m
maxretry = 5

[sshd]
enabled = true
EOF
  systemctl restart fail2ban >/dev/null 2>&1 || true
fi

# --- Host SSH: key-only, no password authentication ---
log "Hardening host SSH (key-only, no password auth)..."
if [ -f /etc/ssh/sshd_config ]; then
  sed -i -E 's/^#?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config || true
  sed -i -E 's/^#?PermitRootLogin.*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config || true
  sed -i -E 's/^#?PubkeyAuthentication.*/PubkeyAuthentication yes/' /etc/ssh/sshd_config || true
fi
mkdir -p /etc/ssh/sshd_config.d
cat > /etc/ssh/sshd_config.d/99-nairacloud-host.conf <<'EOF'
PasswordAuthentication no
PermitRootLogin prohibit-password
PubkeyAuthentication yes
KbdInteractiveAuthentication no
UsePAM yes
MaxAuthTries 4
LoginGraceTime 20
EOF
systemctl restart ssh >/dev/null 2>&1 || service ssh restart >/dev/null 2>&1 || systemctl restart sshd >/dev/null 2>&1 || true

# --- Unattended upgrades ---
log "Enabling unattended-upgrades..."
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
# Prefer security pocket; keep the stock 50unattended-upgrades if present.
if [ -f /etc/apt/apt.conf.d/50unattended-upgrades ]; then
  sed -i 's#//\s*"\${distro_id}:\${distro_codename}-security";"#"${distro_id}:${distro_codename}-security";#' \
    /etc/apt/apt.conf.d/50unattended-upgrades || true
fi
systemctl enable unattended-upgrades >/dev/null 2>&1 || true
systemctl start unattended-upgrades >/dev/null 2>&1 || true

# Stamp for operators / watchdog
mkdir -p /var/lib/nairacloud
echo "hardened" >/var/lib/nairacloud/host-hardening

log "Host hardening complete."
