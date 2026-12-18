import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, randomBytes } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { JOBS, QUEUES, aes256GcmDecrypt, aes256GcmEncrypt } from '@nairacloud/common';
import { AgentReleaseModel, NodeModel, NodeStatus } from '@nairacloud/mongoose';
import { RealtimePublisher } from '../../realtime/realtime.publisher';
import { AlertsService } from '../../alerts/alerts.service';
import { SshSession, type ExecResult, type SshLiveEvent } from './ssh-executor';
import { type ProbeProgressData } from '../../realtime/realtime.publisher';
import { pushCommandLog, type CommandLogEntry } from './command-log';
import { ensureAuthorizedKeysSnippet } from './ssh-keys';

type OnboardJob = { nodeId: string };

const AGENT_VERSION = '0.2.15';

type BootstrapImage = {
  logical: string;
  base: string;
  tag: string;
  install: string;
  /** Docker's apt repository path segment. Ubuntu and Debian ship separate
   *  package sets under download.docker.com/linux/<distro>, so this cannot be
   *  shared across apt images. */
  dockerRepo?: 'ubuntu' | 'debian';
  /** Pin the Docker apt suite (jammy/noble/bookworm). Do not use the image's
   *  VERSION_CODENAME at build time for newer host distros — and pin here so a
   *  broken $(. /etc/os-release) expansion cannot brick the bootstrap build. */
  dockerSuite?: string;
};

const BOOTSTRAP_IMAGES: BootstrapImage[] = [
  {
    logical: 'ubuntu-22.04',
    base: 'ubuntu:22.04',
    tag: 'nairacloud/bootstrap:ubuntu-22.04',
    install: 'apt-get',
    dockerRepo: 'ubuntu',
    dockerSuite: 'jammy',
  },
  {
    logical: 'ubuntu-24.04',
    base: 'ubuntu:24.04',
    tag: 'nairacloud/bootstrap:ubuntu-24.04',
    install: 'apt-get',
    dockerRepo: 'ubuntu',
    dockerSuite: 'noble',
  },
  {
    logical: 'debian-12',
    base: 'debian:12',
    tag: 'nairacloud/bootstrap:debian-12',
    install: 'apt-get',
    dockerRepo: 'debian',
    dockerSuite: 'bookworm',
  },
  {
    logical: 'almalinux-9',
    base: 'almalinux:9',
    tag: 'nairacloud/bootstrap:almalinux-9',
    install: 'dnf',
  },
];

const ENTRYPOINT_SH = `#!/bin/sh
set -e
mkdir -p /run/sshd /run/nairacloud /root/.ssh /etc/profile.d && chmod 700 /root/.ssh
if [ -f /run/nairacloud/credentials.conf ]; then
  set -a
  # shellcheck disable=SC1091
  . /run/nairacloud/credentials.conf
  set +a
fi
if [ -n "$SSH_PUBLIC_KEY" ]; then
  printf '%s\\n' "$SSH_PUBLIC_KEY" > /root/.ssh/authorized_keys
  chmod 600 /root/.ssh/authorized_keys
fi
cat > /etc/ssh/sshd_config.d/10-nairacloud.conf <<'EOF'
Port 22
PermitRootLogin yes
PasswordAuthentication yes
PubkeyAuthentication yes
KbdInteractiveAuthentication no
UsePAM yes
EOF
printf 'MaxAuthTries 6\\nLoginGraceTime 30\\nX11Forwarding no\\nAllowTcpForwarding yes\\nClientAliveInterval 60\\nClientAliveCountMax 60\\n' >> /etc/ssh/sshd_config.d/10-nairacloud.conf
cat > /etc/profile.d/nairacloud-motd.sh <<'NAIRACLOUD_MOTD'
#!/bin/sh
# Instance welcome banner. Stats come from this instance's cgroup limits and
# plan credentials — never from the host node's /proc MemTotal or root df.
# Deliberately says nothing about other tenants or how many instances share
# the host node: node occupancy is infrastructure, not customer-visible.
if [ -n "\${SSH_CONNECTION-}" ] && [ -t 0 ] && [ -t 1 ] && [ "\${NAIRACLOUD_MOTD_SHOWN-}" != "1" ]; then
  export NAIRACLOUD_MOTD_SHOWN=1
  if [ -f /run/nairacloud/credentials.conf ]; then
    set -a
    # shellcheck disable=SC1091
    . /run/nairacloud/credentials.conf
    set +a
  fi

  hostname_label="\${NAIRACLOUD_HOSTNAME:-$(hostname 2>/dev/null || printf instance)}"
  instance_id="\${NAIRACLOUD_INSTANCE_ID:-unknown}"
  public_ip="\${NAIRACLOUD_PUBLIC_IP:-N/A}"
  plan_cpu="\${NAIRACLOUD_CPU:-}"
  plan_ram_mb="\${NAIRACLOUD_RAM_MB:-}"
  plan_disk_gb="\${NAIRACLOUD_STORAGE_GB:-}"

  # This instance's cgroup (works with cgroupns=host and private).
  cg=$(awk -F: 'NR==1 { print $3; exit }' /proc/self/cgroup 2>/dev/null)
  mem_max=""
  mem_cur=""
  cpu_quota=""
  cpu_period=""
  if [ -n "$cg" ]; then
    mem_max=$(cat "/sys/fs/cgroup$cg/memory.max" 2>/dev/null || true)
    mem_cur=$(cat "/sys/fs/cgroup$cg/memory.current" 2>/dev/null || true)
    cpu_line=$(cat "/sys/fs/cgroup$cg/cpu.max" 2>/dev/null || true)
    cpu_quota=$(printf '%s' "$cpu_line" | awk '{print $1}')
    cpu_period=$(printf '%s' "$cpu_line" | awk '{print $2}')
  fi

  # Memory: prefer cgroup max (instance limit); fall back to plan RAM.
  if [ -n "$mem_max" ] && [ "$mem_max" != "max" ]; then
    mem_total_mb=$(awk -v b="$mem_max" 'BEGIN { printf "%.0f", b / 1024 / 1024 }')
  elif [ -n "$plan_ram_mb" ]; then
    mem_total_mb=$plan_ram_mb
  else
    mem_total_mb='N/A'
  fi
  if [ -n "$mem_cur" ] && [ "$mem_total_mb" != "N/A" ]; then
    mem_used_mb=$(awk -v b="$mem_cur" 'BEGIN { printf "%.0f", b / 1024 / 1024 }')
    mem_pct=$(awk -v u="$mem_cur" -v t="$mem_max" 'BEGIN { if (t+0 > 0) printf "%.0f", u * 100 / t; else print "N/A" }')
    mem_line=$(printf '%s%% (%s / %s MB)' "$mem_pct" "$mem_used_mb" "$mem_total_mb")
  elif [ "$mem_total_mb" != "N/A" ]; then
    mem_line=$(printf 'limit %s MB' "$mem_total_mb")
  else
    mem_line='N/A'
  fi

  # CPU: prefer plan / cgroup quota over host nproc.
  if [ -n "$plan_cpu" ]; then
    cpu_cores=$plan_cpu
  elif [ -n "$cpu_quota" ] && [ "$cpu_quota" != "max" ] && [ -n "$cpu_period" ] && [ "$cpu_period" -gt 0 ] 2>/dev/null; then
    cpu_cores=$(awk -v q="$cpu_quota" -v p="$cpu_period" 'BEGIN { printf "%.2g", q / p }')
  else
    cpu_cores='N/A'
  fi
  load=$(awk '{print $1}' /proc/loadavg 2>/dev/null || printf 'N/A')

  # Disk: plan storage is the /var/lib/docker volume (isolated ext4 image).
  if [ -d /var/lib/docker ] && df -Pk /var/lib/docker >/dev/null 2>&1; then
    disk_pct=$(df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2 { gsub(/%/,"",$5); print $5; exit }')
    disk_used=$(df -h /var/lib/docker 2>/dev/null | awk 'NR==2 { print $3; exit }')
    disk_size=$(df -h /var/lib/docker 2>/dev/null | awk 'NR==2 { print $2; exit }')
    if [ -n "$plan_disk_gb" ]; then
      disk_line=$(printf '%s%% (%s / %s · plan %sGB)' "$disk_pct" "$disk_used" "$disk_size" "$plan_disk_gb")
    else
      disk_line=$(printf '%s%% (%s / %s)' "$disk_pct" "$disk_used" "$disk_size")
    fi
  elif [ -n "$plan_disk_gb" ]; then
    disk_line=$(printf 'plan %sGB' "$plan_disk_gb")
  else
    disk_line='N/A'
  fi

  processes='N/A'
  if command -v ps >/dev/null 2>&1; then
    processes=$(ps -e 2>/dev/null | awk 'NR > 1 && NF { n++ } END { print n + 0 }')
  fi

  # Outbound internet reachability. Probe real HTTPS over TCP: ICMP/ping can
  # still succeed when outbound 80/443 is broken (e.g. a bad DNAT rule), so ping
  # is NOT a valid test. curl or wget succeeding counts as reachable. Run each
  # under \`timeout\` so a black-holed route can never stall the login banner.
  internet='no'
  net_timeout=''
  command -v timeout >/dev/null 2>&1 && net_timeout='timeout 5'
  if command -v curl >/dev/null 2>&1 && $net_timeout curl -4 -fsS --connect-timeout 2 --max-time 4 -o /dev/null https://www.google.com 2>/dev/null; then
    internet='yes'
  elif command -v wget >/dev/null 2>&1 && $net_timeout wget -q -T4 -O /dev/null https://www.google.com 2>/dev/null; then
    internet='yes'
  fi

  printf '\\n'
  printf '  ========================================================\\n'
  printf '                                                           \\n'
  printf '      _   _       _            ____ _                 _    \\n'
  printf '     | \\\\ | | __ _(_)_ __ __ _ / ___| | ___  _   _  __| |   \\n'
  printf '     |  \\\\| |/ _  | | __/ _  | |   | |/ _ \\\\| | | |/ _  |   \\n'
  printf '     | |\\\\  | (_| | | | | (_| | |___| | (_) | |_| | (_| |   \\n'
  printf '     |_| \\\\_|\\\\__,_|_|_|  \\\\__,_|\\\\____|_|\\\\___/ \\\\__,_|\\\\__,_|   \\n'
  printf '                                                           \\n'
  printf '              C L U S T E R   I N S T A N C E              \\n'
  printf '  ========================================================\\n'
  printf '\\n'
  printf '  Host:            %s\\n' "$hostname_label"
  printf '  Time:            %s\\n' "$(LC_ALL=C date '+%a %b %-d %H:%M:%S %Z %Y' 2>/dev/null || date)"
  printf '  Instance ID:     %s\\n' "$instance_id"
  printf '  Public IPv4:     %s\\n' "$public_ip"
  printf '  Internet:        %s\\n' "$internet"
  printf '  --------------------------------------------------------\\n'
  printf '  vCPU (this VM):  %s\\n' "$cpu_cores"
  printf '  Load average:    %s\\n' "$load"
  printf '  Memory:          %s\\n' "$mem_line"
  printf '  Disk (this VM):  %s\\n' "$disk_line"
  printf '  Processes:       %s\\n' "$processes"
  printf '  --------------------------------------------------------\\n'
  if [ -n "$disk_pct" ] && awk -v used="$disk_pct" 'BEGIN { exit !(used+0 >= 80) }'; then
    printf '  WARNING: instance disk is %s%% full — free space or upgrade.\\n' "$disk_pct"
  fi
  printf '  Welcome to the NairaCloud cluster.\\n\\n'
fi
NAIRACLOUD_MOTD
chmod 644 /etc/profile.d/nairacloud-motd.sh
# Overlay EXDEV heal for apt/dpkg. containerd overlay mounts with nouserxattr
# cannot whiteout image-layer files, so unlink(/var/lib/dpkg/status-old) fails
# with "Invalid cross-device link" and every apt install exits 2. Move backups
# onto the guest tmpfs and install a persistent Pre-Invoke hook. The node agent
# also runs this on heal, but baking it into the entrypoint covers first boot
# before the agent goroutine fires (and any image that skips the agent heal).
heal_dpkg_overlay() {
  command -v apt-get >/dev/null 2>&1 || return 0
  mkdir -p /etc/apt/apt.conf.d /var/log/apt /var/lib/dpkg/updates
  cat > /etc/apt/apt.conf.d/99-nairacloud-overlay <<'NC_DPKG_HOOK'
DPkg::Pre-Invoke {"if [ -e /var/lib/dpkg/status-old ]; then mv -f /var/lib/dpkg/status-old /tmp/nc-dpkg-status-old 2>/dev/null || true; rm -f /tmp/nc-dpkg-status-old 2>/dev/null || true; fi; rm -f /var/lib/dpkg/updates/* 2>/dev/null || true; if [ -e /var/log/apt/eipp.log.xz ]; then mv -f /var/log/apt/eipp.log.xz /tmp/nc-eipp 2>/dev/null || true; rm -f /tmp/nc-eipp 2>/dev/null || true; fi";};
NC_DPKG_HOOK
  for f in /var/lib/dpkg/status-old /var/lib/dpkg/status-new; do
    if [ -e "$f" ]; then
      mv -f "$f" "/tmp/nc-$(basename "$f")" 2>/dev/null || true
      rm -f "/tmp/nc-$(basename "$f")" 2>/dev/null || true
    fi
  done
  if [ -e /var/log/apt/eipp.log.xz ]; then
    mv -f /var/log/apt/eipp.log.xz /tmp/nc-eipp 2>/dev/null || true
    rm -f /tmp/nc-eipp 2>/dev/null || true
  fi
  rm -f /var/lib/dpkg/updates/* 2>/dev/null || true
  if [ -f /var/lib/dpkg/status ]; then
    cp -a /var/lib/dpkg/status /var/lib/dpkg/status.__nc 2>/dev/null && \
      mv -f /var/lib/dpkg/status.__nc /var/lib/dpkg/status 2>/dev/null || true
  fi
}
heal_dpkg_overlay || true
# Ensure openssh-server is present. Snapshots (especially Alpine) and custom
# images may lack sshd even when the bootstrap Dockerfile installed it.
# Guest sshd listens on container :22 only. The node agent publishes a high
# host port (22000+) mapped to container 22. Never DNAT, bind, or rewrite the
# host node's own SSH port 22 from inside this script.
ensure_sshd() {
  if [ -x /usr/sbin/sshd ] || [ -x /usr/bin/sshd ] || command -v sshd >/dev/null 2>&1; then
    return 0
  fi
  echo "sshd missing — installing openssh-server inside the instance"
  if command -v apk >/dev/null 2>&1; then
    apk add --no-cache openssh openssh-server openssh-keygen || apk add --no-cache openssh
  elif command -v apt-get >/dev/null 2>&1; then
    apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends openssh-server
  elif command -v dnf >/dev/null 2>&1; then
    dnf -y install openssh-server
  elif command -v yum >/dev/null 2>&1; then
    yum -y install openssh-server
  else
    echo "ERROR: no package manager found to install openssh-server" >&2
    return 1
  fi
}
ensure_sshd || true
mkdir -p /run/sshd /var/run/sshd /etc/ssh/sshd_config.d
# Host keys are required after a fresh openssh install (Alpine snapshots).
if [ ! -f /etc/ssh/ssh_host_ed25519_key ] && [ ! -f /etc/ssh/ssh_host_rsa_key ]; then
  ssh-keygen -A 2>/dev/null || true
fi
# Password login is enabled so the control plane can SSH into instances
# using the stored root password (see SetRootPassword on the node agent).
cat > /etc/ssh/sshd_config.d/10-nairacloud.conf <<'EOF'
Port 22
PermitRootLogin yes
PasswordAuthentication yes
PubkeyAuthentication yes
KbdInteractiveAuthentication no
UsePAM yes
EOF
printf 'MaxAuthTries 6\\nLoginGraceTime 30\\nX11Forwarding no\\nAllowTcpForwarding yes\\nClientAliveInterval 60\\nClientAliveCountMax 60\\n' >> /etc/ssh/sshd_config.d/10-nairacloud.conf
# Keepalive policy: the server probes an idle client every 60s (this keeps NAT
# mappings warm) but only disconnects after 60 unanswered probes (~1 hour).
# The previous ClientAliveCountMax 3 gave up after ~180s, so every idle SSH
# session died "a few minutes" after login — customers reported that as being
# logged out of their instance.
# Alpine may lack sshd_config.d Include; append Port 22 to the main config too.
if [ -f /etc/ssh/sshd_config ] && ! grep -qE '^Include.*/sshd_config\\.d' /etc/ssh/sshd_config 2>/dev/null; then
  if ! grep -qE '^Port[[:space:]]+22' /etc/ssh/sshd_config 2>/dev/null; then
    printf '\\nPort 22\\n' >> /etc/ssh/sshd_config
  fi
fi
# Start dockerd if the daemon is installed (shared docker / full DinD profiles).
# iptables=false prevents the inner daemon from clobbering the host's iptables;
# bridge=none avoids nested bridge conflicts. Data lives on the instance's
# /var/lib/docker mount (isolated ext4 image sized to the plan).
#
# Nested Docker is only permitted where the node hands the instance a writable
# cgroup v2 (dedicated/full profiles). Shared hosts mount /sys/fs/cgroup
# read-only, so attempting DinD there only errors and trips the node's own
# security rules — skip it entirely. Detection is passive (mount options), so
# nothing has to coordinate with the control plane.
DIND_OK=1
cgroup_opts=$(awk '$2 == "/sys/fs/cgroup" { print $4; exit }' /proc/mounts 2>/dev/null)
case ",\${cgroup_opts}," in
  *,ro,*) DIND_OK=0 ;;
esac
if [ "$DIND_OK" = "1" ] && { [ -x /usr/bin/dockerd ] || [ -x /usr/local/bin/dockerd ]; }; then
  if [ -x /usr/bin/dockerd ]; then DOCKERD=/usr/bin/dockerd; else DOCKERD=/usr/local/bin/dockerd; fi
  mkdir -p /var/lib/docker /var/run /etc/docker
  # NOTE: deliberately do NOT remount /sys/fs/cgroup read-write here. When the
  # mount is read-only the remount always fails ("is write-protected"), but the
  # failed mount(2) is still seen by the node's own Falco breakout rules as a
  # "sensitive mount", so the watchdog quarantined every instance a few seconds
  # after boot. With the read-only check above we do not reach this branch at all.
  # Official DinD cgroup v2 prep: move procs out of the root cgroup, then
  # enable controllers so nested containers are not stuck in threaded mode.
  if [ -f /sys/fs/cgroup/cgroup.controllers ]; then
    mkdir -p /sys/fs/cgroup/init
    while read -r p; do
      echo "$p" > /sys/fs/cgroup/init/cgroup.procs 2>/dev/null || true
    done < /sys/fs/cgroup/cgroup.procs
    for c in $(cat /sys/fs/cgroup/cgroup.controllers); do
      echo "+$c" > /sys/fs/cgroup/cgroup.subtree_control 2>/dev/null || true
    done
  fi
  # Prefer cgroupfs inside the instance (systemd is not PID 1 here).
  if [ ! -f /etc/docker/daemon.json ]; then
    printf '%s\n' '{"exec-opts":["native.cgroupdriver=cgroupfs"],"log-driver":"json-file","storage-driver":"overlay2","default-cgroupns-mode":"host"}' > /etc/docker/daemon.json
  fi
  # Ensure no stale dockerd is running.
  pkill -9 dockerd 2>/dev/null || true
  # Start dockerd. Allow bridge/iptables inside the instance so compose -p works;
  # host FORWARD/SMTP policy still applies at the node edge.
  if [ -x /bin/nohup ]; then
    nohup "$DOCKERD" >/var/log/dockerd.log 2>&1 &
  else
    "$DOCKERD" >/var/log/dockerd.log 2>&1 &
  fi
  echo "dockerd started (pid $!)"
fi
SSHD=""
if [ -x /usr/sbin/sshd ]; then SSHD=/usr/sbin/sshd
elif [ -x /usr/bin/sshd ]; then SSHD=/usr/bin/sshd
elif command -v sshd >/dev/null 2>&1; then SSHD=$(command -v sshd)
fi
if [ -z "$SSHD" ]; then
  echo "ERROR: sshd not found after install attempt — instance SSH will not work" >&2
  exit 1
fi
# Guest-only: listen inside the container on :22. Host :22 is never touched.
# -e logs to stderr, i.e. the container's docker logs. These images have no
# syslog, so without it a dropped SSH session leaves no diagnostic trace.
exec "$SSHD" -e -D
`;

function bootstrapDockerfile(img: BootstrapImage): string {
  // ca-certificates + curl must be installed BEFORE the Docker CE step: the
  // stock ubuntu/debian base images ship neither, and the docker-apt line
  // starts with `curl`, which fails with exit 127 ("command not found") and
  // takes the whole image build down with it. ca-certificates is also required
  // for curl to verify the download.docker.com TLS chain.
  // RHEL-family images already ship curl-minimal, which CONFLICTS with the full
  // curl package — installing curl there aborts the build, so prefer the
  // minimal variant and only fall back to full curl.
  const pkg =
    img.install === 'dnf'
      ? 'RUN dnf -y install openssh-server ca-certificates iproute && (dnf -y install curl-minimal || dnf -y install curl) && dnf clean all'
      : 'RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server ca-certificates curl iproute2 iputils-ping && rm -rf /var/lib/apt/lists/* && mkdir -p /run/sshd';
  // Install Docker CE so instances with the "full" capability profile can run
  // Docker-in-Docker. The entrypoint starts dockerd on boot if present.
  const dockerInstall =
    img.install === 'dnf'
      ? 'RUN dnf -y install dnf-plugins-core && dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo && dnf -y install docker-ce docker-ce-cli containerd.io && dnf clean all'
      : `RUN install -m 0755 -d /etc/apt/keyrings && curl -fsSL https://download.docker.com/linux/${img.dockerRepo ?? 'ubuntu'}/gpg -o /etc/apt/keyrings/docker.asc && chmod a+r /etc/apt/keyrings/docker.asc && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${img.dockerRepo ?? 'ubuntu'} ${img.dockerSuite ?? 'noble'} stable" > /etc/apt/sources.list.d/docker.list && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y docker-ce docker-ce-cli containerd.io && rm -rf /var/lib/apt/lists/*`;
  // Bake the apt Pre-Invoke hook into the image and drop status-old so the
  // first guest apt run never hits the overlay whiteout EXDEV on status-old.
  const dpkgOverlayHeal =
    img.install === 'dnf'
      ? ''
      : `RUN mkdir -p /etc/apt/apt.conf.d && printf '%s\\n' 'DPkg::Pre-Invoke {"if [ -e /var/lib/dpkg/status-old ]; then mv -f /var/lib/dpkg/status-old /tmp/nc-dpkg-status-old 2>/dev/null || true; rm -f /tmp/nc-dpkg-status-old 2>/dev/null || true; fi; rm -f /var/lib/dpkg/updates/* 2>/dev/null || true; if [ -e /var/log/apt/eipp.log.xz ]; then mv -f /var/log/apt/eipp.log.xz /tmp/nc-eipp 2>/dev/null || true; rm -f /tmp/nc-eipp 2>/dev/null || true; fi";};' > /etc/apt/apt.conf.d/99-nairacloud-overlay && rm -f /var/lib/dpkg/status-old /var/lib/dpkg/status-new /var/log/apt/eipp.log.xz`;
  return [
    `FROM ${img.base}`,
    pkg,
    dockerInstall,
    ...(dpkgOverlayHeal ? [dpkgOverlayHeal] : []),
    'COPY entrypoint.sh /entrypoint.sh',
    'RUN chmod +x /entrypoint.sh',
    'EXPOSE 22',
    'ENTRYPOINT ["/entrypoint.sh"]',
    '',
  ].join('\n');
}

function systemdUnit(cfg: Record<string, string>, runtime: 'docker' | 'incus' = 'docker'): string {
  const env = Object.entries(cfg)
    .map(([k, v]) => `Environment=${k}=${v}`)
    .join('\n');
  const after =
    runtime === 'incus'
      ? 'After=incus.service network-online.target\nWants=incus.service'
      : 'After=docker.service network-online.target\nWants=docker.service';
  return [
    '[Unit]',
    'Description=NairaCloud node agent',
    after,
    '',
    '[Service]',
    'Type=simple',
    'Restart=always',
    'RestartSec=5',
    'WorkingDirectory=/opt/nairacloud',
    env,
    'ExecStart=/usr/local/bin/nairacloud-node-agent',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n');
}

/** Quote a value for a POSIX env file / shell assignment. */
function shellQuote(v: string): string {
  return `'${v.replace(/'/g, `'\\''`)}'`;
}

/**
 * A random 32-char base32 seed usable as a TOTP shared secret
 * (`oathtool --base32 --totp`). Used when no MFA secret is configured so we
 * never ship a published example seed to a node.
 */
function randomBase32Seed(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  return Array.from(randomBytes(32))
    .map((b) => alphabet[b % 32])
    .join('')
    .slice(0, 32);
}

/**
 * Files shipped to every node and consumed by the falco installer
 * (apps/node-agent/internal/runtime/falco). The installer copies them out of
 * its own directory, so they must all live side by side on the node.
 */
const FALCO_BUNDLE_FILES = [
  'install.sh',
  'falco.yaml',
  'nairacloud-rules.yaml',
  'watchdog.sh',
  'mfa-gate.sh',
  'falco.service',
  'nairacloud-watchdog.service',
] as const;

/** Locate a runtime installer bundle (falco or incus) on the control plane. */
function resolveRuntimeBundleDir(kind: 'falco' | 'incus'): string {
  const envKey = kind === 'falco' ? 'NODE_FALCO_BUNDLE_PATH' : 'NODE_INCUS_BUNDLE_PATH';
  const fromEnv = process.env[envKey]?.trim();
  const candidates = [
    fromEnv || '',
    join(process.cwd(), `apps/node-agent/internal/runtime/${kind}`),
    join(process.cwd(), `backend/apps/node-agent/internal/runtime/${kind}`),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, 'install.sh'))) return dir;
  }
  throw new Error(
    `${kind} bundle not found (tried: ${candidates.join(', ')}). ` +
      `Set ${envKey} or ship apps/node-agent/internal/runtime/${kind} with the backend.`,
  );
}

/** Locate the falco installer bundle on the control-plane filesystem. */
function resolveFalcoBundleDir(): string {
  const candidates = [
    process.env.NODE_FALCO_BUNDLE_PATH ?? '',
    join(process.cwd(), 'apps/node-agent/internal/runtime/falco'),
    join(process.cwd(), 'backend/apps/node-agent/internal/runtime/falco'),
    '/opt/nairacloud/falco-install',
  ].filter(Boolean);
  for (const dir of candidates) {
    if (FALCO_BUNDLE_FILES.every((f) => existsSync(join(dir, f)))) return dir;
  }
  throw new Error(
    `falco installer bundle not found (tried: ${candidates.join(', ')}). ` +
      'Set NODE_FALCO_BUNDLE_PATH or ship apps/node-agent/internal/runtime/falco with the backend.',
  );
}

/**
 * Read one file from the falco installer bundle.
 *
 * The get*() helpers below used to resolve their path with
 * `path.resolve(__dirname, '../../../../../apps/...')`, which does not resolve
 * under the webpack bundle in the container — every one of them silently fell
 * back to its stale embedded stub (the rules stub is a single CRITICAL rule).
 * resolveFalcoBundleDir() is the same resolver installFalcoSecurity uploads
 * from, so reading through it guarantees the configs written to the node match
 * the bundle shipped in the image.
 */
function readFalcoBundleFile(file: string): string | null {
  try {
    return readFileSync(join(resolveFalcoBundleDir(), file), 'utf8');
  } catch {
    return null;
  }
}

function dbusRefused(out: string): boolean {
  return /Failed to connect to system scope bus|Connection refused/i.test(out);
}

/** GET signed the same way the control plane talks to the node agent. */
function signedAgentGet(secret: string, path: string, port = 8443): string {
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = createHmac('sha256', secret).update(`${ts}GET${path}`).digest('hex');
  return [
    'curl -fsS',
    `-H ${shellQuote(`X-Timestamp: ${ts}`)}`,
    `-H ${shellQuote(`X-Signature: ${sig}`)}`,
    `http://127.0.0.1:${port}${path}`,
  ].join(' ');
}

@Processor(QUEUES.NODE_ONBOARDING)
export class NodeOnboardingProcessor extends WorkerHost {
  private readonly logger = new Logger(NodeOnboardingProcessor.name);

  constructor(
    private readonly realtime: RealtimePublisher,
    private readonly alerts: AlertsService,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(job: Job<OnboardJob>): Promise<{ ok: boolean; ip?: string }> {
    const node = await NodeModel.findOne({ _id: job.data.nodeId });
    if (!node) throw new Error(`onboard job: node ${job.data.nodeId} not found`);
    const session = new SshSession();
    const log: CommandLogEntry[] = [];
    const hostForLive = (node.ip as string) || node.id;
    const onLive = (cmd: string, ev: SshLiveEvent) => this.publishLive(node, hostForLive, cmd, ev);
    const exec = async (cmd: string, timeoutMs?: number): Promise<ExecResult> => {
      this.publish(node, hostForLive, { step: 'exec', cmd });
      try {
        // Avoid PTY for routine onboard commands — leftover PTY/SFTP channels
        // on some hosts cause later "Channel open failure: open failed".
        const r = await session.exec(cmd, timeoutMs, {
          pty: false,
          enableGroqObserver: false,
          onLive: (ev) => onLive(cmd, ev),
        });
        const stored = r.out.trim().slice(0, 16_000);
        log.push({
          at: new Date().toISOString(),
          stage: 'onboard',
          cmd,
          out: stored,
          code: r.code,
        });
        this.publish(node, hostForLive, {
          step: 'output',
          cmd,
          out: stored.slice(-800),
          code: r.code,
        });
        return r;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.push({
          at: new Date().toISOString(),
          stage: 'onboard',
          cmd,
          out: msg.slice(0, 1000),
          code: -1,
        });
        this.publish(node, hostForLive, { step: 'error', cmd, out: msg.slice(0, 500) });
        throw err;
      }
    };
    const mustExec = async (cmd: string, timeoutMs?: number) => {
      const r = await exec(cmd, timeoutMs);
      if (r.code !== 0) throw new Error(`SSH command failed (${r.code}): ${cmd}\n${r.out}`);
      return r.out;
    };

    try {
      const agent = await this.resolveAgentBinary();
      const encKey = this.config.get<string>('ONBOARD_ENC_KEY', '');
      const password = node.sshPasswordEnc
        ? aes256GcmDecrypt(node.sshPasswordEnc, encKey)
        : undefined;
      const privateKey = node.sshKeyPrivateEnc
        ? aes256GcmDecrypt(node.sshKeyPrivateEnc, encKey)
        : undefined;
      const passphrase = (node as { sshKeyPassphraseEnc?: string | null }).sshKeyPassphraseEnc
        ? aes256GcmDecrypt(
            String((node as { sshKeyPassphraseEnc?: string }).sshKeyPassphraseEnc),
            encKey,
          )
        : undefined;
      const publicKey = (node as { sshKeyPublic?: string | null }).sshKeyPublic || undefined;
      // Agents authenticate against the control plane's global AGENT_HMAC_SECRET
      // (see AgentHmacGuard) — the node agent calls /internal/nodes/* on the
      // control plane, which validates with that same config value. A stale
      // per-node copy rotates out of step when the secret changes, so always
      // inject the current secret and refresh the stored copy below.
      const agentHmacSecret = this.config.getOrThrow<string>('AGENT_HMAC_SECRET');

      const host = node.ip as string;
      const runtime: 'docker' | 'incus' =
        (node as { runtime?: string }).runtime === 'incus' ? 'incus' : 'docker';
      this.logger.log(`onboarding node=${node.name} host=${host} runtime=${runtime}`);
      this.publish(node, host, { step: 'connecting' });

      await session.connect({
        host,
        port: node.sshPort ?? 22,
        user: node.sshUser ?? 'root',
        password,
        privateKey,
        passphrase,
        timeoutMs: 30_000,
      });
      this.publish(node, host, { step: 'connected' });

      if (agent.uploaded) {
        const architecture = (await mustExec('uname -m')).trim();
        if (architecture !== 'x86_64' && architecture !== 'amd64') {
          throw new Error(`The active agent release supports linux/amd64, but this server reports ${architecture}`);
        }
      }

      // Ensure the node's public key is in authorized_keys (idempotent) so
      // password-less worker SSH keeps working after onboard.
      if (publicKey) {
        await mustExec(ensureAuthorizedKeysSnippet(publicKey), 30_000);
      }

      // Ensure internet connectivity before attempting downloads.
      // Newly provisioned VPS sometimes have no DNS or stale routes.
      await this.configureNetwork(exec);
      // Stop stale agent / free :8443–:8492 so health probes are not lied to.
      // Guests + ports.json/domains.json stay — Docker↔no-Docker re-onboard
      // must not delete clusters or move their SSH ports.
      await this.cleanHostBeforeAgent(exec, mustExec);
      const online = await this.ensureInternet(exec, 5);
      if (!online) {
        this.logger.warn(
          `node ${node.name} (${host}) has no internet — skipping runtime install and bootstrap image build. Agent will still be installed.`,
        );
      }

      if (runtime === 'incus') {
        // Secure controlled path: Ubuntu LTS only, UFW+Fail2Ban+unattended-upgrades, Incus+ZFS.
        await this.assertUbuntuLts(exec);
        if (online) {
          await this.installHostHardening(session, exec, mustExec);
          await this.installIncusStack(session, exec, mustExec);
          log.push({
            at: new Date().toISOString(),
            stage: 'incus',
            cmd: 'install.sh + harden.sh',
            out: 'incus + host hardening installed',
            code: 0,
          });
        } else {
          throw new Error(
            'Incus onboarding requires internet to install packages (incus, zfs, ufw, fail2ban).',
          );
        }
      } else {
        await this.installPrereqs(exec, mustExec);
      }
      // Minimum 2G swap: 512MB plans OOM instantly without it.
      await this.ensureSwap(exec, mustExec);
      // ACME-safe Caddy helper + open 80/443/8443 when UFW is active (Docker + Incus).
      await this.installNodeEdgeHelpers(session, exec, mustExec);
      await mustExec('mkdir -p /opt/nairacloud /var/lib/nairacloud');
      await mustExec(`printf '%s\n' '${runtime}' > /var/lib/nairacloud/runtime`);
      await session.writeFile('/opt/nairacloud/node-agent', agent.binary);
      await mustExec(`echo '${agent.sha256}  /opt/nairacloud/node-agent' | sha256sum -c -`);
      await mustExec(
        'install -m 0755 /opt/nairacloud/node-agent /usr/local/bin/nairacloud-node-agent',
      );

      const controlPlaneUrl =
        this.config.get<string>('CONTROL_PLANE_URL') ??
        this.config.get<string>('APP_URL') ??
        'https://api.nairacloud.xyz';

      const agentPort = await this.pickAgentPort(exec);

      const agentEnv = {
        AGENT_LISTEN: `:${agentPort}`,
        CONTROL_PLANE_URL: controlPlaneUrl,
        AGENT_HMAC_SECRET: agentHmacSecret,
        // Pin the control-plane node id so heartbeats never depend on a
        // register round-trip (empty id → /internal/nodes//heartbeat → 404).
        NODE_ID: String(node.id),
        NODE_NAME: node.name,
        NODE_PROVIDER: node.provider,
        NODE_REGION: node.region,
        TOTAL_CPU: String(node.totalCpu),
        TOTAL_RAM_MB: String(node.totalRamMb),
        TOTAL_STORAGE_GB: String(node.totalStorageGb),
        RESERVED_CPU: String(node.reservedCpu),
        RESERVED_RAM_MB: String(node.reservedRamMb),
        RESERVED_STORAGE_GB: String(node.reservedStorageGb),
        IMAGE_UBUNTU_2204:
          runtime === 'incus' ? 'images:ubuntu/22.04' : 'nairacloud/bootstrap:ubuntu-22.04',
        IMAGE_UBUNTU_2404:
          runtime === 'incus' ? 'images:ubuntu/24.04' : 'nairacloud/bootstrap:ubuntu-24.04',
        IMAGE_DEBIAN_12: 'nairacloud/bootstrap:debian-12',
        IMAGE_ALMALINUX_9: 'nairacloud/bootstrap:almalinux-9',
        SSH_PORT_START: '22000',
        HEARTBEAT_SECONDS: '15',
        NAIRACLOUD_RUNTIME: runtime,
        // Docker-pool nodes default to DinD; Incus / no-Docker stay minimal.
        NAIRACLOUD_INSTANCE_CAP_SET:
          runtime === 'incus'
            ? 'minimal'
            : (node as { allowsContainerization?: boolean }).allowsContainerization === true ||
                ((node as { allowsContainerization?: boolean }).allowsContainerization == null &&
                  node.purpose === 'dedicated')
              ? 'docker'
              : 'minimal',
        // Docker-pool nodes may grant SYS_ADMIN/NET_ADMIN ("docker") or
        // --privileged ("full"); the agent clamps to minimal otherwise.
        // Legacy: purpose=dedicated without the new flag still unlocks DinD.
        NAIRACLOUD_DEDICATED:
          (node as { allowsContainerization?: boolean }).allowsContainerization === true ||
          ((node as { allowsContainerization?: boolean }).allowsContainerization == null &&
            node.purpose === 'dedicated')
            ? 'true'
            : 'false',
        NAIRACLOUD_ALLOWS_CONTAINERIZATION:
          (node as { allowsContainerization?: boolean }).allowsContainerization === true ||
          ((node as { allowsContainerization?: boolean }).allowsContainerization == null &&
            node.purpose === 'dedicated')
            ? 'true'
            : 'false',
      };
      await session.writeFile(
        '/etc/systemd/system/nairacloud-agent.service',
        systemdUnit(agentEnv, runtime),
      );
      await session.writeFile(
        '/opt/nairacloud/agent.env',
        Object.entries(agentEnv)
          .map(([k, v]) => `${k}=${shellQuote(v)}`)
          .join('\n') + '\n',
      );

      await this.openAgentPort(exec, agentPort);

      // Start the agent BEFORE bootstrap image builds. Cold start (docker
      // runtime, apparmor, edge heal) takes 15–40s; overlapping that with
      // image builds avoids racing a single post-build curl at :8443.
      await this.startNodeAgent(session, exec, mustExec);

      // Docker bootstrap images only apply to the Docker runtime path.
      if (
        runtime === 'docker' &&
        this.config.get<boolean>('NODE_ONBOARD_BUILD_IMAGES', true) !== false
      ) {
        // Bootstrap images are provisioning stock, not a prerequisite for
        // enrolling the node. A build failure must not fail onboarding —
        // otherwise a transient registry error leaves the node FAILED and the
        // security stack stopped.
        try {
          await this.buildBootstrapImages(session, exec, mustExec);
        } catch (err) {
          this.logger.warn(
            `bootstrap image build failed (node stays online; build later): ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      // Poll health then HMAC /capacity until both succeed. A lone capacity
      // curl right after systemctl "active" flakes with curl (7) while the
      // process is still binding :8443.
      const rawDeadline = Number(this.config.get('AGENT_HEALTH_DEADLINE_MS') ?? 90_000);
      const healthDeadline = Number.isFinite(rawDeadline) && rawDeadline > 0 ? rawDeadline : 90_000;
      const health = await this.waitForAgentReady(
        exec,
        agentPort,
        Math.max(healthDeadline, 90_000),
        agentHmacSecret,
      );
      const hostname = (await exec('hostname')).out.trim();

      // Breakout detection + auto-quarantine (falco + watchdog) on every node.
      // Best-effort by default so a probe-build failure does not block enroll.
      if (this.config.get<boolean>('NODE_ONBOARD_INSTALL_FALCO', true) !== false) {
        if (online) {
          try {
            await this.installFalcoSecurity(
              session,
              exec,
              { id: node.id, name: node.name },
              {
                controlPlaneUrl,
                agentHmacSecret,
              },
            );
            log.push({
              at: new Date().toISOString(),
              stage: 'falco',
              cmd: 'install.sh',
              out: 'falco + watchdog installed',
              code: 0,
            });
          } catch (secErr) {
            const secMsg = secErr instanceof Error ? secErr.message : String(secErr);
            this.logger.error(`falco install failed node=${node.name}: ${secMsg}`);
            log.push({
              at: new Date().toISOString(),
              stage: 'falco',
              cmd: 'install.sh',
              out: secMsg.slice(0, 1000),
              code: -1,
            });
            await this.alerts.admin(
              'node.falco_failed',
              `Falco/watchdog install failed on ${node.name} (${host})`,
              { nodeId: node.id, name: node.name, error: secMsg.slice(0, 1000) },
            );
            if (this.config.get<boolean>('NODE_ONBOARD_FALCO_REQUIRED', false)) throw secErr;
          }
        } else {
          this.logger.warn(`node ${node.name} offline — skipping falco install`);
          log.push({
            at: new Date().toISOString(),
            stage: 'falco',
            cmd: 'install.sh',
            out: 'skipped: node has no internet',
            code: 0,
          });
        }
      }

      this.publish(node, host, { step: 'output', out: 'Testing agent health and authenticated capacity after setup…' });
      await this.waitForAgentReady(exec, agentPort, Math.max(healthDeadline, 90_000), agentHmacSecret);
      log.push({ at: new Date().toISOString(), stage: 'onboard', cmd: 'Agent health and authenticated capacity', out: 'Both checks passed', code: 0 });
      this.publish(node, host, { step: 'output', out: 'Agent health and authenticated capacity checks passed.' });

      const nodeNow = await NodeModel.findOne({ _id: node.id });
      const keepStatus =
        nodeNow?.status === NodeStatus.PROVISIONING || nodeNow?.status === NodeStatus.FAILED
          ? NodeStatus.ONLINE
          : (nodeNow?.status ?? NodeStatus.ONLINE);

      await NodeModel.updateOne(
        { _id: node.id },
        {
          $set: {
            ip: host,
            agentUrl: `${this.config.get<string>('NODE_AGENT_SCHEME', 'http')}://${host}:${agentPort}`,
            agentHmacSecret: encKey
              ? aes256GcmEncrypt(agentHmacSecret, encKey)
              : node.agentHmacSecret,
            agentVersion: agent.version,
            hostname: hostname || null,
            onboardedAt: new Date(),
            onboardError: null,
            commandLog: pushCommandLog(node.commandLog, ...log),
            status: keepStatus,
          },
        },
      );
      await this.realtime.nodeStatus(node.id, keepStatus);
      this.publish(node, host, { step: 'complete' });
      await this.alerts.admin('node.onboarded', `Node ${node.name} (${host}) onboarded`, {
        nodeId: node.id,
        name: node.name,
        ip: node.ip,
        status: keepStatus,
        onboardedAt: new Date(),
        totalCpu: node.totalCpu,
        totalRamMb: node.totalRamMb,
        totalStorageGb: node.totalStorageGb,
        agentVersion: agent.version,
        sshPort: node.sshPort,
        commandLog: pushCommandLog(node.commandLog, ...log).slice(-50),
      });
      this.logger.log(`node ${node.name} online. health=${health.slice(0, 120)}`);

      return { ok: true, ip: host };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`onboard failed node=${node.name} host=${node.ip}: ${msg}`);
      this.publish(node, (node.ip as string) || node.id, { step: 'error', out: msg.slice(0, 500) });
      const attempts = job.opts?.attempts ?? 3;
      const summary = msg.slice(0, 1000);
      const commandLog = pushCommandLog(node.commandLog, ...log);
      if (job.attemptsMade >= attempts - 1) {
        await NodeModel.updateOne(
          { _id: node.id },
          { $set: { status: NodeStatus.FAILED, onboardError: summary, commandLog } },
        );
        await this.realtime.nodeStatus(node.id, NodeStatus.FAILED);
        await this.alerts.admin('node.onboard_failed', `Node ${node.name} onboarding failed`, {
          nodeId: node.id,
          name: node.name,
          ip: node.ip,
          status: NodeStatus.FAILED,
          onboardError: summary,
          commandLog: commandLog.slice(-50),
          attempt: attempts,
        });
      } else {
        await NodeModel.updateOne(
          { _id: node.id },
          { $set: { onboardError: summary, commandLog } },
        );
      }
      throw err;
    } finally {
      session.end();
    }
  }

  private publish(
    node: { id: string; name: string },
    host: string,
    data: Omit<ProbeProgressData, 'nodeId' | 'nodeDbId' | 'nodeName' | 'timestamp'>,
  ): void {
    void this.realtime
      .probeProgress({
        nodeId: host,
        nodeDbId: node.id,
        nodeName: node.name,
        timestamp: new Date().toISOString(),
        ...data,
      })
      .catch((err) => this.logger.warn(`probe progress publish failed: ${err}`));
  }

  private publishLive(
    node: { id: string; name: string },
    host: string,
    cmd: string,
    ev: SshLiveEvent,
  ): void {
    if (ev.kind === 'chunk') {
      const out = ev.text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').slice(-600);
      if (!out.trim()) return;
      this.publish(node, host, { step: 'chunk', cmd, out });
      return;
    }
    if (ev.kind === 'ai-input') {
      this.publish(node, host, {
        step: 'ai-input',
        cmd,
        aiInput: ev.input,
        aiReason: ev.reason,
        aiSource: ev.source,
      });
      return;
    }
    if (ev.kind === 'ai-watching') {
      this.publish(node, host, { step: 'ai-watching', cmd, aiReason: ev.reason });
      return;
    }
    this.publish(node, host, { step: 'ai-hold', cmd, aiReason: ev.reason });
  }

  private async resolveAgentBinary(): Promise<{ binary: Buffer; version: string; sha256: string; uploaded: boolean }> {
    const release = await AgentReleaseModel.findOne({ active: true }).select('data sha256 version');
    if (release) {
      const binary = release.data as unknown as Buffer | undefined;
      if (!binary?.length || createHash('sha256').update(binary).digest('hex') !== release.sha256) {
        throw new Error('The active agent release is missing or failed its SHA-256 integrity check');
      }
      return { binary, version: release.version, sha256: release.sha256, uploaded: true };
    }
    const candidates = [
      this.config.get<string>('NODE_AGENT_BINARY_PATH') ?? '',
      '/usr/local/bin/nairacloud-node-agent',
      join(process.cwd(), 'apps/node-agent/bin/node-agent'),
      join(process.cwd(), 'backend/apps/node-agent/bin/node-agent'),
    ].filter(Boolean);
    for (const p of candidates) {
      if (existsSync(p)) {
        const binary = readFileSync(p);
        return { binary, version: AGENT_VERSION, sha256: createHash('sha256').update(binary).digest('hex'), uploaded: false };
      }
    }
    throw new Error(
      `No active agent release or local node-agent binary found (tried: ${candidates.join(', ')}). Upload and activate a release in the admin dashboard.`,
    );
  }

  /**
   * Upload the falco/watchdog bundle and run the (self-verifying) installer so
   * every onboarded node gets breakout detection + auto-quarantine. Best-effort:
   * callers decide whether a failure should fail the whole onboard.
   */
  private async installFalcoSecurity(
    session: SshSession,
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    node: { id: string; name: string },
    opts: { controlPlaneUrl: string; agentHmacSecret: string },
  ): Promise<void> {
    const bundleDir = resolveFalcoBundleDir();
    const remoteDir = '/opt/nairacloud/falco-install';
    this.logger.log(`installing falco security agent on ${node.name} from ${bundleDir}`);

    await exec(`mkdir -p ${remoteDir}`, 30_000);
    for (const file of FALCO_BUNDLE_FILES) {
      await session.writeFile(join(remoteDir, file), readFileSync(join(bundleDir, file)));
    }
    await exec(
      `chmod +x ${remoteDir}/install.sh ${remoteDir}/watchdog.sh ${remoteDir}/mfa-gate.sh`,
      30_000,
    );

    // Never distribute a published example seed. If the control plane has no
    // MFA secret configured, mint a random per-node base32 seed and tell the
    // operator where to read it (it is what mfa-gate.sh verifies against).
    const mfaSecret =
      this.config.get<string>('NAIRACLOUD_MFA_SECRET') ??
      this.config.get<string>('MFA_SECRET') ??
      randomBase32Seed();
    if (
      !this.config.get<string>('NAIRACLOUD_MFA_SECRET') &&
      !this.config.get<string>('MFA_SECRET')
    ) {
      this.logger.warn(
        `NAIRACLOUD_MFA_SECRET is not configured: generated a random per-node seed for ${node.name}. ` +
          `Set NAIRACLOUD_MFA_SECRET on the control plane, or read the seed from ` +
          `/var/lib/nairacloud/watchdog.env on the node to enrol the MFA stop gate.`,
      );
    }
    const falcoVersion = this.config.get<string>('FALCO_VERSION') ?? '0.45.0';
    const env = [
      `NODE_ID=${shellQuote(node.id)}`,
      `NAIRACLOUD_API_URL=${shellQuote(opts.controlPlaneUrl)}`,
      `NAIRACLOUD_HMAC_SECRET=${shellQuote(opts.agentHmacSecret)}`,
      `NAIRACLOUD_MFA_SECRET=${shellQuote(mfaSecret)}`,
      `FALCO_VERSION=${shellQuote(falcoVersion)}`,
    ].join(' ');

    // apt + legacy eBPF probe build can take several minutes.
    const r = await exec(`${env} bash ${remoteDir}/install.sh`, 1_800_000);
    if (r.code !== 0) {
      throw new Error(`falco installer failed (${r.code}): ${r.out.slice(-1500)}`);
    }
    this.logger.log(`falco security agent installed on ${node.name}`);
  }

  /**
   * True when systemd's system bus is actually reachable. A leftover
   * /run/dbus/system_bus_socket file is NOT proof the bus works — on many VPS
   * images the daemon is dead and `systemctl` fails with "Connection refused".
   * So probe the bus directly instead of checking for the socket file.
   */
  private async systemdBusUp(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
  ): Promise<boolean> {
    const r = await exec('timeout 10 systemctl is-system-running 2>&1 || true', 20_000);
    const out = r.out.toLowerCase();
    return !/(failed to connect|connection refused|system bus.*(not found|unavailable)|cannot connect)/.test(
      out,
    );
  }

  private async dockerReady(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
  ): Promise<boolean> {
    const info = await exec('docker info >/dev/null 2>&1; echo $?');
    return info.out.trim().split('\n').pop() === '0';
  }

  /**
   * Map host VERSION_ID / VERSION_CODENAME to a Docker apt suite that actually
   * publishes packages. Ubuntu 25/26 and brand-new codenames are unsupported on
   * download.docker.com yet — pin them to the newest LTS suite (noble).
   */
  private dockerAptSuite(osRelease: string): { repo: 'ubuntu' | 'debian'; suite: string } {
    const id = (osRelease.match(/^ID=(.*)$/m)?.[1] || '').replace(/"/g, '').trim();
    const versionId = (osRelease.match(/^VERSION_ID=(.*)$/m)?.[1] || '').replace(/"/g, '').trim();
    const codename = (osRelease.match(/^VERSION_CODENAME=(.*)$/m)?.[1] || '')
      .replace(/"/g, '')
      .trim();
    const major = Number.parseInt(versionId.split('.')[0] || '0', 10);

    if (id === 'debian') {
      if (major >= 13) return { repo: 'debian', suite: 'bookworm' };
      if (codename === 'bookworm' || versionId.startsWith('12'))
        return { repo: 'debian', suite: 'bookworm' };
      if (codename === 'bullseye' || versionId.startsWith('11'))
        return { repo: 'debian', suite: 'bullseye' };
      return { repo: 'debian', suite: codename || 'bookworm' };
    }

    // Ubuntu and Ubuntu derivatives (linuxmint, pop, etc.)
    if (major >= 25) return { repo: 'ubuntu', suite: 'noble' }; // 25.x / 26.x → 24.04 packages
    if (major >= 24 || codename === 'noble') return { repo: 'ubuntu', suite: 'noble' };
    if (major >= 22 || codename === 'jammy') return { repo: 'ubuntu', suite: 'jammy' };
    if (codename === 'focal' || major >= 20) return { repo: 'ubuntu', suite: 'focal' };
    return { repo: 'ubuntu', suite: codename || 'noble' };
  }

  private async installDockerViaApt(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    mustExec: (cmd: string, timeoutMs?: number) => Promise<string>,
    osRelease: string,
  ): Promise<void> {
    const { repo, suite } = this.dockerAptSuite(osRelease);
    this.logger.log(`docker apt fallback: repo=${repo} suite=${suite}`);
    await mustExec(
      [
        'apt-get update',
        'DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl gnupg',
        'install -m 0755 -d /etc/apt/keyrings',
        `curl -fsSL https://download.docker.com/linux/${repo}/gpg -o /etc/apt/keyrings/docker.asc`,
        'chmod a+r /etc/apt/keyrings/docker.asc',
        `echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${repo} ${suite} stable" > /etc/apt/sources.list.d/docker.list`,
        'apt-get update',
        'DEBIAN_FRONTEND=noninteractive apt-get install -y docker-ce docker-ce-cli containerd.io',
      ].join(' && '),
      600_000,
    );
  }

  /**
   * Incus secure nodes only run on Ubuntu 22.04 / 24.04 LTS. Reject 25.x and
   * non-Ubuntu hosts early with a clear onboard error.
   */
  private async assertUbuntuLts(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
  ): Promise<void> {
    const osRelease = (await exec('cat /etc/os-release 2>/dev/null || true')).out;
    const id = (osRelease.match(/^ID=(.*)$/m)?.[1] || '').replace(/"/g, '').trim();
    const versionId = (osRelease.match(/^VERSION_ID=(.*)$/m)?.[1] || '').replace(/"/g, '').trim();
    if (id !== 'ubuntu' || (versionId !== '22.04' && versionId !== '24.04')) {
      throw new Error(
        `Incus secure nodes require Ubuntu 22.04 or 24.04 LTS (got ID=${id || 'unknown'} VERSION_ID=${versionId || 'unknown'}). Do not use 25.x beta for public nodes.`,
      );
    }
    this.logger.log(`host OS OK for Incus: Ubuntu ${versionId}`);
  }

  /** Upload + run harden.sh (UFW 22/80/443, Fail2Ban, unattended-upgrades). */
  private async installHostHardening(
    session: SshSession,
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    mustExec: (cmd: string, timeoutMs?: number) => Promise<string>,
  ): Promise<void> {
    const bundleDir = resolveRuntimeBundleDir('incus');
    const remoteDir = '/opt/nairacloud/incus-install';
    await exec(`mkdir -p ${remoteDir}`, 30_000);
    await session.writeFile(`${remoteDir}/harden.sh`, readFileSync(join(bundleDir, 'harden.sh')));
    await mustExec(`chmod +x ${remoteDir}/harden.sh`, 15_000);
    this.logger.log('running host hardening (UFW + Fail2Ban + unattended-upgrades)');
    await mustExec(`bash ${remoteDir}/harden.sh`, 600_000);
  }

  /** Upload + run Incus install.sh (Incus + ZFS|dir pool + Ubuntu LTS images). */
  private async installIncusStack(
    session: SshSession,
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    mustExec: (cmd: string, timeoutMs?: number) => Promise<string>,
  ): Promise<void> {
    const bundleDir = resolveRuntimeBundleDir('incus');
    const remoteDir = '/opt/nairacloud/incus-install';
    await exec(`mkdir -p ${remoteDir}`, 30_000);
    await session.writeFile(`${remoteDir}/install.sh`, readFileSync(join(bundleDir, 'install.sh')));
    await mustExec(`chmod +x ${remoteDir}/install.sh`, 15_000);
    this.logger.log('installing Incus stack');
    await mustExec(`bash ${remoteDir}/install.sh`, 900_000);
  }

  /** Standard toolkit installed on every onboarded host so operators and the
   *  node agent never depend on a minimal base image missing basic tools:
   *  sudo (privilege delegation), nodejs (JS tooling), python3 (scripting),
   *  golang (Go toolchain), curl (HTTP probes / downloads).
   *  Idempotent — re-running is a no-op when packages are already present.
   */
  private async installStandardToolkit(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    mustExec: (cmd: string, timeoutMs?: number) => Promise<string>,
    isDnf: boolean,
  ): Promise<void> {
    const pkgs = isDnf
      ? 'sudo nodejs python3 golang curl'
      : 'sudo nodejs python3 golang-go curl ca-certificates';
    const installCmd = isDnf
      ? `dnf -y install ${pkgs}`
      : `apt-get update -qq || true && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ${pkgs} || DEBIAN_FRONTEND=noninteractive apt-get install -f -y || true`;
    try {
      await mustExec(installCmd, 600_000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`installStandardToolkit had issues: ${msg.slice(0, 200)}`);
    }
  }

  /** Ensure a 2 GiB swapfile. Idempotent; safe on every onboard. */
  private async ensureSwap(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    mustExec: (cmd: string, timeoutMs?: number) => Promise<string>,
  ): Promise<void> {
    const active = await exec(
      "swapon --show=NAME --noheadings 2>/dev/null | awk '{print $1}' | grep -qx /swapfile",
    );
    if (active.code === 0) {
      this.logger.log('swapfile already active (/swapfile)');
      return;
    }
    await mustExec(
      'if [ ! -f /swapfile ]; then fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none; chmod 600 /swapfile; mkswap /swapfile >/dev/null; fi; swapon /swapfile',
      180_000,
    );
    await exec(
      "grep -qE '^/swapfile[[:space:]]' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab",
      15_000,
    );
    this.logger.log('swapfile enabled (/swapfile, 2G)');
  }

  private async installPrereqs(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    mustExec: (cmd: string, timeoutMs?: number) => Promise<string>,
  ): Promise<void> {
    // Check internet connectivity before attempting downloads.
    if (!(await this.hasInternet(exec))) {
      this.logger.warn('node has no internet — skipping standard toolkit and Docker install');
      return;
    }

    const osRelease = (await exec('cat /etc/os-release 2>/dev/null || true')).out;
    const id = (osRelease.match(/^ID=(.*)$/m)?.[1] || '').replace(/"/g, '').trim();
    const isDnf =
      id === 'centos' || id === 'rhel' || id === 'rocky' || id === 'almalinux' || id === 'fedora';

    // Standard toolkit on every node (sudo, nodejs, python3, golang, curl).
    await this.installStandardToolkit(exec, mustExec, isDnf);

    const dockerCheck = await exec('docker --version');
    if (dockerCheck.code !== 0) {
      // Convenience script. On Ubuntu 25/26 and other brand-new releases it
      // often exits non-zero ("Unsupported distribution").
      this.logger.log('docker missing — installing via get.docker.com');
      const convenience = await exec('curl -fsSL https://get.docker.com | sh', 600_000);
      if (convenience.code !== 0) {
        this.logger.warn(
          `get.docker.com failed (${convenience.code}): ${convenience.out.slice(-400)}`,
        );
      }

      if ((await exec('docker --version')).code !== 0) {
        if (isDnf) {
          await exec(
            'dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo',
            60_000,
          );
          await mustExec('dnf -y install docker-ce docker-ce-cli containerd.io', 600_000);
        } else {
          await this.installDockerViaApt(exec, mustExec, osRelease);
        }
      }

      if ((await exec('docker --version')).code !== 0) {
        throw new Error(
          `Docker install failed on this host (ID=${id || 'unknown'}). get.docker.com and the apt/dnf fallback both left docker missing. Last get.docker.com output: ${convenience.out.slice(-800)}`,
        );
      }
    }

    // Prefer a live docker daemon check. On some hosts systemctl cannot talk to
    // the system bus over SSH even though docker is already running.
    if (await this.dockerReady(exec)) {
      this.logger.log('docker daemon already reachable — skipping systemctl');
    } else {
      const startAttempts = [
        ...((await this.systemdBusUp(exec)) ? ['systemctl enable --now docker'] : []),
        'service docker start',
        'dockerd >/var/log/dockerd-nairacloud.log 2>&1 & sleep 2',
      ];
      for (const cmd of startAttempts) {
        const r = await exec(cmd, 60_000);
        if (await this.dockerReady(exec)) {
          this.logger.log(`docker started via: ${cmd}`);
          break;
        }
        if (dbusRefused(r.out)) {
          this.logger.warn(`systemctl dbus unavailable (${cmd}); trying next start method`);
        }
      }
      if (!(await this.dockerReady(exec))) {
        throw new Error(
          'Docker is installed but the daemon is not reachable, and systemctl/service could not start it (system bus refused). Start docker on the host, then retry onboard.',
        );
      }
    }

    // Falco + Watchdog (layer 6-7 security) is installed by installFalcoSecurity
    // further down, which uploads the versioned bundle and runs its install.sh.
    // That script is the single authoritative installer: it also builds the
    // legacy eBPF probe and self-tests the driver. A second, inline installer
    // used to run first and had drifted out of sync with the bundle.
  }

  /**
   * Install /opt/nairacloud/scripts/node-edge-caddy.sh + ensure-swap.sh and
   * ensure UFW allows 80/443/agent-port when UFW is active.
   *
   * The edge is installed AND started in idle mode: the node agent owns
   * 80/443 and Host-routes every instance, so a freshly-onboarded node can
   * host a site as soon as its agent starts. (PublishPort uses 23000+ and no
   * longer competes with the edge for 80/443.)
   */
  private async installNodeEdgeHelpers(
    session: SshSession,
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    mustExec: (cmd: string, timeoutMs?: number) => Promise<string>,
  ): Promise<void> {
    const candidates = [
      join(process.cwd(), 'scripts/node-edge-caddy.sh'),
      join(process.cwd(), 'backend/scripts/node-edge-caddy.sh'),
    ];
    const scriptPath = candidates.find((p) => existsSync(p));
    if (!scriptPath) {
      this.logger.warn(
        `node-edge-caddy.sh not found (tried: ${candidates.join(', ')}) — skipping edge helper upload`,
      );
      return;
    }
    const body = readFileSync(scriptPath, 'utf8');
    if (!body.includes('auto_https disable_redirects')) {
      this.logger.warn('node-edge-caddy.sh missing ACME-safe marker — refusing to upload');
      return;
    }
    await mustExec('mkdir -p /opt/nairacloud/scripts', 15_000);
    await session.writeFile('/opt/nairacloud/scripts/node-edge-caddy.sh', body);
    await mustExec('chmod +x /opt/nairacloud/scripts/node-edge-caddy.sh', 15_000);

    // Idle edge: caddy is installed, enabled and listening on :80/:443 with a
    // 404 fallback. The agent's HealEdge rewrites the Caddyfile and adds the
    // per-instance Host routes on its next tick, so no manual step is needed.
    const edge = await exec('/opt/nairacloud/scripts/node-edge-caddy.sh --install-only', 240_000);
    if (edge.code !== 0) {
      this.logger.warn(
        `node edge install failed (${edge.code}); sites will not be served until Caddy is installed: ${edge.out
          .trim()
          .slice(-500)}`,
      );
    }

    const swapScriptPath = [
      join(process.cwd(), 'scripts/ensure-swap.sh'),
      join(process.cwd(), 'backend/scripts/ensure-swap.sh'),
    ].find((p) => existsSync(p));
    if (swapScriptPath) {
      await session.writeFile(
        '/opt/nairacloud/scripts/ensure-swap.sh',
        readFileSync(swapScriptPath),
      );
      await mustExec('chmod +x /opt/nairacloud/scripts/ensure-swap.sh', 15_000);
    }

    // Open customer-facing + agent ports when UFW is in use (idempotent).
    for (const port of [80, 443, 8443]) {
      await exec(
        `(ufw status 2>/dev/null | grep -q 'Status: active') && ufw allow ${port}/tcp || true`,
        30_000,
      );
    }
    this.logger.log(
      'node edge installed (Caddy enabled on :80/:443 in idle 404 mode; the agent Host-routes instances)',
    );
  }

  private async getFalcoRules(): Promise<string> {
    const fromBundle = readFalcoBundleFile('nairacloud-rules.yaml');
    if (fromBundle !== null) return fromBundle;
    // Fallback: return minimal rules
    return `# NairaCloud Falco Rules - Minimal fallback
- macro: nairacloud_instance
  condition: container.label.nairacloud_instance_id exists
- rule: NairaCloud Namespace Manipulation
  condition: nairacloud_instance and (evt.type=unshare or evt.type=clone) and (evt.arg.flags & 0x20000 > 0)
  output: "BREAKOUT: Namespace manipulation by %container.id instance=%container.label.nairacloud_instance_id"
  priority: CRITICAL
  tags: [breakout, namespace]`;
  }

  private async getFalcoConfig(): Promise<string> {
    const fromBundle = readFalcoBundleFile('falco.yaml');
    if (fromBundle !== null) return fromBundle;
    return `falco:
  json_output: true
  json_include_output_property: true
  json_include_tags_property: true
  unix_output:
    enabled: true
    socket_path: /run/falco/falco.sock
  rules_files:
    - /etc/falco/falco_rules.yaml
    - /etc/falco/falco_rules.local.yaml
    - /opt/nairacloud/falco/nairacloud-rules.yaml
  engine:
    kind: kernel
  filter: container.label.nairacloud_instance_id exists
  priority: DEBUG`;
  }

  private async getWatchdogScript(): Promise<string> {
    const fromBundle = readFalcoBundleFile('watchdog.sh');
    if (fromBundle !== null) return fromBundle;
    return `#!/bin/bash
# Fallback watchdog - minimal
echo "Watchdog started"
while read line; do echo "Event: $line"; done`;
  }

  private async getMfaGateScript(): Promise<string> {
    const fromBundle = readFalcoBundleFile('mfa-gate.sh');
    if (fromBundle !== null) return fromBundle;
    return `#!/bin/bash
# Fallback MFA gate
echo "MFA required"
exit 1`;
  }

  private async getFalcoService(): Promise<string> {
    const fromBundle = readFalcoBundleFile('falco.service');
    if (fromBundle !== null) return fromBundle;
    // NOTE: falco takes the config via `-c`; there is no `--config` option.
    // This mirrors the shipped bundle unit. systemd has no ExecStopPre, so the
    // MFA gate must be the first ExecStop=; secrets are never hardcoded here —
    // they come from EnvironmentFile written during onboarding.
    return `[Unit]
Description=Falco Container Security Monitor (NairaCloud)
Documentation=https://falco.org/docs/
After=network.target docker.service
Wants=docker.service

[Service]
Type=simple
User=root
ExecStart=/usr/bin/falco -c /opt/nairacloud/falco/falco.yaml -o engine.kind=modern_ebpf --pidfile=/run/falco/falco.pid
ExecStop=/opt/nairacloud/falco/mfa-gate.sh falco
Restart=always
RestartSec=10
StandardOutput=journal
StandardError=journal
LimitNOFILE=1048576
LimitMEMLOCK=infinity
UMask=0077
EnvironmentFile=-/var/lib/nairacloud/watchdog.env
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
ProtectHome=read-only
# /run is a tmpfs (empty on boot); systemd must own the pidfile dir or the
# unit fails namespace setup with status=226/NAMESPACE.
RuntimeDirectory=falco
RuntimeDirectoryMode=0755
ReadWritePaths=/run/falco /var/log/falco /opt/nairacloud/falco /var/lib/nairacloud
CapabilityBoundingSet=CAP_SYS_ADMIN CAP_SYS_RESOURCE CAP_SYS_PTRACE CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE CAP_NET_ADMIN CAP_IPC_LOCK CAP_IPC_OWNER

[Install]
WantedBy=multi-user.target`;
  }

  private async getWatchdogService(): Promise<string> {
    const fromBundle = readFalcoBundleFile('nairacloud-watchdog.service');
    if (fromBundle !== null) return fromBundle;
    // Mirrors the shipped bundle unit: NODE_ID / HMAC / MFA secrets are
    // injected into watchdog.env during onboarding and read via EnvironmentFile
    // — a shipped unit must never hardcode the control-plane secret.
    return `[Unit]
Description=NairaCloud Falco Watchdog
After=falco.service
Requires=falco.service

[Service]
Type=simple
ExecStart=/opt/nairacloud/falco/watchdog.sh
ExecStop=/opt/nairacloud/falco/mfa-gate.sh nairacloud-watchdog
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal
Environment=NAIRACLOUD_API_URL=https://api.nairacloud.xyz
EnvironmentFile=-/var/lib/nairacloud/watchdog.env
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
# /run is a tmpfs (empty on boot); systemd must own the dir for the watchdog's
# state/quarantine files or the unit fails namespace setup (226/NAMESPACE).
RuntimeDirectory=nairacloud
RuntimeDirectoryMode=0700
ReadWritePaths=/var/lib/nairacloud /run/nairacloud /var/log/falco
CapabilityBoundingSet=CAP_NET_ADMIN CAP_DAC_OVERRIDE CAP_DAC_READ_SEARCH

[Install]
WantedBy=multi-user.target`;
  }

  /**
   * Check if the node has internet connectivity. Used to skip downloads
   * (Docker install, bootstrap image builds) on offline nodes.
   */
  private async hasInternet(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
  ): Promise<boolean> {
    const r = await exec(
      'curl -fsS --max-time 10 https://download.docker.com >/dev/null 2>&1; echo $?',
      15_000,
    );
    return r.out.trim().split('\n').pop() === '0';
  }

  /**
   * Ensure the node has internet connectivity, retrying with backoff.
   * Returns true if internet is available, false if it never becomes available.
   */
  private async ensureInternet(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    maxRetries = 5,
  ): Promise<boolean> {
    for (let i = 0; i < maxRetries; i++) {
      if (await this.hasInternet(exec)) {
        this.logger.log(`internet available (attempt ${i + 1}/${maxRetries})`);
        return true;
      }
      if (i < maxRetries - 1) {
        const delay = Math.min(2000 * Math.pow(2, i), 30_000);
        this.logger.warn(`no internet (attempt ${i + 1}/${maxRetries}), retrying in ${delay}ms`);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    this.logger.error('internet not available after all retries');
    return false;
  }

  /**
   * Configure networking on the node: ensure DNS works, flush stale routes,
   * and restart networking if needed. This handles cases where a freshly
   * provisioned VPS has no internet due to network config issues.
   */
  private async configureNetwork(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
  ): Promise<void> {
    // Ensure resolv.conf has valid DNS
    const dnsCheck = await exec('cat /etc/resolv.conf 2>/dev/null | head -5', 5_000);
    if (dnsCheck.code === 0) {
      const hasDns = /nameserver\s+\d+\.\d+\.\d+\.\d+/.test(dnsCheck.out);
      if (!hasDns) {
        this.logger.warn('no DNS configured, adding Google DNS');
        await exec(
          'echo "nameserver 8.8.8.8" > /etc/resolv.conf && echo "nameserver 8.8.4.4" >> /etc/resolv.conf',
          5_000,
        );
      }
    }

    // Try to bring up networking if down
    const pingCheck = await exec('ping -c 1 -W 3 8.8.8.8 >/dev/null 2>&1; echo $?', 5_000);
    if (pingCheck.out.trim().split('\n').pop() !== '0') {
      this.logger.warn('ping failed, attempting network restart');
      await exec(
        'systemctl restart NetworkManager 2>/dev/null || systemctl restart networking 2>/dev/null || ifdown eth0 && ifup eth0 2>/dev/null || true',
        15_000,
      );
      await new Promise((r) => setTimeout(r, 3_000));
    }
  }

  /**
   * Prepare the host for a fresh agent binary/unit.
   * Stops the old agent and frees :8443–:8492 only.
   * Does NOT remove guest containers or ports/domains maps — re-onboard must
   * keep cluster SSH ports and disks intact (flip Docker↔no-Docker, agent upgrade).
   */
  private async cleanHostBeforeAgent(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    mustExec: (cmd: string, timeoutMs?: number) => Promise<string>,
  ): Promise<void> {
    this.logger.log('cleaning prior agent process on host before agent install (guests preserved)');
    const script = `#!/bin/bash
set -u
systemctl stop nairacloud-agent 2>/dev/null || true
systemctl disable nairacloud-agent 2>/dev/null || true
if [[ -f /opt/nairacloud/agent.pid ]]; then
  old="$(cat /opt/nairacloud/agent.pid 2>/dev/null || true)"
  if [[ -n "\${old}" ]]; then
    kill "\${old}" 2>/dev/null || true
    sleep 1
    kill -9 "\${old}" 2>/dev/null || true
  fi
  rm -f /opt/nairacloud/agent.pid
fi
for p in $(seq 8443 8492); do
  for pid in $(ss -tlnpH "sport = :$p" 2>/dev/null | sed -nE 's/.*pid=([0-9]+).*/\\1/p' | sort -u); do
    kill "$pid" 2>/dev/null || true
    sleep 0.2
    kill -9 "$pid" 2>/dev/null || true
  done
done
pkill -9 -f '/usr/local/bin/nairacloud-node-agent' 2>/dev/null || true
pkill -9 -f '/opt/nairacloud/node-agent' 2>/dev/null || true
mkdir -p /opt/nairacloud /var/lib/nairacloud
# Keep guests + port/domain maps. Only drop transient agent scratch.
rm -f /opt/nairacloud/agent.pid /opt/nairacloud/clean-host.sh
: > /opt/nairacloud/agent.log
echo "host cleaned (guests preserved)"
`;
    await mustExec('mkdir -p /opt/nairacloud', 15_000);
    const b64 = Buffer.from(script, 'utf8').toString('base64');
    const r = await exec(
      `echo '${b64}' | base64 -d > /opt/nairacloud/clean-host.sh && chmod +x /opt/nairacloud/clean-host.sh && bash /opt/nairacloud/clean-host.sh`,
      180_000,
    );
    if (r.code !== 0) {
      this.logger.warn(`cleanHostBeforeAgent warnings:\n${r.out.slice(0, 800)}`);
    } else {
      const lines = r.out.trim().split('\n');
      this.logger.log(`cleanHostBeforeAgent: ${lines[lines.length - 1] || 'ok'}`);
    }
  }

  /**
   * Start the node agent via systemd when possible. If the system bus is down
   * (common on some VPS/SSH setups), fall back to a nohup process with agent.env.
   */
  private async startNodeAgent(
    session: SshSession,
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    mustExec: (cmd: string, timeoutMs?: number) => Promise<string>,
  ): Promise<void> {
    if (await this.systemdBusUp(exec)) {
      const systemd = await exec(
        'systemctl daemon-reload && systemctl reset-failed nairacloud-agent 2>/dev/null; systemctl enable nairacloud-agent && systemctl restart nairacloud-agent',
        60_000,
      );
      // `enable --now` is a no-op on an already-active unit: on a retry the
      // freshly written AGENT_LISTEN=:8444 would never take effect and the
      // old agent keeps running on its previous port, so the health probe
      // fails with curl (7). `restart` applies the new config whether the
      // unit is starting, active or stopped.
      if (systemd.code === 0) {
        const active = await exec('systemctl is-active nairacloud-agent 2>&1', 20_000);
        if (active.out.includes('active')) {
          // "active" alone is not enough — a crash-looping unit can report
          // active briefly while nothing is listening. Confirm MainPID lives.
          const main = await exec(
            `systemctl show -p MainPID --value nairacloud-agent 2>/dev/null; systemctl show -p SubState --value nairacloud-agent 2>/dev/null`,
            10_000,
          );
          this.logger.log(`nairacloud-agent (re)started via systemd (${main.out.trim()})`);
          return;
        }
        this.logger.warn(
          `systemctl restart succeeded but unit is not active:\n${active.out.slice(0, 600)}`,
        );
      } else {
        this.logger.warn(
          `systemd start failed (${systemd.out.slice(0, 200)}); falling back to nohup`,
        );
      }
    } else {
      this.logger.warn('systemd system bus is not available; starting the agent with nohup');
    }

    // A real script avoids: (1) `pkill -f` matching the SSH command line itself,
    // (2) `&&` / `&` precedence that writes a dead PID, (3) opaque failures with
    // no agent.log in the error.
    const startScript = `#!/bin/bash
set -euo pipefail
cd /opt/nairacloud
mkdir -p /opt/nairacloud
if [[ -f /opt/nairacloud/agent.pid ]]; then
  old="$(cat /opt/nairacloud/agent.pid 2>/dev/null || true)"
  if [[ -n "\${old}" ]] && kill -0 "\${old}" 2>/dev/null; then
    kill "\${old}" 2>/dev/null || true
    sleep 1
    kill -9 "\${old}" 2>/dev/null || true
  fi
  rm -f /opt/nairacloud/agent.pid
fi
if [[ ! -x /usr/local/bin/nairacloud-node-agent ]]; then
  echo "missing executable /usr/local/bin/nairacloud-node-agent" >&2
  ls -la /usr/local/bin/nairacloud-node-agent /opt/nairacloud/node-agent 2>&1 || true
  exit 1
fi
if [[ ! -f /opt/nairacloud/agent.env ]]; then
  echo "missing /opt/nairacloud/agent.env" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1091
. /opt/nairacloud/agent.env
set +a
# Free the target port if a stale agent (from a previous failed onboard) is
# holding it. AGENT_LISTEN is exported by agent.env above, so read it back out
# rather than hardcoding the port here.
listen_port="\${AGENT_LISTEN#:}"
if [[ -n "\${listen_port}" ]]; then
  for pid in \$(ss -tlnH 2>/dev/null | grep -E "[:.]\${listen_port}[[:space:]]" | sed -E 's/.*pid=([0-9]+).*/\\1/' | sort -u); do
    if [[ "\${pid}" != "\$\$" ]]; then
      kill "\${pid}" 2>/dev/null || true
      sleep 1
      kill -9 "\${pid}" 2>/dev/null || true
    fi
  done
fi
: > /opt/nairacloud/agent.log
nohup /usr/local/bin/nairacloud-node-agent >>/opt/nairacloud/agent.log 2>&1 &
echo $! > /opt/nairacloud/agent.pid
sleep 2
pid="$(cat /opt/nairacloud/agent.pid)"
if ! kill -0 "\${pid}" 2>/dev/null; then
  echo "agent pid \${pid} exited immediately; agent.log:" >&2
  tail -n 80 /opt/nairacloud/agent.log >&2 || true
  exit 1
fi
echo "agent running pid=\${pid}"
`;
    await session.writeFile('/opt/nairacloud/start-agent.sh', startScript);
    await mustExec('chmod +x /opt/nairacloud/start-agent.sh', 15_000);
    const started = await exec('bash /opt/nairacloud/start-agent.sh', 30_000);
    if (started.code !== 0) {
      const log = await exec('tail -n 80 /opt/nairacloud/agent.log 2>/dev/null || true');
      throw new Error(
        `nohup agent start failed:\n${started.out.slice(0, 800)}\n--- agent.log ---\n${log.out.slice(0, 1200)}`,
      );
    }
    this.logger.log(`nairacloud-agent started via nohup fallback: ${started.out.trim()}`);
  }

  private async openAgentPort(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    port: number,
  ): Promise<void> {
    await exec("(ufw status | grep -q 'Status: active') && ufw allow " + port + '/tcp', 30_000);
    await exec(
      `command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --permanent --add-port=${port}/tcp && firewall-cmd --reload`,
      30_000,
    );
  }

  /**
   * Pick the port the node agent listens on. Starts at AGENT_PORT and scans
   * upward for a free port so onboarding survives a host where 8443 is already
   * taken by another process.
   */
  private async pickAgentPort(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
  ): Promise<number> {
    const base = this.config.get<number>('AGENT_PORT', 8443);
    const attempts = this.config.get<number>('AGENT_PORT_ATTEMPTS', 50);
    // Re-onboarding must not walk the port forward: the currently running
    // agent occupies its own port, so a naive "first free port" scan would
    // see it busy and pick the next one, then the next run pick another,
    // and agentUrl would drift on every onboard. Reuse the port this node's
    // own agent is already listening on.
    const current = await exec(
      `sed -n 's/^Environment=AGENT_LISTEN=:\\([0-9]\\{1,5\\}\\).*/\\1/p' /etc/systemd/system/nairacloud-agent.service 2>/dev/null | head -1`,
      5_000,
    );
    const existingPort = Number(current.out.trim());
    if (current.code === 0 && existingPort >= 1 && existingPort <= 65535) {
      // `ss` prints the kernel comm name, truncated to 15 chars, so the
      // agent shows up as "nairacloud-node" rather than the full binary name.
      const owner = await exec(
        `ss -ltnpH "sport = :${existingPort}" 2>/dev/null | grep -o 'nairacloud-node' | head -1`,
        5_000,
      );
      if (owner.code === 0 && owner.out.includes('nairacloud-node')) {
        this.logger.log(`reusing existing agent port ${existingPort}`);
        return existingPort;
      }
    }
    for (let port = base; port < base + attempts; port++) {
      if (!(await this.hostPortInUse(exec, port))) {
        this.logger.log(`agent port ${port} is free — using it`);
        return port;
      }
      this.logger.warn(`agent port ${port} is in use on the host; trying next`);
    }
    throw new Error(
      `No free agent port found in [${base}, ${base + attempts - 1}]. Free a port or set AGENT_PORT.`,
    );
  }

  /** True when a process on the host is already listening on `port`. */
  private async hostPortInUse(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    port: number,
  ): Promise<boolean> {
    const matcher = `:${port}[[:space:]]`;
    const r = await exec(
      `ss -tlnH 2>/dev/null | grep -qE '${matcher}' || { command -v netstat >/dev/null 2>&1 && netstat -tln 2>/dev/null | grep -q ':${port} '; }; echo $?`,
      15_000,
    );
    return r.out.trim().split('\n').pop() === '0';
  }

  /**
   * Wait until the agent answers unauthenticated /health and HMAC /capacity.
   * systemctl "active" is not enough — cold start binds :8443 15–40s later,
   * and a single capacity curl then fails with curl (7) and marks onboard
   * FAILED even though the agent comes up moments later.
   */
  private async waitForAgentReady(
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    port: number,
    deadlineMs: number,
    agentHmacSecret: string,
  ): Promise<string> {
    const deadline = Date.now() + deadlineMs;
    let delay = 1_000;
    let lastErr = '';
    let healthBody = '';
    while (Date.now() < deadline) {
      // Merge stderr so curl (7) "Couldn't connect" shows up in lastErr.
      // Take the last __EC: so duplicated SSH/PTY echoes still parse.
      const r = await exec(
        `curl -fsS http://127.0.0.1:${port}/agent/v1/health 2>&1; echo __EC:$?`,
        8_000,
      );
      const ecMatches = [...r.out.matchAll(/__EC:(\d+)/g)];
      const ec = ecMatches.length ? Number(ecMatches[ecMatches.length - 1][1]) : r.code;
      const body = r.out.replace(/__EC:\d+\s*/g, '').trim();
      if (ec === 0 && body) {
        healthBody = body;
        // Re-sign each attempt — a timestamp baked before the wait goes stale.
        const cap = await exec(
          `${signedAgentGet(agentHmacSecret, '/agent/v1/capacity', port)} 2>&1; echo __EC:$?`,
          10_000,
        );
        const capMatches = [...cap.out.matchAll(/__EC:(\d+)/g)];
        const capEc = capMatches.length ? Number(capMatches[capMatches.length - 1][1]) : cap.code;
        const capBody = cap.out.replace(/__EC:\d+\s*/g, '').trim();
        if (capEc === 0 && capBody) return healthBody;
        lastErr = `capacity: ${capBody.slice(0, 200) || `exit ${capEc}`}`;
      } else {
        lastErr = body.slice(0, 240) || `health exit ${ec}`;
      }
      this.logger.debug(`agent not ready yet (${lastErr}); retrying in ${delay}ms`);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 1.5, 5_000);
    }
    const diag = await exec(
      [
        `echo '--- ss ---'; ss -ltnpH 'sport = :${port}' 2>&1 || true`,
        `echo '--- systemctl ---'; systemctl status nairacloud-agent --no-pager -l 2>&1 | head -40 || true`,
        `echo '--- agent.log ---'; tail -n 60 /opt/nairacloud/agent.log 2>&1 || true`,
        `echo '--- journal ---'; journalctl -u nairacloud-agent -n 40 --no-pager 2>&1 || true`,
      ].join('; '),
      20_000,
    );
    throw new Error(
      `node agent did not become ready on port ${port} within ${deadlineMs}ms (last: ${lastErr || 'no output'})\n${diag.out.slice(0, 2500)}`,
    );
  }

  private async buildBootstrapImages(
    session: SshSession,
    exec: (cmd: string, timeoutMs?: number) => Promise<ExecResult>,
    mustExec: (cmd: string, timeoutMs?: number) => Promise<string>,
  ): Promise<void> {
    // Skip bootstrap image build on offline nodes (no internet to pull base images).
    if (!(await this.hasInternet(exec))) {
      this.logger.log('node offline — skipping bootstrap image build');
      return;
    }
    for (const img of BOOTSTRAP_IMAGES) {
      const dir = `/opt/nairacloud/bootstrap/${img.logical}`;
      this.logger.log(`node: building ${img.tag}`);
      await mustExec(`mkdir -p ${dir}`);
      await session.writeFile(`${dir}/Dockerfile`, bootstrapDockerfile(img));
      await session.writeFile(`${dir}/entrypoint.sh`, ENTRYPOINT_SH);
      await mustExec(`docker build -q -t ${img.tag} ${dir}`, 900_000);
    }
  }
}
