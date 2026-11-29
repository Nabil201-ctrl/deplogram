#!/bin/bash
# Fix cluster port forwarding for any NairaCloud node.
# Ensures ports 80, 443, 3000, 8000, 3001 are DNAT'd to the named container
# and FORWARD rules accept the traffic in both directions.

set -euo pipefail

# Default to the first running NairaCloud instance container if none is given.
CONTAINER_NAME="${1:-$(docker ps --filter 'name=^/nc-' --format '{{.Names}}' 2>/dev/null | head -n1)}"
if [ -z "$CONTAINER_NAME" ]; then
  echo "ERROR: no container name given and no running 'nc-*' instance found"
  echo "Usage: $0 <container-name>"
  exit 1
fi

# NEVER include port 22 here. DNATing 22 redirects the NODE'S OWN SSH into the
# instance and locks you out of the host (the instance sshd has a different host
# key + password). Instance SSH is published on dedicated high ports (22000+)
# by the node agent, e.g. -p 22006:22; it must never be hijacked onto 22.
PORTS=(80 443 3000 8000 3001)

# Resolve container IP
IP=$(docker inspect -f '{{range.NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$CONTAINER_NAME" 2>/dev/null)
if [ -z "$IP" ]; then
  echo "ERROR: container '$CONTAINER_NAME' not found or has no IP"
  exit 1
fi

echo "Container $CONTAINER_NAME has IP $IP"

# --- nat PREROUTING: DNAT external ingress to the container ---
# IMPORTANT: scope with `! -i docker0`. An unscoped PREROUTING DNAT also matches
# the INSTANCE'S OWN outbound traffic (e.g. container -> 1.1.1.1:80), DNATing it
# back into the container and silently breaking outbound HTTP/HTTPS (and ACME).
for port in "${PORTS[@]}"; do
  iptables -t nat -C PREROUTING ! -i docker0 -p tcp --dport "$port" -j DNAT --to-destination "$IP:$port" 2>/dev/null || \
    iptables -t nat -A PREROUTING ! -i docker0 -p tcp --dport "$port" -j DNAT --to-destination "$IP:$port"
  # remove any legacy unscoped rule that older runs of this script installed
  iptables -t nat -D PREROUTING -p tcp --dport "$port" -j DNAT --to-destination "$IP:$port" 2>/dev/null || true
done

# --- nat OUTPUT: DNAT local traffic to container (so host can reach ports directly) ---
for port in "${PORTS[@]}"; do
  iptables -t nat -C OUTPUT -p tcp -d 127.0.0.1 --dport "$port" -j DNAT --to-destination "$IP:$port" 2>/dev/null || \
    iptables -t nat -I OUTPUT -p tcp -d 127.0.0.1 --dport "$port" -j DNAT --to-destination "$IP:$port"
done

# --- filter FORWARD: accept traffic to container (DOCKER-USER is the user-editable chain) ---
for port in 80 443 3000 8000 3001; do
  iptables -C DOCKER-USER -i eth0 -o docker0 -d "$IP" -p tcp --dport "$port" -j ACCEPT 2>/dev/null || \
    iptables -I DOCKER-USER 1 -i eth0 -o docker0 -d "$IP" -p tcp --dport "$port" -j ACCEPT
  # Also accept from input lo (for locally DNAT'd traffic)
  iptables -C DOCKER-USER -i lo -o docker0 -d "$IP" -p tcp --dport "$port" -j ACCEPT 2>/dev/null || \
    iptables -I DOCKER-USER 1 -i lo -o docker0 -d "$IP" -p tcp --dport "$port" -j ACCEPT
done

# --- Also accept from any non-docker bridge interface (covers VLANs, etc.) ---
for port in 80 443 3000 8000 3001; do
  iptables -C DOCKER-USER ! -i docker0 -o docker0 -d "$IP" -p tcp --dport "$port" -j ACCEPT 2>/dev/null || \
    iptables -I DOCKER-USER 1 ! -i docker0 -o docker0 -d "$IP" -p tcp --dport "$port" -j ACCEPT
done

# --- INPUT: accept on host for published ports ---
iptables -C INPUT -p tcp -m multiport --dports 80,443,3000,8000,3001 -j ACCEPT 2>/dev/null || \
  iptables -I INPUT 1 -p tcp -m multiport --dports 80,443,3000,8000,3001 -j ACCEPT

echo "Done. iptables fixed for container $CONTAINER_NAME ($IP)."
echo "Verify ingress: curl -sS http://$IP:3000/health"

# --- post-build check: the instance must have outbound internet ---
# ICMP is NOT a valid test. The known failure mode (an unscoped DNAT rule on
# ports 80/443/3000/8000/3001) lets ping succeed while real HTTP/HTTPS gets
# redirected back into the container. So probe real HTTPS over TCP from inside
# the instance. Any of curl/wget counts as success.
internet_ok=0
for url in https://www.google.com https://acme-v02.api.letsencrypt.org/directory; do
  if docker exec "$CONTAINER_NAME" sh -c "command -v curl >/dev/null 2>&1 && curl -4 -fsS -m10 -o /dev/null '$url'" 2>/dev/null; then internet_ok=1; break; fi
  if docker exec "$CONTAINER_NAME" sh -c "command -v wget >/dev/null 2>&1 && wget -q -T10 -O /dev/null '$url'" 2>/dev/null; then internet_ok=1; break; fi
done

if [ "$internet_ok" -eq 1 ]; then
  echo "Internet: OK - instance $CONTAINER_NAME can reach the internet."
else
  echo "Internet: FAIL - instance $CONTAINER_NAME has NO outbound internet." >&2
  echo "  Likely an unscoped DNAT rule hijacking outbound traffic." >&2
  echo "  Inspect: iptables -t nat -S | grep DNAT   (every DNAT must be scoped with '! -i docker0')" >&2
  exit 2
fi
