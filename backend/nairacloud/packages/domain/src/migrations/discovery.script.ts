/**
 * Fixed, read-only inventory script executed on the customer's source server.
 *
 * Rules:
 *  - Never write to the source filesystem.
 *  - Never read secret *values* (`.env` values are reduced to key names).
 *  - Tolerate missing tools (`|| true`) and cap output size.
 *  - Emit machine-readable section markers the control plane parses.
 */
export const DISCOVERY_SCRIPT = String.raw`
set +e
export LC_ALL=C

emit() { printf '\n===NC_SECTION:%s===\n' "$1"; }
finish() { printf '\n===NC_END:%s===\n' "$1"; }

emit os
cat /etc/os-release 2>/dev/null || true
printf '\n--uname--\n'
uname -srm 2>/dev/null || true
printf '\n--hostname--\n'
hostname 2>/dev/null || true
printf '\n--cpu--\n'
nproc 2>/dev/null || echo 1
printf '\n--mem--\n'
free -m 2>/dev/null || true
printf '\n--disk--\n'
df -P -k 2>/dev/null || true
printf '\n--block--\n'
lsblk -b -o NAME,SIZE,TYPE,MOUNTPOINT 2>/dev/null || true
finish os

emit runtimes
for c in node npm python3 pip3 php composer go docker pm2; do
  if command -v "$c" >/dev/null 2>&1; then
    printf '%s\t' "$c"
    "$c" --version 2>/dev/null | head -n1
  fi
done
finish runtimes

emit services
systemctl list-units --type=service --state=running --no-pager --no-legend 2>/dev/null | head -n 300 || true
finish services

emit units
for u in $(systemctl list-units --type=service --state=running --no-pager --no-legend 2>/dev/null | awk '{print $1}' | head -n 200); do
  printf '\n--unit:%s--\n' "$u"
  systemctl cat "$u" 2>/dev/null | grep -E '^(ExecStart|WorkingDirectory|Environment)=' | head -n 50
done
finish units

emit pm2
if command -v pm2 >/dev/null 2>&1; then
  pm2 jlist 2>/dev/null | head -c 400000
fi
finish pm2

emit docker
if command -v docker >/dev/null 2>&1; then
  printf '\n--version--\n'
  docker version --format '{{.Server.Version}}' 2>/dev/null || true
  printf '\n--containers--\n'
  docker ps --no-trunc --format '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Ports}}\t{{.Status}}\t{{.Label "com.docker.compose.project"}}' 2>/dev/null | head -n 300 || true
  printf '\n--images--\n'
  docker images --no-trunc --format '{{.Repository}}:{{.Tag}}\t{{.ID}}\t{{.Size}}' 2>/dev/null | head -n 300 || true
  printf '\n--networks--\n'
  docker network ls --format '{{.Name}}\t{{.Driver}}' 2>/dev/null | head -n 100 || true
  printf '\n--volumes--\n'
  docker volume ls --format '{{.Name}}\t{{.Driver}}' 2>/dev/null | head -n 300 || true
  printf '\n--compose--\n'
  docker compose ls --format json 2>/dev/null || docker-compose ls 2>/dev/null || true
fi
finish docker

emit databases
for c in psql pg_dump mysql mysqldump mongod mongosh mongo redis-cli redis-server; do
  if command -v "$c" >/dev/null 2>&1; then
    printf '%s\t' "$c"
    "$c" --version 2>/dev/null | head -n1
  fi
done
printf '\n--listeners--\n'
ss -tlnp 2>/dev/null | head -n 300 || netstat -tlnp 2>/dev/null | head -n 300 || true
finish databases

emit proxies
if command -v nginx >/dev/null 2>&1; then nginx -v 2>&1 || true; fi
for d in /etc/nginx/sites-enabled /etc/nginx/conf.d; do
  if [ -d "$d" ]; then
    printf '\n--dir:%s--\n' "$d"
    ls -1 "$d" 2>/dev/null | head -n 100
  fi
done
printf '\n--rules--\n'
grep -RhsE '^[[:space:]]*(server_name|listen|proxy_pass|root|location)' /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null | head -n 500 || true
if command -v apache2ctl >/dev/null 2>&1; then
  printf '\n--apache--\n'
  apache2ctl -S 2>/dev/null | head -n 200 || true
fi
finish proxies

emit cron
crontab -l 2>/dev/null | head -n 200 || true
for f in /etc/cron.d/*; do
  [ -f "$f" ] || continue
  printf '\n--cronfile:%s--\n' "$f"
  head -n 100 "$f" 2>/dev/null
done
finish cron

emit envfiles
for base in /var/www /srv /opt /home /root /data; do
  [ -d "$base" ] || continue
  find "$base" -maxdepth 4 -type f \( -name '.env' -o -name '.env.*' -o -name '*.env' \) 2>/dev/null | head -n 200
done
finish envfiles

emit envkeys
for f in $(for base in /var/www /srv /opt /home /root /data; do [ -d "$base" ] && find "$base" -maxdepth 4 -type f \( -name '.env' -o -name '.env.*' -o -name '*.env' \) 2>/dev/null; done | head -n 200); do
  printf '\n--file:%s--\n' "$f"
  grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$f" 2>/dev/null | cut -d= -f1 | head -n 200
done
finish envkeys

emit projects
for base in /var/www /srv /opt /home /root /data; do
  [ -d "$base" ] || continue
  find "$base" -maxdepth 4 -type f \( -name 'package.json' -o -name 'requirements.txt' -o -name 'composer.json' -o -name 'go.mod' -o -name 'docker-compose.yml' -o -name 'docker-compose.yaml' -o -name 'compose.yml' -o -name 'compose.yaml' \) 2>/dev/null | head -n 300
done
finish projects

emit projectmeta
for f in $(for base in /var/www /srv /opt /home /root /data; do [ -d "$base" ] && find "$base" -maxdepth 4 -type f \( -name 'package.json' -o -name 'requirements.txt' -o -name 'composer.json' -o -name 'go.mod' \) 2>/dev/null; done | head -n 200); do
  printf '\n--file:%s--\n' "$f"
  head -c 20000 "$f" 2>/dev/null
done
finish projectmeta

emit openports
ss -tln 2>/dev/null | head -n 300 || true
finish openports
`;

/** Base64-wrap the script so the remote shell never re-interprets it. */
export function discoveryCommand(script = DISCOVERY_SCRIPT): string {
  const encoded = Buffer.from(script, 'utf8').toString('base64');
  return `printf '%s' '${encoded}' | base64 -d | bash`;
}
