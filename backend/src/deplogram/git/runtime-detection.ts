import { DetectorFilesystem, detectFrameworks } from '@vercel/fs-detectors';
import { frameworkList } from '@vercel/frameworks';
import { posix } from 'node:path';
import type { GitDetection } from '../types.js';

/**
 * A file the detector can inspect. `content` is null when the file only needs
 * to exist (for example `Dockerfile` or `go.mod`).
 */
export interface DetectableFile {
  /** Path relative to the application root. */
  path: string;
  /** UTF-8 contents, or null when only the presence of the file matters. */
  content: string | null;
}

/** Legacy markers plus the environment templates remain supported. */
const PROBE_FILES = [
  'Dockerfile',
  'package.json',
  'requirements.txt',
  'pyproject.toml',
  'Pipfile',
  'composer.json',
  'go.mod',
  'index.html',
  'artisan',
  'index.php',
  'manage.py',
  'app.py',
  'main.py',
  'runtime.txt',
  '.env.example',
  '.env.sample',
  '.env.template',
] as const;

/** Probe files whose contents (not just presence) the detector needs. */
const CONTENT_FILES = new Set<string>([
  'package.json',
  'requirements.txt',
  'pyproject.toml',
  'Pipfile',
  'app.py',
  'main.py',
  '.env.example',
  '.env.sample',
  '.env.template',
]);

// Vercel only sees this virtual repository snapshot, never the host filesystem.
const MAX_PROBE_BYTES = 256 * 1024;
type ReadContent = (path: string) => Promise<string | null>;

class RepositoryFilesystem extends DetectorFilesystem {
  constructor(
    private readonly files: ReadonlyMap<string, DetectableFile>,
    private readonly readContent?: ReadContent,
    private readonly root = '',
    private readonly directories = new Set([...files.keys()].flatMap((file) => {
      const parts = file.split('/');
      return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'));
    })),
  ) { super(); }

  private resolve(name: string): string {
    return posix.join(this.root, name === '/' ? '' : name);
  }

  protected async _hasPath(name: string): Promise<boolean> {
    const path = this.resolve(name);
    return this.files.has(path) || this.directories.has(path);
  }

  protected async _isFile(name: string): Promise<boolean> {
    return this.files.has(this.resolve(name));
  }

  protected async _readFile(name: string): Promise<Buffer> {
    const path = this.resolve(name);
    const file = this.files.get(path);
    if (!file) return Buffer.alloc(0);
    return Buffer.from(file.content ?? await this.readContent?.(path) ?? '');
  }

  protected async _readdir(name: string): Promise<Array<{ name: string; path: string; type: 'file' | 'dir' }>> {
    const path = this.resolve(name);
    const prefix = path && path !== '.' ? path + '/' : '';
    const entries = new Map<string, { name: string; path: string; type: 'file' | 'dir' }>();
    for (const file of this.files.keys()) {
      if (!file.startsWith(prefix)) continue;
      const relative = file.slice(prefix.length);
      const child = relative.split('/')[0];
      if (!child) continue;
      entries.set(child, { name: child, path: posix.join(name === '/' ? '' : name, child), type: relative.includes('/') ? 'dir' : 'file' });
    }
    return [...entries.values()];
  }

  protected _chdir(name: string): DetectorFilesystem {
    return new RepositoryFilesystem(this.files, this.readContent, this.resolve(name), this.directories);
  }
}

// Map only to runtime identifiers that Deplogram already deploys. Vercel's
// function/service builders and commands are not our guest runtime contract.
const NODE_FRAMEWORKS = new Set([
  'express', 'fastify', 'koa', 'hono', 'h3', 'elysia', 'nestjs', 'nitro',
  'nuxtjs', 'remix', 'react-router', 'sveltekit', 'sveltekit-1',
  'solidstart', 'solidstart-1', 'tanstack-start', 'tanstack-start-lovable',
  'hydrogen', 'blitzjs', 'redwoodjs',
]);
const PYTHON_FRAMEWORKS = new Set(['fastapi', 'flask', 'django', 'fasthtml', 'python']);
const FRAMEWORKS = frameworkList.filter((framework) => framework.detectors);

export function emptyDetection(): GitDetection {
  return {
    runtime: null,
    evidence: null,
    buildCommand: null,
    startCommand: null,
    port: null,
    envExample: [],
  };
}

/** Strip a user-entered root directory ("/src/", "./apps/web") to a clean path. */
export function normalizeRootDirectory(path: string | null | undefined): string {
  return (path ?? '')
    .trim()
    .replace(/^\.?\/*/, '')
    .replace(/\/+$/, '');
}

function parseJson(content: string | null): Record<string, any> | null {
  if (!content) return null;
  try {
    const parsed = JSON.parse(content);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function dependenciesOf(pkg: Record<string, any>): Record<string, string> {
  const merged: Record<string, string> = Object.create(null);
  for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const value = pkg[key];
    if (value && typeof value === 'object') Object.assign(merged, value);
  }
  return merged;
}

function hasScript(pkg: Record<string, any>, name: string): boolean {
  const scripts = pkg.scripts;
  return Boolean(
    scripts &&
      typeof scripts === 'object' &&
      typeof scripts[name] === 'string' &&
      scripts[name].trim().length > 0,
  );
}

function parseEnvExample(content: string | null): string[] {
  if (!content) return [];
  const keys: string[] = [];
  for (const raw of content.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice('export '.length).trim();
    const key = line.split('=')[0]?.trim();
    if (key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/**
 * Pure runtime detection over a small set of root-level files. Kept free of
 * network/database access so both GitHub-hosted and CodePad repositories use
 * exactly the same rules.
 */
export async function detectRuntime(files: DetectableFile[], readContent?: ReadContent): Promise<GitDetection> {
  const byPath = new Map(files.map((file) => [
    file.path,
    file.content !== null && Buffer.byteLength(file.content, 'utf8') > MAX_PROBE_BYTES
      ? { ...file, content: null }
      : file,
  ]));
  const has = (name: string) => byPath.has(name);
  const contentOf = (name: string) => byPath.get(name)?.content ?? null;

  const envFile = ['.env.example', '.env.sample', '.env.template'].find(has);
  const envExample = parseEnvExample(envFile ? contentOf(envFile) : null);
  const result = (detection: Omit<GitDetection, 'envExample'>): GitDetection => ({
    ...detection,
    envExample,
  });

  // A Dockerfile owns how the image is built and run, so it wins outright.
  if (has('Dockerfile')) {
    return result({
      runtime: 'docker',
      evidence: 'Dockerfile',
      buildCommand: 'docker build .',
      startCommand: null,
      port: null,
    });
  }

  // Detection is asynchronous but does not install dependencies or run code.
  // A malformed/unavailable manifest still allows our existing marker fallback.
  const frameworks = await detectFrameworks({
    fs: new RepositoryFilesystem(byPath, readContent),
    frameworkList: FRAMEWORKS,
    useExperimentalFrameworks: false,
  }).catch(() => []);
  // A server that includes Vite as a frontend tool is not a static site.
  // Keep Vercel's ordering for all other matches.
  const framework = frameworks[0]?.slug === 'vite'
    ? frameworks.find((item) => item.slug && (NODE_FRAMEWORKS.has(item.slug) || PYTHON_FRAMEWORKS.has(item.slug))) ?? frameworks[0]
    : frameworks[0];
  const slug = framework?.slug ?? '';

  if (has('package.json') && !PYTHON_FRAMEWORKS.has(slug) && slug !== 'go') {
    const pkg = parseJson(contentOf('package.json')) ?? {};
    const deps = dependenciesOf(pkg);
    const dependency = (...names: string[]) => names.find((name) => name in deps);
    const buildCommand = hasScript(pkg, 'build') ? 'npm run build' : null;
    const startCommand = hasScript(pkg, 'start') ? 'npm start' : null;

    if (slug === 'nextjs' || dependency('next')) {
      return result({
        runtime: 'nextjs',
        evidence: 'package.json (next)',
        buildCommand: buildCommand ?? 'next build',
        startCommand: startCommand ?? 'next start',
        port: 3000,
      });
    }

    if (slug === 'nestjs' || dependency('@nestjs/core', '@nestjs/common')) {
      return result({
        runtime: 'node',
        evidence: 'package.json (@nestjs/core)',
        buildCommand,
        startCommand: hasScript(pkg, 'start:prod')
          ? 'npm run start:prod'
          : startCommand ?? 'node dist/main.js',
        port: 3000,
      });
    }

    if (slug && NODE_FRAMEWORKS.has(slug)) {
      const server = ['express', 'fastify', 'hono', 'koa', 'h3', 'elysia'].includes(slug);
      const entry = ['index.js', 'server.js', 'app.js', 'src/index.js', 'src/server.js', 'src/app.js',
        'index.mjs', 'server.mjs', 'app.mjs', 'src/index.mjs', 'src/server.mjs', 'src/app.mjs',
        'index.cjs', 'server.cjs', 'app.cjs', 'src/index.cjs', 'src/server.cjs', 'src/app.cjs'].find(has);
      return result({
        runtime: 'node',
        evidence: `@vercel/fs-detectors (${slug})`,
        buildCommand,
        startCommand: startCommand ?? (server && entry ? `node ${entry}` : null),
        port: server ? 8080 : 3000,
      });
    }

    if (slug === 'vite' || dependency('vite', '@vitejs/plugin-react')) {
      return result({
        runtime: 'vite',
        evidence: 'package.json (vite)',
        buildCommand: buildCommand ?? 'npm run build',
        startCommand: null,
        port: null,
      });
    }

    if (slug === 'create-react-app' || dependency('react-scripts')) {
      return result({
        runtime: 'static',
        evidence: 'package.json (react-scripts)',
        buildCommand: buildCommand ?? 'npm run build',
        startCommand: null,
        port: null,
      });
    }

    const serverFramework = dependency('express', 'fastify', 'hono', 'koa');
    if (serverFramework) {
      return result({
        runtime: 'node',
        evidence: `package.json (${serverFramework})`,
        buildCommand,
        startCommand: startCommand ?? 'node index.js',
        port: 8080,
      });
    }

    if (startCommand) {
      return result({
        runtime: 'node',
        evidence: 'package.json (start script)',
        buildCommand,
        startCommand,
        port: 8080,
      });
    }

    if (buildCommand) {
      return result({
        runtime: 'static',
        evidence: 'package.json (build script)',
        buildCommand,
        startCommand: null,
        port: null,
      });
    }

    return result({
      runtime: 'node',
      evidence: 'package.json',
      buildCommand: null,
      startCommand: null,
      port: 8080,
    });
  }

  const pythonMarker = [
    'requirements.txt',
    'pyproject.toml',
    'Pipfile',
    'manage.py',
    'app.py',
    'main.py',
    'runtime.txt',
  ].find(has);
  if (pythonMarker) {
    const buildCommand = has('requirements.txt')
      ? 'pip install -r requirements.txt'
      : has('pyproject.toml')
        ? 'pip install .'
        : has('Pipfile')
          ? 'pipenv install'
          : null;
    const appContent = contentOf('app.py') ?? contentOf('main.py') ?? '';
    let startCommand = 'uvicorn main:app --host 0.0.0.0 --port 8000';
    if (has('manage.py')) {
      startCommand = 'python manage.py runserver 0.0.0.0:8000';
    } else if (slug === 'flask' && (has('app.py') || has('main.py'))) {
      const module = has('app.py') ? 'app' : 'main';
      startCommand = `python -m flask --app ${module} run --host=0.0.0.0 --port=8000`;
    } else if ((slug === 'fastapi' || /FastAPI\s*\(/.test(appContent)) && has('app.py')) {
      startCommand = 'uvicorn app:app --host 0.0.0.0 --port 8000';
    } else if (slug !== 'fastapi' && !/FastAPI\s*\(/.test(appContent) && has('main.py')) {
      startCommand = 'python main.py';
    }
    return result({
      runtime: 'python',
      evidence: slug && slug !== 'python' && PYTHON_FRAMEWORKS.has(slug) ? `@vercel/fs-detectors (${slug})` : `Python project (${pythonMarker})`,
      buildCommand,
      startCommand,
      port: 8000,
    });
  }

  if (has('go.mod')) {
    return result({
      runtime: 'go',
      evidence: 'go.mod',
      buildCommand: 'go build -o app',
      startCommand: './app',
      port: 8080,
    });
  }

  if (has('composer.json') || has('artisan') || has('index.php')) {
    return result({
      runtime: 'php',
      evidence: has('composer.json') ? 'composer.json' : has('artisan') ? 'artisan' : 'index.php',
      buildCommand: has('composer.json') ? 'composer install' : null,
      startCommand: has('artisan')
        ? 'php artisan serve --host=0.0.0.0 --port=8000'
        : 'php -S 0.0.0.0:8000',
      port: 8000,
    });
  }

  if (has('index.html')) {
    return result({
      runtime: 'static',
      evidence: 'index.html',
      buildCommand: null,
      startCommand: null,
      port: null,
    });
  }

  return emptyDetectionWithEnv(envExample);
}

function emptyDetectionWithEnv(envExample: string[]): GitDetection {
  return { ...emptyDetection(), envExample };
}

function contentsUrl(owner: string, name: string, path: string): string {
  const segments = path
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents${segments ? `/${segments}` : ''}`;
}

async function githubJson(url: string, accessToken: string, signal: AbortSignal): Promise<any> {
  try {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'deplogram-backend',
        Accept: 'application/vnd.github+json',
      },
      signal,
      redirect: 'follow',
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Detect the runtime of a GitHub-hosted repository at `rootDirectory` on
 * `branch`. Returns an empty detection (rather than throwing) when GitHub is
 * unreachable or the path is empty, so the deploy form can still be filled in.
 */
export async function detectGitHubRuntime(input: {
  owner: string;
  name: string;
  branch: string;
  rootDirectory?: string;
  accessToken: string;
}): Promise<GitDetection> {
  if ((input.rootDirectory ?? '').split('/').includes('..')) return emptyDetection();
  const root = normalizeRootDirectory(input.rootDirectory);
  const query = new URLSearchParams();
  if (input.branch) query.set('ref', input.branch);
  const suffix = query.toString() ? `?${query.toString()}` : '';

  // Never let an imported root escape the repository contents endpoint.
  if (root.split('/').some((part) => part === '..' || part === '.' || part.includes('\\'))) return emptyDetection();

  // Shared deadline, request budget, and concurrency cap for the entire scan.
  // Filesystem rules can match many paths, but never require a full clone.
  const signal = AbortSignal.timeout(15_000);
  let requests = 0;
  let active = 0;
  const waiting: Array<() => void> = [];
  async function request(path: string): Promise<any> {
    if (requests >= 32 || signal.aborted) return null;
    requests++;
    if (active >= 6) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      if (signal.aborted) return null;
      return await githubJson(`${contentsUrl(input.owner, input.name, path)}${suffix}`, input.accessToken, signal);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  }

  const files = new Map<string, DetectableFile>();
  const sizes = new Map<string, number>();
  const dirs = new Set<string>();
  async function list(relative: string): Promise<boolean> {
    const path = [root, relative].filter(Boolean).join('/');
    const listing = await request(path);
    if (!Array.isArray(listing)) return false;
    for (const entry of listing) {
      if (!entry || typeof entry.name !== 'string' || !entry.name || /[\\/]/.test(entry.name) || entry.name === '.' || entry.name === '..') continue;
      const name = [relative, entry.name].filter(Boolean).join('/');
      if (entry.type === 'dir') dirs.add(name);
      if (entry.type === 'file') {
        files.set(name, { path: name, content: null });
        if (typeof entry.size === 'number') sizes.set(name, entry.size);
      }
    }
    return true;
  }
  if (!await list('')) return emptyDetection();
  const reads = new Map<string, Promise<string | null>>();
  const read: ReadContent = (name) => {
    if (!files.has(name) || (sizes.get(name) ?? 0) > MAX_PROBE_BYTES) return Promise.resolve(null);
    let pending = reads.get(name);
    if (!pending) {
      pending = (async () => {
        const json = await request([root, name].filter(Boolean).join('/'));
        if (!json || json.type !== 'file' || typeof json.content !== 'string' || json.content.length > 512 * 1024) return null;
        if (json.encoding && json.encoding !== 'base64') return null;
        const bytes = Buffer.from(json.content, 'base64');
        return bytes.length <= MAX_PROBE_BYTES ? bytes.toString('utf8') : null;
      })();
      reads.set(name, pending);
    }
    return pending;
  };

  // Legacy manifest and environment-template reads run concurrently. For Vercel
  // rules, include the known entrypoint directories without walking the repo.
  await Promise.all([
    ...PROBE_FILES.filter((name) => files.has(name) && CONTENT_FILES.has(name)).map(async (name) => {
      files.set(name, { path: name, content: await read(name) });
    }),
    ...(dirs.has('src') ? [list('src')] : []),
    ...(dirs.has('cmd') ? [list('cmd').then(() => Promise.all(['cmd/api', 'cmd/server'].filter((path) => dirs.has(path)).map(list)))] : []),
  ]);
  return detectRuntime([...files.values()], read);
}
