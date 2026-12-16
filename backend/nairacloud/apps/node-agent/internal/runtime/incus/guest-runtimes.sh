#!/usr/bin/env bash
# Install the standard build toolchain inside Debian/Ubuntu guests.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get -o DPkg::Lock::Timeout=180 -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update -qq
apt-get -o DPkg::Lock::Timeout=180 install -y -qq --no-install-recommends \
  ca-certificates curl git gnupg unzip xz-utils build-essential pkg-config libatomic1 \
  python3 python3-dev python3-pip python3-venv \
  golang-go php-cli php-curl php-mbstring php-xml php-zip composer ruby

if ! command -v node >/dev/null || ! command -v npm >/dev/null ||
   ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
  installer=$(mktemp)
  trap 'rm -f -- "$installer"' EXIT
  curl -fsSL https://deb.nodesource.com/setup_22.x -o "$installer"
  bash "$installer"
  apt-get -o DPkg::Lock::Timeout=180 install -y -qq --no-install-recommends nodejs
fi

node --version
npm --version
python3 --version
python3 -m pip --version
go version
php -r 'echo PHP_VERSION, PHP_EOL;'
composer --version
ruby --version
