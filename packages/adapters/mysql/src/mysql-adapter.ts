import {
  createPool,
  type Pool,
  type PoolOptions,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2/promise';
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
  buildMySqlCountRowsSql,
  buildMySqlLookupByKeysChunks,
  buildMySqlReadBatchSql,
  buildMySqlUpdateBatchQueries,
  buildMySqlWriteBatchChunks,
} from './batch-sql.js';
import {
  assembleMySqlTables,
  quoteMySqlIdentifier,
  type MySqlColumnRow,
  type MySqlForeignKeyRow,
  type MySqlStatisticRow,
  type MySqlTableRow,
} from './schema-mapper.js';

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

export class MySqlAdapter implements DatabaseAdapter {
  public readonly engine: 'mysql' | 'mariadb';
  private pool: Pool | null = null;
  private connected = false;
  private readonly queryTimeoutMs: number;

  constructor(private readonly config: DatabaseConnectionConfig) {
    this.engine = config.engine === 'mariadb' ? 'mariadb' : 'mysql';
    this.queryTimeoutMs = config.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
  }

  public isConnected(): boolean {
    return this.connected && this.pool !== null;
  }

  public quoteIdentifier(identifier: string): string {
    return quoteMySqlIdentifier(identifier);
  }

  public async connect(): Promise<void> {
    if (this.connected && this.pool) {
      return;
    }

    const connectTimeoutMs = this.config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;

    const poolOptions: PoolOptions = {
      host: this.config.host,
      port: this.config.port,
      database: this.config.database,
      user: this.config.username,
      password: this.config.password,
      connectionLimit: 4,
      connectTimeout: connectTimeoutMs,
      waitForConnections: true,
      enableKeepAlive: true,
      ...(this.config.ssl === true
        ? { ssl: {} }
        : typeof this.config.ssl === 'object' && this.config.ssl !== null
          ? { ssl: this.config.ssl }
          : {}),
    };

    const pool = createPool(poolOptions);
    try {
      const connection = await pool.getConnection();
      connection.release();
      this.pool = pool;
      this.connected = true;
    } catch (error) {
      await pool.end().catch(() => undefined);
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new ConnectionError(
        `Failed to connect to ${this.engine} at ${this.config.host}:${this.config.port}/${this.config.database}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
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
    const [rows] = await pool.query<RowDataPacket[]>({
      sql,
      values: [...params],
      timeout: this.queryTimeoutMs,
    });
    return rows as unknown as TRow[];
  }

  public async countRows(schema: string, table: string): Promise<number> {
    this.ensurePool();
    try {
      const { sql, params } = buildMySqlCountRowsSql(schema, table);
      const rows = await this.executeReadOnlyQuery<{ total: string | number }>(sql, params);
      return Number(rows[0]?.total ?? 0);
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new BatchIoError(
        `Failed to count rows on ${this.engine} table ${schema}.${table}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    }
  }

  public async readBatch(request: BatchReadRequest): Promise<BatchReadResult> {
    this.ensurePool();
    try {
      const { sql, params } = buildMySqlReadBatchSql(request);
      const rawRows = await this.executeReadOnlyQuery<RowRecord>(sql, params);
      const hasMore = rawRows.length > request.batchSize;
      const rows = hasMore ? rawRows.slice(0, request.batchSize) : rawRows;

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
        `Failed to read batch from ${this.engine} table ${request.schema}.${request.table}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    }
  }

  public async writeBatch(request: BatchWriteRequest): Promise<BatchWriteResult> {
    const pool = this.ensurePool();
    if (request.rows.length === 0) {
      return { rowsWritten: 0 };
    }

    const chunks = buildMySqlWriteBatchChunks(request);
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      let totalWritten = 0;
      for (const chunk of chunks) {
        const [header] = await connection.query<ResultSetHeader>({
          sql: chunk.sql,
          values: [...chunk.params],
          timeout: this.queryTimeoutMs,
        });
        totalWritten += header.affectedRows ?? 0;
      }
      await connection.commit();
      return { rowsWritten: totalWritten };
    } catch (error) {
      await connection.rollback().catch(() => undefined);
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new BatchIoError(
        `Failed to write batch to ${this.engine} table ${request.schema}.${request.table}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    } finally {
      connection.release();
    }
  }

  public async findExistingByKeys(request: BatchLookupRequest): Promise<RowRecord[]> {
    this.ensurePool();
    if (request.keyTuples.length === 0) {
      return [];
    }
    try {
      const chunks = buildMySqlLookupByKeysChunks(request);
      const allRows: RowRecord[] = [];
      for (const chunk of chunks) {
        const rows = await this.executeReadOnlyQuery<RowRecord>(chunk.sql, chunk.params);
        allRows.push(...rows);
      }
      return allRows;
    } catch (error) {
      if (error instanceof BatchIoError) throw error;
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new BatchIoError(
        `Failed to lookup existing keys on ${this.engine} table ${request.schema}.${request.table}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    }
  }

  public async updateBatch(request: BatchUpdateRequest): Promise<BatchUpdateResult> {
    const pool = this.ensurePool();
    const queries = buildMySqlUpdateBatchQueries(request);
    if (queries.length === 0) {
      return { rowsUpdated: 0 };
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      let totalUpdated = 0;
      for (const q of queries) {
        const [header] = await connection.query<ResultSetHeader>({
          sql: q.sql,
          values: [...q.params],
          timeout: this.queryTimeoutMs,
        });
        totalUpdated += header.affectedRows ?? 0;
      }
      await connection.commit();
      return { rowsUpdated: totalUpdated };
    } catch (error) {
      await connection.rollback().catch(() => undefined);
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new BatchIoError(
        `Failed to update batch on ${this.engine} table ${request.schema}.${request.table}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    } finally {
      connection.release();
    }
  }

  public async executeDdlStatements(
    statements: readonly string[],
  ): Promise<{ readonly executedCount: number }> {
    const pool = this.ensurePool();
    if (statements.length === 0) {
      return { executedCount: 0 };
    }
    const connection = await pool.getConnection();
    try {
      let executedCount = 0;
      for (const sql of statements) {
        const trimmed = sql.trim();
        if (!trimmed) continue;
        await connection.query({ sql: trimmed, timeout: this.queryTimeoutMs });
        executedCount++;
      }
      return { executedCount };
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new BatchIoError(
        `Failed to execute DDL on ${this.engine}: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    } finally {
      connection.release();
    }
  }

  public async testConnection(): Promise<ConnectionTestResult> {
    const startedAt = performance.now();
    try {
      const rows = await this.executeReadOnlyQuery<{
        version: string;
        database_name: string | null;
      }>('SELECT VERSION() AS version, DATABASE() AS database_name');
      const row = rows[0];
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
    this.ensurePool();
    try {
      const metaRows = await this.executeReadOnlyQuery<{
        version: string;
        database_name: string | null;
      }>('SELECT VERSION() AS version, DATABASE() AS database_name');
      const meta = metaRows[0];

      const targetSchemas =
        options?.schemas && options.schemas.length > 0
          ? [...options.schemas]
          : [this.config.schema ?? this.config.database];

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

      const inClause = placeholders(targetSchemas.length);

      const tablesSql = `
        SELECT
          TABLE_SCHEMA AS schema_name,
          TABLE_NAME AS table_name,
          TABLE_ROWS AS estimated_row_count
        FROM information_schema.TABLES
        WHERE TABLE_TYPE = 'BASE TABLE'
          AND TABLE_SCHEMA IN (${inClause})
        ORDER BY TABLE_SCHEMA, TABLE_NAME
      `;

      const columnsSql = `
        SELECT
          TABLE_SCHEMA AS schema_name,
          TABLE_NAME AS table_name,
          COLUMN_NAME AS column_name,
          ORDINAL_POSITION AS ordinal_position,
          COLUMN_TYPE AS column_type,
          DATA_TYPE AS data_type,
          IS_NULLABLE AS is_nullable,
          COLUMN_DEFAULT AS column_default,
          EXTRA AS extra,
          CHARACTER_MAXIMUM_LENGTH AS char_max_length,
          NUMERIC_PRECISION AS numeric_precision,
          NUMERIC_SCALE AS numeric_scale
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA IN (${inClause})
        ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION
      `;

      const foreignKeysSql = `
        SELECT
          kcu.TABLE_SCHEMA AS schema_name,
          kcu.TABLE_NAME AS table_name,
          kcu.CONSTRAINT_NAME AS constraint_name,
          kcu.ORDINAL_POSITION AS key_position,
          kcu.COLUMN_NAME AS column_name,
          kcu.REFERENCED_TABLE_SCHEMA AS referenced_schema,
          kcu.REFERENCED_TABLE_NAME AS referenced_table,
          kcu.REFERENCED_COLUMN_NAME AS referenced_column,
          rc.DELETE_RULE AS delete_rule,
          rc.UPDATE_RULE AS update_rule
        FROM information_schema.KEY_COLUMN_USAGE kcu
        JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
          ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
          AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
          AND rc.TABLE_NAME = kcu.TABLE_NAME
        WHERE kcu.TABLE_SCHEMA IN (${inClause})
          AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
        ORDER BY kcu.TABLE_SCHEMA, kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.ORDINAL_POSITION
      `;

      const statisticsSql = `
        SELECT
          TABLE_SCHEMA AS schema_name,
          TABLE_NAME AS table_name,
          INDEX_NAME AS index_name,
          NON_UNIQUE AS non_unique,
          SEQ_IN_INDEX AS seq_in_index,
          COLUMN_NAME AS column_name,
          INDEX_TYPE AS index_type
        FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA IN (${inClause})
        ORDER BY TABLE_SCHEMA, TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX
      `;

      const [tablesRows, columnsRows, foreignKeysRows, statisticsRows] = await Promise.all([
        this.executeReadOnlyQuery<MySqlTableRow>(tablesSql, targetSchemas),
        this.executeReadOnlyQuery<MySqlColumnRow>(columnsSql, targetSchemas),
        this.executeReadOnlyQuery<MySqlForeignKeyRow>(foreignKeysSql, targetSchemas),
        this.executeReadOnlyQuery<MySqlStatisticRow>(statisticsSql, targetSchemas),
      ]);

      const tables = assembleMySqlTables({
        tables: tablesRows,
        columns: columnsRows,
        foreignKeys: foreignKeysRows,
        statistics: statisticsRows,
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
        `${this.engine} schema inspection failed: ${sanitizeErrorMessage(rawMessage, [this.config.password])}`,
        { cause: error },
      );
    }
  }

  private ensurePool(): Pool {
    if (!this.pool || !this.connected) {
      throw new DataBridgeError(
        'ADAPTER_NOT_CONNECTED',
        'MySqlAdapter is not connected. Call connect() before executing operations.',
      );
    }
    return this.pool;
  }
}

export class MySqlAdapterFactory implements AdapterFactory {
  public readonly supportedEngines = ['mysql', 'mariadb'] as const;

  public create(config: DatabaseConnectionConfig): DatabaseAdapter {
    return new MySqlAdapter(config);
  }
}
