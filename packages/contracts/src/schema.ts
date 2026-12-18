import type { DatabaseEngine } from './database.js';

export type NormalizedDataType =
  | 'smallint'
  | 'integer'
  | 'bigint'
  | 'decimal'
  | 'float'
  | 'boolean'
  | 'string'
  | 'text'
  | 'uuid'
  | 'date'
  | 'time'
  | 'timestamp'
  | 'timestamptz'
  | 'json'
  | 'binary'
  | 'enum'
  | 'array'
  | 'unknown';

export type ReferentialAction =
  | 'NO ACTION'
  | 'RESTRICT'
  | 'CASCADE'
  | 'SET NULL'
  | 'SET DEFAULT';

export interface ColumnSchema {
  readonly name: string;
  readonly ordinalPosition: number;
  readonly rawType: string;
  readonly normalizedType: NormalizedDataType;
  readonly nullable: boolean;
  readonly defaultValue: string | null;
  readonly isAutoIncrement: boolean;
  readonly maxLength?: number | null;
  readonly numericPrecision?: number | null;
  readonly numericScale?: number | null;
  readonly enumValues?: readonly string[];
}

export interface PrimaryKeySchema {
  readonly name: string | null;
  readonly columns: readonly string[];
}

export interface ForeignKeySchema {
  readonly name: string;
  readonly columns: readonly string[];
  readonly referencedSchema: string;
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
  readonly onDelete: ReferentialAction;
  readonly onUpdate: ReferentialAction;
}

export interface UniqueConstraintSchema {
  readonly name: string;
  readonly columns: readonly string[];
}

export interface IndexSchema {
  readonly name: string;
  readonly columns: readonly string[];
  readonly isUnique: boolean;
  readonly isPrimary: boolean;
  readonly method?: string;
}

export interface TableSchema {
  readonly schema: string;
  readonly name: string;
  readonly columns: readonly ColumnSchema[];
  readonly primaryKey: PrimaryKeySchema | null;
  readonly foreignKeys: readonly ForeignKeySchema[];
  readonly uniqueConstraints: readonly UniqueConstraintSchema[];
  readonly indexes: readonly IndexSchema[];
  readonly estimatedRowCount?: number | null;
}

export interface NormalizedSchema {
  readonly engine: DatabaseEngine;
  readonly databaseName: string;
  readonly serverVersion: string;
  readonly schemas: readonly string[];
  readonly tables: readonly TableSchema[];
  readonly inspectedAt: string;
}

export interface SchemaInspectionOptions {
  /** Restrict inspection to specific schemas (PostgreSQL schemas or MySQL databases). */
  readonly schemas?: readonly string[];
  /** Optional allowlist of table names (unqualified or `schema.table`). */
  readonly includeTables?: readonly string[];
  /** Optional denylist of table names (unqualified or `schema.table`). */
  readonly excludeTables?: readonly string[];
}
