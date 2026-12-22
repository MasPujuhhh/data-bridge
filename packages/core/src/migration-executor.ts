import {
  DataBridgeError,
  MigrationPlanError,
  type BatchCursor,
  type ColumnSchema,
  type DatabaseAdapter,
  type MigrationExecutionOptions,
  type MigrationExecutionResult,
  type MigrationPlan,
  type RowMigrationError,
  type RowRecord,
  type TableExecutionResult,
  type TableMigrationStep,
  type TransformationSpec,
} from '@databridge/contracts';
import {
  createDefaultTransformationRegistry,
  type TransformationRegistry,
} from '@databridge/transformers';

const DEFAULT_MAX_RECORDED_ERRORS = 100;
const DEFAULT_DRY_RUN_SAMPLE_SIZE = 5;

function validateTargetValue(
  value: unknown,
  colSchema: ColumnSchema | undefined,
): { code: string; message: string } | null {
  if (!colSchema) return null;

  if (!colSchema.nullable && (value === null || value === undefined)) {
    return {
      code: 'TARGET_NOT_NULL_VIOLATION',
      message: `Column "${colSchema.name}" does not allow NULL values.`,
    };
  }

  if (value === null || value === undefined) {
    return null;
  }

  if (
    colSchema.normalizedType === 'string' &&
    colSchema.maxLength != null &&
    typeof value === 'string' &&
    value.length > colSchema.maxLength
  ) {
    return {
      code: 'TARGET_LENGTH_EXCEEDED',
      message: `Value length (${value.length}) exceeds target column "${colSchema.name}" maxLength (${colSchema.maxLength}).`,
    };
  }

  if (
    colSchema.normalizedType === 'enum' &&
    colSchema.enumValues &&
    colSchema.enumValues.length > 0 &&
    !colSchema.enumValues.includes(String(value))
  ) {
    return {
      code: 'TARGET_ENUM_VIOLATION',
      message: `Value "${String(value)}" is not allowed by target enum "${colSchema.name}" (${colSchema.enumValues.join(', ')}).`,
    };
  }

  return null;
}

function extractSourceKey(
  row: RowRecord,
  keyColumns: readonly string[],
): Record<string, unknown> {
  const key: Record<string, unknown> = {};
  for (const col of keyColumns) {
    key[col] = row[col];
  }
  return key;
}

export class MigrationExecutor {
  private readonly registry: TransformationRegistry;

  constructor(registry: TransformationRegistry = createDefaultTransformationRegistry()) {
    this.registry = registry;
  }

  public async execute(
    plan: MigrationPlan,
    sourceAdapter: DatabaseAdapter,
    targetAdapter: DatabaseAdapter,
    options: MigrationExecutionOptions = {},
  ): Promise<MigrationExecutionResult> {
    if (!plan.canExecute) {
      throw new MigrationPlanError(
        `Cannot execute migration plan "${plan.planId}": ${plan.blockingErrors.length} blocking error(s) or no executable table steps.`,
        { details: { planId: plan.planId, blockingErrors: plan.blockingErrors.length } },
      );
    }

    const stopOnError = options.stopOnError ?? true;
    const maxRecordedErrors = options.maxRecordedErrors ?? DEFAULT_MAX_RECORDED_ERRORS;
    const dryRunSampleSize = options.dryRunSampleSize ?? DEFAULT_DRY_RUN_SAMPLE_SIZE;

    const startedAt = new Date().toISOString();
    const overallStart = performance.now();
    const tableResults: TableExecutionResult[] = [];
    let overallStatus: 'completed' | 'failed' | 'cancelled' = 'completed';

    for (const step of plan.steps) {
      if (options.signal?.aborted) {
        overallStatus = 'cancelled';
        break;
      }

      const tableResult = await this.executeTableStep(
        plan,
        step,
        sourceAdapter,
        targetAdapter,
        {
          stopOnError,
          maxRecordedErrors,
          dryRunSampleSize,
          signal: options.signal,
          onProgress: options.onProgress,
        },
      );

      tableResults.push(tableResult);

      if (tableResult.status === 'cancelled') {
        overallStatus = 'cancelled';
        break;
      }
      if (tableResult.status === 'failed') {
        overallStatus = 'failed';
        if (stopOnError) {
          break;
        }
      }
    }

    const totals = tableResults.reduce(
      (acc, t) => ({
        rowsRead: acc.rowsRead + t.rowsRead,
        rowsTransformed: acc.rowsTransformed + t.rowsTransformed,
        rowsWritten: acc.rowsWritten + t.rowsWritten,
        rowsWouldWrite: acc.rowsWouldWrite + t.rowsWouldWrite,
        rowsFailed: acc.rowsFailed + t.rowsFailed,
      }),
      {
        rowsRead: 0,
        rowsTransformed: 0,
        rowsWritten: 0,
        rowsWouldWrite: 0,
        rowsFailed: 0,
      },
    );

    if (overallStatus === 'completed' && totals.rowsFailed > 0) {
      overallStatus = 'failed';
    }

    return {
      planId: plan.planId,
      mode: plan.mode,
      status: overallStatus,
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - overallStart),
      tables: tableResults,
      totals,
    };
  }

  private async executeTableStep(
    plan: MigrationPlan,
    step: TableMigrationStep,
    sourceAdapter: DatabaseAdapter,
    targetAdapter: DatabaseAdapter,
    config: {
      stopOnError: boolean;
      maxRecordedErrors: number;
      dryRunSampleSize: number;
      signal?: AbortSignal;
      onProgress?: MigrationExecutionOptions['onProgress'];
    },
  ): Promise<TableExecutionResult> {
    const tableStart = performance.now();
    const sourceTableLabel = `${step.sourceSchema}.${step.sourceTable}`;
    const targetTableLabel = `${step.targetSchema}.${step.targetTable}`;

    let batchesProcessed = 0;
    let rowsRead = 0;
    let rowsTransformed = 0;
    let rowsWritten = 0;
    let rowsWouldWrite = 0;
    let rowsFailed = 0;
    let status: 'completed' | 'failed' | 'cancelled' = 'completed';

    const errors: RowMigrationError[] = [];
    const sampleRows: RowRecord[] = [];

    let cursor: BatchCursor | undefined =
      step.paginationStrategy === 'offset_fallback'
        ? { strategy: 'offset_fallback', offset: 0 }
        : undefined;
    let hasMore = true;

    const recordError = (err: RowMigrationError) => {
      if (errors.length < config.maxRecordedErrors) {
        errors.push(err);
      }
    };

    while (hasMore) {
      if (config.signal?.aborted) {
        status = 'cancelled';
        break;
      }

      const batchIndex = batchesProcessed;
      const readResult = await sourceAdapter.readBatch({
        schema: step.sourceSchema,
        table: step.sourceTable,
        columns: step.sourceColumnsToRead,
        orderByColumns: step.keyColumns,
        batchSize: plan.batchSize,
        ...(cursor ? { cursor } : {}),
      });

      batchesProcessed++;
      rowsRead += readResult.rows.length;

      const transformedBatch: RowRecord[] = [];
      let stopBatch = false;

      for (let rowIdx = 0; rowIdx < readResult.rows.length; rowIdx++) {
        const sourceRow = readResult.rows[rowIdx]!;
        const sourceKey = extractSourceKey(sourceRow, step.keyColumns);
        const targetRow: RowRecord = {};
        let rowFailed = false;

        for (const colRule of step.columnMappings) {
          const spec: TransformationSpec =
            colRule.transformation ??
            (colRule.sourceColumns.length === 1 && colRule.sourceColumns[0] !== colRule.targetColumn
              ? { type: 'rename_column' }
              : { type: 'identity' });

          const input =
            colRule.sourceColumns.length === 0
              ? undefined
              : colRule.sourceColumns.length === 1
                ? sourceRow[colRule.sourceColumns[0]!]
                : colRule.sourceColumns.map((c) => sourceRow[c]);

          let transformedValue: unknown;
          try {
            transformedValue = this.registry.apply(spec, input, {
              sourceTable: sourceTableLabel,
              targetTable: targetTableLabel,
              targetColumn: colRule.targetColumn,
              sourceColumns: colRule.sourceColumns,
              sourceRow,
              defaultValue: colRule.defaultValue,
            });
          } catch (error) {
            rowFailed = true;
            rowsFailed++;
            recordError({
              table: targetTableLabel,
              batchIndex,
              rowIndexInBatch: rowIdx,
              sourceKey,
              column: colRule.targetColumn,
              code: error instanceof DataBridgeError ? error.code : 'TRANSFORMATION_ERROR',
              message: error instanceof Error ? error.message : String(error),
            });
            break;
          }

          const constraintViolation = validateTargetValue(
            transformedValue,
            step.targetColumnSchemas[colRule.targetColumn],
          );
          if (constraintViolation) {
            rowFailed = true;
            rowsFailed++;
            recordError({
              table: targetTableLabel,
              batchIndex,
              rowIndexInBatch: rowIdx,
              sourceKey,
              column: colRule.targetColumn,
              code: constraintViolation.code,
              message: constraintViolation.message,
            });
            break;
          }

          targetRow[colRule.targetColumn] = transformedValue;
        }

        if (rowFailed) {
          if (config.stopOnError) {
            status = 'failed';
            stopBatch = true;
            break;
          }
          continue;
        }

        transformedBatch.push(targetRow);
        rowsTransformed++;
        rowsWouldWrite++;

        if (plan.mode === 'dry-run' && sampleRows.length < config.dryRunSampleSize) {
          sampleRows.push(targetRow);
        }
      }

      if (stopBatch) {
        break;
      }

      if (plan.mode === 'execute' && transformedBatch.length > 0) {
        try {
          const writeRes = await targetAdapter.writeBatch({
            schema: step.targetSchema,
            table: step.targetTable,
            columns: step.targetColumns,
            rows: transformedBatch,
          });
          rowsWritten += writeRes.rowsWritten;
        } catch (error) {
          rowsFailed += transformedBatch.length;
          recordError({
            table: targetTableLabel,
            batchIndex,
            rowIndexInBatch: 0,
            code: error instanceof DataBridgeError ? error.code : 'BATCH_IO_ERROR',
            message: error instanceof Error ? error.message : String(error),
          });
          status = 'failed';
          if (config.stopOnError) {
            break;
          }
        }
      }

      config.onProgress?.({
        planId: plan.planId,
        mode: plan.mode,
        table: targetTableLabel,
        batchIndex,
        rowsReadSoFar: rowsRead,
        rowsWrittenSoFar: rowsWritten,
        rowsFailedSoFar: rowsFailed,
      });

      hasMore = readResult.hasMore;
      cursor = readResult.nextCursor ?? undefined;
    }

    if (status === 'completed' && rowsFailed > 0) {
      status = 'failed';
    }

    return {
      sourceTable: sourceTableLabel,
      targetTable: targetTableLabel,
      status,
      batchesProcessed,
      rowsRead,
      rowsTransformed,
      rowsWritten,
      rowsWouldWrite,
      rowsFailed,
      durationMs: Math.round(performance.now() - tableStart),
      ...(plan.mode === 'dry-run' ? { sampleRows } : {}),
      errors,
    };
  }
}
