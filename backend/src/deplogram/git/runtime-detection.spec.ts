import { describe, expect, it } from 'vitest';

import { detectRuntime, normalizeRootDirectory } from './runtime-detection.js';

describe('detectRuntime', () => {
  it('detects Next.js from package.json', () => {
    const detection = detectRuntime([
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

  it('detects an Express app as Node', () => {
    const detection = detectRuntime([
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

  it('detects Vite as a static build', () => {
    const detection = detectRuntime([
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

  it('lets a Dockerfile win', () => {
    const detection = detectRuntime([
      { path: 'Dockerfile', content: null },
      { path: 'package.json', content: JSON.stringify({ dependencies: { express: '^4' } }) },
    ]);
    expect(detection.runtime).toBe('docker');
  });

  it('detects Python and reads .env.example variable names', () => {
    const detection = detectRuntime([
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

  it('detects a plain static site', () => {
    expect(detectRuntime([{ path: 'index.html', content: '<h1>Hi</h1>' }])).toMatchObject({
      runtime: 'static',
      evidence: 'index.html',
    });
  });

  it('returns an empty detection for unsupported projects', () => {
    expect(detectRuntime([{ path: 'GameStore.Api.csproj', content: null }])).toEqual({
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
