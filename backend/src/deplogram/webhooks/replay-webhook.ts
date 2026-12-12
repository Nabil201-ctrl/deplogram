import { UnprocessableEntityException } from '@nestjs/common';
import { Resolver } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIPv4 } from 'node:net';
import type { WebhookRequest } from '../types.js';

const blocked = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) {
  blocked.addSubnet(address, bits);
}

export async function replayWebhook(source: WebhookRequest, target: string) {
  const url = URL.parse(target);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new UnprocessableEntityException('Use a public HTTP or HTTPS address on its standard port.');
  }
  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(source.method)) {
    throw new UnprocessableEntityException('This HTTP method is unavailable for replay.');
  }

  const started = Date.now();
  const resolver = new Resolver({ timeout: 1500, tries: 1 });
  const addresses = isIPv4(url.hostname)
    ? [url.hostname]
    : await resolver.resolve4(url.hostname).catch(() => []);
  const address = addresses[0];
  if (!address || addresses.some((candidate) => blocked.check(candidate))) {
    throw new UnprocessableEntityException('Use an address that resolves to public IPv4.');
  }

  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const signal = AbortSignal.timeout(5_000);
  return new Promise<{ status: number | null; durationMs: number; error: string | null }>((resolve) => {
    const body = source.method === 'GET' || source.method === 'HEAD' ? '' : source.body;
    const outbound = send(url, {
      method: source.method,
      family: 4,
      agent: false,
      // Pin the connection to the address we validated. node:http does not follow redirects.
      lookup: (_hostname, _options, callback) => callback(null, address, 4),
      signal,
      headers: {
        ...(source.contentType ? { 'Content-Type': source.contentType } : {}),
        ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
      },
    }, (response) => {
      resolve({ status: response.statusCode ?? null, durationMs: Date.now() - started, error: null });
      response.destroy();
    });
    outbound.on('error', () => resolve({
      status: null, durationMs: Date.now() - started, error: 'Could not deliver the webhook.',
    }));
    outbound.end(body);
  });
}
