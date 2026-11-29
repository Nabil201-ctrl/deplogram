import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { WorkerModule } from './app.module';
import * as Sentry from '@sentry/node';

process.on('uncaughtException', (err) => {
  console.error('WORKER UNCAUGHT EXCEPTION:', err);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  console.error('WORKER UNHANDLED REJECTION:', reason);
  process.exit(1);
});

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: false,
  });
  app.useLogger(app.get('APP_LOGGER'));

  const config = app.get(ConfigService);
  const sentryDsn = config.get<string>('SENTRY_DSN');
  if (sentryDsn) {
    Sentry.init({
      dsn: sentryDsn,
      environment: config.get<string>('NODE_ENV') ?? 'production',
      release: config.get<string>('SENTRY_RELEASE') ?? undefined,
      tracesSampleRate: Number(config.get<string>('SENTRY_TRACES_SAMPLE_RATE') ?? '0.1'),
      sendDefaultPii: false,
      integrations: [
        Sentry.onUncaughtExceptionIntegration(),
        Sentry.onUnhandledRejectionIntegration(),
        Sentry.mongooseIntegration(),
        Sentry.redisIntegration(),
        // Send console.log/warn/error as Sentry logs.
        Sentry.consoleLoggingIntegration({ levels: ['log', 'warn', 'error'] }),
      ],
    });
  }

  const logger = app.get('APP_LOGGER');
  logger.log('NairaCloud worker running (BullMQ processors)', 'Worker');
  app.enableShutdownHooks();

  setInterval(() => {}, 1000);
}

bootstrap().catch((err) => {
  console.error('BOOTSTRAP ERROR:', err);
  process.exit(1);
});
