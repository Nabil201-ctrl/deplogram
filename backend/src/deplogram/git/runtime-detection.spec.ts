import { afterEach, describe, expect, it, vi } from 'vitest';

import { detectGitHubRuntime, detectRuntime, normalizeRootDirectory } from './runtime-detection.js';

describe('detectRuntime', async () => {
  it('detects Next.js from package.json', async () => {
    const detection = await detectRuntime([
      {
        path: 'package.json',
        content: JSON.stringify({
          dependencies: { next: '^16.0.0', react: '^19.0.0' },
          scripts: { build: 'next build', start: 'next start' },
        }),
      },
    ]);
    expect(detection).toMatchObject({
      runtime: 'nextjs',
      evidence: 'package.json (next)',
      buildCommand: 'npm run build',
      startCommand: 'npm start',
      port: 3000,
    });
  });

  it('detects an Express app as Node', async () => {
    const detection = await detectRuntime([
      {
        path: 'package.json',
        content: JSON.stringify({
          dependencies: { express: '^4.21.2' },
          scripts: { start: 'node index.js' },
        }),
      },
    ]);
    expect(detection).toMatchObject({
      runtime: 'node',
      evidence: 'package.json (express)',
      startCommand: 'npm start',
      port: 8080,
    });
  });

  it('detects Vite as a static build', async () => {
    const detection = await detectRuntime([
      {
        path: 'package.json',
        content: JSON.stringify({
          devDependencies: { vite: '^7.0.0' },
          scripts: { build: 'vite build' },
        }),
      },
    ]);
    expect(detection).toMatchObject({
      runtime: 'vite',
      evidence: 'package.json (vite)',
      buildCommand: 'npm run build',
      startCommand: null,
      port: null,
    });
  });

  it('lets a Dockerfile win', async () => {
    const detection = await detectRuntime([
      { path: 'Dockerfile', content: null },
      { path: 'package.json', content: JSON.stringify({ dependencies: { express: '^4' } }) },
    ]);
    expect(detection.runtime).toBe('docker');
  });

  it('detects Python and reads .env.example variable names', async () => {
    const detection = await detectRuntime([
      { path: 'requirements.txt', content: 'fastapi\nuvicorn' },
      { path: 'main.py', content: 'from fastapi import FastAPI\napp = FastAPI()' },
      { path: '.env.example', content: '# secrets\nDATABASE_URL=postgres://localhost\nPORT=8000\n' },
    ]);
    expect(detection).toMatchObject({
      runtime: 'python',
      buildCommand: 'pip install -r requirements.txt',
      port: 8000,
      envExample: ['DATABASE_URL', 'PORT'],
    });
  });

  it('detects a plain static site', async () => {
    expect(await detectRuntime([{ path: 'index.html', content: '<h1>Hi</h1>' }])).toMatchObject({
      runtime: 'static',
      evidence: 'index.html',
    });
  });

  it('returns an empty detection for unsupported projects', async () => {
    expect(await detectRuntime([{ path: 'GameStore.Api.csproj', content: null }])).toEqual({
      runtime: null,
      evidence: null,
      buildCommand: null,
      startCommand: null,
      port: null,
      envExample: [],
    });
  });
});

describe('normalizeRootDirectory', () => {
  it('normalizes the forms users type', () => {
    expect(normalizeRootDirectory('')).toBe('');
    expect(normalizeRootDirectory('./')).toBe('');
    expect(normalizeRootDirectory('/')).toBe('');
    expect(normalizeRootDirectory('src/')).toBe('src');
    expect(normalizeRootDirectory('./apps/web')).toBe('apps/web');
    expect(normalizeRootDirectory('/apps/web/')).toBe('apps/web');
  });
});

describe('Vercel filesystem framework rules', () => {
  it('recognizes React Router SSR before its underlying Vite build tool', async () => {
    const detection = await detectRuntime([
      { path: 'package.json', content: JSON.stringify({
        devDependencies: { vite: '^7', '@react-router/dev': '^7' },
        scripts: { build: 'react-router build', start: 'react-router-serve build/server/index.js' },
      }) },
      { path: 'vite.config.ts', content: "import { reactRouter } from '@react-router/dev/vite';" },
    ]);
    expect(detection).toMatchObject({ runtime: 'node', evidence: '@vercel/fs-detectors (react-router)', buildCommand: 'npm run build', startCommand: 'npm start' });
  });

  it('finds a server framework in nested source files even when Vite is installed', async () => {
    const detection = await detectRuntime([
      { path: 'package.json', content: JSON.stringify({
        dependencies: { express: '^5' },
        devDependencies: { vite: '^7' },
        scripts: { start: 'node src/server.js' },
      }) },
      { path: 'src/server.js', content: "import express from 'express';" },
    ]);
    expect(detection).toMatchObject({ runtime: 'node', evidence: '@vercel/fs-detectors (express)', startCommand: 'npm start' });
  });

  it('recognizes Nuxt without treating it as a static site', async () => {
    const detection = await detectRuntime([
      { path: 'package.json', content: JSON.stringify({ dependencies: { nuxt: '^4' }, scripts: { build: 'nuxt build', start: 'node .output/server/index.mjs' } }) },
    ]);
    expect(detection).toMatchObject({ runtime: 'node', evidence: '@vercel/fs-detectors (nuxtjs)', port: 3000 });
  });

  it('recognizes Flask from its Python dependency manifest', async () => {
    const detection = await detectRuntime([
      { path: 'requirements.txt', content: 'Flask==3.1.0' },
      { path: 'app.py', content: 'from flask import Flask\napp = Flask(__name__)' },
    ]);
    expect(detection).toMatchObject({ runtime: 'python', evidence: '@vercel/fs-detectors (flask)', startCommand: 'python -m flask --app app run --host=0.0.0.0 --port=8000' });
  });

  it('retains PHP, Go and unreadable package fallbacks', async () => {
    expect(await detectRuntime([{ path: 'artisan', content: null }])).toMatchObject({ runtime: 'php' });
    expect(await detectRuntime([{ path: 'go.mod', content: null }])).toMatchObject({ runtime: 'go' });
    expect(await detectRuntime([{ path: 'package.json', content: '{broken' }])).toMatchObject({ runtime: 'node' });
  });
});

describe('GitHub filesystem detection', () => {
  afterEach(() => vi.unstubAllGlobals());
  const input = { owner: 'owner', name: 'repo', branch: 'feature/test', rootDirectory: 'apps/web', accessToken: 'test-token' };
  const file = (content: string) => ({ type: 'file', encoding: 'base64', content: Buffer.from(content).toString('base64') });

  it('reads the selected branch/root, deduplicates files and scans nested entrypoints', async () => {
    const entries: Record<string, unknown> = {
      '/repos/owner/repo/contents/apps/web': [
        { name: 'package.json', type: 'file' },
        { name: '.env.example', type: 'file' },
        { name: 'src', type: 'dir' },
        { name: 'unrelated.txt', type: 'file' },
      ],
      '/repos/owner/repo/contents/apps/web/package.json': file(JSON.stringify({ dependencies: { hono: '^4' }, scripts: { start: 'node src/index.js' } })),
      '/repos/owner/repo/contents/apps/web/.env.example': file('SECRET=do-not-return-this-value'),
      '/repos/owner/repo/contents/apps/web/src': [{ name: 'index.js', type: 'file' }],
      '/repos/owner/repo/contents/apps/web/src/index.js': file("import { Hono } from 'hono';"),
    };
    const fetch = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      expect(parsed.searchParams.get('ref')).toBe(input.branch);
      const data = entries[parsed.pathname];
      return { ok: Boolean(data), json: async () => data };
    });
    vi.stubGlobal('fetch', fetch);
    const result = await detectGitHubRuntime(input);
    expect(result).toMatchObject({ runtime: 'node', evidence: '@vercel/fs-detectors (hono)', envExample: ['SECRET'] });
    expect(JSON.stringify(result)).not.toContain('do-not-return-this-value');
    const paths = fetch.mock.calls.map(([url]) => new URL(url).pathname);
    expect(paths).toHaveLength(5);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('caps GitHub calls and concurrent reads for repositories with many framework probes', async () => {
    const entries = ['app', 'index', 'server'].flatMap((base) =>
      ['cjs', 'js', 'mjs', 'mts', 'ts', 'cts'].map((ext) => ({ name: `${base}.${ext}`, type: 'file' })));
    let active = 0;
    let maxActive = 0;
    const fetch = vi.fn(async (url: string) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      const path = new URL(url).pathname.split('/contents/apps/web')[1];
      const data = path === '' ? [
        ...entries, { name: 'src', type: 'dir' }, { name: 'package.json', type: 'file' },
        { name: '.env.example', type: 'file', size: 500_000 },
      ] : path === '/src' ? entries
        : path === '/package.json' ? file(JSON.stringify({ dependencies: { express: '^5', hono: '^4', fastify: '^5' } }))
        : file('// no framework imports');
      return { ok: true, json: async () => data };
    });
    vi.stubGlobal('fetch', fetch);
    await detectGitHubRuntime(input);
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(32);
    expect(maxActive).toBeLessThanOrEqual(6);
    expect(fetch.mock.calls.some(([url]) => url.includes('.env.example'))).toBe(false);
  });

  it('returns an empty detection on failed GitHub reads and rejects traversal', async () => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => { throw new Error('invalid response'); } }));
    vi.stubGlobal('fetch', fetch);
    expect(await detectGitHubRuntime(input)).toMatchObject({ runtime: null });
    expect(await detectGitHubRuntime({ ...input, rootDirectory: '../other' })).toMatchObject({ runtime: null });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
