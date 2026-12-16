import './load-env.js';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { configureApp } from './app-config.js';
import { DeploymentService } from './deplogram/deployments/deployments.service.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { rawBody: true });
  configureApp(app);
  await app.listen(process.env.PORT ?? 3000);
  app.get(DeploymentService).startReconciliation();
}
await bootstrap();
