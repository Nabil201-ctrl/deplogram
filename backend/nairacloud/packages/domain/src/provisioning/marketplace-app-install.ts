import { Logger } from '@nestjs/common';
import { ALLOWED_APP_IMAGES } from '@nairacloud/common';
import { AppModel } from '@nairacloud/mongoose';

const log = new Logger('MarketplaceAppInstall');

/**
 * Self-contained apps we can install for a guest.
 *
 * Docker-based apps run on the host node (the guest has no Docker socket),
 * but join the guest container's network namespace (`--network
 * container:nc-<instanceId>`). That keeps the app's listeners on the guest IP
 * the edge already proxies to, isolates tenants from each other's ports, and
 * lets every instance use the app's native port (5678 for n8n, etc.) without
 * host-port collisions.
 *
 * Binary apps (gitea) run inside the guest itself, so they bind on the guest
 * network namespace directly.
 *
 * Each Docker app writes its `docker run` command to
 * `/opt/nairacloud/instances/nc-<instanceId>-app.run`. The node agent replays
 * that file when the guest is started again, because a stopped guest gets a
 * new network namespace and containers sharing the old one can no longer be
 * reached by the edge.
 *
 * `__CONTAINER__` and `__GUEST__` are replaced per instance before execution.
 */
type DockerApp = {
  port: number;
  image: string;
  /** Container path that should survive stop/start and rebuilds. */
  dataPath?: string;
};

const DOCKER_APPS: Record<string, DockerApp> = {
  n8n: { port: 5678, image: 'n8nio/n8n:latest', dataPath: '/home/node/.n8n' },
  chatwoot: { port: 3000, image: 'chatwoot/chatwoot:latest', dataPath: '/app/storage' },
  wordpress: { port: 80, image: 'wordpress:latest', dataPath: '/var/www/html' },
  nextcloud: { port: 80, image: 'nextcloud:apache', dataPath: '/var/www/html' },
  mattermost: {
    port: 8065,
    image: 'mattermost/mattermost-team-edition:latest',
    dataPath: '/mattermost/data',
  },
  jenkins: { port: 8080, image: 'jenkins/jenkins:lts', dataPath: '/var/jenkins_home' },
  plane: { port: 8080, image: 'makeplane/plane:latest', dataPath: '/data' },
  appwrite: { port: 80, image: 'appwrite/appwrite:latest', dataPath: '/storage' },
  supabase: { port: 80, image: 'supabase/supabase:latest', dataPath: '/data' },
  rakazo: { port: 5173, image: 'ghcr.io/elie222/rakazo/app:edge', dataPath: '/data' },
};

const IN_GUEST_APPS: Record<string, { port: number; install: string }> = {
  gitea: {
    port: 3000,
    install: `
set -e
# The instance env file is root-only, so hand git a readable copy: gitea
# picks the customer's variables up from its environment.
ENVF=/etc/nairacloud/.env
mkdir -p /etc/nairacloud
[ -f "$ENVF" ] && install -m 640 -g git "$ENVF" /etc/nairacloud/gitea.env || true
id git >/dev/null 2>&1 || useradd -m -s /bin/bash git
curl -fsSL -o /usr/local/bin/gitea https://dl.gitea.com/gitea/1.22.6/gitea-1.22.6-linux-amd64
chmod +x /usr/local/bin/gitea
mkdir -p /var/lib/gitea /etc/gitea
chown -R git:git /var/lib/gitea /etc/gitea
pkill -f '/usr/local/bin/gitea web' 2>/dev/null || true
su -s /bin/sh git -c 'set -a; [ -f /etc/nairacloud/gitea.env ] && . /etc/nairacloud/gitea.env; set +a; cd /home/git; nohup env GITEA_WORK_DIR=/var/lib/gitea /usr/local/bin/gitea web --port 3000 >/var/lib/gitea/gitea.log 2>&1 &'
ok=0
for i in $(seq 1 15); do if bash -c 'exec 3<>/dev/tcp/127.0.0.1/3000' 2>/dev/null; then ok=1; break; fi; sleep 1; done
[ "$ok" = 1 ] || (tail -20 /var/lib/gitea/gitea.log; exit 1)
`,
  },
};

/** Shell snippet that writes an instance's env file (base64 avoids quoting). */
export function envFileWriteCommand(envPath: string, vars: Record<string, string>): string {
  const lines = Object.entries(vars)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join('\n');
  const encoded = Buffer.from(lines + '\n').toString('base64');
  return `mkdir -p /opt/nairacloud/instances && echo '${encoded}' | base64 -d > ${envPath} && chmod 600 ${envPath}`;
}

function dockerInstall(spec: DockerApp): string {
  const volume = spec.dataPath ? ` -v __CONTAINER__-data:${spec.dataPath}` : '';
  const run = `docker run -d --name __CONTAINER__ --network container:__GUEST__ --restart unless-stopped --env-file /etc/nairacloud/.env${volume} ${spec.image}`;
  return `
set -e
mkdir -p /opt/nairacloud/instances
cat > /opt/nairacloud/instances/__CONTAINER__.run <<'NC_RUN_EOF'
docker rm -f __CONTAINER__ 2>/dev/null || true
${run}
NC_RUN_EOF
sh /opt/nairacloud/instances/__CONTAINER__.run
ok=0
for i in $(seq 1 30); do if docker exec __GUEST__ bash -c 'exec 3<>/dev/tcp/127.0.0.1/${spec.port}' 2>/dev/null; then ok=1; break; fi; sleep 2; done
[ "$ok" = 1 ] || (docker logs __CONTAINER__ 2>&1 | tail -20; exit 1)
`;
}

export function marketplaceAppPort(image: string): number | null {
  return DOCKER_APPS[image]?.port ?? IN_GUEST_APPS[image]?.port ?? null;
}

export function isMarketplaceAppImage(image: string): boolean {
  return (ALLOWED_APP_IMAGES as readonly string[]).includes(image);
}

/** Docker container name for an instance's marketplace app. */
export function marketplaceAppContainer(instanceId: string): string {
  return `nc-${instanceId}-app`;
}

/**
 * Install a marketplace app for a running guest. Returns the HTTP origin port
 * when install succeeds.
 *
 * Docker-based install scripts run on the host node (docker(1) is available
 * there; the guest container has no Docker socket mounted) but attach to the
 * guest's network namespace so the app is reachable at the guest IP:port the
 * edge proxies to. Binary apps run inside the guest via `execInGuest`.
 */
export async function installMarketplaceAppInGuest(opts: {
  exec: (script: string) => Promise<void>;
  execInGuest?: (script: string) => Promise<void>;
  image: string;
  instanceId?: string;
  envFile?: string;
}): Promise<number | null> {
  const docker = DOCKER_APPS[opts.image];
  const inGuest = IN_GUEST_APPS[opts.image];
  if (!docker && !inGuest) {
    log.warn(`no binary installer for marketplace image=${opts.image}; guest left as VPS`);
    return null;
  }
  const app = await AppModel.findOne({ slug: opts.image }).lean();
  const port =
    (app as { defaultPort?: number } | null)?.defaultPort || docker?.port || inGuest!.port;
  const envFile = opts.envFile || '/opt/nairacloud/instances/unknown.env';

  if (docker) {
    const instanceId = String(opts.instanceId ?? '').trim();
    if (!instanceId) {
      throw new Error(`installer for ${opts.image} needs an instance id`);
    }
    const script = dockerInstall(docker)
      .replace(/\/etc\/nairacloud\/\.env/g, envFile)
      .replace(/__GUEST__/g, `nc-${instanceId}`)
      .replace(/__CONTAINER__/g, marketplaceAppContainer(instanceId));
    await opts.exec(script);
  } else {
    if (!opts.execInGuest) {
      throw new Error(`installer for ${opts.image} must run inside the guest`);
    }
    const script = inGuest!.install.replace(/\/etc\/nairacloud\/\.env/g, envFile);
    await opts.execInGuest(script);
  }
  log.log(`installed marketplace app image=${opts.image} port=${port}`);
  return port;
}
