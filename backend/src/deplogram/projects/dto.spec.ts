import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { CreateProjectDto, ProjectUpdateDto } from './dto.js';

const pipe = new ValidationPipe({ whitelist: true, transform: true });
const asBody = { type: 'body' as const };

describe('project request DTOs', () => {
  it('keeps build/start settings when updating a project', async () => {
    const result = await pipe.transform(
      {
        config: {
          installCommand: 'pnpm install',
          buildCommand: 'pnpm build',
          outputDirectory: 'apps/web/dist',
          startCommand: 'pnpm start',
          port: 8080,
          rootDirectory: 'apps/web',
        },
      },
      { ...asBody, metatype: ProjectUpdateDto },
    );

    expect(result).toEqual({
      config: {
        installCommand: 'pnpm install',
        buildCommand: 'pnpm build',
        outputDirectory: 'apps/web/dist',
        startCommand: 'pnpm start',
        port: 8080,
        rootDirectory: 'apps/web',
      },
    });
  });

  it('keeps config and environment variables when creating a project', async () => {
    const result = await pipe.transform(
      {
        name: 'my-app',
        repositoryId: 'repo_1',
        branch: 'main',
        runtime: 'node',
        config: {
          installCommand: 'npm ci',
          buildCommand: 'npm run build',
          outputDirectory: 'dist',
          startCommand: 'npm start',
          port: 3000,
          rootDirectory: '',
        },
        env: [{ key: 'SECRET', value: 'value' }],
      },
      { ...asBody, metatype: CreateProjectDto },
    );

    expect(result.config).toEqual({
      installCommand: 'npm ci',
      buildCommand: 'npm run build',
      outputDirectory: 'dist',
      startCommand: 'npm start',
      port: 3000,
      rootDirectory: '',
    });
    expect(result.env).toEqual([{ key: 'SECRET', value: 'value' }]);
  });
});
