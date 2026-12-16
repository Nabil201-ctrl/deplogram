#!/usr/bin/env bash
# Install the standard build toolchain inside Debian/Ubuntu guests.
# Idempotent: safe to re-run. Never blocks deployment — if runtime install
# fails, logs a warning and exits 0 so the deployment proceeds and the
# project's installCommand handles any missing runtime as a fallback.
set -uo pipefail
export DEBIAN_FRONTEND=noninteractive

log() { echo "[guest-runtimes] $*"; }
warn() { echo "[guest-runtimes WARN] $*" >&2; }

log "Checking runtime toolchain..."

# Clear any corrupted apt cache and refresh package lists.
apt-get -o DPkg::Lock::Timeout=180 -o Acquire::Retries=3 update -qq 2>&1 | tail -1 || warn "apt-get update failed; cached packages may be stale"

apt-get -o DPkg::Lock::Timeout=180 install -y -qq --no-install-recommends \
  ca-certificates curl git gnupg unzip xz-utils build-essential pkg-config libatomic1 \
  python3 python3-dev python3-pip python3-venv \
  golang-go php-cli php-curl php-mbstring php-xml php-zip composer ruby 2>&1 | tail -3 || warn "base package install partially failed"

# --- Node.js 22 LTS ---
# Prefer the NodeSource repo for a current LTS. Fall back to Ubuntu's nodejs
# package if NodeSource is unreachable, then to a direct binary tarball.
node_ok() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 && \
    node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null
}

if node_ok; then
  log "Node.js already installed: $(node --version)"
else
  log "Installing Node.js 22 LTS..."
  # Try NodeSource first.
  if curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource-setup.sh 2>/dev/null; then
    if bash /tmp/nodesource-setup.sh 2>/dev/null && \
       apt-get -o DPkg::Lock::Timeout=180 install -y -qq --no-install-recommends nodejs 2>/dev/null; then
      log "Node.js installed via NodeSource: $(node --version 2>/dev/null || echo unknown)"
    else
      warn "NodeSource install failed; trying Ubuntu nodejs package..."
      apt-get -o DPkg::Lock::Timeout=180 install -y -qq --no-install-recommends nodejs npm 2>/dev/null || warn "Ubuntu nodejs package install failed"
    fi
    rm -f /tmp/nodesource-setup.sh
  else
    warn "NodeSource setup unreachable; trying Ubuntu nodejs package..."
    apt-get -o DPkg::Lock::Timeout=180 install -y -qq --no-install-recommends nodejs npm 2>/dev/null || warn "Ubuntu nodejs package install failed"
  fi

  # Last resort: direct binary tarball from nodejs.org.
  if ! node_ok; then
    warn "apt-based Node.js install failed; trying direct binary tarball..."
    NODE_ARCH=$(uname -m)
    case "$NODE_ARCH" in
      x86_64) NODE_ARCH="x64" ;;
      aarch64) NODE_ARCH="arm64" ;;
    esac
    if curl -fsSL "https://nodejs.org/dist/v22.14.0/node-v22.14.0-linux-$NODE_ARCH.tar.xz" | tar -xJ -C /usr/local --strip-components=1 2>/dev/null; then
      ln -sf /usr/local/bin/node /usr/bin/node 2>/dev/null || true
      ln -sf /usr/local/bin/npm /usr/bin/npm 2>/dev/null || true
      ln -sf /usr/local/bin/npx /usr/bin/npx 2>/dev/null || true
      export PATH="/usr/local/bin:$PATH"
      log "Node.js installed via binary tarball: $(node --version 2>/dev/null || echo unknown)"
    else
      warn "Direct Node.js binary install also failed; runtimes may be incomplete"
    fi
  fi
fi

# Verify all expected runtimes are available.
log "Runtime versions:"
node --version 2>/dev/null || warn "node not available"
npm --version 2>/dev/null || warn "npm not available"
python3 --version 2>/dev/null || warn "python3 not available"
python3 -m pip --version 2>/dev/null || warn "pip not available"
go version 2>/dev/null || warn "go not available"
php -r 'echo "PHP " . PHP_VERSION . "\n";' 2>/dev/null || warn "php not available"
composer --version 2>/dev/null || warn "composer not available"
ruby --version 2>/dev/null || warn "ruby not available"

log "Guest runtime toolchain check complete."
