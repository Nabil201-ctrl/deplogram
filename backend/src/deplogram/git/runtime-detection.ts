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

/** Files worth reading when detecting a runtime at the repository root. */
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
  const merged: Record<string, string> = {};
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
export function detectRuntime(files: DetectableFile[]): GitDetection {
  const byPath = new Map(files.map((file) => [file.path, file]));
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

  if (has('package.json')) {
    const pkg = parseJson(contentOf('package.json')) ?? {};
    const deps = dependenciesOf(pkg);
    const dependency = (...names: string[]) => names.find((name) => name in deps);
    const buildCommand = hasScript(pkg, 'build') ? 'npm run build' : null;
    const startCommand = hasScript(pkg, 'start') ? 'npm start' : null;

    if (dependency('next')) {
      return result({
        runtime: 'nextjs',
        evidence: 'package.json (next)',
        buildCommand: buildCommand ?? 'next build',
        startCommand: startCommand ?? 'next start',
        port: 3000,
      });
    }

    if (dependency('@nestjs/core', '@nestjs/common')) {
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

    if (dependency('vite', '@vitejs/plugin-react')) {
      return result({
        runtime: 'vite',
        evidence: 'package.json (vite)',
        buildCommand: buildCommand ?? 'npm run build',
        startCommand: null,
        port: null,
      });
    }

    if (dependency('react-scripts')) {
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
    } else if (/FastAPI\s*\(/.test(appContent) && has('app.py')) {
      startCommand = 'uvicorn app:app --host 0.0.0.0 --port 8000';
    } else if (!/FastAPI\s*\(/.test(appContent) && has('main.py')) {
      startCommand = 'python main.py';
    }
    return result({
      runtime: 'python',
      evidence: `Python project (${pythonMarker})`,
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

async function githubJson(url: string, accessToken: string): Promise<any | null> {
  try {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'deplogram-backend',
        Accept: 'application/vnd.github+json',
      },
      signal: AbortSignal.timeout(15_000),
      redirect: 'follow',
    });
    if (!response.ok) return null;
    return response.json();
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
  const root = normalizeRootDirectory(input.rootDirectory);
  const query = new URLSearchParams();
  if (input.branch) query.set('ref', input.branch);
  const suffix = query.toString() ? `?${query.toString()}` : '';

  const listing = await githubJson(`${contentsUrl(input.owner, input.name, root)}${suffix}`, input.accessToken);
  if (!Array.isArray(listing)) return emptyDetection();

  const present = new Set<string>(
    listing
      .filter((entry: any) => entry && entry.type === 'file' && typeof entry.name === 'string')
      .map((entry: any) => entry.name as string),
  );

  const files: DetectableFile[] = [];
  for (const name of PROBE_FILES) {
    if (!present.has(name)) continue;
    if (!CONTENT_FILES.has(name)) {
      files.push({ path: name, content: null });
      continue;
    }
    const path = root ? `${root}/${name}` : name;
    const json = await githubJson(`${contentsUrl(input.owner, input.name, path)}${suffix}`, input.accessToken);
    const content =
      json && json.type === 'file' && typeof json.content === 'string'
        ? Buffer.from(json.content, json.encoding === 'base64' || !json.encoding ? 'base64' : 'utf8').toString('utf8')
        : null;
    files.push({ path: name, content });
  }

  return detectRuntime(files);
}
