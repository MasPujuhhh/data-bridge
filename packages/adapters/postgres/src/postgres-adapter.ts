import { Pool, type PoolConfig } from 'pg';
import {
  BatchIoError,
  ConnectionError,
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_QUERY_TIMEOUT_MS,
  DataBridgeError,
  SchemaInspectionError,
  sanitizeErrorMessage,
  type AdapterFactory,
  type BatchCursor,
  type BatchLookupRequest,
  type BatchReadRequest,
  type BatchReadResult,
  type BatchUpdateRequest,
  type BatchUpdateResult,
  type BatchWriteRequest,
  type BatchWriteResult,
  type ConnectionTestResult,
  type DatabaseAdapter,
  type DatabaseConnectionConfig,
  type NormalizedSchema,
  type RowRecord,
  type SchemaInspectionOptions,
} from '@databridge/contracts';
import {
  buildPgCountRowsSql,
  buildPgLookupByKeysChunks,
  buildPgReadBatchSql,
  buildPgUpdateBatchQueries,
  buildPgWriteBatchChunks,
} from './batch-sql.js';
import {
  assemblePgTables,
  quotePgIdentifier,
  type PgColumnRow,
  type PgConstraintColumnRow,
  type PgForeignKeyRow,
  type PgIndexRow,
  type PgTableRow,
} from './schema-mapper.js';

const LIST_USER_SCHEMAS_SQL = `
SELECT nspname AS schema_name
FROM pg_catalog.pg_namespace
WHERE nspname NOT LIKE 'pg_%'
  AND nspname <> 'information_schema'
ORDER BY nspname
`;

const LIST_TABLES_SQL = `
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS estimated_row_count
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p')
  AND n.nspname = ANY($1::text[])
ORDER BY n.nspname, c.relname
`;

const LIST_COLUMNS_SQL = `
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  a.attname AS column_name,
  a.attnum AS ordinal_position,
  pg_catalog.format_type(a.atttypid, a.atttypmod) AS formatted_type,
  COALESCE(bt.typname, t.typname) AS udt_name,
  COALESCE(bt.typtype, t.typtype) AS type_kind,
  NOT a.attnotnull AS is_nullable,
  pg_catalog.pg_get_expr(ad.adbin, ad.adrelid) AS column_default,
  a.attidentity AS identity_mode,
  CASE
    WHEN COALESCE(bt.typname, t.typname) IN ('varchar', 'bpchar') AND a.atttypmod > 4
      THEN a.atttypmod - 4
    ELSE NULL
  END AS char_max_length,
  CASE
    WHEN COALESCE(bt.typname, t.typname) = 'numeric' AND a.atttypmod > 4
      THEN ((a.atttypmod - 4) >> 16) & 65535
    ELSE NULL
  END AS numeric_precision,
  CASE
    WHEN COALESCE(bt.typname, t.typname) = 'numeric' AND a.atttypmod > 4
      THEN (a.atttypmod - 4) & 65535
    ELSE NULL
  END AS numeric_scale,
  CASE
    WHEN COALESCE(bt.typtype, t.typtype) = 'e' THEN (
      SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder)
      FROM pg_catalog.pg_enum e
      WHERE e.enumtypid = COALESCE(bt.oid, t.oid)
    )
    ELSE NULL
  END AS enum_values
FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_catalog.pg_type bt ON t.typtype = 'd' AND bt.oid = t.typbasetype
LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
WHERE c.relkind IN ('r', 'p')
  AND n.nspname = ANY($1::text[])
  AND a.attnum > 0
  AND NOT a.attisdropped
ORDER BY n.nspname, c.relname, a.attnum
`;

const LIST_PK_AND_UNIQUE_SQL = `
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  con.conname AS constraint_name,
  con.contype AS constraint_type,
  k.ord AS key_position,
  a.attname AS column_name
FROM pg_catalog.pg_constraint con
JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
WHERE con.contype IN ('p', 'u')
  AND c.relkind IN ('r', 'p')
  AND n.nspname = ANY($1::text[])
ORDER BY n.nspname, c.relname, con.conname, k.ord
`;

const LIST_FOREIGN_KEYS_SQL = `
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  con.conname AS constraint_name,
  k.ord AS key_position,
  a.attname AS column_name,
  rn.nspname AS referenced_schema,
  rc.relname AS referenced_table,
  ra.attname AS referenced_column,
  con.confdeltype AS delete_rule,
  con.confupdtype AS update_rule
FROM pg_catalog.pg_constraint con
JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_class rc ON rc.oid = con.confrelid
JOIN pg_catalog.pg_namespace rn ON rn.oid = rc.relnamespace
CROSS JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(attnum, ref_attnum, ord)
JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
JOIN pg_catalog.pg_attribute ra ON ra.attrelid = con.confrelid AND ra.attnum = k.ref_attnum
WHERE con.contype = 'f'
  AND c.relkind IN ('r', 'p')
  AND n.nspname = ANY($1::text[])
ORDER BY n.nspname, c.relname, con.conname, k.ord
`;

const LIST_INDEXES_SQL = `
SELECT
  n.nspname AS schema_name,
  t.relname AS table_name,
  ic.relname AS index_name,
  ix.indisunique AS is_unique,
  ix.indisprimary AS is_primary,
  am.amname AS index_method,
  k.ord AS key_position,
  a.attname AS column_name,
  CASE
    WHEN k.attnum = 0 THEN pg_catalog.pg_get_indexdef(ix.indexrelid, k.ord::int, true)
    ELSE NULL
  END AS expression
FROM pg_catalog.pg_index ix
JOIN pg_catalog.pg_class t ON t.oid = ix.indrelid
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
JOIN pg_catalog.pg_class ic ON ic.oid = ix.indexrelid
JOIN pg_catalog.pg_am am ON am.oid = ic.relam
CROSS JOIN LATERAL unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum AND k.attnum > 0
WHERE t.relkind IN ('r', 'p')
  AND n.nspname = ANY($1::text[])
  AND k.ord <= ix.indnkeyatts
ORDER BY n.nspname, t.relname, ic.relname, k.ord
`;

export class PostgresAdapter implements DatabaseAdapter {
  public readonly engine = 'postgres' as const;
  private pool: Pool | null = null;
  private connected = false;

  constructor(private readonly config: DatabaseConnectionConfig) {}

  public isConnected(): boolean {
    return this.connected && this.pool !== null;
  }

  public quoteIdentifier(identifier: string): string {
    return quotePgIdentifier(identifier);
  }

  public async connect(): Promise<void> {
    if (this.connected && this.pool) {
      return;
    }

    const connectTimeoutMs = this.config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const queryTimeoutMs = this.config.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;

    const poolConfig: PoolConfig = {
      host: this.config.host,
      port: this.config.port,
      database: this.config.database,
      user: this.config.username,
      password: this.config.password,
      max: 4,
      connectionTimeoutMillis: connectTimeoutMs,
      query_timeout: queryTimeoutMs,
      statement_timeout: queryTimeoutMs,
      ...(this.config.ssl !== undefined ? { ssl: this.config.ssl } : {}),
    };

    const pool = new Pool(poolConfig);
    try {
      const client = await pool.connect();
      client.release();
      this.pool = pool;
      this.connected = true;
    } catch (error) {
      await pool.end().catch(() => undefined);
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new ConnectionError(
        `Failed to connect to PostgreSQL at ${this.config.host}:${this.config.port}/${this.config.database}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    }
  }

  public async disconnect(): Promise<void> {
    const pool = this.pool;
    this.pool = null;
    this.connected = false;
    if (pool) {
      await pool.end();
    }
  }

  public async executeReadOnlyQuery<
    TRow extends object = Record<string, unknown>,
  >(sql: string, params: readonly unknown[] = []): Promise<TRow[]> {
    const pool = this.ensurePool();
    const result = await pool.query(sql, [...params]);
    return result.rows as TRow[];
  }

  public async countRows(schema: string, table: string): Promise<number> {
    const pool = this.ensurePool();
    try {
      const { sql, params } = buildPgCountRowsSql(schema, table);
      const result = await pool.query<{ total: string | number }>(sql, [...params]);
      return Number(result.rows[0]?.total ?? 0);
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new BatchIoError(
        `Failed to count rows on PostgreSQL table ${schema}.${table}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    }
  }

  public async readBatch(request: BatchReadRequest): Promise<BatchReadResult> {
    const pool = this.ensurePool();
    try {
      const { sql, params } = buildPgReadBatchSql(request);
      const result = await pool.query<RowRecord>(sql, [...params]);
      const hasMore = result.rows.length > request.batchSize;
      const rows = hasMore ? result.rows.slice(0, request.batchSize) : result.rows;

      let nextCursor: BatchCursor | null = null;
      if (hasMore && rows.length > 0) {
        const strategy = request.cursor?.strategy ?? 'keyset';
        if (strategy === 'keyset') {
          const lastRow = rows[rows.length - 1]!;
          nextCursor = {
            strategy: 'keyset',
            lastKeyValues: request.orderByColumns.map((col) => lastRow[col]),
          };
        } else {
          const currentOffset =
            request.cursor?.strategy === 'offset_fallback' ? request.cursor.offset : 0;
          nextCursor = {
            strategy: 'offset_fallback',
            offset: currentOffset + rows.length,
          };
        }
      }

      return { rows, nextCursor, hasMore };
    } catch (error) {
      if (error instanceof BatchIoError) throw error;
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new BatchIoError(
        `Failed to read batch from PostgreSQL table ${request.schema}.${request.table}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    }
  }

  public async writeBatch(request: BatchWriteRequest): Promise<BatchWriteResult> {
    const pool = this.ensurePool();
    if (request.rows.length === 0) {
      return { rowsWritten: 0 };
    }

    const chunks = buildPgWriteBatchChunks(request);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let totalWritten = 0;
      for (const chunk of chunks) {
        const res = await client.query(chunk.sql, [...chunk.params]);
        totalWritten += res.rowCount ?? 0;
      }
      await client.query('COMMIT');
      return { rowsWritten: totalWritten };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new BatchIoError(
        `Failed to write batch to PostgreSQL table ${request.schema}.${request.table}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    } finally {
      client.release();
    }
  }

  public async findExistingByKeys(request: BatchLookupRequest): Promise<RowRecord[]> {
    const pool = this.ensurePool();
    if (request.keyTuples.length === 0) {
      return [];
    }
    try {
      const chunks = buildPgLookupByKeysChunks(request);
      const allRows: RowRecord[] = [];
      for (const chunk of chunks) {
        const res = await pool.query<RowRecord>(chunk.sql, [...chunk.params]);
        allRows.push(...res.rows);
      }
      return allRows;
    } catch (error) {
      if (error instanceof BatchIoError) throw error;
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new BatchIoError(
        `Failed to lookup existing keys on PostgreSQL table ${request.schema}.${request.table}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    }
  }

  public async updateBatch(request: BatchUpdateRequest): Promise<BatchUpdateResult> {
    const pool = this.ensurePool();
    const queries = buildPgUpdateBatchQueries(request);
    if (queries.length === 0) {
      return { rowsUpdated: 0 };
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let totalUpdated = 0;
      for (const q of queries) {
        const res = await client.query(q.sql, [...q.params]);
        totalUpdated += res.rowCount ?? 0;
      }
      await client.query('COMMIT');
      return { rowsUpdated: totalUpdated };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new BatchIoError(
        `Failed to update batch on PostgreSQL table ${request.schema}.${request.table}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    } finally {
      client.release();
    }
  }

  public async executeDdlStatements(
    statements: readonly string[],
  ): Promise<{ readonly executedCount: number }> {
    const pool = this.ensurePool();
    if (statements.length === 0) {
      return { executedCount: 0 };
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let executedCount = 0;
      for (const sql of statements) {
        const trimmed = sql.trim();
        if (!trimmed) continue;
        await client.query(trimmed);
        executedCount++;
      }
      await client.query('COMMIT');
      return { executedCount };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new BatchIoError(
        `Failed to execute DDL on PostgreSQL: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    } finally {
      client.release();
    }
  }

  public async testConnection(): Promise<ConnectionTestResult> {
    const startedAt = performance.now();
    try {
      const pool = this.ensurePool();
      const result = await pool.query<{ version: string; database_name: string }>(
        'SELECT version() AS version, current_database() AS database_name',
      );
      const row = result.rows[0];
      return {
        ok: true,
        engine: this.engine,
        latencyMs: Math.round(performance.now() - startedAt),
        databaseName: row?.database_name ?? this.config.database,
        serverVersion: row?.version ?? 'unknown',
      };
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        engine: this.engine,
        latencyMs: Math.round(performance.now() - startedAt),
        error: {
          code: 'CONNECTION_ERROR',
          message: sanitizeErrorMessage(rawMessage, [this.config.password]),
        },
      };
    }
  }

  public async inspectSchema(options?: SchemaInspectionOptions): Promise<NormalizedSchema> {
    const pool = this.ensurePool();
    try {
      const metaResult = await pool.query<{ version: string; database_name: string }>(
        'SELECT version() AS version, current_database() AS database_name',
      );
      const meta = metaResult.rows[0];

      let targetSchemas: string[];
      if (options?.schemas && options.schemas.length > 0) {
        targetSchemas = [...options.schemas];
      } else if (this.config.schema) {
        targetSchemas = [this.config.schema];
      } else {
        const schemaResult = await pool.query<{ schema_name: string }>(LIST_USER_SCHEMAS_SQL);
        targetSchemas = schemaResult.rows.map((r) => r.schema_name);
      }

      if (targetSchemas.length === 0) {
        return {
          engine: this.engine,
          databaseName: meta?.database_name ?? this.config.database,
          serverVersion: meta?.version ?? 'unknown',
          schemas: [],
          tables: [],
          inspectedAt: new Date().toISOString(),
        };
      }

      const [tablesRes, columnsRes, constraintsRes, foreignKeysRes, indexesRes] =
        await Promise.all([
          pool.query<PgTableRow>(LIST_TABLES_SQL, [targetSchemas]),
          pool.query<PgColumnRow>(LIST_COLUMNS_SQL, [targetSchemas]),
          pool.query<PgConstraintColumnRow>(LIST_PK_AND_UNIQUE_SQL, [targetSchemas]),
          pool.query<PgForeignKeyRow>(LIST_FOREIGN_KEYS_SQL, [targetSchemas]),
          pool.query<PgIndexRow>(LIST_INDEXES_SQL, [targetSchemas]),
        ]);

      const tables = assemblePgTables({
        tables: tablesRes.rows,
        columns: columnsRes.rows,
        constraints: constraintsRes.rows,
        foreignKeys: foreignKeysRes.rows,
        indexes: indexesRes.rows,
        options,
      });

      return {
        engine: this.engine,
        databaseName: meta?.database_name ?? this.config.database,
        serverVersion: meta?.version ?? 'unknown',
        schemas: targetSchemas,
        tables,
        inspectedAt: new Date().toISOString(),
      };
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new SchemaInspectionError(
        `PostgreSQL schema inspection failed: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    }
  }

  private ensurePool(): Pool {
    if (!this.pool || !this.connected) {
      throw new DataBridgeError(
        'ADAPTER_NOT_CONNECTED',
        'PostgresAdapter is not connected. Call connect() before executing operations.',
      );
    }
    return this.pool;
  }
}

export class PostgresAdapterFactory implements AdapterFactory {
  public readonly supportedEngines = ['postgres'] as const;

  public create(config: DatabaseConnectionConfig): DatabaseAdapter {
    return new PostgresAdapter(config);
  }
}
