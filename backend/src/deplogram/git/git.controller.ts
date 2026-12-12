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
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { githubAuthorizationUrl } from './github-oauth.js';
import { DatabaseService } from '../database/database.service.js';
import { DeploymentService } from '../deployments/deployments.service.js';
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
  constructor(
    @Inject(DatabaseService) private readonly store: DatabaseService,
    private readonly deployments: DeploymentService,
  ) {}

  /**
   * Receives GitHub push events. Configure a repository webhook to POST here
   * with content type application/json and GITHUB_WEBHOOK_SECRET.
   */
  @Post('webhook')
  @HttpCode(200)
  @ApiOperation({ summary: 'Queue deployments from verified GitHub push events' })
  async webhook(@Req() req: Request) {
    const secret = process.env.GITHUB_WEBHOOK_SECRET;
    if (!secret) throw new ServiceUnavailableException('GitHub webhook integration is not configured.');

    const signature = req.headers['x-hub-signature-256'];
    const value = Array.isArray(signature) ? signature[0] : signature;
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!value || !rawBody || !value.startsWith('sha256=')) {
      throw new BadRequestException('Missing GitHub webhook signature.');
    }
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    const supplied = value.slice('sha256='.length);
    if (supplied.length !== expected.length || !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
      throw new BadRequestException('Invalid GitHub webhook signature.');
    }

    if (req.headers['x-github-event'] !== 'push') return { accepted: true, ignored: 'event' };
    const payload = req.body as {
      ref?: string;
      after?: string;
      head_commit?: { message?: string; author?: { name?: string; username?: string } } | null;
      repository?: { id?: number; full_name?: string };
    };
    const branch = payload.ref?.startsWith('refs/heads/') ? payload.ref.slice('refs/heads/'.length) : '';
    const repositoryId = payload.repository?.id ? `repo_${payload.repository.id}` : '';
    const fullName = payload.repository?.full_name ?? '';
    const sha = payload.after ?? '';
    if (!branch || !/^[0-9a-f]{40}$/i.test(sha) || /^0+$/.test(sha) || (!repositoryId && !fullName)) return { accepted: true, ignored: 'payload' };

    const projects = await this.store.allProjects();
    let triggered = 0;
    let duplicates = 0;
    for (const project of projects) {
      if (project.branch !== branch || (project.repository !== repositoryId && project.repository !== fullName)) continue;
      if (!project.workspaceId) continue;
      const workspace = await this.store.getWorkspace(project.workspaceId);
      if (!workspace) continue;
      const repositories = await this.store.getRepositories(workspace.ownerId);
      if (!repositories.some((repo) => repo.id === repositoryId || (!repositoryId && repo.fullName === fullName))) continue;
      const result = await this.deployments.triggerGitPush(workspace.ownerId, project, {
        sha,
        message: payload.head_commit?.message ?? `Deploy ${sha.slice(0, 7)}`,
        author: { name: payload.head_commit?.author?.name ?? payload.head_commit?.author?.username ?? 'GitHub', avatarUrl: null },
      });
      if (result.duplicate) duplicates += 1;
      else triggered += 1;
    }
    return { accepted: true, triggered, duplicates };
  }

  @Get('connection')
  @HttpCode(200)
  @ApiOperation({ summary: 'Get the connected GitHub account' })
  @ApiResponse({ status: 200, description: 'Git connection info', type: GitConnectionDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  async connection(@Req() req: Request) {
    const userId = requireUser(req).id;
    const { provider, connected, account, lastSyncedAt } = await this.store.getConnection(userId);
    return { provider, connected, account, lastSyncedAt };
  }

  @Post('connection')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start connecting a GitHub account (returns the authorize URL)' })
  @ApiResponse({ status: 200, description: 'Authorize URL', type: GitConnectionResultDto })
  @ApiResponse({ status: 401, description: 'No signed-in user' })
  @ApiResponse({ status: 503, description: 'GitHub OAuth is not configured on the API' })
  async connect(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const userId = requireUser(req).id;
    if (!process.env.GITHUB_CLIENT_ID || !process.env.GITHUB_CLIENT_SECRET) {
      throw new ServiceUnavailableException(
        'GitHub OAuth is not configured on this API. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to enable Git connections.',
      );
    }
    const state = randomBytes(32).toString('base64url');
    res.cookie('deplogram_git_state', `${userId}.${state}`, { ...this.oauthCookieOptions(), maxAge: 10 * 60_000 });
    return { url: githubAuthorizationUrl(state) };
  }

  @Get('callback')
  @ApiOperation({ summary: 'GitHub OAuth callback' })
  async callback(
    @Req() req: Request,
    @Query('code') code: string,
    @Query('state') state: string,
    @Res() res: Response,
  ) {
    const redirect = new URL('/dashboard/settings/git', process.env.FRONTEND_ORIGIN || 'http://localhost:3000');
    res.clearCookie('deplogram_git_state', this.oauthCookieOptions());
    try {
      const user = requireUser(req);
      const expected = req.cookies?.deplogram_git_state;
      if (!code || !state || expected !== `${user.id}.${state}`) {
        redirect.searchParams.set('error', 'GitHub authorization expired. Connect again.');
        return res.redirect(redirect.href);
      }
      await this.store.githubAuthCallback(code, user.id);
      redirect.searchParams.set('connected', '1');
    } catch {
      redirect.searchParams.set('error', 'GitHub could not be connected. Try again.');
    }
    return res.redirect(redirect.href);
  }

  private oauthCookieOptions() {
    return {
      path: '/v1/git/callback',
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL),
      sameSite: 'lax' as const,
    };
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
    return this.store.getBranches(repositoryId, userId);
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
