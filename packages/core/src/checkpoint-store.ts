import { DatabaseSync } from 'node:sqlite';
import {
  CheckpointError,
  type BatchCursor,
  type CheckpointStatus,
  type CheckpointStore,
  type TableCheckpoint,
} from '@databridge/contracts';

interface SqliteCheckpointRow {
  migration_id: string;
  table_key: string;
  status: CheckpointStatus;
  last_cursor_json: string | null;
  batches_processed: number;
  rows_read: number;
  rows_transformed: number;
  rows_inserted: number;
  rows_matched: number;
  rows_updated: number;
  rows_skipped: number;
  rows_failed: number;
  updated_at: string;
}

function mapRow(row: SqliteCheckpointRow): TableCheckpoint {
  return {
    migrationId: row.migration_id,
    tableKey: row.table_key,
    status: row.status,
    lastCursor: row.last_cursor_json ? (JSON.parse(row.last_cursor_json) as BatchCursor) : null,
    batchesProcessed: Number(row.batches_processed),
    rowsRead: Number(row.rows_read),
    rowsTransformed: Number(row.rows_transformed),
    rowsInserted: Number(row.rows_inserted),
    rowsMatched: Number(row.rows_matched),
    rowsUpdated: Number(row.rows_updated),
    rowsSkipped: Number(row.rows_skipped),
    rowsFailed: Number(row.rows_failed),
    updatedAt: row.updated_at,
  };
}

/**
 * Durable disk-backed CheckpointStore powered by Node's built-in SQLite engine.
 * Persists per-table cursors and counters after every batch so interrupted migrations
 * can safely resume without re-reading already-processed ranges.
 */
export class SqliteCheckpointStore implements CheckpointStore {
  private db: DatabaseSync | null = null;

  constructor(private readonly filePath: string) {}

  public async init(): Promise<void> {
    if (this.db) return;
    const db = new DatabaseSync(this.filePath);
    if (this.filePath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = NORMAL;');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS migration_checkpoints (
        migration_id      TEXT NOT NULL,
        table_key         TEXT NOT NULL,
        status            TEXT NOT NULL,
        last_cursor_json  TEXT,
        batches_processed INTEGER NOT NULL,
        rows_read         INTEGER NOT NULL,
        rows_transformed  INTEGER NOT NULL,
        rows_inserted     INTEGER NOT NULL,
        rows_matched      INTEGER NOT NULL,
        rows_updated      INTEGER NOT NULL,
        rows_skipped      INTEGER NOT NULL,
        rows_failed       INTEGER NOT NULL,
        updated_at        TEXT NOT NULL,
        PRIMARY KEY (migration_id, table_key)
      );
    `);
    this.db = db;
  }

  public async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  public async save(checkpoint: TableCheckpoint): Promise<void> {
    const db = this.ensureDb();
    const stmt = db.prepare(`
      INSERT INTO migration_checkpoints (
        migration_id, table_key, status, last_cursor_json,
        batches_processed, rows_read, rows_transformed,
        rows_inserted, rows_matched, rows_updated, rows_skipped, rows_failed,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(migration_id, table_key) DO UPDATE SET
        status = excluded.status,
        last_cursor_json = excluded.last_cursor_json,
        batches_processed = excluded.batches_processed,
        rows_read = excluded.rows_read,
        rows_transformed = excluded.rows_transformed,
        rows_inserted = excluded.rows_inserted,
        rows_matched = excluded.rows_matched,
        rows_updated = excluded.rows_updated,
        rows_skipped = excluded.rows_skipped,
        rows_failed = excluded.rows_failed,
        updated_at = excluded.updated_at
    `);
    stmt.run(
      checkpoint.migrationId,
      checkpoint.tableKey,
      checkpoint.status,
      checkpoint.lastCursor ? JSON.stringify(checkpoint.lastCursor) : null,
      checkpoint.batchesProcessed,
      checkpoint.rowsRead,
      checkpoint.rowsTransformed,
      checkpoint.rowsInserted,
      checkpoint.rowsMatched,
      checkpoint.rowsUpdated,
      checkpoint.rowsSkipped,
      checkpoint.rowsFailed,
      checkpoint.updatedAt,
    );
  }

  public async load(migrationId: string, tableKey: string): Promise<TableCheckpoint | null> {
    const db = this.ensureDb();
    const stmt = db.prepare(
      'SELECT * FROM migration_checkpoints WHERE migration_id = ? AND table_key = ?',
    );
    const row = stmt.get(migrationId, tableKey) as unknown as SqliteCheckpointRow | undefined;
    return row ? mapRow(row) : null;
  }

  public async loadAll(migrationId: string): Promise<TableCheckpoint[]> {
    const db = this.ensureDb();
    const stmt = db.prepare(
      'SELECT * FROM migration_checkpoints WHERE migration_id = ? ORDER BY table_key',
    );
    const rows = stmt.all(migrationId) as unknown as SqliteCheckpointRow[];
    return rows.map(mapRow);
  }

  public async clear(migrationId: string): Promise<void> {
    const db = this.ensureDb();
    const stmt = db.prepare('DELETE FROM migration_checkpoints WHERE migration_id = ?');
    stmt.run(migrationId);
  }

  private ensureDb(): DatabaseSync {
    if (!this.db) {
      throw new CheckpointError('SqliteCheckpointStore is not initialized. Call init() before use.');
    }
    return this.db;
  }
}

export class InMemoryCheckpointStore implements CheckpointStore {
  private readonly store = new Map<string, TableCheckpoint>();

  private key(migrationId: string, tableKey: string): string {
    return `${migrationId}\0${tableKey}`;
  }

  public async init(): Promise<void> {
    // No-op
  }

  public async close(): Promise<void> {
    // No-op
  }

  public async save(checkpoint: TableCheckpoint): Promise<void> {
    this.store.set(this.key(checkpoint.migrationId, checkpoint.tableKey), { ...checkpoint });
  }

  public async load(migrationId: string, tableKey: string): Promise<TableCheckpoint | null> {
    return this.store.get(this.key(migrationId, tableKey)) ?? null;
  }

  public async loadAll(migrationId: string): Promise<TableCheckpoint[]> {
    return Array.from(this.store.values()).filter((c) => c.migrationId === migrationId);
  }

  public async clear(migrationId: string): Promise<void> {
    for (const [k, v] of this.store.entries()) {
      if (v.migrationId === migrationId) {
        this.store.delete(k);
      }
    }
  }
}
