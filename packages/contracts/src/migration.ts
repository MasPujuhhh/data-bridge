import type {
  DependencyGraphResult,
  ForeignKeyResolutionRule,
  IdMappingRegistry,
  PrimaryKeyMappingSpec,
} from './identity.js';
import type { ColumnMappingRule, MappingIssue } from './mapping.js';
import type { TableMergePolicy } from './merge.js';
import type { BatchRetryOptions, CheckpointStore } from './production.js';
import type { ColumnSchema } from './schema.js';

export type RowRecord = Record<string, unknown>;

export type PaginationStrategy = 'keyset' | 'offset_fallback';

export type BatchCursor =
  | {
      readonly strategy: 'keyset';
      readonly lastKeyValues: readonly unknown[];
    }
  | {
      readonly strategy: 'offset_fallback';
      readonly offset: number;
    };

export interface BatchReadRequest {
  readonly schema: string;
  readonly table: string;
  readonly columns: readonly string[];
  readonly orderByColumns: readonly string[];
  readonly batchSize: number;
  readonly cursor?: BatchCursor;
}

export interface BatchReadResult {
  readonly rows: readonly RowRecord[];
  readonly nextCursor: BatchCursor | null;
  readonly hasMore: boolean;
}

export interface BatchWriteRequest {
  readonly schema: string;
  readonly table: string;
  readonly columns: readonly string[];
  readonly rows: readonly RowRecord[];
}

export interface BatchWriteResult {
  readonly rowsWritten: number;
}

export type MigrationExecutionMode = 'dry-run' | 'execute';

export const DEFAULT_MIGRATION_BATCH_SIZE = 500;
export const MAX_MIGRATION_BATCH_SIZE = 10_000;

export interface MigrationPlannerOptions {
  /** Defaults to `'dry-run'` per safety-first execution policy. */
  readonly mode?: MigrationExecutionMode;
  readonly batchSize?: number;
  readonly planId?: string;
}

export interface TableMigrationStep {
  readonly order: number;
  readonly sourceSchema: string;
  readonly sourceTable: string;
  readonly targetSchema: string;
  readonly targetTable: string;
  readonly paginationStrategy: PaginationStrategy;
  readonly keyColumns: readonly string[];
  readonly sourceColumnsToRead: readonly string[];
  readonly targetColumns: readonly string[];
  readonly columnMappings: readonly ColumnMappingRule[];
  readonly targetColumnSchemas: Readonly<Record<string, ColumnSchema>>;
  readonly primaryKeyMapping?: PrimaryKeyMappingSpec;
  readonly foreignKeyResolutions?: readonly ForeignKeyResolutionRule[];
  readonly mergePolicy?: TableMergePolicy;
  readonly targetPkColumns?: readonly string[];
  readonly estimatedRowCount: number | null;
  readonly warnings: readonly string[];
}

export interface MigrationPlan {
  readonly planId: string;
  readonly mode: MigrationExecutionMode;
  readonly batchSize: number;
  readonly createdAt: string;
  readonly canExecute: boolean;
  readonly steps: readonly TableMigrationStep[];
  readonly dependencyGraph?: DependencyGraphResult;
  readonly blockingErrors: readonly MappingIssue[];
  readonly warnings: readonly MappingIssue[];
}

export interface RowMigrationError {
  readonly table: string;
  readonly batchIndex: number;
  readonly rowIndexInBatch: number;
  readonly sourceKey?: Readonly<Record<string, unknown>>;
  readonly column?: string;
  readonly code: string;
  readonly message: string;
}

export interface TableExecutionResult {
  readonly sourceTable: string;
  readonly targetTable: string;
  readonly status: 'completed' | 'failed' | 'cancelled';
  readonly batchesProcessed: number;
  readonly rowsRead: number;
  readonly rowsTransformed: number;
  readonly rowsWritten: number;
  readonly rowsInserted?: number;
  readonly rowsMatched?: number;
  readonly rowsUpdated?: number;
  readonly rowsSkipped?: number;
  readonly rowsWouldWrite: number;
  readonly rowsFailed: number;
  readonly durationMs: number;
  readonly sampleRows?: readonly RowRecord[];
  readonly errors: readonly RowMigrationError[];
}

export interface MigrationProgressEvent {
  readonly planId: string;
  readonly mode: MigrationExecutionMode;
  readonly table: string;
  readonly batchIndex: number;
  readonly rowsReadSoFar: number;
  readonly rowsWrittenSoFar: number;
  readonly rowsFailedSoFar: number;
}

export interface MigrationExecutionOptions {
  /** Stop immediately on the first failed row or batch (default: `true`). */
  readonly stopOnError?: boolean;
  /** Maximum number of per-row errors retained in the result (default: `100`). */
  readonly maxRecordedErrors?: number;
  /** Maximum number of transformed sample rows captured per table in dry-run mode (default: `5`). */
  readonly dryRunSampleSize?: number;
  /** Durable ID Mapping Registry required for PK identity transformations and FK resolution in execute mode. */
  readonly idMappingRegistry?: IdMappingRegistry;
  /** Optional durable CheckpointStore for saving batch progress and resuming interrupted migrations. */
  readonly checkpointStore?: CheckpointStore;
  /** Resume from saved checkpoints in `checkpointStore` when `true`. */
  readonly resume?: boolean;
  /** Retry policy for transient batch I/O failures. */
  readonly batchRetry?: BatchRetryOptions;
  readonly signal?: AbortSignal;
  readonly onProgress?: (event: MigrationProgressEvent) => void;
}

export interface MigrationExecutionTotals {
  readonly rowsRead: number;
  readonly rowsTransformed: number;
  readonly rowsWritten: number;
  readonly rowsInserted?: number;
  readonly rowsMatched?: number;
  readonly rowsUpdated?: number;
  readonly rowsSkipped?: number;
  readonly rowsWouldWrite: number;
  readonly rowsFailed: number;
}

export interface MigrationExecutionResult {
  readonly planId: string;
  readonly mode: MigrationExecutionMode;
  readonly status: 'completed' | 'failed' | 'cancelled';
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly tables: readonly TableExecutionResult[];
  readonly totals: MigrationExecutionTotals;
}
