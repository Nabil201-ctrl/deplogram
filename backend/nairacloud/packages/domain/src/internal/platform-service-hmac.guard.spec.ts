import { createHash, createHmac } from 'node:crypto';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { PlatformServiceHmacGuard } from './platform-service-hmac.guard';

const serviceId = 'deplogram-platform';
const secret = 'integration-test-secret';

function makeRequest(overrides: Record<string, unknown> = {}) {
  const timestamp = String(Date.now());
  const nonce = 'nonce-for-platform-test-0001';
  const method = 'GET';
  const originalUrl = '/internal/v1/platform/health';
  const rawBody = Buffer.alloc(0);
  const bodyHash = createHash('sha256').update(rawBody).digest('hex');
  const canonical = [serviceId, timestamp, nonce, method, originalUrl, bodyHash].join('\n');
  const signature = createHmac('sha256', secret).update(canonical).digest('hex');
  return {
    method,
    originalUrl,
    rawBody,
    headers: {
      'x-nairacloud-service-id': serviceId,
      'x-nairacloud-timestamp': timestamp,
      'x-nairacloud-nonce': nonce,
      'x-nairacloud-signature': signature,
    },
    ...overrides,
  };
}

function executionContext(request: unknown) {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as any;
}

describe('PlatformServiceHmacGuard', () => {
  const config = { get: (key: string) => ({
    DEPLOGRAM_SERVICE_ID: serviceId,
    DEPLOGRAM_SERVICE_SECRET: secret,
  })[key] };
  let redis: { set: jest.Mock; status: string };

  beforeEach(() => {
    redis = { set: jest.fn().mockResolvedValue('OK'), status: 'ready' };
  });

  it('accepts a valid signed request and atomically consumes its nonce', async () => {
    const request = makeRequest();
    const guard = new PlatformServiceHmacGuard(config as any, redis as any);

    await expect(guard.canActivate(executionContext(request))).resolves.toBe(true);
    expect(redis.set).toHaveBeenCalledWith(
      `nairacloud:platform-service:nonce:${serviceId}:${request.headers['x-nairacloud-nonce']}`,
      '1',
      'PX',
      600_000,
      'NX',
    );
  });

  it('rejects a replayed nonce', async () => {
    redis.set.mockResolvedValue(null);
    const guard = new PlatformServiceHmacGuard(config as any, redis as any);

    await expect(guard.canActivate(executionContext(makeRequest()))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('fails closed when Redis replay protection is unavailable', async () => {
    redis.set.mockRejectedValue(new Error('redis unavailable'));
    const guard = new PlatformServiceHmacGuard(config as any, redis as any);

    await expect(guard.canActivate(executionContext(makeRequest()))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('rejects stale timestamps', async () => {
    const request = makeRequest();
    request.headers['x-nairacloud-timestamp'] = String(Date.now() - 10 * 60_000);
    const guard = new PlatformServiceHmacGuard(config as any, redis as any);

    await expect(guard.canActivate(executionContext(request))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('binds authentication to the exact request body', async () => {
    const request = makeRequest();
    request.rawBody = Buffer.from('{"changed":true}');
    const guard = new PlatformServiceHmacGuard(config as any, redis as any);

    await expect(guard.canActivate(executionContext(request))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('binds authentication to the HTTP method and path', async () => {
    const request = makeRequest();
    request.method = 'POST';
    const guard = new PlatformServiceHmacGuard(config as any, redis as any);

    await expect(guard.canActivate(executionContext(request))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(redis.set).not.toHaveBeenCalled();

    const pathRequest = makeRequest();
    pathRequest.originalUrl = '/internal/v1/platform/other';
    await expect(guard.canActivate(executionContext(pathRequest))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('fails closed before issuing a nonce write when Redis is not ready', async () => {
    redis.status = 'end';
    const guard = new PlatformServiceHmacGuard(config as any, redis as any);

    await expect(guard.canActivate(executionContext(makeRequest()))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('rejects a request whose signature does not match', async () => {
    const request = makeRequest({
      headers: {
        'x-nairacloud-service-id': serviceId,
        'x-nairacloud-timestamp': String(Date.now()),
        'x-nairacloud-nonce': 'nonce-for-platform-test-0001',
        'x-nairacloud-signature': '0'.repeat(64),
      },
    });
    const guard = new PlatformServiceHmacGuard(config as any, redis as any);

    await expect(guard.canActivate(executionContext(request))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(redis.set).not.toHaveBeenCalled();
  });
});
