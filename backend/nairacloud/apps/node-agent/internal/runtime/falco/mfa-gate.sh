#!/bin/bash
# NairaCloud Watchdog MFA Gate
# Prevents watchdog/falco services from being stopped without valid MFA token
# Called via systemd ExecStopPre

set -euo pipefail

MFA_TOKEN_FILE="/run/nairacloud/mfa-stop-token"
MFA_TTL_SECONDS=300  # 5 minutes

log() {
    echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] MFA-GATE: $*" | systemd-cat -t nairacloud-mfa-gate -p info
}

error() {
    echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] MFA-GATE ERROR: $*" | systemd-cat -t nairacloud-mfa-gate -p err
}

verify_mfa_token() {
    local token="$1"
    local service="$2"
    
    if [ ! -f "$MFA_TOKEN_FILE" ]; then
        error "No MFA token file found at $MFA_TOKEN_FILE"
        return 1
    fi
    
    # Read stored token data
    local stored_data=$(cat "$MFA_TOKEN_FILE" 2>/dev/null || echo "")
    if [ -z "$stored_data" ]; then
        error "Empty MFA token file"
        return 1
    fi
    
    # Parse token (format: timestamp|service|totp_code)
    local stored_timestamp=$(echo "$stored_data" | cut -d'|' -f1)
    local stored_service=$(echo "$stored_data" | cut -d'|' -f2)
    local stored_totp=$(echo "$stored_data" | cut -d'|' -f3)
    
    # Check service matches
    if [ "$stored_service" != "$service" ] && [ "$stored_service" != "all" ]; then
        error "Token not valid for service: $service"
        return 1
    fi
    
    # Check TTL
    local now=$(date +%s)
    local age=$((now - stored_timestamp))
    if [ $age -gt $MFA_TTL_SECONDS ]; then
        error "MFA token expired (age: ${age}s, max: ${MFA_TTL_SECONDS}s)"
        return 1
    fi
    
    # Verify TOTP (using the same secret as control plane MFA)
    # Fail closed: no secret configured means oathtool cannot produce a code,
    # so the gate denies the stop instead of accepting a public example seed.
    local mfa_secret="${NAIRACLOUD_MFA_SECRET:-}"
    local current_totp=$(oathtool --base32 --totp "$mfa_secret" 2>/dev/null || echo "")
    
    if [ "$current_totp" != "$stored_totp" ]; then
        error "Invalid TOTP code"
        return 1
    fi
    
    # Token valid - consume it (single use)
    rm -f "$MFA_TOKEN_FILE"
    log "MFA verification successful for $service"
    return 0
}

main() {
    local service="${1:-unknown}"
    
    log "MFA gate check for service stop: $service"
    
    # Check for MFA token in environment (for manual override)
    if [ -n "${NAIRACLOUD_MFA_STOP_TOKEN:-}" ]; then
        if verify_mfa_token "$NAIRACLOUD_MFA_STOP_TOKEN" "$service"; then
            log "MFA token from environment verified"
            exit 0
        fi
    fi
    
    # Check for token file
    if [ -f "$MFA_TOKEN_FILE" ]; then
        if verify_mfa_token "" "$service"; then
            log "MFA token file verified"
            exit 0
        fi
    fi
    
    # No valid MFA - deny stop
    error "MFA REQUIRED: Cannot stop $service without valid MFA token"
    error "Generate token: echo \"\$(date +%s)|$service|\$(oathtool --base32 --totp \$NAIRACLOUD_MFA_SECRET)\" > $MFA_TOKEN_FILE"
    exit 1
}

main "$@"