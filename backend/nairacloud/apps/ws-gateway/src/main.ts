import { NestFactory } from '@nestjs/core';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { ConfigService } from '@nestjs/config';
import { WsModule } from './app.module';
import * as Sentry from '@sentry/node';

async function bootstrap() {
  const app = await NestFactory.create(WsModule, { bufferLogs: true });
  app.useLogger(app.get('APP_LOGGER'));
  app.useWebSocketAdapter(new IoAdapter(app));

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
        Sentry.redisIntegration(),
        // Send console.log/warn/error as Sentry logs.
        Sentry.consoleLoggingIntegration({ levels: ['log', 'warn', 'error'] }),
      ],
      // Scrub the Authorization header and any field named like a secret.
      beforeSend(event) {
        const req = event.request;
        if (req?.headers) {
          const scrubbed = { ...req.headers };
          for (const key of Object.keys(scrubbed)) {
            if (/authorization|cookie|set-cookie|x-csrf|secret|token/i.test(key)) {
              scrubbed[key] = '[ Scrubbed ]';
            }
          }
          req.headers = scrubbed;
        }
        return event;
      },
    });
  }

  const port = Number(config.get('WS_PORT', 3002));
  await app.listen(port, '0.0.0.0');
}

bootstrap();
