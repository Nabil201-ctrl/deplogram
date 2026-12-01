import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

import { Database } from './database.js';
import { MongoDatabase } from './mongo-database.js';

/**
 * Nest provider for the canonical Mongo persistence implementation.
 *
 * Keep this as a thin subclass rather than maintaining a second list of
 * forwarding methods: Database is the contract and MongoDatabase implements
 * it. A wrapper with separately-maintained signatures drifted from that
 * contract and broke API compilation.
 */
@Injectable()
export class DatabaseService extends MongoDatabase implements OnModuleInit {
  static instance: DatabaseService | null = null;

  private readonly logger = new Logger(DatabaseService.name);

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
    this.logger.log('Database ready: MongoDB');
  }

  /** Expose the persistence contract for services that need the engine. */
  get engine(): Database {
    return this;
  }
}
