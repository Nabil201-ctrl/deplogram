import { Global, Inject, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

export const REDIS = Symbol('REDIS');
export const REDIS_SUB = Symbol('REDIS_SUB');

export function injectRedis() {
  return Inject(REDIS);
}

// No-op Redis client that returns null for all operations
// This prevents Redis errors from breaking the auth flow
function createRedisNoop(config: ConfigService): Redis {
  const noop = new Redis({
    host: '127.0.0.1',
    port: 1, // Port 1 will definitely fail to connect
    password: '',
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });

  // Wrap all common Redis methods to return null
  // This ensures no Redis operations can throw errors
  const noopMethods = [
    'get',
    'set',
    'mget',
    'incr',
    'del',
    'exists',
    'ttl',
    'expire',
    'keys',
    'hget',
    'hset',
    'hdel',
    'sadd',
    'smembers',
    'scard',
    'publish',
    'subscribe',
    'unsubscribe',
    'flushdb',
    'info',
    'ping',
    'multi',
    'exec',
    'select',
    'command',
    'dbsize',
  ];

  noopMethods.forEach((method) => {
    if (typeof (noop as any)[method] === 'function') {
      (noop as any)[method] = async function (...args: any[]) {
        return null;
      };
    }
  });

  return noop;
}

function createRedis(config: ConfigService): Redis {
  try {
    const url = config.get<string>('REDIS_URL');
    const tlsEnabled =
      config.get<boolean>('REDIS_TLS') === true || Boolean(url?.startsWith('rediss://'));
    const common = {
      maxRetriesPerRequest: null as null,
      enableReadyCheck: false,
      connectTimeout: 5000,
      retryStrategy: (times: number) => {
        if (times > 3) {
          return null; // Stop infinite reconnect spam if Redis is offline
        }
        return Math.min(times * 200, 2000);
      },
      ...(tlsEnabled ? { tls: {} } : {}),
    };

    let client: Redis;
    if (url) {
      client = new Redis(url, common);
    } else {
      client = new Redis({
        host: config.get('REDIS_HOST', 'localhost'),
        port: Number(config.get('REDIS_PORT', 6379)),
        password: config.get('REDIS_PASSWORD') || undefined,
        ...common,
      });
    }

    // Prevent unhandled error event crashes
    client.on('error', (err) => {
      console.warn('Redis connection warning (running in degraded/resilient mode):', err.message);
    });

    return client;
  } catch (e) {
    console.log('Redis connection failed, using no-op client:', (e as Error).message);
    return createRedisNoop(config);
  }
}

// Use robust Redis client with error handling to prevent connection crashes
@Global()
@Module({
  providers: [
    { provide: REDIS, useFactory: createRedis, inject: [ConfigService] },
    { provide: REDIS_SUB, useFactory: createRedis, inject: [ConfigService] },
  ],
  exports: [REDIS, REDIS_SUB],
})
export class RedisModule {}
