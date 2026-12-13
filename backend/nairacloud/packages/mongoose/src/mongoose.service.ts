import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import mongoose, { type ClientSession } from 'mongoose';
import { UsageMetricModel } from './schemas';

@Injectable()
export class MongooseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MongooseService.name);

  constructor(private readonly config: ConfigService) {}

  get connection() {
    return mongoose.connection;
  }

  async onModuleInit(): Promise<void> {
    const uri = this.config.getOrThrow<string>('DATABASE_URL');
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 15_000 });
    }
    await UsageMetricModel.collection.createIndex(
      { instanceId: 1, timestamp: 1, networkOutBytes: 1 },
      { name: 'workspace_network_egress', partialFilterExpression: { networkOutBytes: { $exists: true } } },
    );
    this.logger.log('connected to MongoDB');
  }

  async onModuleDestroy(): Promise<void> {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }

  async runCommandRaw(cmd: Record<string, unknown>): Promise<unknown> {
    const db = mongoose.connection.db;
    if (!db) throw new Error('Mongo connection is not ready');
    return db.command(cmd as never);
  }

  async withTransaction<T>(run: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      const result = await run(session);
      await session.commitTransaction();
      return result;
    } catch (err) {
      await session.abortTransaction();
      throw err;
    } finally {
      await session.endSession();
    }
  }
}
