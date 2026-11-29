#!/bin/bash
# NairaCloud MFA Stop Token Generator
# Generates a time-limited MFA token to allow stopping protected services
# Usage: ./generate-mfa-stop-token.sh [service_name] [ttl_seconds]
#   service_name: "falco", "nairacloud-watchdog", or "all" (default: all)
#   ttl_seconds: token validity in seconds (default: 300)

set -euo pipefail

SERVICE="${1:-all}"
TTL="${2:-300}"
# No default: a published example seed would let anyone generate stop tokens.
MFA_SECRET="${NAIRACLOUD_MFA_SECRET:-}"
TOKEN_FILE="/run/nairacloud/mfa-stop-token"

# Generate current TOTP
TOTP=$(oathtool --base32 --totp "$MFA_SECRET" 2>/dev/null)

if [ -z "$TOTP" ]; then
    echo "ERROR: Failed to generate TOTP. Is oathtool installed and MFA secret set?" >&2
    exit 1
fi

TIMESTAMP=$(date +%s)
TOKEN_DATA="${TIMESTAMP}|${SERVICE}|${TOTP}"

# Write token file (restricted permissions)
mkdir -p "$(dirname "$TOKEN_FILE")"
echo "$TOKEN_DATA" > "$TOKEN_FILE"
chmod 600 "$TOKEN_FILE"

echo "MFA stop token generated:"
echo "  Service: $SERVICE"
echo "  TTL: ${TTL}s (expires $(date -d @$(( $(date +%s) + TTL )) +%Y-%m-%dT%H:%M:%SZ))"
echo "  Token file: $TOKEN_FILE"
echo ""
echo "Token content (for manual use):"
echo "$TOKEN_DATA"
echo ""
echo "To stop a service now:"
echo "  systemctl stop falco"
echo "  systemctl stop nairacloud-watchdog"
echo ""
echo "Token auto-expires in ${TTL}s and is single-use (consumed on first use)."