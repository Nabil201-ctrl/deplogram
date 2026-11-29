/**
 * Boots the API long enough to write openapi.json.
 * Prefer GET http://localhost:3000/openapi.json while the API is running.
 */
import { writeFileSync } from 'fs';
import { join } from 'path';
import { RequestMethod } from '@nestjs/common';

async function main() {
  process.env.JWT_ACCESS_SECRET ||= 'x'.repeat(32) + 'access-secret-placeholder';
  process.env.JWT_REFRESH_SECRET ||= 'y'.repeat(32) + 'refresh-secret-placeholder';
  process.env.AGENT_HMAC_SECRET ||= 'z'.repeat(32) + 'agent-hmac-placeholder';
  process.env.DATABASE_URL ||= 'mongodb://nairacloud:nairacloud@localhost:27017/nairacloud';
  // Lazy import after env so ConfigModule validation passes.
  const { NestFactory } = await import('@nestjs/core');
  const { DocumentBuilder, SwaggerModule } = await import('@nestjs/swagger');
  const { AppModule } = await import('../apps/api/src/app.module');

  const app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
  app.setGlobalPrefix('v1', {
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
  const swagger = new DocumentBuilder()
    .setTitle('NairaCloud API')
    .setVersion('0.1.0')
    .addCookieAuth('nc_access', { type: 'apiKey', in: 'cookie', name: 'nc_access' }, 'access-cookie')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, swagger, { deepScanRoutes: true });
  const out = join(__dirname, '..', 'openapi.json');
  writeFileSync(out, JSON.stringify(document, null, 2));
  // eslint-disable-next-line no-console
  console.log(`Wrote ${out}`);
  await app.close();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
