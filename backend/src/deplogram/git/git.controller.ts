import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnprocessableEntityException,
  Body,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { DatabaseService } from '../database/database.service.js';
import type { GitDetection } from '../types.js';
import {
  ApiTags,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiCookieAuth,
  ApiBody,
} from '@nestjs/swagger';
import {
  GitConnectionDto,
  GitRepositoryDto,
  GitBranchDto,
  GitDetectionDto,
  DirectoryItemDto,
  DirectoryContentsDto,
  SetRootDirectoryDto,
  GitRepositorySyncDto,
} from './dto.js';
import { GitInstallationDto, GitConnectionResultDto } from '../account/dto.js';
import { requireUser } from '../auth/require-auth.js';

/**
 * GitHub integration: connect a Git account via OAuth, then browse that user's
 * repositories, branches and runtime detection. Scoped to the signed-in user.
 */
@ApiTags('git')
@ApiCookieAuth('deplogram_session')
@Controller('v1/git')
export class GitController {
  constructor(@Inject(DatabaseService) private readonly store: DatabaseService) {}

  @Get('connection')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get the connected GitHub account' })
  @ApiResponse({ status: 200, description: 'Git connection info', type: GitConnectionDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  async connection(@Req() req: Request) {
    const userId = requireUser(req).id;
    return this.store.getConnection(userId);
  }

  @Post('connection')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start connecting a GitHub account (returns the authorize URL)' })
  @ApiResponse({ status: 200, description: 'Authorize URL', type: GitConnectionResultDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 503, description: 'GitHub OAuth is not configured on the API' })
  async connect(@Req() req: Request) {
    const userId = requireUser(req).id;
    if (!process.env.GITHUB_CLIENT_ID || !process.env.GITHUB_CLIENT_SECRET) {
      throw new ServiceUnavailableException(
        'GitHub OAuth is not configured on this API. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to enable Git connections.',
      );
    }
    return this.store.connectGit(userId);
  }

  @Get('callback')
  @ApiOperation({ summary: 'GitHub OAuth callback' })
  async callback(@Query('code') code: string, @Query('state') state: string, @Res() res: Response) {
    const redirect = process.env.FRONTEND_ORIGIN ?? 'http://localhost:3000';
    try {
      const { userId, account } = await this.store.githubAuthCallback(code ?? '', state ?? '');
      // Redirect back to the dashboard with the connected account.
      return res.redirect(`${redirect}/dashboard/settings/git?connected=1&userId=${encodeURIComponent(userId)}&account=${encodeURIComponent(account)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'GitHub connection failed';
      return res.redirect(`${redirect}/dashboard/settings/git?error=${encodeURIComponent(message)}`);
    }
  }

  @Delete('connection')
  @HttpCode(204)
  @ApiOperation({ summary: 'Disconnect the connected GitHub account' })
  @ApiResponse({ status: 204, description: 'GitHub account disconnected' })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  async disconnect(@Req() req: Request) {
    const userId = requireUser(req).id;
    await this.store.disconnectGit(userId);
  }

  @Get('installations')
  @HttpCode(200)
  @ApiOperation({ summary: 'List GitHub App installations for the connected account' })
  @ApiResponse({ status: 200, description: 'Installations', type: [GitInstallationDto] })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  async installations(@Req() req: Request) {
    const userId = requireUser(req).id;
    return { items: await this.store.getGitInstallations(userId) };
  }

  @Get('repositories')
  @HttpCode(200)
  @ApiOperation({ summary: 'List importable repositories, searchable by name' })
  @ApiQuery({ name: 'q', type: String, required: false, example: 'storefront' })
  @ApiResponse({ status: 200, description: 'Repositories', type: [GitRepositoryDto] })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  async repositories(@Req() req: Request, @Query('q') q?: string) {
    const userId = requireUser(req).id;
    return this.store.getRepositories(userId, q);
  }

  @Post('repositories/sync')
  @HttpCode(200)
  @ApiOperation({ summary: 'Re-sync repositories from GitHub (refreshes the repo list)' })
  @ApiResponse({ status: 200, description: 'Synced repositories', type: GitRepositorySyncDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 404, description: 'GitHub account not connected' })
  async syncRepositories(@Req() req: Request) {
    const userId = requireUser(req).id;
    const connection = await this.store.getConnection(userId);
    if (!connection.connected || !connection.accessToken) {
      throw new NotFoundException('GitHub account not connected. Connect your GitHub account first.');
    }
    await this.store.syncRepositories(userId, connection.accessToken);
    const repositories = await this.store.getRepositories(userId);
    const updated = await this.store.getConnection(userId);
    return {
      synced: true,
      lastSyncedAt: updated.lastSyncedAt ?? new Date().toISOString(),
      repositories,
    };
  }

  @Get('repositories/:repositoryId/branches')
  @HttpCode(200)
  @ApiOperation({ summary: 'List branches with their head commit' })
  @ApiParam({ name: 'repositoryId', type: String, example: 'repo_storefront' })
  @ApiResponse({ status: 200, description: 'Branches', type: [GitBranchDto] })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  async branches(@Req() req: Request, @Param('repositoryId') repositoryId: string) {
    const userId = requireUser(req).id;
    const repositories = await this.store.getRepositories(userId);
    if (!repositories.some((repository) => repository.id === repositoryId)) {
      throw new NotFoundException('That repository is not available to this account.');
    }
    return this.store.getBranches(repositoryId);
  }

  @Get('repositories/:repositoryId/detect')
  @HttpCode(200)
  @ApiOperation({ summary: 'Detect the runtime from repository contents' })
  @ApiParam({ name: 'repositoryId', type: String, example: 'repo_storefront' })
  @ApiQuery({ name: 'branch', type: String, required: false, example: 'main' })
  @ApiResponse({ status: 200, description: 'Runtime detection result', type: GitDetectionDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 404, description: 'Repository not found' })
  async detect(
    @Req() req: Request,
    @Param('repositoryId') repositoryId: string,
    @Query('branch') branch: string,
    @Query('rootDirectory') rootDirectory = '',
  ): Promise<GitDetection> {
    const userId = requireUser(req).id;
    const repositories = await this.store.getRepositories(userId);
    if (!repositories.some((repository) => repository.id === repositoryId)) {
      throw new NotFoundException('That repository is not available to this account.');
    }
    return this.store.detect(userId, repositoryId, branch, rootDirectory);
  }

  @Get('repositories/:repositoryId/directory')
  @HttpCode(200)
  @ApiOperation({ summary: 'List directory contents in a repository' })
  @ApiParam({ name: 'repositoryId', type: String, example: 'repo_storefront' })
  @ApiQuery({ name: 'path', type: String, required: false, example: 'src/components' })
  @ApiQuery({ name: 'branch', type: String, required: false, example: 'main' })
  @ApiResponse({ status: 200, description: 'Directory contents', type: [DirectoryItemDto] })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 404, description: 'Repository not found' })
  async directoryListing(
    @Req() req: Request,
    @Param('repositoryId') repositoryId: string,
    @Query('path') path: string,
    @Query('branch') branch: string,
  ) {
    const userId = requireUser(req).id;
    const repositories = await this.store.getRepositories(userId);
    if (!repositories.some((repository) => repository.id === repositoryId)) {
      throw new NotFoundException('That repository is not available to this account.');
    }
    try {
      return await this.store.getDirectoryContents(userId, repositoryId, path ?? '', branch);
    } catch (error) {
      // Surface a readable 4xx instead of a generic 500 when GitHub rejects the
      // request or the account hasn't connected a GitHub token yet.
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Could not load that directory.',
      );
    }
  }

  @Post('repositories/:repositoryId/directory')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set the root directory for a repository' })
  @ApiParam({ name: 'repositoryId', type: String, example: 'repo_storefront' })
  @ApiResponse({ status: 200, description: 'Root directory set' })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 404, description: 'Repository not found' })
  async setRootDirectory(
    @Req() req: Request,
    @Param('repositoryId') repositoryId: string,
    @Body() body: { directoryPath: string },
  ) {
    const userId = requireUser(req).id;
    const repositories = await this.store.getRepositories(userId);
    if (!repositories.some((repository) => repository.id === repositoryId)) {
      throw new NotFoundException('That repository is not available to this account.');
    }
    return this.store.setRepositoryRootDirectory(userId, repositoryId, body.directoryPath);
  }
}
