import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class GitConnectionDto {
  @ApiProperty({ example: 'github' })
  provider: string;

  @ApiProperty({ example: true })
  connected: boolean;

  @ApiPropertyOptional({ example: 'princeion' })
  account: string | null;
}

export class GitBranchDto {
  @ApiProperty({ example: 'main' })
  name: string;

  @ApiProperty({ type: Object })
  commit: { sha: string; message: string };
}

export class GitRepositoryDto {
  @ApiProperty({ example: 'repo_storefront' })
  id: string;

  @ApiProperty({ example: 'acme/storefront' })
  fullName: string;

  @ApiProperty({ example: false })
  private: boolean;

  @ApiProperty({ example: 'main' })
  defaultBranch: string;

  @ApiProperty({ example: '2026-10-20T03:11:53.675Z' })
  updatedAt: string;

  @ApiPropertyOptional({ example: '2026-12-01T18:22:10.000Z' })
  pushedAt?: string;

  @ApiPropertyOptional({ example: '2026-11-20T10:00:00.000Z' })
  createdAt?: string;

  @ApiPropertyOptional({ example: 'proj_storefront' })
  projectId: string | null;
}

export class GitDetectionDto {
  @ApiPropertyOptional({ example: 'nextjs' })
  runtime: string | null;

  @ApiPropertyOptional({ example: 'package.json (nextjs)' })
  evidence: string | null;

  @ApiPropertyOptional({ example: 'npm run build' })
  buildCommand: string | null;

  @ApiPropertyOptional({ example: 'npm start' })
  startCommand: string | null;

  @ApiPropertyOptional({ example: 3000 })
  port: number | null;

  @ApiProperty({ type: [String], example: [] })
  envExample: string[];
}

export class DirectoryItemDto {
  @ApiProperty({ example: 'src/components' })
  id: string;

  @ApiProperty({ example: 'components' })
  name: string;

  @ApiProperty({ example: 'src/components' })
  path: string;

  @ApiProperty({ example: 'directory' })
  type: 'directory' | 'file';

  @ApiPropertyOptional({ example: 4096 })
  size: number;
}

export class DirectoryContentsDto {
  @ApiProperty({ type: [DirectoryItemDto] })
  items: DirectoryItemDto[];

  @ApiProperty({ example: 'src/components' })
  currentPath: string;

  @ApiProperty({ example: true })
  hasParent: boolean;
}

export class SetRootDirectoryDto {
  @ApiProperty({ example: 'src' })
  directoryPath: string;
}

export class GitRepositorySyncDto {
  @ApiProperty({ example: true })
  synced: boolean;

  @ApiProperty({ example: '2026-12-02T06:30:00.000Z' })
  lastSyncedAt: string;

  @ApiProperty({ type: [GitRepositoryDto] })
  repositories: GitRepositoryDto[];
}
