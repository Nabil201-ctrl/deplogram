import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

import { Database } from './database.js';
import { MongoDatabase } from './mongo-database.js';

/**
 * Nest's singleton database provider.
 *
 * Keep the service as a thin lifecycle wrapper around the canonical
 * MongoDatabase implementation. Extending the adapter exposes the same
 * Database contract to controllers and to services that need the engine,
 * avoiding a second, incomplete list of forwarding methods.
 */
@Injectable()
export class DatabaseService extends MongoDatabase implements OnModuleInit {
  static instance: DatabaseService | null = null;
  private readonly serviceLogger = new Logger(DatabaseService.name);

  constructor() {
    super();
    DatabaseService.instance = this;

    const mongoUri = process.env.MONGODB_URI?.trim() || process.env.DATABASE_URL?.trim();
    if (!mongoUri || !/^mongodb(\+srv)?:\/\//i.test(mongoUri)) {
      if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
        return;
      }
      throw new Error('MongoDB is required. Set MONGODB_URI or DATABASE_URL to a mongodb:// URI.');
    }

    process.env.MONGODB_URI = mongoUri;
  }

  async onModuleInit(): Promise<void> {
    await this.connect();
    this.serviceLogger.log('Database ready: MongoDB');
  }

  get engine(): Database {
    return this;
  }
}
