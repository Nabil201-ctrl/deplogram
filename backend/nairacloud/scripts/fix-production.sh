#!/bin/bash
# NairaCloud Production Fix Script
# Run as root on the control-plane VPS (169.58.248.177)
# Fixes: api.nairacloud.xyz not reachable over HTTPS
set -euo pipefail

log() { echo "[fix-nairacloud] $*"; }

# ---------------------------------------------------------------------------
# 0. Preflight
# ---------------------------------------------------------------------------
[ "$EUID" -eq 0 ] || { echo "must run as root"; exit 1; }

log "Starting NairaCloud production fix..."

# ---------------------------------------------------------------------------
# 1. Ensure nginx is installed and running
# ---------------------------------------------------------------------------
log "Checking nginx..."
if ! command -v nginx >/dev/null 2>&1; then
    apt-get update -qq && apt-get install -y nginx
fi

# Test nginx config
if ! nginx -t 2>&1; then
    log "nginx config test failed — checking config..."
fi

systemctl enable nginx 2>/dev/null || true
systemctl restart nginx 2>/dev/null || true
log "nginx: $(systemctl is-active nginx 2>/dev/null || echo 'inactive')"

# ---------------------------------------------------------------------------
# 2. Obtain/renew SSL certificate for api.nairacloud.xyz
# ---------------------------------------------------------------------------
log "Setting up SSL certificate via certbot..."
if ! command -v certbot >/dev/null 2>&1; then
    apt-get update -qq && apt-get install -y certbot python3-certbot-nginx
fi

# Ensure the webroot for ACME challenges exists
mkdir -p /var/www/html

# Request or renew certificate
if [ ! -f /etc/letsencrypt/live/api.nairacloud.xyz/fullchain.pem ]; then
    log "Requesting new SSL certificate for api.nairacloud.xyz..."
    certbot --nginx -d api.nairacloud.xyz --non-interactive --agree-tos --redirect \
        || log "WARN: certbot initial request failed — will try renewal mode"
else
    log "Renewing existing SSL certificate..."
    certbot renew --nginx --quiet 2>/dev/null || true
fi

# Verify certificate exists
if [ -f /etc/letsencrypt/live/api.nairacloud.xyz/fullchain.pem ]; then
    log "SSL certificate: OK"
else
    log "ERROR: SSL certificate still missing after certbot"
    exit 1
fi

# ---------------------------------------------------------------------------
# 3. Reload nginx with SSL config
# ---------------------------------------------------------------------------
log "Reloading nginx..."
nginx -t && systemctl reload nginx
log "nginx after reload: $(systemctl is-active nginx 2>/dev/null || echo 'inactive')"

# ---------------------------------------------------------------------------
# 4. Check UFW — ensure 443/tcp is open
# ---------------------------------------------------------------------------
log "Checking UFW firewall..."
if command -v ufw >/dev/null 2>&1; then
    ufw allow 443/tcp 2>/dev/null || true
    ufw allow 80/tcp 2>/dev/null || true
    ufw allow 22/tcp 2>/dev/null || true
    log "UFW status: $(ufw status 2>/dev/null | grep -cE '443/tcp|80/tcp|22/tcp') public rules"
fi

# ---------------------------------------------------------------------------
# 5. Build the backend if dist is missing
# ---------------------------------------------------------------------------
NAIRA_DIR="/root/nairacloud"
if [ -d "$NAIRA_DIR/backend" ]; then
    log "Checking backend build..."
    cd "$NAIRA_DIR/backend"
    if [ ! -f dist/apps/api/main.js ]; then
        log "Building backend API..."
        npm install 2>&1 | tail -3
        npm run build:api 2>&1 | tail -5
    fi
    if [ ! -f dist/apps/worker/main.js ]; then
        log "Building backend worker..."
        npm run build:worker 2>&1 | tail -5
    fi
    if [ ! -f dist/apps/ws-gateway/main.js ]; then
        log "Building backend WS gateway..."
        npm run build:ws 2>&1 | tail -5
    fi
    log "Backend build: OK"
else
    log "WARN: /root/nairacloud/backend not found — skipping backend build"
fi

# ---------------------------------------------------------------------------
# 6. Ensure .env exists
# ---------------------------------------------------------------------------
if [ ! -f "$NAIRA_DIR/backend/.env" ]; then
    if [ -f "$NAIRA_DIR/backend/.env.example" ]; then
        log "Creating .env from .env.example..."
        cp "$NAIRA_DIR/backend/.env.example" "$NAIRA_DIR/backend/.env"
        log "WARN: You must edit .env and set real values (DATABASE_URL, REDIS_URL, JWT secrets, Paystack keys)"
    else
        log "ERROR: No .env or .env.example found"
    fi
fi

# ---------------------------------------------------------------------------
# 7. Start systemd services
# ---------------------------------------------------------------------------
log "Starting systemd services..."

# API
if [ -f /etc/systemd/system/nairacloud-api.service ]; then
    systemctl daemon-reload
    systemctl enable nairacloud-api 2>/dev/null || true
    systemctl restart nairacloud-api 2>/dev/null || true
    log "nairacloud-api: $(systemctl is-active nairacloud-api 2>/dev/null || echo 'inactive')"
fi

# Worker
if [ -f /etc/systemd/system/nairacloud-worker.service ]; then
    systemctl enable nairacloud-worker 2>/dev/null || true
    systemctl restart nairacloud-worker 2>/dev/null || true
    log "nairacloud-worker: $(systemctl is-active nairacloud-worker 2>/dev/null || echo 'inactive')"
fi

# WS Gateway
if [ -f /etc/systemd/system/nairacloud-ws-gateway.service ]; then
    systemctl enable nairacloud-ws-gateway 2>/dev/null || true
    systemctl restart nairacloud-ws-gateway 2>/dev/null || true
    log "nairacloud-ws-gateway: $(systemctl is-active nairacloud-ws-gateway 2>/dev/null || echo 'inactive')"
fi

# ---------------------------------------------------------------------------
# 8. Verify health endpoints
# ---------------------------------------------------------------------------
log "Verifying health endpoints..."
sleep 5

echo ""
echo "=== Direct API health (port 3000) ==="
curl -s -o /dev/null -w "HTTP %{http_code} | %{time_total}s\n" --max-time 10 http://127.0.0.1:3000/health 2>&1 || echo "  FAILED"

echo ""
echo "=== Direct WS gateway health (port 3002) ==="
curl -s -o /dev/null -w "HTTP %{http_code} | %{time_total}s\n" --max-time 10 http://127.0.0.1:3002/health 2>&1 || echo "  FAILED"

echo ""
echo "=== HTTPS via nginx (port 443) ==="
curl -s -o /dev/null -w "HTTP %{http_code} | %{time_total}s\n" --max-time 10 https://api.nairacloud.xyz/health 2>&1 || echo "  FAILED"

echo ""
echo "=== HTTP redirect via nginx (port 80) ==="
curl -s -o /dev/null -w "HTTP %{http_code} | %{time_total}s\n" --max-time 10 http://api.nairacloud.xyz/health 2>&1 || echo "  FAILED"

echo ""
echo "=== Listening ports ==="
ss -tlnp | grep -E ':(80|443|3000|3002)\b' || echo "  (ss not available or no matching ports)"

echo ""
log "Fix script complete. If HTTPS still fails, check:"
log "  - systemctl status nginx"
log "  - systemctl status nairacloud-api"
log "  - certbot certificates"
log "  - ufw status verbose"
log "  - journalctl -u nairacloud-api -f"
