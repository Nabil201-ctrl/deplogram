import { createHash } from 'crypto';
import type {
  DiscoveredApplication,
  DiscoveredApplicationKind,
  DiscoveredContainer,
  DiscoveredCron,
  DiscoveredDatabase,
  DiscoveredProxy,
  DiscoveredRuntime,
  DiscoveredVolume,
  MigrationManifestData,
  MigrationRequirements,
  SourceInfo,
} from './migration.types';
import { sanitizeDiscoveryText } from './sanitize-discovery';

export function parseSections(raw: string): Record<string, string> {
  const sections: Record<string, string> = {};
  const re = /===NC_SECTION:([a-z0-9_-]+)===\n([\s\S]*?)===NC_END:\1===/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    sections[match[1]] = match[2];
  }
  return sections;
}

function stableId(prefix: string, value: string): string {
  const hash = createHash('sha1').update(value).digest('hex').slice(0, 10);
  return `${prefix}-${hash}`;
}

function lines(value: string | undefined): string[] {
  return String(value ?? '')
    .split('\n')
    .map((line) => line.trimEnd());
}

function blockMap(value: string | undefined, marker: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  let current: string | null = null;
  for (const line of lines(value)) {
    const start = new RegExp(`^--${marker}:(.+)--$`).exec(line.trim());
    if (start) {
      current = start[1];
      map.set(current, []);
      continue;
    }
    if (current) map.get(current)!.push(line);
  }
  return map;
}

function parseOs(value: string | undefined): SourceInfo {
  const info: SourceInfo = { disks: [] };
  const text = String(value ?? '');
  const release: Record<string, string> = {};
  for (const line of lines(text)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) release[m[1]] = m[2].replace(/^"|"$/g, '');
  }
  info.os = release.PRETTY_NAME || release.NAME || release.ID || undefined;
  info.osVersion = release.VERSION_ID || release.VERSION || undefined;

  const uname = /--uname--\n([^\n]+)/.exec(text);
  if (uname) {
    const parts = uname[1].trim().split(/\s+/);
    info.kernel = parts[0];
    info.arch = parts[parts.length - 1];
  }
  const hostname = /--hostname--\n([^\n]+)/.exec(text);
  if (hostname) info.hostname = hostname[1].trim();

  const cpu = /--cpu--\n(\d+)/.exec(text);
  if (cpu) info.cpu = Number(cpu[1]);

  const mem = /--mem--\n([^\n]+)/.exec(text);
  if (mem) {
    const parts = mem[1].trim().split(/\s+/);
    // free -m: Mem: total used free shared buff/cache available
    const total = Number(parts[1]);
    if (Number.isFinite(total)) info.memoryMb = total;
  }

  const disk = /--disk--\n([\s\S]*?)(?:\n--block--|$)/.exec(text);
  if (disk) {
    for (const line of lines(disk[1]).slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 6) continue;
      const sizeKb = Number(parts[1]);
      const usedKb = Number(parts[2]);
      const availableKb = Number(parts[3]);
      if (!Number.isFinite(sizeKb)) continue;
      info.disks.push({ mount: parts[5], sizeKb, usedKb, availableKb });
    }
  }
  return info;
}

function parseRuntimes(value: string | undefined): DiscoveredRuntime[] {
  const out: DiscoveredRuntime[] = [];
  for (const line of lines(value)) {
    const m = /^([a-z0-9]+)\t(.*)$/i.exec(line.trim());
    if (!m) continue;
    out.push({ name: m[1], version: m[2].trim().slice(0, 160) });
  }
  return out;
}

function parsePm2(value: string | undefined): Array<Record<string, any>> {
  const text = String(value ?? '').trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function portFromArgs(args: string | undefined): number | undefined {
  if (!args) return undefined;
  const m = /(?:--port[= ]|-p[= ])(\d{2,5})/.exec(args);
  if (!m) return undefined;
  const port = Number(m[1]);
  return port > 0 && port <= 65535 ? port : undefined;
}

function parseDocker(value: string | undefined): {
  containers: DiscoveredContainer[];
  volumes: DiscoveredVolume[];
  compose: Array<{ name: string; configFiles: string[] }>;
} {
  const text = String(value ?? '');
  const containers: DiscoveredContainer[] = [];
  const volumes: DiscoveredVolume[] = [];
  const compose: Array<{ name: string; configFiles: string[] }> = [];

  const containerBlock = /--containers--\n([\s\S]*?)(?:\n--images--|$)/.exec(text);
  if (containerBlock) {
    for (const line of lines(containerBlock[1])) {
      if (!line.trim()) continue;
      const [id, name, image, ports, status, composeProject] = line.split('\t');
      if (!id || !name) continue;
      containers.push({
        id: id.trim(),
        name: name.trim(),
        image: (image ?? '').trim(),
        ports: (ports ?? '').trim(),
        status: (status ?? '').trim(),
        composeProject: composeProject?.trim() || undefined,
      });
    }
  }

  const volumeBlock = /--volumes--\n([\s\S]*?)(?:\n--compose--|$)/.exec(text);
  if (volumeBlock) {
    for (const line of lines(volumeBlock[1])) {
      if (!line.trim()) continue;
      const [name, driver] = line.split('\t');
      if (!name) continue;
      volumes.push({ name: name.trim(), driver: (driver ?? '').trim() });
    }
  }

  const composeBlock = /--compose--\n([\s\S]*)$/.exec(text);
  if (composeBlock) {
    const raw = composeBlock[1].trim();
    try {
      const parsed = JSON.parse(raw);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const name = String((row as any).Name ?? (row as any).name ?? '');
        const configFiles = (row as any).ConfigFiles ?? (row as any).configFiles ?? [];
        if (name) {
          compose.push({
            name,
            configFiles: Array.isArray(configFiles) ? configFiles.map(String) : [],
          });
        }
      }
    } catch {
      // Older `docker-compose ls` prints a table; the compose files are still
      // discovered by the project scan, so this is non-fatal.
    }
  }

  return { containers, volumes, compose };
}

function parseDatabases(value: string | undefined): DiscoveredDatabase[] {
  const text = String(value ?? '');
  const tools = new Set<string>();
  for (const line of lines(text)) {
    const m = /^([a-z0-9-]+)\t(.*)$/i.exec(line.trim());
    if (m) tools.add(m[1].toLowerCase());
  }
  const listeners = new Map<number, string>();
  const listenerBlock = /--listeners--\n([\s\S]*)$/.exec(text);
  if (listenerBlock) {
    for (const line of lines(listenerBlock[1])) {
      if (!line.startsWith('LISTEN')) continue;
      const portMatch = /:(\d{2,5})\s/.exec(line);
      const procMatch = /users:\(\("([^"]+)"/.exec(line);
      if (!portMatch) continue;
      const port = Number(portMatch[1]);
      if (port > 0) listeners.set(port, procMatch?.[1] ?? '');
    }
  }

  const found: DiscoveredDatabase[] = [];
  const add = (engine: DiscoveredDatabase['engine'], port: number, version: string) => {
    const id = `${engine}-${port}`;
    if (found.some((d) => d.id === id)) return;
    found.push({
      id,
      engine,
      port,
      version: version || undefined,
      migratable: engine !== 'mongodb' && engine !== 'unknown',
      notes:
        engine === 'mongodb'
          ? ['MongoDB migration is not automated yet — export/import manually.']
          : [],
    });
  };

  const versionOf = (name: string) => {
    for (const line of lines(text)) {
      const m = new RegExp(`^${name}\\t(.*)$`, 'i').exec(line.trim());
      if (m) return m[1];
    }
    return '';
  };

  if (tools.has('psql') || tools.has('pg_dump') || listeners.has(5432)) {
    add(
      'postgresql',
      Number(listeners.get(5432)) || 5432,
      versionOf('psql') || versionOf('pg_dump'),
    );
  }
  if (tools.has('mysql') || tools.has('mysqldump') || listeners.has(3306)) {
    add('mysql', Number(listeners.get(3306)) || 3306, versionOf('mysql') || versionOf('mysqldump'));
  }
  if (tools.has('mongod') || tools.has('mongosh') || tools.has('mongo') || listeners.has(27017)) {
    add(
      'mongodb',
      Number(listeners.get(27017)) || 27017,
      versionOf('mongod') || versionOf('mongosh'),
    );
  }
  if (tools.has('redis-cli') || tools.has('redis-server') || listeners.has(6379)) {
    add(
      'redis',
      Number(listeners.get(6379)) || 6379,
      versionOf('redis-cli') || versionOf('redis-server'),
    );
  }
  return found;
}

function parseProxies(value: string | undefined): {
  proxies: DiscoveredProxy[];
  domains: string[];
  openPorts: Array<{ address: string; port: number; process?: string }>;
} {
  const text = String(value ?? '');
  const proxy: DiscoveredProxy = {
    type: text.includes('apache') ? 'apache' : text.includes('nginx') ? 'nginx' : 'unknown',
    serverNames: [],
    upstreams: [],
    roots: [],
    listens: [],
    configFiles: [],
  };
  const configFiles: string[] = [];
  for (const m of text.matchAll(/--dir:([^\n]+)--/g)) configFiles.push(m[1].trim());

  const ruleBlock = /--rules--\n([\s\S]*?)(?:\n--apache--|$)/.exec(text);
  if (ruleBlock) {
    for (const line of lines(ruleBlock[1])) {
      const serverName = /^\s*server_name\s+([^;]+);/.exec(line);
      if (serverName) {
        for (const host of serverName[1].trim().split(/\s+/)) {
          if (host && host !== '_') proxy.serverNames.push(host);
        }
      }
      const listen = /^\s*listen\s+([^;]+);/.exec(line);
      if (listen) proxy.listens.push(listen[1].trim());
      const upstream = /^\s*proxy_pass\s+([^;]+);/.exec(line);
      if (upstream) proxy.upstreams.push(upstream[1].trim());
      const root = /^\s*root\s+([^;]+);/.exec(line);
      if (root) proxy.roots.push(root[1].trim());
    }
  }
  proxy.configFiles = [...new Set(configFiles)];
  proxy.serverNames = [...new Set(proxy.serverNames)];
  proxy.upstreams = [...new Set(proxy.upstreams)];
  proxy.roots = [...new Set(proxy.roots)];
  proxy.listens = [...new Set(proxy.listens)];

  const domains = proxy.serverNames.filter((d) => !d.startsWith('~') && !d.includes('$'));

  const openPorts: Array<{ address: string; port: number; process?: string }> = [];
  const openBlock = /===NC_SECTION:openports===\n([\s\S]*?)===NC_END:openports===/.exec(text);
  const openSource = openBlock ? openBlock[1] : '';
  for (const line of lines(openSource)) {
    if (!line.startsWith('LISTEN')) continue;
    const addr = /LISTEN\s+\d+\s+\d+\s+([^\s]+)/.exec(line);
    if (!addr) continue;
    const portMatch = /:(\d{2,5})$/.exec(addr[1]);
    if (!portMatch) continue;
    openPorts.push({
      address: addr[1],
      port: Number(portMatch[1]),
      process: /users:\(\("([^"]+)"/.exec(line)?.[1],
    });
  }

  return { proxies: [proxy], domains: [...new Set(domains)], openPorts };
}

function parseCron(value: string | undefined): DiscoveredCron[] {
  const text = String(value ?? '');
  const out: DiscoveredCron[] = [];
  const blocks = blockMap(text, 'cronfile');
  for (const [file, rows] of blocks) {
    for (const row of rows) {
      const parsed = parseCronLine(row, file);
      if (parsed) out.push(parsed);
    }
  }
  for (const row of lines(text)) {
    if (row.trim().startsWith('--cronfile:')) continue;
    const parsed = parseCronLine(row, 'user-crontab');
    if (parsed) out.push(parsed);
  }
  return out;
}

function parseCronLine(line: string, source: string): DiscoveredCron | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(trimmed)) return null;
  const parts = trimmed.split(/\s+/);
  if (parts.length < 6) return null;
  const schedule = parts.slice(0, 5).join(' ');
  const command = sanitizeDiscoveryText(parts.slice(5).join(' '), 500);
  if (!/^[\d*/,\-]+$/.test(parts[0])) return null;
  return { source, schedule, command: command.slice(0, 1000) };
}

function parseEnvKeys(value: string | undefined): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [file, rows] of blockMap(value, 'file')) {
    const keys = rows.map((r) => r.trim()).filter((r) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(r));
    out.set(file.trim(), [...new Set(keys)]);
  }
  return out;
}

function parseProjectFiles(value: string | undefined): string[] {
  return lines(value)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('/'));
}

type ProjectMeta = {
  path: string;
  kind: DiscoveredApplicationKind;
  name?: string;
  entrypoint?: string;
  dependencies: string[];
};

function parseProjectMeta(value: string | undefined): ProjectMeta[] {
  const out: ProjectMeta[] = [];
  for (const [file, rows] of blockMap(value, 'file')) {
    const content = rows.join('\n');
    const kind = projectKind(file);
    if (!kind) continue;
    const meta: ProjectMeta = { path: file, kind, dependencies: [] };
    if (kind === 'node') {
      try {
        const pkg = JSON.parse(content);
        meta.name = typeof pkg.name === 'string' ? pkg.name : undefined;
        meta.entrypoint =
          typeof pkg.scripts?.start === 'string'
            ? pkg.scripts.start
            : typeof pkg.main === 'string'
              ? pkg.main
              : undefined;
        meta.dependencies = Object.keys(pkg.dependencies ?? {});
      } catch {
        /* malformed package.json */
      }
    } else if (kind === 'python') {
      meta.dependencies = content
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
        .map((l) => l.split(/[=<>!~\s\[]/)[0])
        .filter(Boolean)
        .slice(0, 100);
    } else if (kind === 'php') {
      try {
        const composer = JSON.parse(content);
        meta.name = typeof composer.name === 'string' ? composer.name : undefined;
        meta.dependencies = Object.keys(composer.require ?? {});
      } catch {
        /* malformed composer.json */
      }
    } else if (kind === 'go') {
      const moduleLine = /^module\s+(\S+)/m.exec(content);
      if (moduleLine) meta.name = moduleLine[1];
      meta.dependencies = [...content.matchAll(/^\s*([a-z0-9.\-]+\/[^\s]+)\s+v/gim)]
        .map((m) => m[1])
        .slice(0, 100);
    }
    out.push(meta);
  }
  return out;
}

function projectKind(file: string): DiscoveredApplicationKind | null {
  const lower = file.toLowerCase();
  if (/docker-compose\.ya?ml$|compose\.ya?ml$/.test(lower)) return 'docker-compose';
  if (lower.endsWith('package.json')) return 'node';
  if (lower.endsWith('requirements.txt')) return 'python';
  if (lower.endsWith('composer.json')) return 'php';
  if (lower.endsWith('go.mod')) return 'go';
  return null;
}

function dirname(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx <= 0 ? '/' : path.slice(0, idx);
}

function envFilesForDir(envFiles: string[], dir: string): string[] {
  return envFiles.filter((f) => dirname(f) === dir || f.startsWith(`${dir}/`));
}

function databaseRefsFor(envKeys: string[], databases: DiscoveredDatabase[]): string[] {
  const refs = new Set<string>();
  const keys = new Set(envKeys.map((k) => k.toUpperCase()));
  for (const db of databases) {
    if (
      db.engine === 'postgresql' &&
      [...keys].some((k) => k.includes('POSTGRES') || k === 'DATABASE_URL')
    ) {
      refs.add(db.id);
    }
    if (db.engine === 'mysql' && [...keys].some((k) => k.includes('MYSQL'))) refs.add(db.id);
    if (db.engine === 'mongodb' && [...keys].some((k) => k.includes('MONGO'))) refs.add(db.id);
    if (db.engine === 'redis' && [...keys].some((k) => k.includes('REDIS'))) refs.add(db.id);
  }
  return [...refs];
}

function domainsFor(
  rootPath: string | undefined,
  port: number | undefined,
  proxy: DiscoveredProxy,
  allDomains: string[],
): string[] {
  if (allDomains.length === 0) return [];
  const matched = new Set<string>();
  for (const upstream of proxy.upstreams) {
    const upstreamPort = /:(\d{2,5})\/?$/.exec(upstream)?.[1];
    if (port && upstreamPort && Number(upstreamPort) === port) {
      allDomains.forEach((d) => matched.add(d));
    }
  }
  if (rootPath) {
    for (const root of proxy.roots) {
      if (root === rootPath || root.startsWith(`${rootPath}/`)) {
        allDomains.forEach((d) => matched.add(d));
      }
    }
  }
  return [...matched];
}

function estimateRequirements(
  applications: DiscoveredApplication[],
  databases: DiscoveredDatabase[],
  source: SourceInfo,
  containers: DiscoveredContainer[],
): MigrationRequirements {
  let cpu = 0;
  let ramMb = 0;
  for (const app of applications) {
    if (app.kind === 'docker-compose') {
      cpu += 1;
      ramMb += 1024;
    } else {
      cpu += 0.5;
      ramMb += 512;
    }
  }
  for (const db of databases) {
    if (db.engine === 'postgresql' || db.engine === 'mysql' || db.engine === 'mongodb') {
      cpu += 1;
      ramMb += 1024;
    } else if (db.engine === 'redis') {
      cpu += 0.25;
      ramMb += 256;
    }
  }
  if (containers.length > 0) {
    cpu += 0.5;
    ramMb += 512;
  }

  const sourceCpu = source.cpu && source.cpu > 0 ? source.cpu : 2;
  const sourceRam = source.memoryMb && source.memoryMb > 0 ? source.memoryMb : 2048;
  cpu = Math.min(Math.max(cpu, 0.5), Math.max(sourceCpu, 1));
  ramMb = Math.min(Math.max(ramMb, 512), Math.max(sourceRam, 512));

  const usedKb = source.disks.reduce((acc, d) => acc + (d.usedKb ?? 0), 0);
  const usedGb = usedKb > 0 ? usedKb / 1024 / 1024 : 0;
  const storageGb = Math.max(10, Math.ceil(usedGb * 1.2));

  return {
    cpu: round(cpu),
    ramMb: Math.ceil(ramMb),
    storageGb,
    needsDocker: applications.some((a) => a.requiresDocker) || containers.length > 0,
    needsPrivileged: applications.some((a) => a.requiresPrivileged),
  };
}

function round(value: number): number {
  return Math.round(value * 4) / 4;
}

export function buildManifest(sections: Record<string, string>): MigrationManifestData {
  const source = parseOs(sections.os);
  const runtimes = parseRuntimes(sections.runtimes);
  const docker = parseDocker(sections.docker);
  const databases = parseDatabases(sections.databases);
  const proxyData = parseProxies(
    `${sections.proxies ?? ''}\n${sections.openports ? `===NC_SECTION:openports===\n${sections.openports}===NC_END:openports===` : ''}`,
  );
  const cron = parseCron(sections.cron);
  const envKeys = parseEnvKeys(sections.envkeys);
  const envFiles = parseProjectFiles(sections.envfiles);
  const projectFiles = parseProjectFiles(sections.projects);
  const projectMeta = parseProjectMeta(sections.projectmeta);
  const pm2 = parsePm2(sections.pm2);

  const warnings: string[] = [];
  const applications: DiscoveredApplication[] = [];
  const metaByPath = new Map(projectMeta.map((m) => [m.path, m]));
  const seenRoots = new Set<string>();

  for (const file of projectFiles) {
    const meta = metaByPath.get(file);
    const dir = dirname(file);
    const kind = meta?.kind ?? projectKind(file) ?? 'unknown';
    const rootKey = `${dir}:${kind}`;
    if (seenRoots.has(rootKey)) continue;
    seenRoots.add(rootKey);

    const dirEnvFiles = envFilesForDir(envFiles, dir);
    const keys = [...new Set(dirEnvFiles.flatMap((f) => envKeys.get(f) ?? []))];
    const requiresDocker = kind === 'docker' || kind === 'docker-compose';
    const app: DiscoveredApplication = {
      id: stableId('app', rootKey),
      name: meta?.name || dir.split('/').filter(Boolean).pop() || 'application',
      kind,
      manager: kind === 'docker-compose' ? 'compose' : kind === 'docker' ? 'docker' : 'unknown',
      rootPath: dir,
      entrypoint: meta?.entrypoint,
      port: undefined,
      envFiles: dirEnvFiles,
      envKeys: keys,
      dependencies: meta?.dependencies ?? [],
      persistentPaths: [],
      databaseIds: databaseRefsFor(keys, databases),
      domains: [],
      migratable: kind !== 'unknown' && kind !== 'docker',
      requiresDocker,
      requiresPrivileged: false,
      notes:
        kind === 'docker'
          ? [
              'Standalone Docker containers require image/volume handling — manual migration in this release.',
            ]
          : [],
    };
    if (kind === 'docker') app.migratable = false;
    applications.push(app);
  }

  for (const proc of pm2) {
    const env = (proc?.pm2_env ?? {}) as Record<string, any>;
    const cwd = typeof env.pm_cwd === 'string' ? env.pm_cwd : undefined;
    const args = typeof env.args === 'string' ? env.args : undefined;
    const port =
      Number(env.PORT) ||
      Number(env.port) ||
      portFromArgs(args) ||
      portFromArgs(typeof env.pm_exec_path === 'string' ? env.pm_exec_path : undefined);
    const envKeysFromPm2 = Object.keys(env.env ?? {});
    const existing = cwd ? applications.find((a) => a.rootPath === cwd) : undefined;
    if (existing) {
      existing.manager = 'pm2';
      existing.kind = 'node';
      existing.entrypoint =
        typeof env.pm_exec_path === 'string' ? env.pm_exec_path : existing.entrypoint;
      existing.port = port || existing.port;
      existing.envKeys = [...new Set([...existing.envKeys, ...envKeysFromPm2])];
      existing.databaseIds = databaseRefsFor(existing.envKeys, databases);
      existing.domains = domainsFor(
        existing.rootPath,
        existing.port,
        proxyData.proxies[0],
        proxyData.domains,
      );
      existing.migratable = true;
      existing.requiresDocker = false;
      continue;
    }
    const app: DiscoveredApplication = {
      id: stableId('pm2', `${proc?.name ?? 'app'}:${cwd ?? ''}`),
      name: String(proc?.name ?? 'pm2-app'),
      kind: 'node',
      manager: 'pm2',
      rootPath: cwd,
      entrypoint:
        typeof env.pm_exec_path === 'string'
          ? sanitizeDiscoveryText(env.pm_exec_path, 500)
          : undefined,
      port: port || undefined,
      envFiles: cwd ? envFilesForDir(envFiles, cwd) : [],
      envKeys: [...new Set(envKeysFromPm2)],
      dependencies: cwd
        ? (projectMeta.find((m) => dirname(m.path) === cwd)?.dependencies ?? [])
        : [],
      persistentPaths: [],
      databaseIds: [],
      domains: [],
      migratable: Boolean(cwd),
      requiresDocker: false,
      requiresPrivileged: false,
      notes: cwd ? [] : ['PM2 process has no working directory — cannot locate files.'],
    };
    app.databaseIds = databaseRefsFor(app.envKeys, databases);
    app.domains = domainsFor(app.rootPath, app.port, proxyData.proxies[0], proxyData.domains);
    applications.push(app);
  }

  const unitBlocks = blockMap(sections.units, 'unit');
  for (const [unit, rows] of unitBlocks) {
    const text = rows.join('\n');
    const exec = /^ExecStart=(.+)$/m.exec(text)?.[1]?.trim();
    const cwd = /^WorkingDirectory=(.+)$/m.exec(text)?.[1]?.trim();
    if (!exec) continue;
    if (/docker|containerd/i.test(exec)) continue;
    const kind: DiscoveredApplicationKind = /node|npm|pm2/.test(exec)
      ? 'node'
      : /python|gunicorn|uvicorn/.test(exec)
        ? 'python'
        : /php/.test(exec)
          ? 'php'
          : /go|\/bin\/[a-z0-9_-]+$/.test(exec) && /go/.test(exec)
            ? 'go'
            : 'unknown';
    if (kind === 'unknown') continue;
    const covered = cwd && applications.some((a) => a.rootPath === cwd);
    if (covered) continue;
    const envKeysFromUnit = rows
      .filter((r) => r.startsWith('Environment='))
      .flatMap((r) =>
        r
          .slice('Environment='.length)
          .split(/\s+/)
          .map((pair) => pair.split('=')[0])
          .filter(Boolean),
      );
    const app: DiscoveredApplication = {
      id: stableId('unit', unit),
      name: unit.replace(/\.service$/, ''),
      kind,
      manager: 'systemd',
      rootPath: cwd,
      entrypoint: sanitizeDiscoveryText(exec, 500),
      envFiles: cwd ? envFilesForDir(envFiles, cwd) : [],
      envKeys: [...new Set(envKeysFromUnit)],
      dependencies: cwd
        ? (projectMeta.find((m) => dirname(m.path) === cwd)?.dependencies ?? [])
        : [],
      persistentPaths: [],
      databaseIds: [],
      domains: [],
      migratable: Boolean(cwd),
      requiresDocker: false,
      requiresPrivileged: false,
      notes: cwd ? [] : ['systemd unit has no WorkingDirectory — cannot locate files.'],
    };
    app.databaseIds = databaseRefsFor(app.envKeys, databases);
    app.domains = domainsFor(app.rootPath, app.port, proxyData.proxies[0], proxyData.domains);
    applications.push(app);
  }

  for (const container of docker.containers) {
    if (container.composeProject) continue;
    const app: DiscoveredApplication = {
      id: stableId('container', container.id),
      name: container.name,
      kind: 'docker',
      manager: 'docker',
      rootPath: undefined,
      entrypoint: container.image,
      port: Number(/:(\d{2,5})->/.exec(container.ports)?.[1]) || undefined,
      envFiles: [],
      envKeys: [],
      dependencies: [],
      persistentPaths: [],
      databaseIds: [],
      domains: [],
      migratable: false,
      requiresDocker: true,
      requiresPrivileged: false,
      notes: ['Standalone container migration is not automated yet.'],
    };
    applications.push(app);
  }

  for (const compose of docker.compose) {
    const files = compose.configFiles.length
      ? compose.configFiles
      : projectFiles.filter((f) => /compose/i.test(f));
    const root = files[0] ? dirname(files[0]) : undefined;
    const existing = applications.find((a) => a.rootPath && root && a.rootPath === root);
    if (existing) {
      existing.kind = 'docker-compose';
      existing.manager = 'compose';
      existing.requiresDocker = true;
      existing.migratable = true;
      continue;
    }
    const app: DiscoveredApplication = {
      id: stableId('compose', compose.name),
      name: compose.name,
      kind: 'docker-compose',
      manager: 'compose',
      rootPath: root,
      entrypoint: files[0],
      envFiles: root ? envFilesForDir(envFiles, root) : [],
      envKeys: [],
      dependencies: [],
      persistentPaths: [],
      databaseIds: [],
      domains: [],
      migratable: Boolean(root),
      requiresDocker: true,
      requiresPrivileged: false,
      notes: root ? [] : ['Compose project has no discoverable config file.'],
    };
    applications.push(app);
  }

  // Second pass: attach proxy domains and infer a port where the proxy root
  // matches the project directory.
  for (const app of applications) {
    if (app.domains.length === 0) {
      app.domains = domainsFor(app.rootPath, app.port, proxyData.proxies[0], proxyData.domains);
    }
    if (!app.port && app.rootPath) {
      const rootMatched = proxyData.proxies[0].roots.some(
        (root) => root === app.rootPath || root.startsWith(`${app.rootPath}/`),
      );
      if (rootMatched) {
        for (const upstream of proxyData.proxies[0].upstreams) {
          const port = Number(/:([0-9]{2,5})\/?$/.exec(upstream)?.[1]);
          if (port > 0) {
            app.port = port;
            break;
          }
        }
      }
    }
  }

  // Link databases to env files that reference them (used by the executor).
  for (const db of databases) {
    const candidate = [...envKeys.entries()].find(([, keys]) => {
      const upper = keys.map((k) => k.toUpperCase());
      if (db.engine === 'postgresql')
        return upper.some((k) => k === 'DATABASE_URL' || k.includes('POSTGRES'));
      if (db.engine === 'mysql') return upper.some((k) => k.includes('MYSQL'));
      if (db.engine === 'mongodb') return upper.some((k) => k.includes('MONGO'));
      if (db.engine === 'redis') return upper.some((k) => k.includes('REDIS'));
      return false;
    });
    if (candidate) {
      db.envFile = candidate[0];
      db.envKey =
        db.engine === 'redis'
          ? 'REDIS_URL'
          : db.engine === 'mongodb'
            ? 'MONGO_URL'
            : 'DATABASE_URL';
    }
    if (!db.envFile) {
      db.notes.push('Database connection details were not found in a discovered .env file.');
    }
  }

  if (applications.length === 0) {
    warnings.push('No applications were detected. You can still migrate databases manually.');
  }
  if (applications.some((a) => !a.migratable)) {
    warnings.push('Some detected workloads need manual migration in this release.');
  }
  if (docker.containers.length > 0 && !runtimes.some((r) => r.name === 'docker')) {
    warnings.push('Docker containers were found but the Docker runtime could not be verified.');
  }

  const requirements = estimateRequirements(applications, databases, source, docker.containers);

  return {
    source,
    runtimes,
    applications,
    databases,
    containers: docker.containers,
    volumes: docker.volumes,
    networking: {
      proxies: proxyData.proxies,
      domains: proxyData.domains,
      openPorts: proxyData.openPorts,
    },
    cron,
    requirements,
    warnings,
  };
}
