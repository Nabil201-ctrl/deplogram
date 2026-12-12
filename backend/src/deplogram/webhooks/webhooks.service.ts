import { Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Request } from 'express';

import { DatabaseService } from '../database/database.service.js';
import type { WebhookSample } from '../types.js';
import { replayWebhook } from './replay-webhook.js';

const capturePrefix = '/v1/webhooks/capture/';

@Injectable()
export class WebhooksService {
  constructor(private readonly store: DatabaseService) {}

  async endpoint(userId: string, req: Request) {
    const { id } = await this.store.currentWorkspace(userId);
    const endpoint = await this.store.getWebhookEndpoint(id)
      ?? await this.store.rotateWebhookEndpoint(id, this.newPath(), true);
    return this.withOrigin(endpoint, req);
  }

  async rotate(userId: string, req: Request) {
    const { id } = await this.store.currentWorkspace(userId);
    return this.withOrigin(await this.store.rotateWebhookEndpoint(id, this.newPath()), req);
  }

  async capture(token: string, req: Request) {
    if (!/^[a-f0-9]{48}$/.test(token)) throw new NotFoundException('Capture endpoint not found.');
    const endpoint = capturePrefix + token;
    const workspaceId = await this.store.findWebhookWorkspace(endpoint);
    if (!workspaceId) throw new NotFoundException('Capture endpoint not found.');

    const url = new URL(req.originalUrl, 'http://capture.local');
    const headers: [string, string][] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      headers.push([req.rawHeaders[i].toLowerCase(), req.rawHeaders[i + 1]]);
    }
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    await this.store.captureWebhookRequest(workspaceId, {
      method: req.method,
      path: url.pathname.slice(endpoint.length) || '/',
      query: [...url.searchParams],
      headers,
      body: bytes.toString('utf8'),
      contentType: req.get('content-type') ?? null,
      size: bytes.byteLength,
      ip: req.ip ?? '',
    });
  }

  async list(userId: string) {
    const { id } = await this.store.currentWorkspace(userId);
    return { items: await this.store.listWebhookRequests(id) };
  }

  async clear(userId: string) {
    const { id } = await this.store.currentWorkspace(userId);
    await this.store.clearWebhookRequests(id);
  }

  async test(userId: string, sample: WebhookSample) {
    const { id } = await this.store.currentWorkspace(userId);
    const body = JSON.stringify({ event: 'test', source: sample });
    return this.store.captureWebhookRequest(id, {
      method: 'POST',
      path: '/',
      query: [],
      headers: [['content-type', 'application/json']],
      body,
      contentType: 'application/json',
      size: Buffer.byteLength(body),
      ip: '0.0.0.0',
    });
  }

  async replay(userId: string, id: string, url: string) {
    const workspace = await this.store.currentWorkspace(userId);
    const request = await this.store.getWebhookRequest(workspace.id, id);
    if (!request) throw new NotFoundException('That request is gone.');
    return replayWebhook(request, url);
  }

  private newPath() {
    return capturePrefix + randomBytes(24).toString('hex');
  }

  private withOrigin(endpoint: { url: string; createdAt: string }, req: Request) {
    const origin = process.env.PUBLIC_API_URL || `${req.protocol}://${req.get('host')}`;
    return { ...endpoint, url: new URL(endpoint.url, origin).href };
  }
}
