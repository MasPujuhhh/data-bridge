import { DatabaseSync } from 'node:sqlite';
import {
  IdentityMappingError,
  type IdMappingEntryInput,
  type IdMappingRecord,
  type IdMappingRegistry,
  type IdMatchType,
} from '@databridge/contracts';

const LOOKUP_CHUNK_SIZE = 500;

interface SqliteMappingRow {
  migration_id: string;
  source_table: string;
  source_id: string;
  target_table: string;
  target_id: string;
  match_type: IdMatchType;
  created_at: string;
}

/**
 * Durable, disk-backed ID Mapping Registry powered by Node's built-in SQLite engine.
 * Designed for large datasets: never keeps millions of ID mappings in JS heap memory,
 * enforces uniqueness per (migration_id, source_table, source_id), supports idempotent
 * retry/resume, and executes chunked batch lookups.
 */
export class SqliteIdMappingRegistry implements IdMappingRegistry {
  private db: DatabaseSync | null = null;

  /**
   * @param filePath Path to SQLite file on disk, or `':memory:'` for ephemeral tests.
   */
  constructor(private readonly filePath: string) {}

  public async init(): Promise<void> {
    if (this.db) return;

    const db = new DatabaseSync(this.filePath);
    if (this.filePath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = NORMAL;');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS migration_id_mappings (
        migration_id TEXT NOT NULL,
        source_table TEXT NOT NULL,
        source_id    TEXT NOT NULL,
        target_table TEXT NOT NULL,
        target_id    TEXT NOT NULL,
        match_type   TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        PRIMARY KEY (migration_id, source_table, source_id)
      );
      CREATE INDEX IF NOT EXISTS idx_migration_id_mappings_target
        ON migration_id_mappings (migration_id, target_table, target_id);
    `);
    this.db = db;
  }

  public async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  public async registerBatch(
    migrationId: string,
    entries: readonly IdMappingEntryInput[],
  ): Promise<void> {
    if (entries.length === 0) return;
    const db = this.ensureDb();

    const insertStmt = db.prepare(`
      INSERT INTO migration_id_mappings (
        migration_id, source_table, source_id, target_table, target_id, match_type, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(migration_id, source_table, source_id) DO NOTHING
    `);

    const selectExistingStmt = db.prepare(`
      SELECT target_table, target_id
      FROM migration_id_mappings
      WHERE migration_id = ? AND source_table = ? AND source_id = ?
    `);

    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const entry of entries) {
        const res = insertStmt.run(
          migrationId,
          entry.sourceTable,
          entry.sourceId,
          entry.targetTable,
          entry.targetId,
          entry.matchType,
          now,
        );

        if (res.changes === 0) {
          const existing = selectExistingStmt.get(
            migrationId,
            entry.sourceTable,
            entry.sourceId,
          ) as { target_table: string; target_id: string } | undefined;

          if (
            !existing ||
            existing.target_id !== entry.targetId ||
            existing.target_table !== entry.targetTable
          ) {
            throw new IdentityMappingError(
              `Conflicting ID mapping for (${entry.sourceTable}, sourceId="${entry.sourceId}"): existing target (${existing?.target_table}, "${existing?.target_id}") != new target (${entry.targetTable}, "${entry.targetId}").`,
            );
          }
        }
      }
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure when transaction is already rolled back
      }
      throw error;
    }
  }

  public async lookupBatch(
    migrationId: string,
    sourceTable: string,
    sourceIds: readonly string[],
  ): Promise<Map<string, IdMappingRecord>> {
    const result = new Map<string, IdMappingRecord>();
    if (sourceIds.length === 0) return result;
    const db = this.ensureDb();

    const uniqueIds = Array.from(new Set(sourceIds));
    for (let i = 0; i < uniqueIds.length; i += LOOKUP_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(i, i + LOOKUP_CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      const stmt = db.prepare(`
        SELECT migration_id, source_table, source_id, target_table, target_id, match_type, created_at
        FROM migration_id_mappings
        WHERE migration_id = ? AND source_table = ? AND source_id IN (${placeholders})
      `);
      const rows = stmt.all(migrationId, sourceTable, ...chunk) as unknown as SqliteMappingRow[];
      for (const row of rows) {
        result.set(row.source_id, {
          migrationId: row.migration_id,
          sourceTable: row.source_table,
          sourceId: row.source_id,
          targetTable: row.target_table,
          targetId: row.target_id,
          matchType: row.match_type,
          createdAt: row.created_at,
        });
      }
    }

    return result;
  }

  public async lookupOne(
    migrationId: string,
    sourceTable: string,
    sourceId: string,
  ): Promise<IdMappingRecord | null> {
    const map = await this.lookupBatch(migrationId, sourceTable, [sourceId]);
    return map.get(sourceId) ?? null;
  }

  public async countByMigration(migrationId: string, sourceTable?: string): Promise<number> {
    const db = this.ensureDb();
    if (sourceTable) {
      const stmt = db.prepare(
        'SELECT COUNT(*) AS total FROM migration_id_mappings WHERE migration_id = ? AND source_table = ?',
      );
      const row = stmt.get(migrationId, sourceTable) as { total: number } | undefined;
      return Number(row?.total ?? 0);
    }
    const stmt = db.prepare(
      'SELECT COUNT(*) AS total FROM migration_id_mappings WHERE migration_id = ?',
    );
    const row = stmt.get(migrationId) as { total: number } | undefined;
    return Number(row?.total ?? 0);
  }

  private ensureDb(): DatabaseSync {
    if (!this.db) {
      throw new IdentityMappingError(
        'SqliteIdMappingRegistry is not initialized. Call init() before use.',
      );
    }
    return this.db;
  }
}

/**
 * Lightweight in-memory ID Mapping Registry intended strictly for unit tests
 * and small dry-run simulations. Production migrations must use SqliteIdMappingRegistry
 * or another durable backing store.
 */
export class InMemoryIdMappingRegistry implements IdMappingRegistry {
  private readonly store = new Map<string, IdMappingRecord>();

  private key(migrationId: string, sourceTable: string, sourceId: string): string {
    return `${migrationId}\0${sourceTable}\0${sourceId}`;
  }

  public async init(): Promise<void> {
    // No-op
  }

  public async close(): Promise<void> {
    // No-op
  }

  public async registerBatch(
    migrationId: string,
    entries: readonly IdMappingEntryInput[],
  ): Promise<void> {
    // Validate atomically before mutating
    const pending = new Map<string, IdMappingRecord>();
    const now = new Date().toISOString();

    for (const entry of entries) {
      const k = this.key(migrationId, entry.sourceTable, entry.sourceId);
      const existing = pending.get(k) ?? this.store.get(k);
      if (existing) {
        if (existing.targetId !== entry.targetId || existing.targetTable !== entry.targetTable) {
          throw new IdentityMappingError(
            `Conflicting ID mapping for (${entry.sourceTable}, sourceId="${entry.sourceId}"): existing target (${existing.targetTable}, "${existing.targetId}") != new target (${entry.targetTable}, "${entry.targetId}").`,
          );
        }
        continue;
      }

      pending.set(k, {
        migrationId,
        sourceTable: entry.sourceTable,
        sourceId: entry.sourceId,
        targetTable: entry.targetTable,
        targetId: entry.targetId,
        matchType: entry.matchType,
        createdAt: now,
      });
    }

    for (const [k, rec] of pending) {
      this.store.set(k, rec);
    }
  }

  public async lookupBatch(
    migrationId: string,
    sourceTable: string,
    sourceIds: readonly string[],
  ): Promise<Map<string, IdMappingRecord>> {
    const result = new Map<string, IdMappingRecord>();
    for (const sourceId of sourceIds) {
      const rec = this.store.get(this.key(migrationId, sourceTable, sourceId));
      if (rec) {
        result.set(sourceId, rec);
      }
    }
    return result;
  }

  public async lookupOne(
    migrationId: string,
    sourceTable: string,
    sourceId: string,
  ): Promise<IdMappingRecord | null> {
    return this.store.get(this.key(migrationId, sourceTable, sourceId)) ?? null;
  }

  public async countByMigration(migrationId: string, sourceTable?: string): Promise<number> {
    let count = 0;
    for (const rec of this.store.values()) {
      if (rec.migrationId !== migrationId) continue;
      if (sourceTable && rec.sourceTable !== sourceTable) continue;
      count++;
    }
    return count;
  }
}
