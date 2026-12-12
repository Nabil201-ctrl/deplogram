import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { raw } from 'express';
import { HttpExceptionFilter } from './utils/http-exception.filter.js';
import { SESSION_COOKIE } from './deplogram/auth/session.middleware.js';
import type { INestApplication } from '@nestjs/common';

/**
 * Configures a NestJS application instance with CORS, validation pipes, and
 * OpenAPI / Swagger documentation. Used by both `src/main.ts` (local/dev) and
 * `api/index.ts` (Vercel serverless).
 */
export function configureApp(app: INestApplication): void {
  // API responses are per-user and live, so browsers must never cache them.
  // If they do, the next request is revalidated with `If-None-Match` and the
  // server answers a bare `304 Not Modified`. Firefox surfaces that 304 as
  // "CORS request did not succeed / Status code: (null)" on the dashboard even
  // though the CORS headers are present. Disable ETags and mark every response
  // `no-store` so the browser always gets a fresh 200 with CORS headers.
  (app.getHttpAdapter().getInstance() as any).set('etag', false);
  app.use((_req: any, res: any, next: any) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use(cookieParser());

  // Storage uploads PUT raw bytes (any content type) to a one-shot URL. Parse
  // that request as a Buffer; POST /storage/uploads stays JSON.
  const rawUpload = raw({ type: () => true, limit: '128mb' });
  app.use('/v1/storage/uploads', (req: any, res: any, next: any) => {
    if (req.method !== 'PUT') return next();
    return rawUpload(req, res, next);
  });

  // The web client sends `credentials: "include"`, so the browser requires an
  // exact origin (never `*`) plus `Access-Control-Allow-Credentials`. Without
  // CORS_ORIGIN we reflect the caller's origin; in production set it to a
  // comma-separated allow-list of frontend origins.
  const allowedOrigins = [
    ...(process.env.CORS_ORIGIN ?? '').split(',').map((origin) => origin.trim()).filter(Boolean),
    'https://deplogram.app',
    'https://www.deplogram.app',
    'https://console.deplogram.app',
    'https://deplogram.onrender.com',
    'http://localhost:3000',
  ];
  app.enableCors({
    origin: allowedOrigins.length
      ? (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
          // Curl, same-origin and server-to-server requests have no Origin.
          callback(null, !origin || allowedOrigins.includes(origin));
        }
      : true,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  app.use('/v1/webhooks/capture', raw({ type: () => true, limit: '256kb' }));
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  const config = new DocumentBuilder()
    .setTitle('NairaCloud API')
    .setDescription(
      'Backend API for the NairaCloud deployment platform. Contract defined by nairacloud-web.',
    )
    .setVersion('1.0.0')
    .addTag('auth', 'Sign-up / sign-in / sign-out and current viewer')
    .addTag('me', 'Account settings and deletion')
    .addTag('workspace', 'Workspace and plan')
    .addTag('traffic', 'Live workspace traffic')
    .addTag('usage', 'Plan usage and limits')
    .addTag('projects', 'Projects, environment variables, logs and metrics')
    .addTag('deployments', 'Deployment list, detail, build logs, redeploy and rollback')
    .addTag('git', 'Git connection, repositories, branches and runtime detection')
    .addTag('activity', 'Audit / activity feed')
    .addTag('codepad', 'CodePad pads, runs and deploys')
    .addTag('storage', 'Workspace drive: folders, files, uploads, previews and links')
    .addTag('webhooks', 'Webhook capture endpoint and requests')
    .addTag('apis', 'Platform APIs: usage, requests and try')
    .addTag('api-keys', 'Platform API keys')
    .addServer('http://localhost:3000', 'Local development')
    .addServer(
      'https://deplogram-backend.vercel.app',
      'Production',
    )
    .build();
  try {
    const document = SwaggerModule.createDocument(app, config);
    // Register the session-cookie security scheme referenced by
    // `ApiCookieAuth('deplogram_session')` on every protected route.
    (document.components ??= {} as any).securitySchemes = {
      ...(document.components?.securitySchemes ?? {}),
      [SESSION_COOKIE]: {
        type: 'apiKey',
        in: 'cookie',
        name: SESSION_COOKIE,
        description:
          'Signed session cookie. Obtain it by signing in at POST /v1/auth/sign-in or signing up at POST /v1/auth/sign-up.',
      },
    };
    SwaggerModule.setup('api/docs', app, document, {
      swaggerOptions: {
        url: '/api/docs-json',
      },
    });
    app.use('/api/docs-json', (req: any, res: any) => {
      res.setHeader('Content-Type', 'application/json');
      res.send(document);
    });
  } catch (error) {
    console.error('Swagger setup failed:', error);
  }
}
