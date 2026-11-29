#!/bin/bash
# NairaCloud Falco Watchdog
# Tails /var/log/falco/falco.log (JSON lines, keep_alive) and quarantines
# instances on CRITICAL/ALERT/EMERGENCY breakout/threat events -- but only
# while the control plane says so. The control plane owns the decision
# (SECURITY_QUARANTINE_MODE, default dry-run) so an unproven rule set cannot
# take a paying customer offline; the watchdog asks it what to do and fails
# safe to dry-run when it cannot reach it.
#
# Reads falco's file output ONLY (falco gRPC is disabled). Resolves the
# instance from the container label `nairacloud.instance` via output_fields.

set -euo pipefail

FALCO_LOG="${FALCO_LOG:-/var/log/falco/falco.log}"
QUARANTINE_DIR="${QUARANTINE_DIR:-/var/lib/nairacloud/quarantine}"
# One "<instance>.env" per active containment, recording which container the
# rule belongs to so the reconciler can release it once that container is gone.
QUARANTINE_STATE_DIR="${QUARANTINE_STATE_DIR:-/var/lib/nairacloud/quarantine/.rules}"
CONTROL_PLANE_URL="${NAIRACLOUD_API_URL:-http://localhost:3000}"
HMAC_SECRET="${NAIRACLOUD_HMAC_SECRET:-}"
NODE_ID="${NODE_ID:-$(cat /var/lib/nairacloud/node-id 2>/dev/null || echo '')}"
# Priorities that trigger an automatic quarantine (NOTICE/WARNING/HIGH are
# logged + alerted but never quarantine to avoid false-positive take-downs).
QUARANTINE_PRIORITIES="CRITICAL ALERT EMERGENCY"

mkdir -p "$QUARANTINE_DIR"
mkdir -p "$QUARANTINE_STATE_DIR"

log() {
    echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"
}

# ---------------------------------------------------------------------------
# Control-plane alert (HMAC-signed, mirrors node-agent /runtime/breakout.go)
# endpoint: POST /internal/nodes/:nodeId/breakouts  (bulk or single object)
# HMAC-SHA256(secret, ts + METHOD + path + raw_body) hex.
# ---------------------------------------------------------------------------
alert_control_plane() {
    local instance_id="$1" rule="$2" output="$3" priority="$4" dst_ip="$5"
    [ -z "$HMAC_SECRET" ] && { log "alert skipped (no HMAC_SECRET)"; return 0; }
    [ -z "$NODE_ID" ] && { log "alert skipped (no NODE_ID)"; return 0; }
    local path="/internal/nodes/${NODE_ID}/breakouts"
    local ts=$(date +%s)
    local payload=$(jq -nc \
        --arg instanceId "$instance_id" --arg rule "$rule" --arg output "$output" \
        --arg priority "$priority" --arg ts "$ts" --arg dstIp "$dst_ip" \
        '{instanceId:$instanceId, rule:$rule, output:$output, priority:$priority,
          timestamp:($ts|tonumber), dstIp:$dstIp}')
    local signature=$(printf '%s' "${ts}POST${path}${payload}" | \
        openssl dgst -sha256 -hmac "$HMAC_SECRET" -binary | xxd -p -c 256)
    curl -s -m 10 -X POST "${CONTROL_PLANE_URL}${path}" \
        -H "Content-Type: application/json" \
        -H "X-Timestamp: ${ts}" \
        -H "X-Signature: ${signature}" \
        -d "$payload" >/dev/null 2>&1 ||
        log "WARN: failed to alert control plane (instance=$instance_id rule=$rule)"
}

# ---------------------------------------------------------------------------
# Enforcement mode (control-plane gated)
#
# Anything other than an explicit "enforce" keeps us in dry-run, so a control
# plane outage, a bad secret or a malformed answer can never shut down an
# instance. Cached for 60s so an event burst does not hammer the API.
# ---------------------------------------------------------------------------
QUARANTINE_MODE_CACHE=""
QUARANTINE_MODE_AT=0
quarantine_mode() {
    local now
    now=$(date +%s)
    if [ -n "$QUARANTINE_MODE_CACHE" ] && [ $((now - QUARANTINE_MODE_AT)) -lt 60 ]; then
        printf '%s' "$QUARANTINE_MODE_CACHE"
        return 0
    fi
    local mode="dry-run"
    if [ -n "$HMAC_SECRET" ] && [ -n "$NODE_ID" ]; then
        local path="/internal/nodes/${NODE_ID}/security-mode"
        local ts
        ts=$(date +%s)
        local sig
        sig=$(printf '%s' "${ts}GET${path}" | \
            openssl dgst -sha256 -hmac "$HMAC_SECRET" -binary | xxd -p -c 256)
        local resp
        resp=$(curl -s -m 5 "${CONTROL_PLANE_URL}${path}" \
            -H "X-Timestamp: ${ts}" -H "X-Signature: ${sig}" 2>/dev/null || true)
        if [ -n "$resp" ]; then
            mode=$(printf '%s' "$resp" | jq -r '.data.quarantineMode // .quarantineMode // "dry-run"' 2>/dev/null || echo "dry-run")
        fi
        [ "$mode" = "enforce" ] || mode="dry-run"
    fi
    QUARANTINE_MODE_CACHE="$mode"
    QUARANTINE_MODE_AT="$now"
    printf '%s' "$mode"
}

# ---------------------------------------------------------------------------
# Runtime detection (docker | incus)
# ---------------------------------------------------------------------------
detect_runtime() {
    if [ -n "${NAIRACLOUD_RUNTIME:-}" ]; then
        printf '%s' "$NAIRACLOUD_RUNTIME"
        return
    fi
    if [ -f /var/lib/nairacloud/runtime ]; then
        tr -d '[:space:]' </var/lib/nairacloud/runtime
        return
    fi
    if command -v incus >/dev/null 2>&1 && incus list >/dev/null 2>&1; then
        # Prefer Incus when an nc-* instance exists there.
        if incus list --format csv -c n 2>/dev/null | grep -q '^nc-'; then
            printf 'incus'
            return
        fi
    fi
    printf 'docker'
}

# ---------------------------------------------------------------------------
# Instance resolution + quarantine
# ---------------------------------------------------------------------------
resolve_container() {
    # instance_id -> container id via the nairacloud.instance label (Docker)
    # or Incus instance name nc-<id>.
    local instance_id="$1"
    local rt
    rt=$(detect_runtime)
    if [ "$rt" = "incus" ]; then
        local name="nc-${instance_id}"
        if incus list "$name" --format csv -c n 2>/dev/null | grep -q .; then
            printf '%s' "$name"
            return
        fi
    fi
    docker ps -a -q --filter "label=nairacloud.instance=${instance_id}" 2>/dev/null | head -1
}

# iptables chain names are capped at 28 chars ("must be under 29"); an
# instance id alone is 23+, so derive a short stable name from it.
quarantine_chain() {
    printf 'QUARANTINE-%s' "$(printf '%s' "$1" | sha256sum | cut -c1-12)"
}

quarantine_instance() {
    local instance_id="$1" reason="$2" container_id="$3"
    local rt
    rt=$(detect_runtime)
    log "QUARANTINE: runtime=$rt instance=$instance_id container=${container_id:-?} reason=$reason"

    # iptables chain names are capped at 28 chars ("must be under 29") and an
    # instance id is already 23+, so "QUARANTINE-<id>" overflowed: iptables
    # refused the chain and the network containment silently never happened
    # (the container was still killed, so the stop looked successful). Use a
    # short stable hash instead.
    local qchain
    qchain=$(quarantine_chain "$instance_id")

    local cname=""
    local container_ip=""

    if [ "$rt" = "incus" ]; then
        cname="nc-${instance_id}"
        [ -n "$container_id" ] && cname="$container_id"
        # Incus list column 4 = IPv4
        container_ip=$(incus list "$cname" --format csv -c 4 2>/dev/null | awk '{print $1}' | tr -d ',' | head -1)
        incus stop -f "$cname" 2>/dev/null || true
    else
        if [ -n "$container_id" ]; then
            cname=$(docker inspect "$container_id" --format '{{.Name}}' 2>/dev/null | tr -d '/')
        fi
        # Capture the container IP BEFORE killing it (docker clears it once stopped).
        if [ -n "$container_id" ]; then
            container_ip=$(docker inspect "$container_id" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' 2>/dev/null | tr -d ' ' || echo "")
            [ -z "$container_ip" ] && container_ip=$(docker inspect "$container_id" --format '{{.NetworkSettings.IPAddress}}' 2>/dev/null || echo "")
        fi
        # Record the containment BEFORE touching iptables: the reconciler needs
        # the container identity to tell an active block from an orphaned one.
        if [ -n "$container_ip" ]; then
            printf 'CONTAINER_ID=%s\nCONTAINER_IP=%s\nCHAIN=%s\n' \
                "${container_id:-}" "$container_ip" "$qchain" \
                > "$QUARANTINE_STATE_DIR/${instance_id}.env" 2>/dev/null || true
        fi
        docker kill "${cname:-${container_id:-$instance_id}}" 2>/dev/null || true
    fi

    # Block remaining traffic at FORWARD/INPUT for the container network
    if [ -n "$container_ip" ]; then
        iptables -N "$qchain" 2>/dev/null || true
        iptables -F "$qchain"
        iptables -A "$qchain" -j DROP
        iptables -I FORWARD -s "$container_ip" -j "$qchain" 2>/dev/null || true
        iptables -I FORWARD -d "$container_ip" -j "$qchain" 2>/dev/null || true
        iptables -I INPUT -s "$container_ip" -j "$qchain" 2>/dev/null || true
    fi

    # Move instance data aside (forensics)
    local instance_dir="/var/lib/nairacloud/instances/$instance_id"
    local qdir="$QUARANTINE_DIR/$instance_id-$(date +%s)"
    mkdir -p "$qdir"
    if [ -d "$instance_dir" ]; then
        mv "$instance_dir" "$qdir/instance" 2>/dev/null || true
    fi
    # Snapshot Incus meta + credentials when present.
    [ -f "/var/lib/nairacloud/incus-meta/${instance_id}.json" ] && \
        cp "/var/lib/nairacloud/incus-meta/${instance_id}.json" "$qdir/" 2>/dev/null || true

    printf '{"instanceId":"%s","reason":"%s","containerId":"%s","containerName":"%s","containerIp":"%s","runtime":"%s","timestamp":"%s"}\n' \
        "$instance_id" "$reason" "${container_id:-}" "$cname" "$container_ip" "$rt" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        > "$qdir/quarantine.json"
    log "Instance $instance_id quarantined to $qdir (container=${cname:-$container_id} runtime=$rt)"
}

# ---------------------------------------------------------------------------
# Quarantine rule cleanup
#
# Containment is enforced with IP-scoped FORWARD/INPUT drops, but Docker hands
# the bridge IPs back out to future containers. Without cleanup an orphaned
# rule silently firewalls whatever instance lands on that address next (this is
# why a rebuilt instance can be Up yet have unreachable SSH). We therefore
# record the container a rule belongs to and release the rule as soon as that
# container is gone or has been replaced by a rebuild.
# ---------------------------------------------------------------------------
live_container_ips() {
    docker ps -q 2>/dev/null | while IFS= read -r c; do
        docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$c" 2>/dev/null
    done
}

current_container_for() {
    # instance_id -> id of the container now backing it (docker), or the incus
    # name. Empty when the instance has no container.
    local instance_id="$1"
    if [ "$(detect_runtime)" = "incus" ]; then
        if incus list "nc-${instance_id}" --format csv -c n 2>/dev/null | grep -q .; then
            printf 'nc-%s' "$instance_id"
        fi
    else
        docker ps -a -q --filter "label=nairacloud.instance=${instance_id}" 2>/dev/null | head -1
    fi
}

quarantine_is_active() {
    # Still live only while the recorded container/runtime object exists.
    local rid="$1"
    [ -z "$rid" ] && return 1
    if [ "$(detect_runtime)" = "incus" ]; then
        incus info "$rid" >/dev/null 2>&1
    else
        docker inspect "$rid" >/dev/null 2>&1
    fi
}

flush_quarantine_chain() {
    local qchain="$1"
    local tbl r
    for tbl in FORWARD INPUT; do
        # Rebuild each jump rule as a -D and delete it (clears duplicates too).
        while IFS= read -r r; do
            [ -n "$r" ] && iptables $r 2>/dev/null || true
        done < <(iptables -S "$tbl" 2>/dev/null \
            | grep -E -- " -j ${qchain}\$" \
            | sed "s|^-A $tbl |-D $tbl |")
    done
    iptables -F "$qchain" 2>/dev/null || true
    iptables -X "$qchain" 2>/dev/null || true
}

remove_quarantine_rules() {
    local instance_id="$1"
    # Current naming, plus the pre-upgrade "QUARANTINE-<instance_id>" spelling
    # (iptables refused that one, but clean it up if it ever existed).
    flush_quarantine_chain "$(quarantine_chain "$instance_id")"
    flush_quarantine_chain "QUARANTINE-${instance_id}"
    rm -f "${QUARANTINE_STATE_DIR}/${instance_id}.env"
    return 0
}

reconcile_quarantines() {
    local f iid rid cur
    for f in "$QUARANTINE_STATE_DIR"/*.env; do
        [ -e "$f" ] || continue
        iid=$(basename "$f" .env)
        rid=$(sed -n 's/^CONTAINER_ID=//p' "$f" | head -1)
        cur=$(current_container_for "$iid")
        # Keep the block only while the quarantined container still backs this
        # instance; a rebuild (new container id) means the containment is over.
        if quarantine_is_active "$rid" && [ -n "$cur" ] && [ "$cur" = "$rid" ]; then
            continue
        fi
        log "reconcile: clearing stale quarantine instance=$iid container=${rid:-?} current=${cur:-none}"
        remove_quarantine_rules "$iid"
    done

    # Chains with no state file are pre-upgrade orphans. Remove one only when
    # none of its jump IPs is owned by a live container, so we never punch a
    # hole in a containment we cannot account for.
    local ch ips ip2 busy f known
    for ch in $(iptables -S 2>/dev/null | grep -oE 'QUARANTINE-[A-Za-z0-9_-]+' | sort -u); do
        # Accounted for when a state file claims the chain (hashed naming) or
        # when the legacy "QUARANTINE-<instance_id>" name still has one.
        known=0
        for f in "$QUARANTINE_STATE_DIR"/*.env; do
            [ -e "$f" ] || continue
            if grep -qx "CHAIN=$ch" "$f" 2>/dev/null; then known=1; break; fi
        done
        [ "$known" = "1" ] && continue
        iid="${ch#QUARANTINE-}"
        [ -e "$QUARANTINE_STATE_DIR/${iid}.env" ] && continue
        ips=$({ iptables -S FORWARD; iptables -S INPUT; } 2>/dev/null \
            | grep -E -- " -j ${ch}\$" \
            | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}/32' | sed 's|/32$||' | sort -u)
        busy=0
        for ip2 in $ips; do
            if live_container_ips | grep -qw "$ip2"; then busy=1; break; fi
        done
        if [ "$busy" = "0" ]; then
            log "reconcile: removing orphaned quarantine chain $ch"
            flush_quarantine_chain "$ch"
        fi
    done
    return 0
}

# ---------------------------------------------------------------------------
# Event processing
# ---------------------------------------------------------------------------
declare -A last_alert
should_dedup() {
    local key="$1"
    local now=$(date +%s)
    local prev="${last_alert[$key]:-0}"
    if [ $((now - prev)) -lt 60 ]; then
        return 0
    fi
    last_alert["$key"]="$now"
    return 1
}

process_falco_event() {
    local line="$1"
    local rule=$(echo "$line" | jq -r '.rule // empty')
    local priority=$(echo "$line" | jq -r '.priority // empty')
    local output=$(echo "$line" | jq -r '.output // empty')
    local tags=$(echo "$line" | jq -r '.tags // [] | join(",")')
    local iid=$(echo "$line" | jq -r '.output_fields["container.name"] // empty')
    local cname="$iid"
    local cid=$(echo "$line" | jq -r '.output_fields["container.id"] // empty')
    local dst_ip=$(echo "$line" | jq -r '.output_fields["fd.rip"] // empty')

    # Instance id: container name is "nc-<instanceId>"; fall back to the
    # nairacloud.instance docker label via container id.
    if [ -n "$iid" ]; then
        iid="${iid#nc-}"
    fi
    if [ -z "$iid" ] && [ -n "$cid" ]; then
        iid=$(docker inspect "$cid" --format '{{index .Config.Labels "nairacloud.instance"}}' 2>/dev/null || echo "")
        [ -z "$iid" ] || cname="nc-$iid"
    fi
    [ -z "$iid" ] && { [ -n "$rule" ] && log "skip: no instance for rule=$rule cid=${cid:-?}"; return 0; }

    local is_threat=0
    case ",$tags," in
        *,breakout,*|*,threat,*) is_threat=1 ;;
    esac
    [ -z "$priority" ] && priority="INFO"
    priority=$(printf '%s' "$priority" | tr '[:lower:]' '[:upper:]')

    case " $QUARANTINE_PRIORITIES " in
        *" $priority "*)
            if [ "$is_threat" = "1" ]; then
                should_dedup "q:$iid:$rule" && return 0
                if [ "$(quarantine_mode)" != "enforce" ]; then
                    # Control plane is in dry-run: record + alert, never contain.
                    log "BREAKOUT (dry-run, no containment): instance=$iid rule=$rule priority=$priority tags=$tags"
                    alert_control_plane "$iid" "$rule" "$output" "$priority" "$dst_ip"
                    return 0
                fi
                log "BREAKOUT DETECTED: instance=$iid rule=$rule priority=$priority tags=$tags"
                local container_id=$(resolve_container "$iid")
                [ -z "$container_id" ] && container_id="$cid"
                quarantine_instance "$iid" "Falco rule: $rule - $output" "$container_id"
                alert_control_plane "$iid" "$rule" "$output" "$priority" "$dst_ip"
            else
                should_dedup "a:$iid:$rule" && return 0
                log "ALERT (no quarantine, no breakout/threat tag): instance=$iid rule=$rule priority=$priority"
                alert_control_plane "$iid" "$rule" "$output" "$priority" "$dst_ip"
            fi
            ;;
        *)
            log "info: instance=$iid rule=$rule priority=$priority"
            ;;
    esac
}

main() {
    log "NairaCloud Falco Watchdog starting (node=$NODE_ID) tailing $FALCO_LOG"

    # Release containment rules whose container is gone / replaced, at boot and
    # periodically, so a rebuilt instance is never firewalled by a stale rule.
    ( while true; do reconcile_quarantines || true; sleep 30; done ) &
    RECONCILE_PID=$!
    log "quarantine reconciler started (pid=$RECONCILE_PID)"

    # Wait for the log file (falco may not have created it yet), then stream.
    while [ ! -f "$FALCO_LOG" ]; do
        log "waiting for $FALCO_LOG ..."
        sleep 5
    done

    # Start from the CURRENT end so we don't replay ancient events on boot.
    tail -n0 -F "$FALCO_LOG" | while IFS= read -r line; do
        process_falco_event "$line"
    done
}

RECONCILE_PID=""
trap '[ -n "$RECONCILE_PID" ] && kill "$RECONCILE_PID" 2>/dev/null || true; log "Watchdog shutting down"; exit 0' SIGTERM SIGINT

main