import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import { gunzipSync } from 'zlib';
import { GlobalExceptionFilter, TransformInterceptor, corsOrigins } from '@nairacloud/common';
import { IdempotencyInterceptor, REDIS } from '@nairacloud/domain';
import * as Sentry from '@sentry/node';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    rawBody: true,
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
      // Never ship PII: scrub Authorization, cookie headers and the body of
      // mutating requests. The GlobalExceptionFilter already strips secrets
      // from the log payload; this is the last line before the wire.
      sendDefaultPii: false,
      integrations: [
        Sentry.onUncaughtExceptionIntegration(),
        Sentry.onUnhandledRejectionIntegration(),
        Sentry.httpIntegration(),
        Sentry.mongooseIntegration(),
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

  const httpAdapter = app.getHttpAdapter().getInstance();
  httpAdapter.set('trust proxy', 1);

  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false }));
  app.use(compression());
  app.use(cookieParser());

  // CORS must run before any middleware that can end the response early
  // (gzip decompress errors, body parser). Otherwise Firefox reports
  // "CORS request did not succeed" with status null on those 400s.
  const allowedOrigins = corsOrigins(config.get('CORS_ORIGINS', ''));
  // Include the configured browser application URL as a first-class origin.
  // Historically only APP_URL (the API's own URL) was added automatically,
  // which meant a valid frontend could receive HTTP 200 without CORS headers
  // whenever CORS_ORIGINS was missing or stale in the production environment.
  const configuredFrontendUrl = config.get('FRONTEND_URL', '');
  const apiUrl = config.get('APP_URL', '');
  for (const url of [configuredFrontendUrl, apiUrl]) {
    if (url && !allowedOrigins.includes(url)) allowedOrigins.push(url);
  }

  const isAllowedOrigin = (origin: string) => {
    if (allowedOrigins.includes(origin)) return true;

    // NairaCloud's customer, admin, and dashboard frontends are hosted on
    // HTTPS subdomains of nairacloud.xyz. Allow only that owned domain family;
    // never reflect arbitrary origins when credentialed cookies are enabled.
    try {
      const parsed = new URL(origin);
      const hostname = parsed.hostname.toLowerCase();
      return (
        parsed.protocol === 'https:' &&
        (hostname === 'nairacloud.xyz' || hostname.endsWith('.nairacloud.xyz')) &&
        parsed.port === ''
      );
    } catch {
      return false;
    }
  };

  const applyCors = (req: any, res: any) => {
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Origin,X-Requested-With,Content-Type,Accept,Authorization,X-CSRF-Token,X-NairaCloud-Customer-Id,X-NairaCloud-Customer-Email,Content-Encoding',
      );
      res.setHeader('Access-Control-Max-Age', '86400');
      res.setHeader('Vary', 'Origin');
    }
  };

  app.use((req: any, res: any, next: any) => {
    applyCors(req, res);
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    next();
  });

  // Decompress gzip-encoded JSON request bodies before express.json() parses them.
  app.use((req: any, res: any, next: any) => {
    if (req.headers['content-encoding'] !== 'gzip') return next();
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const decompressed = gunzipSync(Buffer.concat(chunks));
        req.rawBody = decompressed;
        req.body = JSON.parse(decompressed.toString('utf-8'));
        req._bodyParsed = true;
        next();
      } catch {
        applyCors(req, res);
        res.status(400).json({
          success: false,
          error: { code: 'UNKNOWN', message: 'Invalid compressed request body' },
          requestId: '',
        });
      }
    });
  });
  const express = require('express');
  app.use(
    express.raw({
      limit: '128mb',
      type: (req: any) => req.method === 'POST'
        && /^\/internal\/v1\/platform\/workspaces\/[^/]+\/organizations\/[^/]+\/instances\/[^/]+\/storage\/uploads\/[^/]+$/i.test(req.path)
        && req.headers['content-type'] === 'application/octet-stream',
      verify: (req: any, _res: unknown, buf: Buffer) => { req.rawBody = buf; },
    }),
  );
  // Larger body limit for agent-release uploads. Must set rawBody in verify so
  // AgentHmacGuard can sign-check POSTs (register/heartbeat/metrics). Nest's
  // rawBody:true option alone is overridden by this parser.
  app.use(
    express.json({
      limit: '50mb',
      verify: (req: any, _res: unknown, buf: Buffer) => {
        req.rawBody = buf;
      },
      // Skip parsing when the request body was already decompressed above.
      type: (req: any) => {
        if (req._bodyParsed) return false;
        return /^application\/json/.test(req.headers['content-type'] ?? '');
      },
    }),
  );
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  app.setGlobalPrefix(config.get('API_PREFIX', 'v1'), {
    exclude: [
      { path: 'health', method: RequestMethod.GET },
      { path: 'ready', method: RequestMethod.GET },
      { path: 'metrics', method: RequestMethod.GET },
      { path: 'docs', method: RequestMethod.GET },
      { path: 'docs-json', method: RequestMethod.GET },
      { path: 'openapi.json', method: RequestMethod.GET },
      { path: '/', method: RequestMethod.GET },
      { path: 'internal/{*path}', method: RequestMethod.ALL },
    ],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalInterceptors(
    new TransformInterceptor(),
    new IdempotencyInterceptor(app.get(Reflector), app.get(REDIS)),
  );

  const swagger = new DocumentBuilder()
    .setTitle('NairaCloud API')
    .setDescription(
      [
        'Control plane HTTP API for NairaCloud Bootstrap Cloud.',
        '',
        '**Browser auth:** `POST /v1/auth/login` sets `nc_access` + `nc_refresh` (httpOnly) and `nc_csrf`.',
        'Send `X-CSRF-Token` on mutating requests. Call `POST /v1/auth/refresh` when the access cookie expires.',
        '',
        '**Programmatic auth:** `Authorization: Bearer nc_live_...` (no CSRF).\n        **Partner control-plane auth:** `Authorization: Bearer nc_partner_...` for scoped infrastructure and deployment APIs.',
        '',
        '**CS agent (n8n):** `Authorization: Bearer nc_agent_...` plus `X-NairaCloud-Customer-Id` or `X-NairaCloud-Customer-Email` to scope ownership. See docs/CS_AGENT.md.',
        '',
        '**Payments:** never treat the Paystack redirect as success — only `charge.success` after signature verification flips state.',
        '',
        'Envelope: `{ success, data, meta?, error?, requestId }`.',
      ].join('\n'),
    )
    .setVersion('0.1.0')
    .addServer(config.get('APP_URL', 'http://localhost:3000'), 'API')
    .addCookieAuth(
      'nc_access',
      { type: 'apiKey', in: 'cookie', name: 'nc_access' },
      'access-cookie',
    )
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT | nc_live_ | nc_agent_ | nc_partner_' },
      'bearer',
    )
    .addTag('Auth')
    .addTag('Users')
    .addTag('SSH Keys')
    .addTag('Plans')
    .addTag('Instances')
    .addTag('Billing')
    .addTag('Usage')
    .addTag('API Keys')
    .addTag('Support')
    .addTag('CS Agent')
    .addTag('Referrals')
    .addTag('Public')
    .addTag('Admin')
    .addTag('Health')
    .build();

  const document = SwaggerModule.createDocument(app, swagger, { deepScanRoutes: true });

  if (config.get('SWAGGER_UI', 'true') === 'true') {
    SwaggerModule.setup('docs', app, document, {
      jsonDocumentUrl: 'openapi.json',
      swaggerOptions: { persistAuthorization: true, withCredentials: true },
    });
  } else {
    const server = app.getHttpAdapter().getInstance();
    server.get('/docs-json', (_req: any, res: any) => res.json(document));
    server.get('/openapi.json', (_req: any, res: any) => res.json(document));
  }

  const port = Number(config.get('API_PORT', 3000));
  await app.listen(port, '0.0.0.0');
}

bootstrap();
