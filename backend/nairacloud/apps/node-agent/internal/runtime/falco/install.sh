#!/bin/bash
# NairaCloud Falco + Watchdog Installer (driver-aware, self-verifying)
# Run as root on a compute node.
#
# Default path (Falco >= 0.44): modern_ebpf — no clang, no legacy probe.
#   Ubuntu 26.04+ has BTF + BPF JIT and does not ship clang-14; Falco 0.44+
#   also removed the legacy eBPF engine entirely. modern_ebpf is the supported
#   path and is self-tested before we enable systemd units.
#
# Legacy path (FALCO_VERSION < 0.44 AND modern_ebpf self-test fails):
#   Build falco-bpf.o with clang-14. On hosts without clang-14 packages
#   (Ubuntu 25+/26+), build inside an ubuntu:22.04 container that mounts the
#   host kernel headers — never attempt clang>=17 for the legacy probe.
#
# Watchdog consumes falco FILE output (JSON keep_alive), not gRPC.

set -euo pipefail

FALCO_VERSION="${FALCO_VERSION:-0.45.0}"
INSTALL_DIR="/opt/nairacloud/falco"
WATCHDOG_SCRIPT="$INSTALL_DIR/watchdog.sh"
FALCO_RULES="$INSTALL_DIR/nairacloud-rules.yaml"
FALCO_CONFIG="$INSTALL_DIR/falco.yaml"
PROBE_PATH="$INSTALL_DIR/falco-bpf.o"
SERVICE_WATCHDOG="/etc/systemd/system/nairacloud-watchdog.service"
WATCHDOG_ENV="/var/lib/nairacloud/watchdog.env"
DEFAULT_KERNEL_DIR="/usr/src/linux-headers-$(uname -r)"
LIBS_CHECKOUT="/opt/libs"
ENGINE_KIND=""
FORCE_LEGACY_EBPF="${FORCE_LEGACY_EBPF:-0}"

log() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }
fail() { log "ERROR: $*"; echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] ACTION REQUIRED: $*" >&2; exit 1; }

# unattended-upgrades grabbed the dpkg frontend lock on the test node and
# held it for >10 min. apt-get then errored with "waiting for cache lock"
# *before* dropping into its pre-lock install hold, and python3's postinst
# (py3clean) was left hanging for the rest of the package transaction,
# corrupting the package state (14 packages half-configured). Pause
# unattended-upgrades for the whole install and ensure dpkg is quiescent
# before we start.
sleep_unattended_upgrades() {
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        if fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1; then
            log "dpkg lock held — pausing unattended-upgrades (attempt ${_}/10)"
            systemctl stop unattended-upgrades 2>/dev/null || true
            systemctl stop unattended-upgrade 2>/dev/null || true
            pkill -f 'unattended-upgr' 2>/dev/null || true
            sleep 10
        else
            return 0
        fi
    done
    if fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1; then
        log "WARN: dpkg lock still held after pausing unattended-upgrades; apt mustExec may hit its 5 min timeout"
    fi
}

# Noninteractive apt with lock wait + force new package configs (avoids hangs
# on /etc/falcoctl/falcoctl.yaml prompts during falco upgrades).
aptget() {
    DEBIAN_FRONTEND=noninteractive \
    UCF_FORCE_CONFNEW=1 \
    apt-get -o DPkg::Lock::Timeout=300 -o Dpkg::Options::="--force-confnew" "$@"
}

# Some hosts (fresh images, broken overlay, wiped /var/lib/dpkg) return
# "Could not open lock file … lock-frontend - No such file or directory /
# are you root?" even as root. Recreate the dpkg tree and clear orphan locks.
heal_dpkg() {
    mkdir -p /var/lib/dpkg/updates /var/lib/dpkg/info /var/lib/dpkg/triggers \
        /var/lib/apt/lists/partial /var/cache/apt/archives/partial /var/log/apt \
        /etc/apt/apt.conf.d 2>/dev/null || true
    touch /var/lib/dpkg/status 2>/dev/null || true
    # Drop orphan locks when no process holds them (ENOENT or stale files).
    for lock in /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock \
        /var/cache/apt/archives/lock; do
        if [ -e "$lock" ] && ! fuser "$lock" >/dev/null 2>&1; then
            rm -f "$lock" 2>/dev/null || true
        fi
    done
    # Overlay EXDEV heal: whiteouts on status-old break apt on overlay roots.
    for f in /var/lib/dpkg/status-old /var/lib/dpkg/status-new /var/log/apt/eipp.log.xz; do
        if [ -e "$f" ]; then
            mv -f "$f" "/tmp/nc-$(basename "$f")" 2>/dev/null || rm -f "$f" 2>/dev/null || true
            rm -f "/tmp/nc-$(basename "$f")" 2>/dev/null || true
        fi
    done
    rm -f /var/lib/dpkg/updates/* 2>/dev/null || true
}

# Retry apt once after healing dpkg. Soft packages: warn and continue if already present.
aptget_retry() {
    sleep_unattended_upgrades
    heal_dpkg
    if aptget "$@"; then
        return 0
    fi
    log "WARN: apt-get $* failed — healing dpkg and retrying once"
    sleep_unattended_upgrades
    heal_dpkg
    dpkg --configure -a 2>/dev/null || true
    aptget "$@"
}

[ "$EUID" -eq 0 ] || fail "must run as root"
heal_dpkg

# ---------------------------------------------------------------------------
# Safety net: always try to leave falco+watchdog running on EXIT, and restore
# any nc-* containers that falco restart may have disrupted.
# ---------------------------------------------------------------------------
INSTANCE_SNAPSHOT=/run/nairacloud/instances-before-falco.txt

snapshot_running_instances() {
    mkdir -p /run/nairacloud 2>/dev/null || true
    docker ps --filter 'name=nc-' --format '{{.Names}}' > "$INSTANCE_SNAPSHOT" 2>/dev/null || true
}

restore_running_instances() {
    [ -s "$INSTANCE_SNAPSHOT" ] || return 0
    command -v docker >/dev/null 2>&1 || return 0
    local name state
    while read -r name; do
        [ -n "$name" ] || continue
        state=$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null || echo "")
        if [ "$state" != "true" ]; then
            log "WARN: instance $name is not running after falco restart — restarting it"
            docker start "$name" >/dev/null 2>&1 \
                || log "ERROR: could not restart instance $name (needs manual recovery)"
        fi
    done < "$INSTANCE_SNAPSHOT"
}

ensure_services_up() {
    if ! systemctl is-active --quiet falco; then
        systemctl restart falco >/dev/null 2>&1 || systemctl start falco >/dev/null 2>&1 || true
    fi
    systemctl enable falco nairacloud-watchdog >/dev/null 2>&1 || true
    systemctl start nairacloud-watchdog >/dev/null 2>&1 || true
    restore_running_instances
}
trap ensure_services_up EXIT
snapshot_running_instances

[ -f /etc/os-release ] && . /etc/os-release || fail "cannot detect OS"
log "Installing on $ID $VERSION_ID ($(uname -r), $(uname -m))"

falco_major_minor() {
    # "0.45.0" -> 45
    echo "$FALCO_VERSION" | awk -F. '{print $2+0}'
}

legacy_engine_supported() {
    # Falco 0.44+ removed legacy eBPF entirely.
    [ "$(falco_major_minor)" -lt 44 ]
}

supports_modern_ebpf() {
    [ "${FORCE_LEGACY_EBPF}" = "1" ] && return 1
    [ -r /sys/kernel/btf/vmlinux ] || return 1
    if [ -r /boot/config-$(uname -r) ]; then
        grep -q '^CONFIG_BPF_SYSCALL=y' /boot/config-$(uname -r) 2>/dev/null || return 1
        grep -q '^CONFIG_BPF_JIT=y' /boot/config-$(uname -r) 2>/dev/null || return 1
        grep -q '^CONFIG_DEBUG_INFO_BTF=y' /boot/config-$(uname -r) 2>/dev/null || return 1
    elif [ -r /proc/config.gz ]; then
        zgrep -q '^CONFIG_BPF_SYSCALL=y' /proc/config.gz 2>/dev/null || return 1
        zgrep -q '^CONFIG_BPF_JIT=y' /proc/config.gz 2>/dev/null || return 1
        zgrep -q '^CONFIG_DEBUG_INFO_BTF=y' /proc/config.gz 2>/dev/null || return 1
    fi
    return 0
}

select_engine() {
    if ! legacy_engine_supported; then
        supports_modern_ebpf || fail "Falco $FALCO_VERSION requires modern_ebpf (BTF/BPF JIT) but this kernel lacks it"
        ENGINE_KIND=modern_ebpf
        log "engine=modern_ebpf (Falco $FALCO_VERSION has no legacy eBPF)"
        return 0
    fi
    if supports_modern_ebpf; then
        ENGINE_KIND=modern_ebpf
        log "engine=modern_ebpf (BTF present on $(uname -r))"
    else
        ENGINE_KIND=ebpf
        log "engine=ebpf (legacy probe)"
    fi
}

# ---------------------------------------------------------------------------
# Install Falco package + runtime deps (no clang unless legacy path needed)
# ---------------------------------------------------------------------------
install_falco_runtime() {
    log "Installing Falco $FALCO_VERSION + runtime deps..."
    case "$ID" in
        ubuntu|debian)
            curl -fsSL https://falco.org/repo/falcosecurity-packages.asc \
                | gpg --batch --yes --dearmor -o /usr/share/keyrings/falco-archive-keyring.gpg
            echo "deb [signed-by=/usr/share/keyrings/falco-archive-keyring.gpg] https://download.falco.org/packages/deb stable main" \
                > /etc/apt/sources.list.d/falcosecurity.list
            aptget_retry update \
                || fail "failed to apt-get update for falco repo"
            if ! aptget_retry install -y oathtool gnupg jq iproute2 ca-certificates curl; then
                # Host may already have these; only hard-fail when a required binary is missing.
                missing=""
                for bin in gpg jq ip curl; do
                    command -v "$bin" >/dev/null 2>&1 || missing="$missing $bin"
                done
                if [ -n "$missing" ]; then
                    fail "failed to install falco runtime deps (missing:$missing)"
                fi
                log "WARN: falco runtime deps apt failed but required binaries are present — continuing"
            fi
            if ! aptget_retry install -y --allow-downgrades "falco=$FALCO_VERSION"; then
                if ! aptget_retry install -y --allow-downgrades "falco=$FALCO_VERSION-*"; then
                    log "WARN: falco=$FALCO_VERSION not in repo — installing latest stable"
                    aptget_retry install -y falco \
                        || { command -v falco >/dev/null 2>&1 || fail "failed to install falco"; log "WARN: continuing with existing falco"; }
                fi
            fi
            ;;
        centos|rhel|fedora|rocky|almalinux)
            curl -fsSL https://falco.org/repo/falcosecurity-packages.asc \
                | gpg --batch --yes --dearmor -o /usr/share/keyrings/falco-archive-keyring.gpg
            echo -e "[falcosecurity]\nname=FalcoSecurity\nbaseurl=https://download.falco.org/packages/rpm/\$releasever/\$basearch/\nenabled=1\ngpgcheck=1\ngpgkey=https://falco.org/repo/falcosecurity-packages.asc" \
                > /etc/yum.repos.d/falcosecurity.repo
            command -v dnf >/dev/null || fail "dnf not found"
            dnf install -y jq gnupg2 iproute oathtool ca-certificates curl \
                || fail "failed to install falco runtime deps"
            dnf install -y "falco-$FALCO_VERSION" || dnf install -y falco \
                || { command -v falco >/dev/null 2>&1 || fail "failed to install falco"; log "WARN: continuing with existing falco"; }
            ;;
        *) fail "unsupported OS: $ID" ;;
    esac

    # Package postinst enables falco-modern-bpf (or similar). We run OUR unit
    # (MFA-gated, file_output, nairacloud rules) — disable every package unit.
    systemctl disable --now falco falco-modern-bpf falco-bpf falco-kmod falco-custom falcoctl-artifact-follow 2>/dev/null || true
    # Drop package Alias=falco.service symlink so our unit owns the name.
    rm -f /etc/systemd/system/falco.service
    systemctl daemon-reload >/dev/null 2>&1 || true

    command -v falco >/dev/null || fail "falco still not found after install"
    if [ ! -e /usr/bin/falco ]; then
        ln -sf "$(command -v falco)" /usr/bin/falco
    fi
    # Ensure container plugin is loadable for Falco >= 0.41
    if [ -d /etc/falco/config.d ] && [ ! -f /etc/falco/config.d/falco.container_plugin.yaml ]; then
        printf 'load_plugins: [container]\n' > /etc/falco/config.d/falco.container_plugin.yaml
    fi
}

# ---------------------------------------------------------------------------
# Legacy toolchain / probe (only when ENGINE_KIND=ebpf and Falco < 0.44)
# ---------------------------------------------------------------------------
host_has_clang14() {
    command -v clang-14 >/dev/null 2>&1 && return 0
    apt-cache show clang-14 >/dev/null 2>&1 || return 1
    aptget install -y clang-14 llvm-14 >/dev/null 2>&1 || return 1
    command -v clang-14 >/dev/null 2>&1
}

install_legacy_host_deps() {
    case "$ID" in
        ubuntu|debian)
            aptget install -y cmake pkg-config libelf-dev libbpf-dev git make \
                || fail "failed to install probe build deps"
            if [ ! -d "$DEFAULT_KERNEL_DIR" ]; then
                aptget install -y "linux-headers-$(uname -r)" \
                    || log "WARN: linux-headers-$(uname -r) unavailable — probe build may fail"
            fi
            ;;
        centos|rhel|fedora|rocky|almalinux)
            dnf install -y llvm-toolset git make cmake pkgconfig elfutils-libelf-devel \
                || fail "failed to install probe build deps"
            if [ ! -d "$DEFAULT_KERNEL_DIR" ]; then
                dnf install -y "kernel-devel-$(uname -r)" "kernel-headers-$(uname -r)" \
                    || log "WARN: kernel headers unavailable — probe build may fail"
            fi
            ;;
    esac
}

# Build legacy probe inside ubuntu:22.04 (has clang-14) using host headers.
build_legacy_probe_in_docker() {
    command -v docker >/dev/null 2>&1 || fail "docker required to build legacy probe without host clang-14"
    [ -d "$DEFAULT_KERNEL_DIR" ] || fail "kernel headers missing at $DEFAULT_KERNEL_DIR"
    local libs_version
    libs_version=$(falco --version 2>/dev/null | jq -r '.libs_version // empty' 2>/dev/null || true)
    [ -n "$libs_version" ] || libs_version="0.17.1"
    local driver_version
    driver_version=$(falco --version 2>/dev/null | jq -r '.default_driver_version // empty' 2>/dev/null || true)
    [ -n "$driver_version" ] || driver_version="7.2.0+driver"

    log "Building legacy eBPF probe in ubuntu:22.04 (clang-14) for libs=$libs_version ..."
    docker pull ubuntu:22.04 >/dev/null
    mkdir -p "$INSTALL_DIR"
    docker run --rm \
        -v "$DEFAULT_KERNEL_DIR:$DEFAULT_KERNEL_DIR:ro" \
        -v "/lib/modules/$(uname -r):/lib/modules/$(uname -r):ro" \
        -v "$INSTALL_DIR:/out" \
        -e "LIBS_VERSION=$libs_version" \
        -e "DRIVER_VERSION=$driver_version" \
        -e "KERNELDIR=$DEFAULT_KERNEL_DIR" \
        ubuntu:22.04 \
        bash -c '
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq clang-14 llvm-14 make git ca-certificates curl pkg-config libelf-dev >/dev/null
git clone --depth 1 --branch "$LIBS_VERSION" https://github.com/falcosecurity/libs.git /opt/libs
cd /opt/libs
api_major=$(cut -d. -f1 driver/API_VERSION)
api_minor=$(cut -d. -f2 driver/API_VERSION)
api_patch=$(cut -d. -f3 driver/API_VERSION)
sc_major=$(cut -d. -f1 driver/SCHEMA_VERSION)
sc_minor=$(cut -d. -f2 driver/SCHEMA_VERSION)
sc_patch=$(cut -d. -f3 driver/SCHEMA_VERSION)
git_commit=$(git rev-parse HEAD)
cat > driver/driver_config.h <<EOF
#pragma once
#define PPM_API_CURRENT_VERSION_MAJOR $api_major
#define PPM_API_CURRENT_VERSION_MINOR $api_minor
#define PPM_API_CURRENT_VERSION_PATCH $api_patch
#define PPM_SCHEMA_CURRENT_VERSION_MAJOR $sc_major
#define PPM_SCHEMA_CURRENT_VERSION_MINOR $sc_minor
#define PPM_SCHEMA_CURRENT_VERSION_PATCH $sc_patch
#include "ppm_api_version.h"
#define DRIVER_VERSION "$DRIVER_VERSION"
#define DRIVER_NAME "falco"
#define DRIVER_DEVICE_NAME "falco"
#define DRIVER_COMMIT "$git_commit"
#ifndef KBUILD_MODNAME
#define KBUILD_MODNAME DRIVER_NAME
#endif
EOF
for h in driver_config.h ppm_events_public.h ppm_api_version.h; do
  ln -sf "../$h" "driver/bpf/$h" 2>/dev/null || cp "driver/$h" "driver/bpf/"
done
cp -n driver/*.h driver/bpf/ 2>/dev/null || true
KERNEL_MM_TYPES="${KERNELDIR}/include/linux/mm_types.h"
if grep -q "percpu_counter rss_stat\[" "$KERNEL_MM_TYPES" 2>/dev/null; then
  mkdir -p driver/bpf/configure/RSS_STAT_ARRAY
  echo "KBUILD_CPPFLAGS += -DHAS_RSS_STAT_ARRAY" > driver/bpf/configure/RSS_STAT_ARRAY/Makefile.inc
fi
cd driver/bpf
make KERNELDIR="$KERNELDIR" CLANG=clang-14 -j2
cp probe.o /out/falco-bpf.o
ls -la /out/falco-bpf.o
'
    [ -f "$PROBE_PATH" ] || fail "docker probe build did not produce $PROBE_PATH"
    log "probe installed via docker: $PROBE_PATH ($(stat -c%s "$PROBE_PATH") bytes)"
}

ensure_legacy_probe() {
    if [ "$ENGINE_KIND" = "modern_ebpf" ]; then
        log "skipping legacy probe build (engine=modern_ebpf)"
        return 0
    fi
    legacy_engine_supported || fail "cannot build legacy probe for Falco $FALCO_VERSION (legacy eBPF removed)"
    [ -f "$PROBE_PATH" ] && { log "probe already present: $PROBE_PATH"; return 0; }

    install_legacy_host_deps
    if host_has_clang14; then
        log "Building legacy eBPF probe on host with clang-14 ..."
        local libs_version
        libs_version=$(falco --version | jq -r '.libs_version // empty' 2>/dev/null || true)
        [ -n "$libs_version" ] || libs_version="0.17.1"
        [ -d "$LIBS_CHECKOUT/.git" ] || git clone --depth 1 --branch "$libs_version" \
            https://github.com/falcosecurity/libs.git "$LIBS_CHECKOUT"
        (
            cd "$LIBS_CHECKOUT"
            local api_major api_minor api_patch sc_major sc_minor sc_patch git_commit driver_version
            api_major=$(cut -d. -f1 driver/API_VERSION)
            api_minor=$(cut -d. -f2 driver/API_VERSION)
            api_patch=$(cut -d. -f3 driver/API_VERSION)
            sc_major=$(cut -d. -f1 driver/SCHEMA_VERSION)
            sc_minor=$(cut -d. -f2 driver/SCHEMA_VERSION)
            sc_patch=$(cut -d. -f3 driver/SCHEMA_VERSION)
            git_commit=$(git rev-parse HEAD)
            driver_version=$(falco --version | jq -r '.default_driver_version // empty' 2>/dev/null || echo "7.2.0+driver")
            cat > driver/driver_config.h <<EOF
#pragma once
#define PPM_API_CURRENT_VERSION_MAJOR $api_major
#define PPM_API_CURRENT_VERSION_MINOR $api_minor
#define PPM_API_CURRENT_VERSION_PATCH $api_patch
#define PPM_SCHEMA_CURRENT_VERSION_MAJOR $sc_major
#define PPM_SCHEMA_CURRENT_VERSION_MINOR $sc_minor
#define PPM_SCHEMA_CURRENT_VERSION_PATCH $sc_patch
#include "ppm_api_version.h"
#define DRIVER_VERSION "$driver_version"
#define DRIVER_NAME "falco"
#define DRIVER_DEVICE_NAME "falco"
#define DRIVER_COMMIT "$git_commit"
#ifndef KBUILD_MODNAME
#define KBUILD_MODNAME DRIVER_NAME
#endif
EOF
            for h in driver_config.h ppm_events_public.h ppm_api_version.h; do
                ln -sf "../$h" "driver/bpf/$h" 2>/dev/null || cp "driver/$h" "driver/bpf/"
            done
            cp -n driver/*.h driver/bpf/ 2>/dev/null || true
            KERNEL_MM_TYPES="${KERNELDIR:-$DEFAULT_KERNEL_DIR}/include/linux/mm_types.h"
            if grep -q "percpu_counter rss_stat\[" "$KERNEL_MM_TYPES" 2>/dev/null; then
                mkdir -p driver/bpf/configure/RSS_STAT_ARRAY
                echo 'KBUILD_CPPFLAGS += -DHAS_RSS_STAT_ARRAY' > driver/bpf/configure/RSS_STAT_ARRAY/Makefile.inc
            fi
            cd driver/bpf
            make clean >/dev/null 2>&1 || true
            make KERNELDIR="$DEFAULT_KERNEL_DIR" CLANG=clang-14 -j2 \
                || fail "legacy eBPF probe build failed"
            cp probe.o "$PROBE_PATH"
        )
        log "probe installed: $PROBE_PATH ($(stat -c%s "$PROBE_PATH") bytes)"
    else
        log "host has no clang-14 — building probe via docker ubuntu:22.04"
        build_legacy_probe_in_docker
    fi
}

# ---------------------------------------------------------------------------
# NairaCloud config, rules, watchdog, units
# ---------------------------------------------------------------------------
apply_engine_config() {
    local cfg="$1"
    [ -n "$ENGINE_KIND" ] || fail "ENGINE_KIND unset"
    if grep -qE '^[[:space:]]*kind:[[:space:]]*' "$cfg"; then
        sed -i -E "s/^([[:space:]]*kind:[[:space:]]*).*/\\1${ENGINE_KIND}/" "$cfg"
    else
        printf '\nengine:\n  kind: %s\n' "$ENGINE_KIND" >> "$cfg"
    fi
    log "falco.yaml engine.kind=$ENGINE_KIND"
}

install_nairacloud_config() {
    log "Installing NairaCloud falco config + rules + watchdog..."
    mkdir -p "$INSTALL_DIR" /run/falco /var/log/falco /var/lib/nairacloud/quarantine /run/nairacloud
    chmod 700 /run/nairacloud

    local sd
    sd="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    cp "$sd/nairacloud-rules.yaml" "$FALCO_RULES"
    cp "$sd/falco.yaml" "$FALCO_CONFIG"
    apply_engine_config "$FALCO_CONFIG"

    # Real file (not a symlink over the package path) so package upgrades
    # cannot silently replace our MFA/file_output settings. Falco is started
    # with -c $FALCO_CONFIG from falco.service.
    cp -f "$FALCO_CONFIG" /etc/falco/falco.nairacloud.yaml
    # Keep package rules; append ours via rules.d when possible.
    mkdir -p /etc/falco/rules.d
    ln -sfn "$FALCO_RULES" /etc/falco/rules.d/nairacloud-rules.yaml

    if [ "$ENGINE_KIND" = "ebpf" ] && [ -f "$PROBE_PATH" ]; then
        mkdir -p "$INSTALL_DIR/.falco"
        cp -f "$PROBE_PATH" "$INSTALL_DIR/.falco/falco-bpf.o"
    fi

    cp "$sd/watchdog.sh" "$WATCHDOG_SCRIPT"
    cp "$sd/mfa-gate.sh" "$INSTALL_DIR/mfa-gate.sh"
    chmod +x "$WATCHDOG_SCRIPT" "$INSTALL_DIR/mfa-gate.sh"

    mkdir -p /var/lib/nairacloud
    if [ -n "${NODE_ID:-}" ]; then
        printf '%s\n' "$NODE_ID" > /var/lib/nairacloud/node-id
    elif [ ! -f /var/lib/nairacloud/node-id ]; then
        printf '%s\n' "UNKNOWN" > /var/lib/nairacloud/node-id
    fi

    local cur_url="" cur_hmac="" cur_mfa="" cur_node=""
    if [ -f "$WATCHDOG_ENV" ]; then
        cur_url=$(sed -n 's/^NAIRACLOUD_API_URL=//p' "$WATCHDOG_ENV" | head -1)
        cur_hmac=$(sed -n 's/^NAIRACLOUD_HMAC_SECRET=//p' "$WATCHDOG_ENV" | head -1)
        cur_mfa=$(sed -n 's/^NAIRACLOUD_MFA_SECRET=//p' "$WATCHDOG_ENV" | head -1)
        cur_node=$(sed -n 's/^NODE_ID=//p' "$WATCHDOG_ENV" | head -1)
    fi
    # Never fall back to a published example seed: generate a per-node secret
    # instead. The operator reads it from $WATCHDOG_ENV to enrol an authenticator.
    local mfa_secret="${NAIRACLOUD_MFA_SECRET:-$cur_mfa}"
    if [ -z "$mfa_secret" ]; then
        mfa_secret="$(head -c 20 /dev/urandom | base32 | tr -d '=\n')"
        log "WARN: NAIRACLOUD_MFA_SECRET not provided; generated a random per-node seed (stored in $WATCHDOG_ENV)"
    fi
    cat > "$WATCHDOG_ENV" <<EOF
NODE_ID=${NODE_ID:-${cur_node:-$(cat /var/lib/nairacloud/node-id 2>/dev/null || echo "")}}
NAIRACLOUD_API_URL=${NAIRACLOUD_API_URL:-${cur_url:-https://api.nairacloud.xyz}}
NAIRACLOUD_HMAC_SECRET=${NAIRACLOUD_HMAC_SECRET:-$cur_hmac}
NAIRACLOUD_MFA_SECRET=$mfa_secret
EOF
    chmod 600 "$WATCHDOG_ENV"
}

install_nairacloud_units() {
    local sd
    sd="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    log "Installing falco + watchdog systemd units..."
    # For legacy engine, rewrite ExecStart to drop modern_ebpf override.
    if [ "$ENGINE_KIND" = "ebpf" ]; then
        sed 's| -o engine.kind=modern_ebpf||' "$sd/falco.service" > /etc/systemd/system/falco.service
        # Ensure HOME points at probe seed dir for older falco builds.
        if ! grep -q '^Environment=HOME=' /etc/systemd/system/falco.service; then
            sed -i '/^\[Service\]/a Environment=HOME=/opt/nairacloud/falco' /etc/systemd/system/falco.service
        fi
    else
        cp "$sd/falco.service" /etc/systemd/system/falco.service
    fi
    cp "$sd/nairacloud-watchdog.service" "$SERVICE_WATCHDOG"
    systemctl daemon-reload
    systemctl enable falco nairacloud-watchdog
}

install_logrotate() {
    cat > /etc/logrotate.d/falco <<'EOF'
/var/log/falco/*.log {
    daily
    size 50M
    rotate 7
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
    su root root
}
EOF
    log "Installed /etc/logrotate.d/falco (daily, 50M, keep 7)"
}

verify_falco_streams() {
    log "Self-testing falco driver (25s capture window)..."
    systemctl stop falco 2>/dev/null || systemctl kill -s TERM falco 2>/dev/null || true
    sleep 1
    pkill -x falco 2>/dev/null || true
    sleep 1
    local rc=0 logfile=/var/log/falco/falco.log before=0 after=0
    mkdir -p /run/falco /var/log/falco
    [ -f "$logfile" ] && before=$(wc -l < "$logfile" 2>/dev/null || echo 0)
    local engine_args=()
    if [ "$ENGINE_KIND" = "modern_ebpf" ]; then
        engine_args=(-o engine.kind=modern_ebpf)
    fi
    timeout 25 /usr/bin/falco -c "$FALCO_CONFIG" "${engine_args[@]}" --pidfile=/run/falco/falco.pid \
        >/tmp/falco-selftest.log 2>&1 || rc=$?
    [ -f "$logfile" ] && after=$(wc -l < "$logfile" 2>/dev/null || echo 0)

    # Falco 0.38: "Opening 'syscall' source with ..."
    # Falco 0.45: "Opening 'syscall' source with modern BPF probe." / "Enabled event sources: syscall"
    # timeout(1) exits 124 when falco is still running after 25s — that means the
    # driver stayed up (success). Instant exit with scap_init errors is failure.
    local attached=0
    if grep -qiE "Opening 'syscall' source|modern BPF probe|Enabled event sources:[[:space:]]*syscall|Loaded event sources:[[:space:]]*syscall" \
        /tmp/falco-selftest.log 2>/dev/null; then
        attached=1
    elif [ "$rc" = "124" ] && grep -q "Events detected:" /tmp/falco-selftest.log 2>/dev/null; then
        # Ran until timeout and printed the normal shutdown summary.
        attached=1
    elif [ "$rc" = "124" ] && ! grep -qiE "scap_init|Initialization issues|Plugin requirement not satisfied|schema validation: failed" \
        /tmp/falco-selftest.log 2>/dev/null; then
        attached=1
    fi

    if [ "$attached" != "1" ]; then
        log "ERROR: falco did not attach the BPF syscall source (rc=$rc) — breakout detection is OFF"
        tail -20 /tmp/falco-selftest.log 2>/dev/null | sed 's/^/    /'
        return 1
    fi
    if [ "$after" -le "$before" ] && ! grep -qE "Events detected: [1-9]" /tmp/falco-selftest.log; then
        log "falco self-test OK (driver attached, quiet window)"
        rm -f /tmp/falco-selftest.log
        return 0
    fi
    log "falco self-test OK (driver attached, $((after - before)) events streamed)"
    rm -f /tmp/falco-selftest.log
    return 0
}

main() {
    log "=== NairaCloud Falco + Watchdog install (driver-aware) ==="
    sleep_unattended_upgrades
    select_engine
    install_falco_runtime
    ensure_legacy_probe
    install_nairacloud_config

    if ! verify_falco_streams; then
        if [ "$ENGINE_KIND" = "modern_ebpf" ] && legacy_engine_supported; then
            log "WARN: modern_ebpf self-test failed — falling back to legacy eBPF probe"
            ENGINE_KIND=ebpf
            ensure_legacy_probe
            apply_engine_config "$FALCO_CONFIG"
            if [ -f "$PROBE_PATH" ]; then
                mkdir -p "$INSTALL_DIR/.falco"
                cp -f "$PROBE_PATH" "$INSTALL_DIR/.falco/falco-bpf.o"
            fi
            verify_falco_streams || fail "both modern_ebpf and legacy eBPF self-tests failed"
        else
            fail "falco driver self-test failed (engine=$ENGINE_KIND). See /tmp/falco-selftest.log"
        fi
    fi

    install_nairacloud_units
    install_logrotate
    ensure_services_up

    # Final health check
    sleep 2
    systemctl is-active --quiet falco || fail "falco service is not active after install"
    systemctl is-active --quiet nairacloud-watchdog || fail "nairacloud-watchdog is not active after install"

    log "SUCCESS (engine=$ENGINE_KIND falco=$(falco --version 2>/dev/null | jq -r .falco_version 2>/dev/null || echo unknown)). Verify:"
    log "  systemctl status falco nairacloud-watchdog"
    log "  journalctl -u falco -f"
    log "  tail -f /var/log/falco/falco.log"
}

main "$@"
