import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UnprocessableEntityException,
  UnauthorizedException,
  All,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Response } from 'express';

import { RuntimeService } from './runtime.service.js';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBody,
  ApiParam,
  ApiQuery,
  ApiCookieAuth,
} from '@nestjs/swagger';
import { requireUser } from '../auth/require-auth.js';
import type { RuntimeLogLevel, RuntimeLogSource } from '../types.js';

function isIngestLogInput(body: unknown): body is {
  deploymentId: string;
  entries: { level: RuntimeLogLevel; source: RuntimeLogSource; text: string }[]; } {
  if (!body || typeof body !== 'object') return false;
  const b = body as Record<string, unknown>;
  if (typeof b.deploymentId !== 'string') return false;
  if (!Array.isArray(b.entries)) return false;
  return b.entries.every((e) =>
    e && typeof e === 'object' &&
    (e.level === 'info' || e.level === 'warn' || e.level === 'error') &&
    (e.source === 'request' || e.source === 'app') &&
    typeof e.text === 'string',
  );
}

@ApiTags('runtime')
@ApiCookieAuth('deplogram_session')
@Controller('v1/runtime')
export class RuntimeController {
  constructor(private readonly runtime: RuntimeService) {}

  /** Ingest app-generated log lines from a runtime agent/sidecar. */
  @Post(':projectId/logs/ingest')
  @HttpCode(204)
  @ApiOperation({ summary: 'Ingest app log lines for a live project' })
  @ApiParam({ name: 'projectId', type: String, example: 'project_bvov4q5amx8v87ea' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        deploymentId: { type: 'string' },
        entries: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              level: { type: 'string', enum: ['info', 'warn', 'error'] },
              source: { type: 'string', enum: ['request', 'app'] },
              text: { type: 'string' },
            },
          },
        },
      },
    },
  })
  @ApiResponse({ status: 204, description: 'Log lines ingested' })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 404, description: 'Project or deployment not found' })
  async ingest(@Req() req: Request, @Param('projectId') projectId: string, @Body() body: unknown): Promise<void> {
    const key = process.env.INTERNAL_API_KEY;
    if (!key || req.get('x-internal-key') !== key) throw new UnauthorizedException('Missing or invalid internal key.');
    if (!isIngestLogInput(body)) {
      throw new UnprocessableEntityException('Invalid log payload.');
    }
    await this.runtime.ingestAppLogs(projectId, body.deploymentId, body.entries);
  }

  /** Reverse-proxy a request to the project's live instance and log it as a runtime "request" line. */
  @All(':projectId{/*rest}')
  @HttpCode(200)
  @ApiOperation({ summary: 'Proxy a request to a live project instance' })
  @ApiParam({ name: 'projectId', type: String, example: 'project_bvov4q5amx8v87ea' })
  @ApiResponse({ status: 200, description: 'Proxied upstream response' })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 404, description: 'Project or live deployment not found' })
  @ApiResponse({ status: 422, description: 'Project is not live' })
  async proxy(@Req() req: Request, @Res() res: Response, @Param('projectId') projectId: string, @Param('rest') restPath?: string | string[]): Promise<void> {
    const segments = Array.isArray(restPath) ? restPath : restPath ? [restPath] : [];
    const search = new URL(req.originalUrl, 'http://runtime.local').search;
    const path = `/${segments.map(encodeURIComponent).join('/')}${search}`;
    const headers = { ...req.headers };
    for (const name of ['cookie', 'authorization', 'host', 'content-length', 'connection', 'transfer-encoding', 'x-internal-key']) {
      delete headers[name];
    }
    const result = await this.runtime.proxyRequest(projectId, {
      method: req.method,
      path,
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v ?? '')])),
      body: req.body ? JSON.stringify(req.body) : null,
    });

    res.status(result.status);
    Object.entries(result.headers).forEach(([key, value]) => {
      const lower = key.toLowerCase();
      if (lower === 'transfer-encoding' || lower === 'connection' || lower === 'content-length' || lower === 'content-encoding' || lower === 'set-cookie') return;
      res.setHeader(key, value);
    });
    res.send(result.body);
  }
}
