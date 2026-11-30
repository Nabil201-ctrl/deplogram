import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

/**
 * Persistence for the migration planner.
 *
 * Rows live in the same MongoDB database as the rest of the platform. The
 * discovery / SSH transfer engine is not part of this service: it only stores
 * the records the UI creates and reads.
 */

export type MigrationSource = {
  host: string;
  port: number;
  username: string;
  authMethod: 'ssh-key' | 'ssh-password';
  label: string | null;
  hostKeyFingerprint: string | null;
  hostKeyFingerprintPending: string | null;
  hostKeyConfirmedAt: string | null;
  resolvedIp: string | null;
};

export type MigrationRecord = {
  id: string;
  name: string | null;
  source: MigrationSource;
  destinationInstanceId: string | null;
  status: string;
  stage: string;
  progress: number;
  selectedApplicationIds: string[];
  selectedDatabaseIds: string[];
  approvedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  verification: { confirmed: boolean; notes: string | null; verifiedAt: string | null };
  cutover: { confirmed: boolean; confirmedAt: string | null; dnsChangedByCustomer: boolean };
  error: null | { stage: string | null; code: string | null; message: string | null; retryable: boolean; at: string | null };
  warnings: string[];
  createdAt: string;
  updatedAt: string;
};

export type MigrationLog = {
  id: string;
  stage: string | null;
  level: string;
  message: string;
  createdAt: string;
};

export type CreateMigrationInput = {
  name?: string;
  sourceHost: string;
  sourcePort?: number;
  username: string;
  authMethod: 'ssh-key' | 'ssh-password';
  password?: string;
  privateKey?: string;
  passphrase?: string;
  destinationInstanceId?: string;
  label?: string;
};

function isoNow(): string {
  return new Date().toISOString();
}

function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

function defaultManifest(record: MigrationRecord) {
  return {
    id: newId('manifest'),
    migrationId: record.id,
    source: record.source,
    runtimes: [],
    applications: [],
    databases: [],
    containers: [],
    volumes: [],
    networking: { proxies: [], domains: [], openPorts: [] },
    cron: [],
    requirements: {},
    compatibility: null,
    aiInsights: null,
    warnings: [],
    discoveredAt: null,
  };
}

@Injectable()
export class MigrationsService {
  private readonly logger = new Logger(MigrationsService.name);

  constructor() {}

  private async coll() {
    const db = DatabaseService.instance;
    if (!db) throw new NotFoundException('Database not available.');
    return db.getCollection('migrations');
  }

  async list(userId: string): Promise<MigrationRecord[]> {
    const coll = await this.coll();
    const docs = await coll.find({ user_id: userId }).sort({ created_at: -1 }).toArray();
    return docs.map((doc: any) => doc.data);
  }

  async get(userId: string, id: string): Promise<MigrationRecord> {
    const coll = await this.coll();
    const doc = await coll.findOne({ id, user_id: userId });
    if (!doc) throw new NotFoundException('Migration not found.');
    return doc.data;
  }

  async create(userId: string, input: CreateMigrationInput): Promise<MigrationRecord> {
    const coll = await this.coll();
    const now = isoNow();
    const record: MigrationRecord = {
      id: newId('mig'),
      name: input.name?.trim() || null,
      source: {
        host: input.sourceHost.trim(),
        port: input.sourcePort ?? 22,
        username: input.username.trim(),
        authMethod: input.authMethod,
        label: input.label?.trim() || null,
        hostKeyFingerprint: null,
        hostKeyFingerprintPending: null,
        hostKeyConfirmedAt: null,
        resolvedIp: null,
      },
      destinationInstanceId: input.destinationInstanceId || null,
      status: 'DRAFT',
      stage: 'draft',
      progress: 0,
      selectedApplicationIds: [],
      selectedDatabaseIds: [],
      approvedAt: null,
      startedAt: null,
      completedAt: null,
      verification: { confirmed: false, notes: null, verifiedAt: null },
      cutover: { confirmed: false, confirmedAt: null, dnsChangedByCustomer: false },
      error: null,
      warnings: [],
      createdAt: now,
      updatedAt: now,
    };
    await coll.insertOne({
      id: record.id,
      user_id: userId,
      name: record.name,
      data: record,
      manifest: null,
      logs: [],
      created_at: now,
      updated_at: now,
    });
    return record;
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const coll = await this.coll();
    const result = await coll.deleteOne({ id, user_id: userId });
    if (result.deletedCount === 0) throw new NotFoundException('Migration not found.');
    return true;
  }

  async manifest(userId: string, id: string) {
    const coll = await this.coll();
    const doc = await coll.findOne({ id, user_id: userId });
    if (!doc) throw new NotFoundException('Migration not found.');
    return doc.manifest ?? defaultManifest(doc.data);
  }

  async logs(userId: string, id: string, limit = 300): Promise<MigrationLog[]> {
    const coll = await this.coll();
    const doc = await coll.findOne({ id, user_id: userId });
    if (!doc) throw new NotFoundException('Migration not found.');
    const logs = (doc.logs as MigrationLog[] | null) ?? [];
    return logs.slice(-Math.max(1, Math.min(1000, limit)));
  }

  async confirmHostKey(userId: string, id: string, fingerprint: string): Promise<MigrationRecord> {
    const record = await this.get(userId, id);
    const now = isoNow();
    record.source.hostKeyFingerprintPending = null;
    record.source.hostKeyFingerprint = fingerprint;
    record.source.hostKeyConfirmedAt = now;
    record.updatedAt = now;
    await this.save(record, userId);
    return record;
  }

  private async save(record: MigrationRecord, userId: string): Promise<void> {
    const coll = await this.coll();
    await coll.updateOne(
      { id: record.id, user_id: userId },
      { $set: { data: record, name: record.name, updated_at: record.updatedAt } },
    );
  }
}
