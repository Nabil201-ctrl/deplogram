import { Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import type { Deployment, RuntimeLogLevel, RuntimeLogSource } from '../types.js';

const REQUEST_TIMEOUT_MS = 30_000;

@Injectable()
export class RuntimeService {
  private readonly logger = new Logger(RuntimeService.name);

  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  /** Resolve the live deployment URL for a project so a proxy can forward traffic to it. */
  async resolveTarget(projectId: string): Promise<{ deployment: Deployment; targetUrl: string }> {
    const project = await this.db.getProject(projectId);
    const deployment = project?.liveDeploymentId
      ? await this.db.getDeployment(project.liveDeploymentId)
      : await this.db.latestDeployment(projectId);
    if (!deployment || deployment.projectId !== projectId) throw new NotFoundException('No deployment for this project.');
    if (deployment.state !== 'RUNNING') {
      throw new UnprocessableEntityException(`Project is not live (state: ${deployment.state}).`);
    }
    const url = project?.url;
    if (!url) throw new NotFoundException('Project has no live URL.');
    return { deployment, targetUrl: url };
  }

  /** Log a proxied HTTP request as a runtime "request" log line. */
  async logRequest(deployment: Deployment, input: {
    error: boolean;
    city: string;
    status: number;
    latencyMs: number;
    responseBytes: number;
    path: string;
  }): Promise<void> {
    await this.db.appendRequest(deployment, input.error, input.city, input.status, input.latencyMs, input.path.split('?')[0], input.responseBytes);
  }

  /** Ingest app-generated log lines (stdout/stderr) from a runtime agent or sidecar. */
  async ingestAppLogs(
    projectId: string,
    deploymentId: string,
    entries: { level: RuntimeLogLevel; source: RuntimeLogSource; text: string }[],
  ): Promise<void> {
    const deployment = await this.db.getDeployment(deploymentId);
    if (!deployment || deployment.projectId !== projectId) {
      throw new NotFoundException('Deployment not found for this project.');
    }
    const formatted: [RuntimeLogLevel, RuntimeLogSource, string][] = entries.map(
      (e) => [e.level, e.source, e.text],
    );
    if (formatted.length > 0) {
      await this.db.appendRuntimeLog(deploymentId, formatted);
    }
  }

  /** Forward an HTTP request to the live instance and return the upstream response. */
  async proxyRequest(
    projectId: string,
    input: {
      method: string;
      path: string;
      headers: Record<string, string>;
      body?: string | null;
    },
  ): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
    const { deployment, targetUrl } = await this.resolveTarget(projectId);
    const start = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const path = input.path.split('?')[0];
    let result: { status: number; headers: Record<string, string>; body: Buffer };

    try {
      const target = new URL(targetUrl);
      const response = await fetch(`${target.origin}${input.path}`, {
        method: input.method,
        headers: input.headers,
        body: input.body ?? undefined,
        signal: controller.signal,
        redirect: 'manual',
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key] = value;
      });
      result = { status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) };
    } catch (err) {
      this.logger.error(
        `Proxy failed for project ${projectId}: ${err instanceof Error ? err.name : 'Unknown error'}`,
      );
      result = {
        status: 502,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
        body: Buffer.from('Upstream unavailable'),
      };
    } finally {
      clearTimeout(timeout);
    }

    try {
      await this.logRequest(deployment, {
        error: result.status >= 400,
        responseBytes: result.body.byteLength,
        city: 'unknown',
        status: result.status,
        latencyMs: Date.now() - start,
        path,
      });
    } catch {
      this.logger.warn(`Could not record request metrics for project ${projectId}.`);
    }
    return result;
  }
}
