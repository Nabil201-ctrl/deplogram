#!/bin/bash
# Ensure a swapfile exists on a NairaCloud node.
#
# 512MB instance plans have no memory headroom: a single npm install or MySQL
# start can OOM-kill the host/container. Every node should have at least 2GB of
# swap. Idempotent — safe to run on every boot / onboarding pass.
#
# Usage (as root on the node):
#   ./scripts/ensure-swap.sh          # 2G
#   ./scripts/ensure-swap.sh 4G
#
# Environment:
#   SWAPFILE    default /swapfile
set -euo pipefail

[ "$EUID" -eq 0 ] || { echo "must run as root"; exit 1; }

SWAPFILE="${SWAPFILE:-/swapfile}"
SIZE="${1:-2G}"

case "$SIZE" in
  *G) SIZE_MB=$(( ${SIZE%G} * 1024 )) ;;
  *M) SIZE_MB="${SIZE%M}" ;;
  *) echo "size must look like 2G or 2048M" >&2; exit 1 ;;
esac

log() { echo "[ensure-swap] $*"; }

if swapon --show=NAME --noheadings 2>/dev/null | awk '{print $1}' | grep -qx "$SWAPFILE"; then
  log "${SWAPFILE} already active ($(free -h | awk '/^Swap:/{print $2}') total)"
else
  if [ ! -f "$SWAPFILE" ]; then
    log "creating ${SIZE} ${SWAPFILE}"
    fallocate -l "$SIZE" "$SWAPFILE" 2>/dev/null \
      || dd if=/dev/zero of="$SWAPFILE" bs=1M count="$SIZE_MB" status=none
    chmod 600 "$SWAPFILE"
    mkswap "$SWAPFILE" >/dev/null
  else
    log "${SWAPFILE} exists but is not active — enabling"
  fi
  swapon "$SWAPFILE" 2>/dev/null || { mkswap "$SWAPFILE" >/dev/null; swapon "$SWAPFILE"; }
fi

chmod 600 "$SWAPFILE"
grep -qE "^${SWAPFILE}[[:space:]]" /etc/fstab \
  || echo "${SWAPFILE} none swap sw 0 0" >> /etc/fstab

log "swap total: $(free -h | awk '/^Swap:/{print $2}')"
log "fstab: $(grep -E "^${SWAPFILE}[[:space:]]" /etc/fstab)"
