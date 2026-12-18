import type {
  ConnectionTestResult,
  DatabaseConnectionConfig,
  DatabaseEngine,
} from './database.js';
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
}

export interface AdapterFactory {
  readonly supportedEngines: readonly DatabaseEngine[];
  create(config: DatabaseConnectionConfig): DatabaseAdapter;
}
