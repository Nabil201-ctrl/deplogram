#!/bin/bash
# NairaCloud Host Watchdog — Incus edition
# Tails /var/log/falco/falco.log (JSON lines, keep_alive) and stops Incus
# containers on CRITICAL/ALERT/EMERGENCY breakout/threat events.
#
# Reads falco's file output ONLY (falco gRPC is disabled). Resolves the
# instance from the container name (nc-<instanceId> convention) or the
# nairacloud.instance container config key.
#
set -euo pipefail

FALCO_LOG="${FALCO_LOG:-/var/log/falco/falco.log}"
QUARANTINE_DIR="${QUARANTINE_DIR:-/var/lib/nairacloud/quarantine}"
CONTROL_PLANE_URL="${NAIRACLOUD_API_URL:-https://api.nairacloud.xyz}"
HMAC_SECRET="${NAIRACLOUD_HMAC_SECRET:-}"
NODE_ID="${NODE_ID:-$(cat /var/lib/nairacloud/node-id 2>/dev/null || echo 'host-vmi3538589')}"
# Priorities that trigger an automatic container stop (NOTICE/WARNING/HIGH are
# logged + alerted but never enforced to avoid false-positive take-downs).
QUARANTINE_PRIORITIES="CRITICAL ALERT EMERGENCY"

mkdir -p "$QUARANTINE_DIR" /run/nairacloud

log() {
    echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"
}

# ---------------------------------------------------------------------------
# Control-plane alert (HMAC-signed)
# endpoint: POST /internal/nodes/:nodeId/breakouts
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
# Instance resolution via Incus
# ---------------------------------------------------------------------------
resolve_container() {
    # instance_id -> container name via incus config key nairacloud.instance
    local instance_id="$1"
    incus list --format csv -c n --filter "nairacloud.instance=${instance_id}" 2>/dev/null | head -1
}

# Fallback: match by container name starting with nc-<instanceId>
resolve_container_by_name() {
    local instance_id="$1"
    incus list --format csv -c n 2>/dev/null | grep "^nc-${instance_id}" | head -1
}

stop_incus_container() {
    local cname="$1"
    log "STOPPING Incus container: $cname"
    incus stop "$cname" --force 2>/dev/null || log "WARN: could not stop container $cname"
}

quarantine_instance() {
    local instance_id="$1" reason="$2" container_name="$3"
    log "QUARANTINE: instance=$instance_id container=${container_name:-?} reason=$reason"

    local container_ip=""
    if [ -n "$container_name" ]; then
        container_ip=$(incus list --format csv -c 4 --filter "name=${container_name}" 2>/dev/null | head -1 | tr -d ' ' || echo "")
    fi

    stop_incus_container "${container_name:-$instance_id}"

    local qdir="$QUARANTINE_DIR/${instance_id}-$(date +%s)"
    mkdir -p "$qdir"
    printf '{"instanceId":"%s","reason":"%s","containerName":"%s","containerIp":"%s","timestamp":"%s","action":"stopped"}\n' \
        "$instance_id" "$reason" "${container_name:-}" "${container_ip:-}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        > "$qdir/quarantine.json"
    log "Instance $instance_id quarantined (container stopped) -> $qdir"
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
    local priority rule output instance_id container_name dst_ip

    priority=$(echo "$line" | jq -r '.priority // ""' 2>/dev/null || echo "")
    rule=$(echo "$line" | jq -r '.rule // ""' 2>/dev/null || echo "")
    output=$(echo "$line" | jq -r '.output // ""' 2>/dev/null || echo "")

    # Only act on quarantine-worthy priorities
    if ! echo " $QUARANTINE_PRIORITIES " | grep -q " $priority "; then
        return 0
    fi

    # Must carry a breakout/threat tag
    local tags
    tags=$(echo "$line" | jq -r '.tags // [] | join(",")' 2>/dev/null || echo "")
    if ! echo "$tags" | grep -qE 'breakout|threat'; then
        log "INFO: $priority event without breakout/threat tag — logged only: $rule"
        return 0
    fi

    # Extract instance from container name (nc-<id>) or config key
    local container_id
    container_id=$(echo "$line" | jq -r '.container.id // ""' 2>/dev/null || echo "")
    container_name=$(echo "$line" | jq -r '.container.name // ""' 2>/dev/null || echo "")
    dst_ip=$(echo "$line" | jq -r '.dst.ip // ""' 2>/dev/null || echo "")

    if [ -n "$container_name" ]; then
        # Strip nc- prefix if present
        if echo "$container_name" | grep -q '^nc-'; then
            instance_id="${container_name#nc-}"
        else
            instance_id="$container_name"
        fi
    elif [ -n "$container_id" ]; then
        instance_id="$container_id"
        container_name=$(resolve_container_by_name "$instance_id" 2>/dev/null || echo "")
    else
        log "WARN: no container info in event — cannot resolve instance: $rule"
        return 0
    fi

    local dedup_key="${instance_id}|${rule}|${priority}"
    if should_dedup "$dedup_key"; then
        return 0
    fi

    log "BREAKOUT DETECTED: instance=$instance_id rule=$rule priority=$priority output=$output"
    alert_control_plane "$instance_id" "$rule" "$output" "$priority" "$dst_ip"
    quarantine_instance "$instance_id" "$rule" "$container_name"
}

# ---------------------------------------------------------------------------
# Main loop — tail falco log
# ---------------------------------------------------------------------------
log "Starting NairaCloud host watchdog (tailing $FALCO_LOG)"
mkdir -p "$(dirname "$FALCO_LOG")"
touch "$FALCO_LOG"

tail -n 0 -F "$FALCO_LOG" 2>/dev/null | while IFS= read -r line; do
    [ -z "$line" ] && continue
    echo "$line" | jq . >/dev/null 2>&1 || continue
    process_falco_event "$line"
done
