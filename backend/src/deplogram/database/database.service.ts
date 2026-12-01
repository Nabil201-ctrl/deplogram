import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Database } from './database.js';
import { MongoDatabase } from './mongo-database.js';

/**
 * The application-facing database provider.
 *
 * MongoDatabase already implements the Database abstraction, so this service
 * inherits its complete, typed API instead of maintaining a second collection
 * of forwarding methods that can drift out of sync with the persistence layer.
 * The engine getter remains for the few services that intentionally need the
 * Database abstraction directly.
 */
@Injectable()
export class DatabaseService extends MongoDatabase implements OnModuleInit {
  static instance: DatabaseService | null = null;
  private readonly serviceLogger = new Logger(DatabaseService.name);

  constructor() {
    super();
    DatabaseService.instance = this;

    const mongoUri = process.env.MONGODB_URI?.trim() || process.env.DATABASE_URL?.trim();
    if (!mongoUri) {
      if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
        throw new Error('MongoDB is required. Set MONGODB_URI to a mongodb:// URI.');
      }
      return;
    }
    if (!/^mongodb(\+srv)?:\/\//i.test(mongoUri)) {
      throw new Error('MONGODB_URI must be a mongodb:// or mongodb+srv:// URI.');
    }
    process.env.MONGODB_URI = mongoUri;
  }

  async onModuleInit(): Promise<void> {
    await this.connect();
    this.serviceLogger.log('Database ready');
  }

  get engine(): Database {
    return this;
  }
}
