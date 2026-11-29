/**
 * Seed script for PRD v2 PaaS marketplace.
 * Populates App and Plan models with the MVP catalog (Chatwoot, n8n, WordPress first).
 *
 * Usage:
 *   cd backend && DATABASE_URL=... npx ts-node scripts/seed-paas.ts
 */

import mongoose from "mongoose";
import { AppModel, PlanModel, PlanStatus } from "@nairacloud/mongoose";

/**
 * Extra services an app needs beyond its own containers. The deploy wizard
 * shows each one and the customer supplies the connection string
 * (`envKey`, stored encrypted). Managed hosting of these services (we run
 * Redis/Postgres/MySQL for you) is not available yet — `managed` is always
 * `false` and `managedPriceUsd` is unused. Keep these in sync with the
 * constants in frontend/apps/web/lib/catalog.ts.
 *
 * These declarations are the source of truth for the deploy prompt. Several of
 * the `dockerCompose` strings below still bundle their own database/cache from
 * before this policy; the compose runner is not implemented yet (the cluster
 * processor is a stub), so those services are unused. Trim them to consume the
 * injected `envKey` values when the runner lands — do not ship both.
 */
const POSTGRES_DEP = {
  key: "postgres",
  label: "PostgreSQL 16",
  envKey: "DATABASE_URL",
  required: true,
  managed: false,
  managedPriceUsd: undefined,
  hint: "Bring your own PostgreSQL connection string. Managed PostgreSQL is coming soon.",
} as const;

const MYSQL_DEP = {
  key: "mysql",
  label: "MySQL 8",
  envKey: "MYSQL_URL",
  required: true,
  managed: false,
  managedPriceUsd: undefined,
  hint: "Bring your own MySQL connection string. Managed MySQL is coming soon.",
} as const;

const MARIADB_DEP = {
  key: "mariadb",
  label: "MariaDB 10",
  envKey: "MARIADB_URL",
  required: true,
  managed: false,
  managedPriceUsd: undefined,
  hint: "Bring your own MariaDB connection string. Managed MariaDB is coming soon.",
} as const;

const REDIS_DEP = {
  key: "redis",
  label: "Redis 7",
  envKey: "REDIS_URL",
  required: true,
  managed: false,
  managedPriceUsd: undefined,
  hint: "Bring your own Redis URL. Managed Redis is coming soon.",
} as const;

/**
 * Rakazo runs its agents in sandboxed "computers". We cannot start nested
 * Docker on shared nodes, so the customer must point it at a remote sandbox
 * provider (e2b / daytona / box) or run UI-only with `none`. `managed: false`
 * because this is not something we can host for them.
 */
const SANDBOX_DEP = {
  key: "sandbox",
  label: "Agent sandbox provider",
  envKey: "SANDBOX_PROVIDER",
  required: true,
  managed: false,
  hint: "none, e2b, daytona or box. Remote providers also need that provider's API key in your env — shared nodes cannot run nested Docker.",
  placeholder: "none",
} as const;

const APPS = [
  {
    name: "Chatwoot",
    slug: "chatwoot",
    category: "support" as const,
    icon: "https://cdn.simpleicons.org/chatwoot/16A34A",
    description:
      "Open-source customer engagement platform. Live chat, email, Facebook, WhatsApp, Instagram — all in one inbox.",
    dockerCompose: `version: '3.8'\nservices:\n  chatwoot:\n    image: chatwoot/chatwoot:latest\n    ports:\n      - "3000:3000"\n    environment:\n      - RAILS_ENV=production\n      # Supplied by the customer or by the managed service we bill for.\n      # Rails merges DATABASE_URL over database.yml, so POSTGRES_* is unset.\n      - DATABASE_URL=\${DATABASE_URL}\n      - REDIS_URL=\${REDIS_URL}`,
    minRam: 1024,
    recommendedRam: 2048,
    minDisk: 20,
    defaultPort: 3000,
    envVars: [
      { key: "RAILS_ENV", required: false },
    ],
    dependencies: [POSTGRES_DEP, REDIS_DEP],
  },
  {
    name: "n8n",
    slug: "n8n",
    category: "dev-tool" as const,
    icon: "https://cdn.simpleicons.org/n8n/E03A3E",
    description:
      "Fair-code workflow automation. Connect APIs, build automations, self-hosted Zapier alternative.",
    dockerCompose: `version: '3.8'\nservices:\n  n8n:\n    image: n8nio/n8n:latest\n    ports:\n      - "5678:5678"\n    environment:\n      - N8N_BASIC_AUTH_ACTIVE=true\n      - N8N_USER=admin\n      - N8N_PASSWORD=changeme\n    volumes:\n      - n8n_data:/home/node/.n8n\nvolumes:\n  n8n_data:`,
    minRam: 512,
    recommendedRam: 1024,
    minDisk: 10,
    defaultPort: 5678,
    envVars: [
      { key: "N8N_USER", required: true },
      { key: "N8N_PASSWORD", required: true },
    ],
  },
  {
    name: "WordPress",
    slug: "wordpress",
    category: "website" as const,
    icon: "https://cdn.simpleicons.org/wordpress/21759B",
    description:
      "The world\u2019s most popular website builder. Blogs, business sites, e-commerce \u2014 one click.",
    dockerCompose: `version: '3.8'\nservices:\n  wordpress:\n    image: wordpress:latest\n    ports:\n      - "80:80"\n    environment:\n      # The image only reads discrete WORDPRESS_DB_* vars, so split the URL\n      # the customer (or our managed MySQL) provides at start-up.\n      - MYSQL_URL=\${MYSQL_URL}\n    entrypoint: ["/bin/sh", "-c"]\n    command:\n      - |\n        if [ -n "$MYSQL_URL" ]; then\n          rest="$\${MYSQL_URL#*://}"\n          case "$rest" in\n            *@*) creds="$\${rest%%@*}" ; hostpart="$\${rest#*@}" ;;\n            *)   creds="" ; hostpart="$rest" ;;\n          esac\n          case "$creds" in\n            *:*) user="$\${creds%%:*}" ; pass="$\${creds#*:}" ;;\n            *)   user="$creds" ; pass="" ;;\n          esac\n          export WORDPRESS_DB_USER="$user"\n          export WORDPRESS_DB_PASSWORD="$pass"\n          export WORDPRESS_DB_HOST="$\${hostpart%%/*}"\n          db="$\${hostpart#*/}"\n          export WORDPRESS_DB_NAME="$\${db%%[?]*}"\n        fi\n        exec docker-entrypoint.sh apache2-foreground`,
    minRam: 512,
    recommendedRam: 1024,
    minDisk: 10,
    defaultPort: 80,
    envVars: [],
    dependencies: [MYSQL_DEP],
  },
  {
    name: "Nextcloud",
    slug: "nextcloud",
    category: "website" as const,
    icon: "https://cdn.simpleicons.org/nextcloud/0082C9",
    description:
      "Self-hosted files, calendar and collaboration. Your own Google Drive alternative.",
    dockerCompose: `version: '3.8'\nservices:\n  nextcloud:\n    image: nextcloud:apache\n    ports:\n      - "80:80"\n    environment:\n      - NEXTCLOUD_ADMIN_USER=admin\n      - NEXTCLOUD_ADMIN_PASSWORD=changeme\n      - NEXTCLOUD_TRUSTED_DOMAINS=*\n      - NEXTCLOUD_UPDATE=1\n      # The image auto-installs from discrete POSTGRES_* vars, so split the\n      # URL the customer (or our managed Postgres) provides before the image's\n      # own entrypoint runs its first-run installer.\n      - DATABASE_URL=\${DATABASE_URL}\n    entrypoint: ["/bin/sh", "-c"]\n    command:\n      - |\n        if [ -n "$DATABASE_URL" ]; then\n          rest="$\${DATABASE_URL#*://}"\n          case "$rest" in\n            *@*) creds="$\${rest%%@*}" ; hostpart="$\${rest#*@}" ;;\n            *)   creds="" ; hostpart="$rest" ;;\n          esac\n          case "$creds" in\n            *:*) user="$\${creds%%:*}" ; pass="$\${creds#*:}" ;;\n            *)   user="$creds" ; pass="" ;;\n          esac\n          export POSTGRES_USER="$user"\n          export POSTGRES_PASSWORD="$pass"\n          export POSTGRES_HOST="$\${hostpart%%/*}"\n          db="$\${hostpart#*/}"\n          export POSTGRES_DB="$\${db%%[?]*}"\n        fi\n        exec /entrypoint.sh apache2-foreground\n    volumes:\n      - nextcloud_data:/var/www/html\nvolumes:\n  nextcloud_data:`,
    minRam: 1024,
    recommendedRam: 2048,
    minDisk: 20,
    defaultPort: 80,
    envVars: [
      { key: "NEXTCLOUD_ADMIN_PASSWORD", required: true },
    ],
    dependencies: [POSTGRES_DEP],
  },
  {
    name: "Mattermost",
    slug: "mattermost",
    category: "support" as const,
    icon: "https://cdn.simpleicons.org/mattermost/0058CC",
    description:
      "Self-hosted team messaging. A secure, fully controlled Slack alternative.",
    dockerCompose: `version: '3.8'\nservices:\n  mattermost:\n    image: mattermost/mattermost-team-edition:latest\n    ports:\n      - "8065:8065"\n    environment:\n      - MM_SQLSETTINGS_DRIVERNAME=postgres\n      # postgres:// DSN — supplied by the customer or by the managed service.\n      - MM_SQLSETTINGS_DATASOURCE=\${DATABASE_URL}\n    volumes:\n      - mattermost_data:/mattermost/data\nvolumes:\n  mattermost_data:`,
    minRam: 1024,
    recommendedRam: 2048,
    minDisk: 20,
    defaultPort: 8065,
    envVars: [],
    dependencies: [POSTGRES_DEP],
  },
  {
    name: "Supabase",
    slug: "supabase",
    category: "dev-tool" as const,
    icon: "https://cdn.simpleicons.org/supabase/3ECF8E",
    description:
      "Open source Firebase alternative. Database, auth, instant APIs, edge functions, realtime.",
    minRam: 4096,
    recommendedRam: 8192,
    minDisk: 50,
    defaultPort: 80,
    envVars: [
      { key: "SUPABASE_SERVICE_KEY", required: true },
    ],
    dependencies: [POSTGRES_DEP],
  },
  {
    name: "Gitea",
    slug: "gitea",
    category: "dev-tool" as const,
    icon: "https://cdn.simpleicons.org/gitea/65CD34",
    description:
      "Painless self-hosted Git service. GitHub-like experience on your own infrastructure.",
    dockerCompose: `version: '3.8'\nservices:\n  gitea:\n    image: gitea/gitea:latest\n    ports:\n      - "3000:3000"\n      - "2222:22"\n    environment:\n      - GITEA__database__DB_TYPE=sqlite3\n    volumes:\n      - gitea_data:/data\nvolumes:\n  gitea_data:`,
    minRam: 1024,
    recommendedRam: 2048,
    minDisk: 10,
    defaultPort: 3000,
    envVars: [
      { key: "GITEA__database__DB_TYPE", required: false },
      { key: "GITEA__server__DOMAIN", required: false },
    ],
  },
  {
    name: "Jenkins",
    slug: "jenkins",
    category: "dev-tool" as const,
    icon: "https://cdn.simpleicons.org/jenkins/D24939",
    description:
      "Leading open-source automation server. CI/CD for any language, any platform.",
    dockerCompose: `version: '3.8'\nservices:\n  jenkins:\n    image: jenkins/jenkins:lts\n    ports:\n      - "8080:8080"\n    volumes:\n      - jenkins_home:/var/jenkins_home\nvolumes:\n  jenkins_home:`,
    minRam: 2048,
    recommendedRam: 4096,
    minDisk: 20,
    defaultPort: 8080,
    envVars: [
      { key: "JENKINS_ADMIN_PASSWORD", required: true },
    ],
  },
  {
    name: "Appwrite",
    slug: "appwrite",
    category: "dev-tool" as const,
    icon: "https://cdn.simpleicons.org/appwrite/F02E65",
    description:
      "Self-hosted backend server for web, mobile, Flutter, and Flutter developers.",
    minRam: 2048,
    recommendedRam: 4096,
    minDisk: 20,
    defaultPort: 80,
    envVars: [
      { key: "APPWRITE_CONSOLE_EMAIL", required: true },
      { key: "APPWRITE_CONSOLE_PASSWORD", required: true },
    ],
    dependencies: [MARIADB_DEP, REDIS_DEP],
  },
  {
    name: "Plane",
    slug: "plane",
    category: "dev-tool" as const,
    icon: "https://cdn.simpleicons.org/plane/2563EB",
    description:
      "Open-source project management. Jira, Linear, and Monday alternative for software teams.",
    minRam: 2048,
    recommendedRam: 4096,
    minDisk: 20,
    defaultPort: 8080,
    envVars: [
      { key: "PLANE_SECRET_KEY", required: true },
    ],
    dependencies: [POSTGRES_DEP, REDIS_DEP],
  },
  {
    name: "Rakazo",
    slug: "rakazo",
    category: "ai" as const,
    // Not on SimpleIcons — use the project's own app icon.
    icon: "https://rakazo.com/apple-touch-icon.png",
    description:
      "Open-source, self-hosted AI agents you own. Persistent teammates with browser, terminal and file access, running on your own model keys. Bots need a sandbox computer: point SANDBOX_PROVIDER at a remote provider (e2b / daytona / box) or run UI-only with none — shared nodes can't run nested Docker.",
    // Published GHCR images. Rakazo's own compose bundles Postgres and a
    // supervisor that mounts /var/run/docker.sock; we drop the bundle (the
    // database comes from the POSTGRES_DEP prompt) and the socket (nested
    // Docker is disallowed on shared nodes), so agents run on a remote sandbox.
    dockerCompose: `name: rakazo\nservices:\n  data-init:\n    image: busybox:1\n    command: ["chown", "-R", "1000:1000", "/data"]\n    restart: "no"\n    volumes:\n      - appdata:/data\n  api:\n    image: ghcr.io/elie222/rakazo/app:edge\n    restart: unless-stopped\n    command:\n      - bash\n      - -lc\n      - pnpm --filter @rakazo/db exec prisma migrate deploy && pnpm --filter @rakazo/api start\n    init: true\n    security_opt:\n      - no-new-privileges:true\n    cap_drop:\n      - ALL\n    environment:\n      - NODE_ENV=production\n      - API_HOST=0.0.0.0\n      - DATABASE_URL=\${DATABASE_URL}\n      - BETTER_AUTH_SECRET=\${BETTER_AUTH_SECRET}\n      - ENCRYPTION_KEY=\${ENCRYPTION_KEY}\n      - BETTER_AUTH_URL=\${RAKAZO_PUBLIC_URL}\n      - WEB_ORIGIN=\${RAKAZO_PUBLIC_URL}\n      - API_URL=\${RAKAZO_PUBLIC_URL}\n      - DATA_DIR=/data\n      - SANDBOX_PROVIDER=\${SANDBOX_PROVIDER}\n      - SANDBOX_SUPERVISOR_URL=\${SANDBOX_SUPERVISOR_URL}\n      - WAKEUP_DRIVER=graphile\n      - AGENT_RUNTIME=pi\n    volumes:\n      - appdata:/data\n    depends_on:\n      - data-init\n  worker:\n    image: ghcr.io/elie222/rakazo/app:edge\n    restart: unless-stopped\n    command: ["pnpm", "--filter", "@rakazo/worker", "start"]\n    init: true\n    security_opt:\n      - no-new-privileges:true\n    cap_drop:\n      - ALL\n    environment:\n      - NODE_ENV=production\n      - DATABASE_URL=\${DATABASE_URL}\n      - DATA_DIR=/data\n      - SANDBOX_PROVIDER=\${SANDBOX_PROVIDER}\n      - SANDBOX_SUPERVISOR_URL=\${SANDBOX_SUPERVISOR_URL}\n      - SCREEN_PROXY_SECRET=\${SCREEN_PROXY_SECRET}\n      - WAKEUP_DRIVER=graphile\n      - AGENT_RUNTIME=pi\n    volumes:\n      - appdata:/data\n    depends_on:\n      - api\n  web:\n    image: ghcr.io/elie222/rakazo/app:edge\n    restart: unless-stopped\n    command: ["pnpm", "--filter", "@rakazo/web", "preview", "--host", "0.0.0.0", "--port", "5173"]\n    init: true\n    security_opt:\n      - no-new-privileges:true\n    cap_drop:\n      - ALL\n    environment:\n      - NODE_ENV=production\n      - API_PROXY_TARGET=http://api:3100\n      - RAKAZO_HOST=\${RAKAZO_HOST}\n      - SCREEN_PROXY_SECRET=\${SCREEN_PROXY_SECRET}\n    ports:\n      - "5173:5173"\n    depends_on:\n      - api\nvolumes:\n  appdata:`,
    minRam: 2048,
    recommendedRam: 4096,
    minDisk: 40,
    defaultPort: 5173,
    envVars: [
      { key: "BETTER_AUTH_SECRET", required: true },
      { key: "ENCRYPTION_KEY", required: true },
      { key: "SCREEN_PROXY_SECRET", required: true },
      { key: "SANDBOX_PROVIDER", required: true },
      { key: "SANDBOX_SUPERVISOR_URL", required: false },
      { key: "RAKAZO_PUBLIC_URL", required: true },
      { key: "RAKAZO_HOST", required: true },
    ],
    dependencies: [POSTGRES_DEP, SANDBOX_DEP],
  },
];

// Prices are naira/month for the open-source hosting product (naira is the
// anchor per PRD v2 §4; USD is derived at the documented rate). The plan
// schema stores the value in `priceNgn`. The UI formats with formatNaira.
// Keep these in sync with the live catalog
// (free/starter/basic/standard/pro).
// Every tier ships two ways: a shared cluster plan (node's public IPv4,
// host-port networking, minimal caps — no nested Docker) and a dedicated node
// plan (routed public IPv4, port 22, privileged/full caps, single-tenant).
// RAM, vCPU and disk are identical within a tier; only network identity,
// isolation and capability differ.
const PLANS = [
  {
    name: "FREE",
    slug: "free",
    description: "512 MB RAM · 0.5 vCPU · 10 GB disk · shared cluster",
    cpu: 0.5,
    ramMb: 512,
    storageGb: 10,
    priceNgn: 0, // ₦/month
    networkMode: "shared",
    dedicated: false,
    capSet: "minimal",
  },
  {
    name: "FREE DEDICATED",
    slug: "free-dedicated",
    description: "512 MB RAM · 0.5 vCPU · 10 GB disk · dedicated node",
    cpu: 0.5,
    ramMb: 512,
    storageGb: 10,
    priceNgn: 0, // ₦/month
    networkMode: "routed",
    dedicated: true,
    capSet: "full",
  },
  {
    name: "STARTER",
    slug: "starter",
    description: "1 GB RAM · 1 vCPU · 20 GB disk · shared cluster",
    cpu: 1,
    ramMb: 1024,
    storageGb: 20,
    priceNgn: 4000, // ₦/month — shared cluster
    networkMode: "shared",
    dedicated: false,
    capSet: "minimal",
  },
  {
    name: "STARTER DEDICATED",
    slug: "starter-dedicated",
    description: "1 GB RAM · 1 vCPU · 20 GB disk · dedicated node",
    cpu: 1,
    ramMb: 1024,
    storageGb: 20,
    priceNgn: 4500, // ₦/month — dedicated node premium
    networkMode: "routed",
    dedicated: true,
    capSet: "full",
  },
  {
    name: "BASIC",
    slug: "basic",
    description: "2 GB RAM · 2 vCPU · 40 GB disk · shared cluster",
    cpu: 2,
    ramMb: 2048,
    storageGb: 40,
    priceNgn: 6000, // ₦/month — shared cluster
    networkMode: "shared",
    dedicated: false,
    capSet: "minimal",
  },
  {
    name: "BASIC DEDICATED",
    slug: "basic-dedicated",
    description: "2 GB RAM · 2 vCPU · 40 GB disk · dedicated node",
    cpu: 2,
    ramMb: 2048,
    storageGb: 40,
    priceNgn: 7000, // ₦/month — dedicated node premium
    networkMode: "routed",
    dedicated: true,
    capSet: "full",
  },
  {
    name: "STANDARD",
    slug: "standard",
    description: "4 GB RAM · 4 vCPU · 80 GB disk · shared cluster",
    cpu: 4,
    ramMb: 4096,
    storageGb: 80,
    priceNgn: 13000, // ₦/month — shared cluster
    networkMode: "shared",
    dedicated: false,
    capSet: "minimal",
  },
  {
    name: "STANDARD DEDICATED",
    slug: "standard-dedicated",
    description: "4 GB RAM · 4 vCPU · 80 GB disk · dedicated node",
    cpu: 4,
    ramMb: 4096,
    storageGb: 80,
    priceNgn: 14000, // ₦/month — dedicated node premium
    networkMode: "routed",
    dedicated: true,
    capSet: "full",
  },
  {
    name: "PRO",
    slug: "pro",
    description: "8 GB RAM · 4 vCPU · 100 GB disk · shared cluster",
    cpu: 4,
    ramMb: 8192,
    storageGb: 100,
    priceNgn: 19000, // ₦/month — shared cluster
    networkMode: "shared",
    dedicated: false,
    capSet: "minimal",
  },
  {
    name: "PRO DEDICATED",
    slug: "pro-dedicated",
    description: "8 GB RAM · 4 vCPU · 100 GB disk · dedicated node",
    cpu: 4,
    ramMb: 8192,
    storageGb: 100,
    priceNgn: 20000, // ₦/month — dedicated node premium
    networkMode: "routed",
    dedicated: true,
    capSet: "full",
  },
];

// Plans we catalogue but cannot sell yet: the fleet has no node with enough
// RAM to guarantee an 8 GB instance. Keep the definitions so prices/specs stay
// in one place, but never seed them as ACTIVE.
const DISABLED_PLAN_SLUGS = new Set(["pro", "pro-dedicated"]);

// Base region of the current fleet. Per-region overrides that are absent fall
// back to `priceNgn`; keep this in sync with the regions nodes actually report.
const BASE_REGION = "eu-central";

async function main() {
  const uri = process.env.DATABASE_URL;
  if (!uri) {
    throw new Error("DATABASE_URL env var is required");
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15_000 });

  try {
    // Seed apps
    for (const app of APPS) {
      await AppModel.findOneAndUpdate(
        { slug: app.slug },
        { $set: { ...app, status: 'ACTIVE', updatedAt: new Date() } },
        { upsert: true, new: true },
      );
      console.log(`Seeded app: ${app.name} (${app.slug})`);
    }

    // Seed plans — opt-in only. The live catalog already has plan documents
    // (free/starter/basic/standard, with pro/pro-dedicated disabled); overwriting
    // their prices is a billing decision, not a catalog sync. Set SEED_PLANS=1
    // to touch plans.
    if (process.env.SEED_PLANS === "1") {
      for (const plan of PLANS) {
        await PlanModel.findOneAndUpdate(
          { slug: plan.slug },
          {
            $set: {
              ...plan,
              regionPrices: { [BASE_REGION]: plan.priceNgn },
              status: DISABLED_PLAN_SLUGS.has(plan.slug)
                ? PlanStatus.DISABLED
                : PlanStatus.ACTIVE,
              updatedAt: new Date(),
            },
          },
          { upsert: true, new: true },
        );
        console.log(`Seeded plan: ${plan.name} (${plan.slug}) — ₦${plan.priceNgn}/mo`);
      }
    } else {
      console.log("Skipping plans (set SEED_PLANS=1 to update plan documents).");
    }

    console.log("\nPaaS seed complete.");
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
