import {
  DataBridgeError,
  MigrationPlanError,
  canonicalizeId,
  type BatchCursor,
  type ColumnSchema,
  type DatabaseAdapter,
  type ForeignKeyResolutionRule,
  type IdMappingEntryInput,
  type IdMappingRecord,
  type IdMappingRegistry,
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
import { InMemoryIdMappingRegistry } from './id-mapping-registry.js';

const DEFAULT_MAX_RECORDED_ERRORS = 100;
const DEFAULT_DRY_RUN_SAMPLE_SIZE = 5;

function coerceResolvedFkValue(
  targetId: string,
  targetColSchema: ColumnSchema | undefined,
): unknown {
  if (
    targetColSchema &&
    (targetColSchema.normalizedType === 'integer' ||
      targetColSchema.normalizedType === 'smallint') &&
    /^-?\d+$/.test(targetId)
  ) {
    const parsed = Number(targetId);
    if (Number.isSafeInteger(parsed)) {
      return parsed;
    }
  }
  return targetId;
}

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

    const planNeedsIdRegistry = plan.steps.some(
      (s) =>
        s.primaryKeyMapping?.registerMapping === true ||
        (s.foreignKeyResolutions?.length ?? 0) > 0,
    );

    let idRegistry: IdMappingRegistry | undefined = options.idMappingRegistry;
    let ownsIdRegistry = false;

    if (planNeedsIdRegistry && !idRegistry) {
      if (plan.mode === 'execute') {
        throw new MigrationPlanError(
          `Migration plan "${plan.planId}" requires a durable IdMappingRegistry in "execute" mode to preserve primary key / foreign key integrity.`,
        );
      }
      // Ephemeral in-memory registry strictly for dry-run simulation
      idRegistry = new InMemoryIdMappingRegistry();
      await idRegistry.init();
      ownsIdRegistry = true;
    }

    const stopOnError = options.stopOnError ?? true;
    const maxRecordedErrors = options.maxRecordedErrors ?? DEFAULT_MAX_RECORDED_ERRORS;
    const dryRunSampleSize = options.dryRunSampleSize ?? DEFAULT_DRY_RUN_SAMPLE_SIZE;

    const startedAt = new Date().toISOString();
    const overallStart = performance.now();
    const tableResults: TableExecutionResult[] = [];
    let overallStatus: 'completed' | 'failed' | 'cancelled' = 'completed';

    try {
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
            idRegistry,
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
    } finally {
      if (ownsIdRegistry && idRegistry) {
        await idRegistry.close();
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
      idRegistry?: IdMappingRegistry;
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

    const fkByTargetCol = new Map<string, ForeignKeyResolutionRule>();
    for (const fk of step.foreignKeyResolutions ?? []) {
      fkByTargetCol.set(fk.targetColumn, fk);
    }

    const pkSpec = step.primaryKeyMapping;
    const singleTargetPkCol =
      pkSpec && pkSpec.targetPkColumns.length === 1 ? pkSpec.targetPkColumns[0] : undefined;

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

      // 1. Batch-prefetch existing PK mappings for idempotent retry/resume ID reuse
      let existingPkMap = new Map<string, IdMappingRecord>();
      if (pkSpec?.registerMapping && config.idRegistry && readResult.rows.length > 0) {
        const batchSourcePkIds = readResult.rows
          .map((row) => canonicalizeId(pkSpec.sourcePkColumns.map((c) => row[c])))
          .filter((id) => id.length > 0);
        if (batchSourcePkIds.length > 0) {
          existingPkMap = await config.idRegistry.lookupBatch(
            plan.planId,
            sourceTableLabel,
            batchSourcePkIds,
          );
        }
      }

      // 2. Batch-prefetch parent FK mappings (zero N+1 lookups)
      const parentFkLookups = new Map<string, Map<string, IdMappingRecord>>();
      if (
        step.foreignKeyResolutions &&
        step.foreignKeyResolutions.length > 0 &&
        config.idRegistry &&
        readResult.rows.length > 0
      ) {
        const idsByParentTable = new Map<string, Set<string>>();
        for (const fk of step.foreignKeyResolutions) {
          const set = idsByParentTable.get(fk.referencedSourceTable) ?? new Set<string>();
          for (const row of readResult.rows) {
            const rawVal = row[fk.sourceColumn];
            if (rawVal !== null && rawVal !== undefined) {
              set.add(canonicalizeId([rawVal]));
            }
          }
          idsByParentTable.set(fk.referencedSourceTable, set);
        }

        for (const [parentTable, idSet] of idsByParentTable) {
          if (idSet.size === 0) {
            parentFkLookups.set(parentTable, new Map());
          } else {
            const map = await config.idRegistry.lookupBatch(
              plan.planId,
              parentTable,
              Array.from(idSet),
            );
            parentFkLookups.set(parentTable, map);
          }
        }
      }

      const transformedBatch: RowRecord[] = [];
      const pendingMappings: IdMappingEntryInput[] = [];
      let stopBatch = false;

      for (let rowIdx = 0; rowIdx < readResult.rows.length; rowIdx++) {
        const sourceRow = readResult.rows[rowIdx]!;
        const sourceKey = extractSourceKey(sourceRow, step.keyColumns);
        const sourcePkCanonical = pkSpec
          ? canonicalizeId(pkSpec.sourcePkColumns.map((c) => sourceRow[c]))
          : '';
        const existingPkMapping = sourcePkCanonical
          ? existingPkMap.get(sourcePkCanonical)
          : undefined;

        const targetRow: RowRecord = {};
        let rowFailed = false;

        for (const colRule of step.columnMappings) {
          const fkRule = fkByTargetCol.get(colRule.targetColumn);
          let transformedValue: unknown;

          if (fkRule) {
            // Foreign key resolution through durable ID Mapping Registry
            const rawFk = sourceRow[fkRule.sourceColumn];
            if (rawFk === null || rawFk === undefined) {
              transformedValue = null;
            } else {
              const canonicalFk = canonicalizeId([rawFk]);
              const parentRecord = parentFkLookups
                .get(fkRule.referencedSourceTable)
                ?.get(canonicalFk);

              if (!parentRecord) {
                rowFailed = true;
                rowsFailed++;
                recordError({
                  table: targetTableLabel,
                  batchIndex,
                  rowIndexInBatch: rowIdx,
                  sourceKey,
                  column: colRule.targetColumn,
                  code: 'MISSING_REFERENCE_ERROR',
                  message: `Missing parent reference for FK "${fkRule.constraintName}": ${fkRule.referencedSourceTable} id "${canonicalFk}" was not found in ID Mapping Registry.`,
                });
                break;
              }

              transformedValue = coerceResolvedFkValue(
                parentRecord.targetId,
                step.targetColumnSchemas[colRule.targetColumn],
              );
            }
          } else {
            const spec: TransformationSpec =
              colRule.transformation ??
              (colRule.sourceColumns.length === 1 &&
              colRule.sourceColumns[0] !== colRule.targetColumn
                ? { type: 'rename_column' }
                : { type: 'identity' });

            const input =
              colRule.sourceColumns.length === 0
                ? undefined
                : colRule.sourceColumns.length === 1
                  ? sourceRow[colRule.sourceColumns[0]!]
                  : colRule.sourceColumns.map((c) => sourceRow[c]);

            const existingTargetId =
              singleTargetPkCol === colRule.targetColumn
                ? existingPkMapping?.targetId
                : undefined;

            try {
              transformedValue = this.registry.apply(spec, input, {
                sourceTable: sourceTableLabel,
                targetTable: targetTableLabel,
                targetColumn: colRule.targetColumn,
                sourceColumns: colRule.sourceColumns,
                sourceRow,
                defaultValue: colRule.defaultValue,
                ...(existingTargetId ? { existingTargetId } : {}),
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

        if (pkSpec?.registerMapping && sourcePkCanonical.length > 0) {
          const targetPkCanonical = canonicalizeId(
            pkSpec.targetPkColumns.map((c) => targetRow[c]),
          );
          if (targetPkCanonical.length > 0) {
            pendingMappings.push({
              sourceTable: sourceTableLabel,
              sourceId: sourcePkCanonical,
              targetTable: targetTableLabel,
              targetId: targetPkCanonical,
              matchType: existingPkMapping
                ? existingPkMapping.matchType
                : sourcePkCanonical === targetPkCanonical
                  ? 'preserved'
                  : 'inserted',
            });
          }
        }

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

          if (pendingMappings.length > 0 && config.idRegistry) {
            await config.idRegistry.registerBatch(plan.planId, pendingMappings);
          }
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
      } else if (plan.mode === 'dry-run' && pendingMappings.length > 0 && config.idRegistry) {
        // Register into dry-run registry so child tables validate FK integrity in the same dry-run
        await config.idRegistry.registerBatch(plan.planId, pendingMappings);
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
