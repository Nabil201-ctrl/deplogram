import { BullModule, InjectQueue } from '@nestjs/bullmq';
import { Global, Module, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { QUEUES } from '@nairacloud/common';
import type { Queue } from 'bullmq';
import { globalBuildConcurrency } from '../builds/worker-capacity';

export const ALL_QUEUES = [
  QUEUES.PROVISIONING,
  QUEUES.BILLING_WEBHOOKS,
  QUEUES.BILLING,
  QUEUES.SUBSCRIPTION_CRON,
  QUEUES.NOTIFICATIONS,
  QUEUES.METRICS_ROLLUP,
  QUEUES.NODE_HEARTBEAT_WATCHDOG,
  QUEUES.NODE_ONBOARDING,
  QUEUES.ABUSE,
  QUEUES.SUPPORT,
  QUEUES.BUILDS,
  QUEUES.CLUSTERS,
  QUEUES.BACKUPS,
  QUEUES.MIGRATIONS,
];

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      useFactory: (config: ConfigService) => {
        const url = config.get<string>('REDIS_URL');
        const tlsEnabled =
          config.get<boolean>('REDIS_TLS') === true || Boolean(url?.startsWith('rediss://'));
        return {
          connection: {
            host: config.get('REDIS_HOST', 'localhost'),
            port: Number(config.get('REDIS_PORT', 6379)),
            password: config.get('REDIS_PASSWORD') || undefined,
            ...(tlsEnabled ? { tls: {} } : {}),
            maxRetriesPerRequest: null,
          },
        };
      },
      inject: [ConfigService],
    }),
    BullModule.registerQueue(...ALL_QUEUES.map((name) => ({ name }))),
  ],
  exports: [BullModule],
})
export class QueueModule implements OnModuleInit {
  constructor(@InjectQueue(QUEUES.BUILDS) private readonly builds: Queue, private readonly config: ConfigService) {}

  async onModuleInit(): Promise<void> {
    const cap = globalBuildConcurrency(this.config.get<string>('BUILD_GLOBAL_CONCURRENCY'));
    if (cap !== undefined) await this.builds.setGlobalConcurrency(cap);
  }
}
