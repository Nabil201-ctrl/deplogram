import { Logger } from '@nestjs/common';
import {
  MigrationLogLevel,
  MigrationLogModel,
  MigrationModel,
  MigrationStatus,
  MigrationTaskModel,
  MigrationTaskStatus,
  MigrationStage,
  MIGRATION_STAGE_ORDER,
  type MigrationStage as MigrationStageType,
} from '@nairacloud/mongoose';

const logger = new Logger('MigrationState');

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+(@)/gi, '$1***$2'],
  [/(mysql:\/\/[^:\s]+:)[^@\s]+(@)/gi, '$1***$2'],
  [/(mongodb(?:\+srv)?:\/\/[^:\s]+:)[^@\s]+(@)/gi, '$1***$2'],
  [/(redis:\/\/:)[^@\s]+(@)/gi, '$1***$2'],
  [/(password|passwd|secret|token|api[_-]?key|authorization)(\s*[=:]\s*)\S+/gi, '$1$2***'],
  [/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)/g, '$1***$2'],
];

/** Remove credentials from anything that is persisted or sent to a customer. */
export function redactSecrets(value: string): string {
  let out = String(value ?? '');
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out.slice(0, 4000);
}

export async function logMigration(
  migrationId: string,
  userId: string,
  stage: MigrationStageType | string | undefined,
  level: MigrationLogLevel,
  message: string,
): Promise<void> {
  const safe = redactSecrets(message);
  logger.log(`migration=${migrationId} stage=${stage ?? '-'} ${level}: ${safe}`);
  try {
    await MigrationLogModel.create({
      migrationId,
      userId,
      stage,
      level,
      message: safe,
    });
  } catch (err) {
    logger.warn(`failed to persist migration log: ${(err as Error).message}`);
  }
}

export async function setStage(
  migrationId: string,
  stage: MigrationStageType,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const index = MIGRATION_STAGE_ORDER.indexOf(stage);
  const progress =
    index < 0
      ? undefined
      : Math.min(100, Math.round((index / (MIGRATION_STAGE_ORDER.length - 1)) * 100));
  await MigrationModel.updateOne(
    { _id: migrationId },
    {
      $set: {
        stage,
        ...(progress === undefined ? {} : { progress }),
        updatedAt: new Date(),
        ...extra,
      },
    },
  );
}

export async function startTask(
  migrationId: string,
  userId: string,
  stage: MigrationStageType,
  type: string,
  metadata?: Record<string, unknown>,
): Promise<string> {
  const doc = await MigrationTaskModel.create({
    migrationId,
    userId,
    stage,
    type,
    status: MigrationTaskStatus.RUNNING,
    startedAt: new Date(),
    attempts: 1,
    metadata,
  });
  return String((doc as any)._id ?? (doc as any).id);
}

export async function finishTask(
  taskId: string,
  status: MigrationTaskStatus,
  error?: string,
): Promise<void> {
  await MigrationTaskModel.updateOne(
    { _id: taskId },
    {
      $set: {
        status,
        completedAt: new Date(),
        updatedAt: new Date(),
        ...(error ? { error: redactSecrets(error).slice(0, 2000) } : {}),
      },
    },
  );
}

export async function failMigration(
  migrationId: string,
  stage: MigrationStageType,
  code: string,
  message: string,
  retryable = false,
): Promise<void> {
  const safe = redactSecrets(message);
  await MigrationModel.updateOne(
    { _id: migrationId },
    {
      $set: {
        status: MigrationStatus.FAILED,
        stage,
        error: { stage, code, message: safe, retryable, at: new Date() },
        updatedAt: new Date(),
      },
    },
  );
}

export function isMigrationStage(value: unknown): value is MigrationStageType {
  return typeof value === 'string' && (Object.values(MigrationStage) as string[]).includes(value);
}
