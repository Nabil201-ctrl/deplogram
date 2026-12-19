/**
 * Pre-install the language runtimes Deplogram supports into a NairaCloud guest
 * when the workspace cluster is allocated (account creation / first project).
 *
 * Deployments run on a customer's container. Installing Node.js, Python, Go and
 * PHP at deploy time made the first deployment slow and could break when the
 * distro package was too old (Ubuntu 24.04 ships Node 18, while Next.js 16
 * needs Node 20.9+). This bootstrap is idempotent: it records a version marker
 * inside the guest and exits immediately on later allocations.
 */

export const RUNTIME_BOOTSTRAP_VERSION = '1';

/** Package installs can take several minutes on a cold apt cache. */
export const RUNTIME_BOOTSTRAP_TIMEOUT_MS = 15 * 60_000;
export const RUNTIME_STATUS_POLL_MS = 5_000;
export const RUNTIME_LOG_POLL_MS = 2_000;

export function runtimeBootstrapEnabled(): boolean {
  return process.env.DEPLOGRAM_RUNTIME_BOOTSTRAP !== 'false';
}

export function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

/** Shell script run as root inside the guest over the platform exec API. */
export function runtimeBootstrapScript(): string {
  return `set -eu

MARKER=/opt/nairacloud/.deplogram-runtimes
VERSION=${RUNTIME_BOOTSTRAP_VERSION}

if [ "$(cat "$MARKER" 2>/dev/null || true)" = "$VERSION" ]; then
  echo "Runtime toolchain $VERSION is already installed."
  exit 0
fi

export DEBIAN_FRONTEND=noninteractive
echo "Installing Deplogram runtime toolchain $VERSION..."

# Clear any corrupted apt cache and refresh package lists.
rm -rf /var/lib/apt/lists/*
apt-get update -qq || {
  # Ubuntu EOL fallback: switch to old-releases archive if default mirrors fail.
  sed -i 's|http://archive.ubuntu.com/ubuntu/|http://old-releases.ubuntu.com/ubuntu/|g' /etc/apt/sources.list 2>/dev/null || true
  sed -i 's|http://security.ubuntu.com/ubuntu/|http://old-releases.ubuntu.com/ubuntu/|g' /etc/apt/sources.list 2>/dev/null || true
  apt-get update -qq
}

apt-get install -y -qq --no-install-recommends \
  ca-certificates curl git gnupg unzip xz-utils \
  build-essential pkg-config \
  python3 python3-dev python3-pip python3-venv \
  php-cli php-curl php-mbstring php-xml php-zip composer \
  golang-go

# Ubuntu 24.04 ships Node 18, which is too old for Next.js 16. Install the
# current Node 22 LTS from NodeSource, the same major the platform services use.
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -lt 20 ]; then
  echo "Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - || true
  apt-get install -y -qq --no-install-recommends nodejs || true
fi

# Node 22 bundles corepack; enable pnpm/yarn shims without downloading them.
corepack enable >/dev/null 2>&1 || true

# Deplogram's Python build command is a plain "pip install", so allow global
# installs instead of failing on PEP 668's externally-managed environment.
mkdir -p /etc
if ! grep -q 'break-system-packages' /etc/pip.conf 2>/dev/null; then
  printf '[global]\\nbreak-system-packages = true\\n' > /etc/pip.conf
fi

mkdir -p /opt/nairacloud
printf '%s\\n' "$VERSION" > "$MARKER"

echo "Runtime toolchain ready:"
node --version
npm --version
python3 --version
go version
php --version | head -n 1
`;
}

/**
 * Command sent through the NairaCloud platform exec API.
 *
 * The exec API wraps commands in its own shell (`sh -c "..."`), so a
 * multi-line script with `$` expansions must not be passed inline: the outer
 * shell would expand or flatten it before bash sees it. Ship it as a single
 * safe base64 token and decode it in the guest instead.
 */
export function runtimeBootstrapCommand(): string {
  const encoded = Buffer.from(runtimeBootstrapScript(), 'utf8').toString('base64');
  return `printf %s ${encoded} | base64 -d | /bin/bash -l`;
}
