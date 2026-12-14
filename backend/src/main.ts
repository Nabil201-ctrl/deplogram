import './load-env.js';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { configureApp } from './app-config.js';
import { DeploymentService } from './deplogram/deployments/deployments.service.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { rawBody: true });
  configureApp(app);
  await app.listen(process.env.PORT ?? 3000);
  const deployments = app.get(DeploymentService);
  const logger = new Logger('DeploymentReconciliation');
  const reconcile = async () => {
    try {
      await deployments.reconcileBatch();
    } catch (error) {
      logger.warn(error instanceof Error ? error.message : 'Deployment reconciliation failed.');
    } finally {
      setTimeout(() => void reconcile(), 15_000).unref();
    }
  };
  void reconcile();
}
await bootstrap();
