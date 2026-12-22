import type {
  ConnectionTestResult,
  DatabaseConnectionConfig,
  DatabaseEngine,
} from './database.js';
import type {
  BatchLookupRequest,
  BatchUpdateRequest,
  BatchUpdateResult,
} from './merge.js';
import type {
  BatchReadRequest,
  BatchReadResult,
  BatchWriteRequest,
  BatchWriteResult,
} from './migration.js';
import type { NormalizedSchema, SchemaInspectionOptions } from './schema.js';

export interface DatabaseAdapter {
  readonly engine: DatabaseEngine;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  testConnection(): Promise<ConnectionTestResult>;
  inspectSchema(options?: SchemaInspectionOptions): Promise<NormalizedSchema>;
  quoteIdentifier(identifier: string): string;
  executeReadOnlyQuery<TRow extends object = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<TRow[]>;
  countRows(schema: string, table: string): Promise<number>;
  readBatch(request: BatchReadRequest): Promise<BatchReadResult>;
  writeBatch(request: BatchWriteRequest): Promise<BatchWriteResult>;
  findExistingByKeys(request: BatchLookupRequest): Promise<Record<string, unknown>[]>;
  updateBatch(request: BatchUpdateRequest): Promise<BatchUpdateResult>;
  executeDdlStatements(statements: readonly string[]): Promise<{ readonly executedCount: number }>;
}

export interface AdapterFactory {
  readonly supportedEngines: readonly DatabaseEngine[];
  create(config: DatabaseConnectionConfig): DatabaseAdapter;
}
