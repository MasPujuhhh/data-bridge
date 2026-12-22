import type { BatchCursor, MigrationExecutionMode, MigrationExecutionResult, MigrationPlan } from './migration.js';

export type CheckpointStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface TableCheckpoint {
  readonly migrationId: string;
  readonly tableKey: string;
  readonly status: CheckpointStatus;
  readonly lastCursor: BatchCursor | null;
  readonly batchesProcessed: number;
  readonly rowsRead: number;
  readonly rowsTransformed: number;
  readonly rowsInserted: number;
  readonly rowsMatched: number;
  readonly rowsUpdated: number;
  readonly rowsSkipped: number;
  readonly rowsFailed: number;
  readonly updatedAt: string;
}

export interface CheckpointStore {
  init(): Promise<void>;
  close(): Promise<void>;
  save(checkpoint: TableCheckpoint): Promise<void>;
  load(migrationId: string, tableKey: string): Promise<TableCheckpoint | null>;
  loadAll(migrationId: string): Promise<TableCheckpoint[]>;
  clear(migrationId: string): Promise<void>;
}

export interface BatchRetryOptions {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
}

export type ValidationIssueSeverity = 'error' | 'warning';

export interface ValidationIssue {
  readonly severity: ValidationIssueSeverity;
  readonly code: string;
  readonly table: string;
  readonly column?: string;
  readonly message: string;
  readonly count?: number;
}

export interface TableValidationResult {
  readonly sourceTable: string;
  readonly targetTable: string;
  readonly passed: boolean;
  readonly sourceRowCount: number;
  readonly targetRowCount: number;
  readonly orphanForeignKeyCount: number;
  readonly duplicateGroupCount: number;
  readonly nullabilityViolationCount: number;
  readonly issues: readonly ValidationIssue[];
}

export interface ValidationReport {
  readonly planId: string;
  readonly passed: boolean;
  readonly checkedAt: string;
  readonly tables: readonly TableValidationResult[];
  readonly issues: readonly ValidationIssue[];
  readonly summary: {
    readonly totalTablesChecked: number;
    readonly tablesPassed: number;
    readonly tablesFailed: number;
    readonly totalErrors: number;
    readonly totalWarnings: number;
  };
}

export type MigrationReportVerdict =
  | 'SUCCESS'
  | 'DRY_RUN_PASSED'
  | 'FAILED'
  | 'CANCELLED'
  | 'VALIDATION_FAILED';

export interface MigrationReport {
  readonly reportId: string;
  readonly planId: string;
  readonly mode: MigrationExecutionMode;
  readonly verdict: MigrationReportVerdict;
  readonly generatedAt: string;
  readonly planSummary: {
    readonly batchSize: number;
    readonly totalSteps: number;
    readonly planWarnings: number;
  };
  readonly execution: MigrationExecutionResult;
  readonly validation?: ValidationReport;
  readonly plan?: Pick<MigrationPlan, 'planId' | 'mode' | 'batchSize' | 'createdAt'>;
}
