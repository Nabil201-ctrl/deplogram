import { Injectable, NotFoundException } from '@nestjs/common';

import QRCode from 'qrcode';

import { DatabaseService } from '../database/database.service.js';
import type { ApiId, TryRequest } from '../types.js';

@Injectable()
export class ApisService {
  constructor(private readonly store: DatabaseService) {}

  async usage() {
    return this.store.getApiUsage();
  }

  async requests(api?: ApiId) {
    return { items: await this.store.listApiRequests(api) };
  }

  async try(request: TryRequest) {
    const started = Date.now();
    const result = (status: number, body: unknown) => ({ status, body, durationMs: Date.now() - started });
    if (request.method !== 'POST' || request.path !== '/v1/qr') {
      return result(501, { error: { message: 'This endpoint is unavailable in the API workbench.' } });
    }

    const { data, format = 'png', size = 320, error_correction = 'M', color = '#111111', background = '#ffffff' } = request.body ?? {};
    const isColor = (value: unknown) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
    if (typeof data !== 'string' || !data || data.length > 2_000 ||
        (format !== 'png' && format !== 'svg') ||
        typeof size !== 'number' || !Number.isInteger(size) || size < 64 || size > 2_048 ||
        (error_correction !== 'L' && error_correction !== 'M' && error_correction !== 'Q' && error_correction !== 'H') ||
        !isColor(color) || !isColor(background)) {
      return result(422, { error: { message: 'Check the QR code content, format, size, error correction, and colors.' } });
    }
    const options = {
      width: size, errorCorrectionLevel: error_correction,
      color: { dark: String(color), light: String(background) },
    } as const;
    try {
      const url = format === 'svg'
        ? `data:image/svg+xml;base64,${Buffer.from(await QRCode.toString(data, { ...options, type: 'svg' })).toString('base64')}`
        : `data:image/png;base64,${(await QRCode.toBuffer(data, options)).toString('base64')}`;
      return result(200, { url, size, format });
    } catch {
      return result(422, { error: { message: 'The content does not fit in a QR code with these settings.' } });
    }
  }

  async keys(userId: string) {
    return { items: await this.store.listApiKeys(userId) };
  }

  async createKey(userId: string, name: string, mode: 'live' | 'test', access: string[]) {
    const validAccess = access.filter((a) => ['otp', 'email', 'images', 'qr'].includes(a)) as ApiId[];
    return this.store.createApiKey(userId, { name, mode, access: validAccess });
  }

  async revokeKey(userId: string, id: string) {
    const revoked = await this.store.revokeApiKey(userId, id);
    if (!revoked) throw new NotFoundException('That key does not exist.');
  }
}
