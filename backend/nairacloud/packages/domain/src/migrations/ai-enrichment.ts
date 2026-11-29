import axios from 'axios';
import { Logger } from '@nestjs/common';
import type {
  DiscoveredApplication,
  DiscoveredApplicationKind,
  DiscoveredDatabase,
  MigrationAiInsights,
  MigrationManifestData,
} from './migration.types';

const logger = new Logger('MigrationAiEnrichment');

const KINDS = new Set<DiscoveredApplicationKind>([
  'node',
  'python',
  'php',
  'go',
  'docker',
  'docker-compose',
  'unknown',
]);

export type EnrichmentResult = {
  manifest: MigrationManifestData;
  insights: MigrationAiInsights | null;
};

type ModelAppPatch = {
  id?: string;
  kind?: string;
  notes?: string[];
};

type ModelDbPatch = {
  id?: string;
  notes?: string[];
};

type ModelResponse = {
  summary?: string;
  highlights?: string[];
  risks?: string[];
  nextSteps?: string[];
  applications?: ModelAppPatch[];
  databases?: ModelDbPatch[];
};

function cleanLines(values: unknown, max = 8): string[] {
  if (!Array.isArray(values)) return [];
  return values
    .map((v) => String(v ?? '').trim())
    .filter((v) => v.length > 0 && v.length < 400)
    .slice(0, max);
}

function sanitizeKind(
  value: unknown,
  current: DiscoveredApplicationKind,
): DiscoveredApplicationKind {
  const kind = String(value ?? '')
    .trim()
    .toLowerCase() as DiscoveredApplicationKind;
  if (!KINDS.has(kind)) return current;
  // Never promote unknown → docker/privileged paths from the model alone.
  if (current !== 'unknown') return current;
  if (kind === 'docker' || kind === 'docker-compose') return current;
  return kind;
}

function buildPayload(manifest: MigrationManifestData) {
  return {
    source: {
      os: manifest.source.os,
      osVersion: manifest.source.osVersion,
      arch: manifest.source.arch,
      cpu: manifest.source.cpu,
      memoryMb: manifest.source.memoryMb,
    },
    runtimes: manifest.runtimes.slice(0, 20),
    applications: manifest.applications.slice(0, 40).map((app) => ({
      id: app.id,
      name: app.name,
      kind: app.kind,
      manager: app.manager,
      rootPath: app.rootPath,
      entrypoint: app.entrypoint,
      port: app.port,
      envKeys: app.envKeys.slice(0, 40),
      dependencies: app.dependencies.slice(0, 20),
      domains: app.domains.slice(0, 10),
      migratable: app.migratable,
      requiresDocker: app.requiresDocker,
      requiresPrivileged: app.requiresPrivileged,
      notes: app.notes.slice(0, 8),
    })),
    databases: manifest.databases.slice(0, 20).map((db) => ({
      id: db.id,
      engine: db.engine,
      version: db.version,
      port: db.port,
      envKey: db.envKey,
      migratable: db.migratable,
      notes: db.notes.slice(0, 8),
    })),
    containers: manifest.containers.slice(0, 30).map((c) => ({
      name: c.name,
      image: c.image,
      status: c.status,
      composeProject: c.composeProject,
    })),
    domains: manifest.networking.domains.slice(0, 30),
    warnings: manifest.warnings.slice(0, 20),
    requirements: manifest.requirements,
  };
}

function applyPatches(
  apps: DiscoveredApplication[],
  dbs: DiscoveredDatabase[],
  parsed: ModelResponse,
): { applications: DiscoveredApplication[]; databases: DiscoveredDatabase[] } {
  const appPatches = new Map(
    (parsed.applications ?? [])
      .filter((p) => p && typeof p.id === 'string')
      .map((p) => [String(p.id), p] as const),
  );
  const dbPatches = new Map(
    (parsed.databases ?? [])
      .filter((p) => p && typeof p.id === 'string')
      .map((p) => [String(p.id), p] as const),
  );

  const applications = apps.map((app) => {
    const patch = appPatches.get(app.id);
    if (!patch) return app;
    const notes = [...app.notes, ...cleanLines(patch.notes, 4)];
    return {
      ...app,
      kind: sanitizeKind(patch.kind, app.kind),
      notes: [...new Set(notes)].slice(0, 12),
    };
  });

  const databases = dbs.map((db) => {
    const patch = dbPatches.get(db.id);
    if (!patch) return db;
    const notes = [...db.notes, ...cleanLines(patch.notes, 4)];
    return {
      ...db,
      notes: [...new Set(notes)].slice(0, 12),
    };
  });

  return { applications, databases };
}

/**
 * Optional Groq pass after deterministic discovery.
 * Secret-free input only. Cannot flip migratable/privileged flags.
 * Falls back silently when GROQ_API_KEY is missing.
 */
export async function enrichManifestWithAi(
  manifest: MigrationManifestData,
): Promise<EnrichmentResult> {
  const apiKey = process.env.GROQ_API_KEY;
  const model = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b';
  if (!apiKey) {
    return { manifest, insights: null };
  }

  const payload = buildPayload(manifest);

  try {
    const response = await axios.post(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: [
              'You help NairaCloud customers migrate servers into container-based instances.',
              'You receive a secret-free inventory (no passwords, tokens, or .env values).',
              'Reply ONLY with JSON:',
              '{"summary":string,"highlights":string[],"risks":string[],"nextSteps":string[],',
              '"applications":[{"id":string,"kind"?:string,"notes"?:string[]}],',
              '"databases":[{"id":string,"notes"?:string[]}]}',
              'Rules:',
              '- summary: 1-3 short sentences for a developer who is not an infra expert.',
              '- highlights / risks / nextSteps: at most 6 short bullets each.',
              '- Only set application.kind when current kind is "unknown"; allowed kinds:',
              '  node, python, php, go, unknown. Never invent docker/docker-compose kinds.',
              '- notes must be practical migration tips (runtime, ports, DB links, manual work).',
              '- Never invent credentials, IPs, or claim privileged access is safe.',
              '- Prefer honesty about manual work over false confidence.',
            ].join(' '),
          },
          {
            role: 'user',
            content: `Inventory JSON:\n${JSON.stringify(payload)}`,
          },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 12_000,
      },
    );

    const raw = response.data?.choices?.[0]?.message?.content;
    if (!raw) return { manifest, insights: null };
    const parsed = JSON.parse(raw) as ModelResponse;
    const { applications, databases } = applyPatches(
      manifest.applications,
      manifest.databases,
      parsed,
    );

    const insights: MigrationAiInsights = {
      summary:
        String(parsed.summary ?? '')
          .trim()
          .slice(0, 800) || 'AI reviewed the inventory.',
      highlights: cleanLines(parsed.highlights),
      risks: cleanLines(parsed.risks),
      nextSteps: cleanLines(parsed.nextSteps),
      model,
      generatedAt: new Date().toISOString(),
    };

    return {
      manifest: {
        ...manifest,
        applications,
        databases,
      },
      insights,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn(`Migration AI enrichment skipped: ${msg}`);
    return { manifest, insights: null };
  }
}
