import {
  BatchIoError,
  DataBridgeError,
  MigrationPlanError,
  canonicalizeId,
  type BatchCursor,
  type BatchRetryOptions,
  type CheckpointStore,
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
  evaluateBatchMerge,
  type IncomingMergeCandidate,
} from '@databridge/merge-engine';
import {
  createDefaultTransformationRegistry,
  type TransformationRegistry,
} from '@databridge/transformers';
import { InMemoryIdMappingRegistry } from './id-mapping-registry.js';

const DEFAULT_MAX_RECORDED_ERRORS = 100;
const DEFAULT_DRY_RUN_SAMPLE_SIZE = 5;

async function withBatchRetry<T>(
  operation: () => Promise<T>,
  retry?: BatchRetryOptions,
): Promise<T> {
  const maxAttempts = Math.max(1, retry?.maxAttempts ?? 1);
  const baseDelayMs = Math.max(0, retry?.baseDelayMs ?? 100);

  let attempt = 0;
  while (true) {
    attempt++;
    try {
      return await operation();
    } catch (error) {
      const isRetryable = error instanceof BatchIoError;
      if (!isRetryable || attempt >= maxAttempts) {
        throw error;
      }
      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
}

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

/**
 * Serializes JS values cleanly for target JSON/JSONB columns so native DB drivers
 * (especially node-postgres `pg`, which encodes JS Arrays as PostgreSQL array literals `{...}`
 * instead of JSON arrays `[...]`) always receive valid JSON syntax.
 */
function normalizeTargetValueForWrite(
  value: unknown,
  colSchema: ColumnSchema | undefined,
): unknown {
  if (value === null || value === undefined || !colSchema) {
    return value;
  }

  if (colSchema.normalizedType === 'json') {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        try {
          JSON.parse(trimmed);
          return value;
        } catch {
          // Plain string decoded from a JSON string literal (e.g. "hello") — re-encode as JSON string
        }
      }
      return JSON.stringify(value);
    }
    return JSON.stringify(value);
  }

  return value;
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
            checkpointStore: options.checkpointStore,
            resume: options.resume === true,
            batchRetry: options.batchRetry,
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
        rowsInserted: (acc.rowsInserted ?? 0) + (t.rowsInserted ?? 0),
        rowsMatched: (acc.rowsMatched ?? 0) + (t.rowsMatched ?? 0),
        rowsUpdated: (acc.rowsUpdated ?? 0) + (t.rowsUpdated ?? 0),
        rowsSkipped: (acc.rowsSkipped ?? 0) + (t.rowsSkipped ?? 0),
        rowsWouldWrite: acc.rowsWouldWrite + t.rowsWouldWrite,
        rowsFailed: acc.rowsFailed + t.rowsFailed,
      }),
      {
        rowsRead: 0,
        rowsTransformed: 0,
        rowsWritten: 0,
        rowsInserted: 0,
        rowsMatched: 0,
        rowsUpdated: 0,
        rowsSkipped: 0,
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
      checkpointStore?: CheckpointStore;
      resume: boolean;
      batchRetry?: BatchRetryOptions;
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
    let rowsInserted = 0;
    let rowsMatched = 0;
    let rowsUpdated = 0;
    let rowsSkipped = 0;
    let rowsWouldWrite = 0;
    let rowsFailed = 0;
    let status: 'completed' | 'failed' | 'cancelled' = 'completed';

    let cursor: BatchCursor | undefined =
      step.paginationStrategy === 'offset_fallback'
        ? { strategy: 'offset_fallback', offset: 0 }
        : undefined;

    // Load saved checkpoint when resuming
    if (config.resume && config.checkpointStore) {
      const saved = await config.checkpointStore.load(plan.planId, targetTableLabel);
      if (saved) {
        if (saved.status === 'completed') {
          return {
            sourceTable: sourceTableLabel,
            targetTable: targetTableLabel,
            status: 'completed',
            batchesProcessed: saved.batchesProcessed,
            rowsRead: saved.rowsRead,
            rowsTransformed: saved.rowsTransformed,
            rowsWritten: saved.rowsInserted + saved.rowsUpdated,
            rowsInserted: saved.rowsInserted,
            rowsMatched: saved.rowsMatched,
            rowsUpdated: saved.rowsUpdated,
            rowsSkipped: saved.rowsSkipped,
            rowsWouldWrite: saved.rowsInserted + saved.rowsUpdated,
            rowsFailed: saved.rowsFailed,
            durationMs: 0,
            errors: [],
          };
        }
        batchesProcessed = saved.batchesProcessed;
        rowsRead = saved.rowsRead;
        rowsTransformed = saved.rowsTransformed;
        rowsInserted = saved.rowsInserted;
        rowsMatched = saved.rowsMatched;
        rowsUpdated = saved.rowsUpdated;
        rowsSkipped = saved.rowsSkipped;
        rowsWritten = saved.rowsInserted + saved.rowsUpdated;
        rowsWouldWrite = rowsWritten;
        // Reset failed counter on resume since we are retrying from the last committed cursor.
        rowsFailed = 0;
        if (saved.lastCursor) {
          cursor = saved.lastCursor;
        }
      }
    }

    const errors: RowMigrationError[] = [];
    const sampleRows: RowRecord[] = [];
    const seenSourceMatchKeys = new Set<string>();

    const fkByTargetCol = new Map<string, ForeignKeyResolutionRule>();
    for (const fk of step.foreignKeyResolutions ?? []) {
      fkByTargetCol.set(fk.targetColumn, fk);
    }

    const pkSpec = step.primaryKeyMapping;
    const singleTargetPkCol =
      pkSpec && pkSpec.targetPkColumns.length === 1 ? pkSpec.targetPkColumns[0] : undefined;
    const targetPkColumns =
      step.targetPkColumns ?? pkSpec?.targetPkColumns ?? [];
    const mergePolicy =
      step.mergePolicy && step.mergePolicy.strategy !== 'none'
        ? step.mergePolicy
        : undefined;

    let hasMore = true;

    const recordError = (err: RowMigrationError) => {
      if (errors.length < config.maxRecordedErrors) {
        errors.push(err);
      }
    };

    const saveCheckpoint = async (
      checkpointStatus: 'in_progress' | 'completed' | 'failed',
      nextCursor: BatchCursor | null,
      overrides?: Partial<{
        batchesProcessed: number;
        rowsRead: number;
        rowsTransformed: number;
        rowsFailed: number;
      }>,
    ) => {
      if (plan.mode !== 'execute' || !config.checkpointStore) return;
      await config.checkpointStore.save({
        migrationId: plan.planId,
        tableKey: targetTableLabel,
        status: checkpointStatus,
        lastCursor: nextCursor,
        batchesProcessed: overrides?.batchesProcessed ?? batchesProcessed,
        rowsRead: overrides?.rowsRead ?? rowsRead,
        rowsTransformed: overrides?.rowsTransformed ?? rowsTransformed,
        rowsInserted,
        rowsMatched,
        rowsUpdated,
        rowsSkipped,
        rowsFailed: overrides?.rowsFailed ?? rowsFailed,
        updatedAt: new Date().toISOString(),
      });
    };

    while (hasMore) {
      if (config.signal?.aborted) {
        status = 'cancelled';
        break;
      }

      const committedBatchesBefore = batchesProcessed;
      const committedReadBefore = rowsRead;
      const committedTransformedBefore = rowsTransformed;
      const batchIndex = batchesProcessed;
      let readResult;
      try {
        readResult = await withBatchRetry(
          () =>
            sourceAdapter.readBatch({
              schema: step.sourceSchema,
              table: step.sourceTable,
              columns: step.sourceColumnsToRead,
              orderByColumns: step.keyColumns,
              batchSize: plan.batchSize,
              ...(cursor ? { cursor } : {}),
            }),
          config.batchRetry,
        );
      } catch (error) {
        recordError({
          table: targetTableLabel,
          batchIndex,
          rowIndexInBatch: 0,
          code: error instanceof DataBridgeError ? error.code : 'BATCH_IO_ERROR',
          message: error instanceof Error ? error.message : String(error),
        });
        status = 'failed';
        await saveCheckpoint('failed', cursor ?? null);
        break;
      }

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

      const validCandidates: IncomingMergeCandidate[] = [];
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

          targetRow[colRule.targetColumn] = normalizeTargetValueForWrite(
            transformedValue,
            step.targetColumnSchemas[colRule.targetColumn],
          );
        }

        if (rowFailed) {
          if (config.stopOnError) {
            status = 'failed';
            stopBatch = true;
            break;
          }
          continue;
        }

        validCandidates.push({
          rowIndexInBatch: rowIdx,
          sourceId: sourcePkCanonical,
          sourceKey,
          targetRow,
        });
      }

      if (stopBatch) {
        await saveCheckpoint('failed', cursor ?? null);
        break;
      }

      // 3. Merge evaluation OR direct insert path
      let rowsToInsert: RowRecord[] = [];
      let pendingMappings: IdMappingEntryInput[] = [];
      const updateItems: { keyValues: Readonly<Record<string, unknown>>; setValues: Readonly<Record<string, unknown>> }[] = [];

      if (mergePolicy && validCandidates.length > 0) {
        const keyTuples = validCandidates
          .map((c) => mergePolicy.matchColumns.map((col) => c.targetRow[col]))
          .filter((tuple) => tuple.every((v) => v !== null && v !== undefined));

        const selectCols = Array.from(
          new Set([...targetPkColumns, ...mergePolicy.matchColumns, ...step.targetColumns]),
        );

        const existingTargetRows =
          keyTuples.length > 0
            ? await withBatchRetry(
                () =>
                  targetAdapter.findExistingByKeys({
                    schema: step.targetSchema,
                    table: step.targetTable,
                    selectColumns: selectCols,
                    matchColumns: mergePolicy.matchColumns,
                    keyTuples,
                  }),
                config.batchRetry,
              )
            : [];

        const mergeEval = evaluateBatchMerge({
          table: targetTableLabel,
          candidates: validCandidates,
          existingTargetRows,
          targetPkColumns,
          policy: mergePolicy,
          seenSourceMatchKeys,
        });

        for (const mergeErr of mergeEval.errors) {
          rowsFailed++;
          recordError({
            table: targetTableLabel,
            batchIndex,
            rowIndexInBatch: mergeErr.rowIndexInBatch,
            sourceKey: mergeErr.sourceKey,
            code: mergeErr.code,
            message: mergeErr.message,
          });
        }

        if (mergeEval.errors.length > 0 && config.stopOnError) {
          status = 'failed';
          await saveCheckpoint('failed', cursor ?? null);
          break;
        }

        rowsToInsert = mergeEval.inserts.map((r) => r.targetRow);
        for (const u of mergeEval.updates) {
          if (u.updateItem) updateItems.push(u.updateItem);
        }

        rowsTransformed +=
          mergeEval.inserts.length +
          mergeEval.updates.length +
          mergeEval.matchedUnchanged.length +
          mergeEval.skipped.length;
        rowsMatched += mergeEval.updates.length + mergeEval.matchedUnchanged.length;
        rowsSkipped += mergeEval.skipped.length;
        rowsWouldWrite += mergeEval.inserts.length + mergeEval.updates.length;

        if (plan.mode === 'dry-run') {
          rowsInserted += mergeEval.inserts.length;
          rowsUpdated += mergeEval.updates.length;
          for (const rec of [...mergeEval.inserts, ...mergeEval.updates, ...mergeEval.matchedUnchanged]) {
            if (sampleRows.length < config.dryRunSampleSize) {
              sampleRows.push(rec.targetRow);
            }
          }
        }

        if (pkSpec?.registerMapping) {
          for (const rec of [
            ...mergeEval.inserts,
            ...mergeEval.updates,
            ...mergeEval.matchedUnchanged,
          ]) {
            if (rec.sourceId.length > 0 && rec.resolvedTargetId.length > 0) {
              pendingMappings.push({
                sourceTable: sourceTableLabel,
                sourceId: rec.sourceId,
                targetTable: targetTableLabel,
                targetId: rec.resolvedTargetId,
                matchType: rec.matchType,
              });
            }
          }
        }
      } else {
        rowsToInsert = validCandidates.map((c) => c.targetRow);
        rowsTransformed += validCandidates.length;
        rowsWouldWrite += validCandidates.length;

        if (plan.mode === 'dry-run') {
          for (const c of validCandidates) {
            if (sampleRows.length < config.dryRunSampleSize) {
              sampleRows.push(c.targetRow);
            }
          }
        }

        if (pkSpec?.registerMapping) {
          for (const c of validCandidates) {
            if (c.sourceId.length === 0) continue;
            const targetPkCanonical = canonicalizeId(
              pkSpec.targetPkColumns.map((col) => c.targetRow[col]),
            );
            if (targetPkCanonical.length > 0) {
              const existing = existingPkMap.get(c.sourceId);
              pendingMappings.push({
                sourceTable: sourceTableLabel,
                sourceId: c.sourceId,
                targetTable: targetTableLabel,
                targetId: targetPkCanonical,
                matchType: existing
                  ? existing.matchType
                  : c.sourceId === targetPkCanonical
                    ? 'preserved'
                    : 'inserted',
              });
            }
          }
        }
      }

      // 4. Persist writes & register ID mappings
      if (plan.mode === 'execute') {
        try {
          if (rowsToInsert.length > 0) {
            const writeRes = await withBatchRetry(
              () =>
                targetAdapter.writeBatch({
                  schema: step.targetSchema,
                  table: step.targetTable,
                  columns: step.targetColumns,
                  rows: rowsToInsert,
                }),
              config.batchRetry,
            );
            rowsInserted += writeRes.rowsWritten;
            rowsWritten += writeRes.rowsWritten;
          }

          if (updateItems.length > 0) {
            const updateRes = await withBatchRetry(
              () =>
                targetAdapter.updateBatch({
                  schema: step.targetSchema,
                  table: step.targetTable,
                  keyColumns: targetPkColumns,
                  updates: updateItems,
                }),
              config.batchRetry,
            );
            rowsUpdated += updateRes.rowsUpdated;
            rowsWritten += updateRes.rowsUpdated;
          }

          if (pendingMappings.length > 0 && config.idRegistry) {
            await config.idRegistry.registerBatch(plan.planId, pendingMappings);
          }

          await saveCheckpoint('in_progress', readResult.nextCursor);
        } catch (error) {
          rowsFailed += rowsToInsert.length + updateItems.length;
          recordError({
            table: targetTableLabel,
            batchIndex,
            rowIndexInBatch: 0,
            code: error instanceof DataBridgeError ? error.code : 'BATCH_IO_ERROR',
            message: error instanceof Error ? error.message : String(error),
          });
          status = 'failed';
          await saveCheckpoint('failed', cursor ?? null, {
            batchesProcessed: committedBatchesBefore,
            rowsRead: committedReadBefore,
            rowsTransformed: committedTransformedBefore,
          });
          if (config.stopOnError) {
            break;
          }
        }
      } else if (pendingMappings.length > 0 && config.idRegistry) {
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

    if (status === 'completed') {
      await saveCheckpoint('completed', null);
    }

    return {
      sourceTable: sourceTableLabel,
      targetTable: targetTableLabel,
      status,
      batchesProcessed,
      rowsRead,
      rowsTransformed,
      rowsWritten,
      rowsInserted,
      rowsMatched,
      rowsUpdated,
      rowsSkipped,
      rowsWouldWrite,
      rowsFailed,
      durationMs: Math.round(performance.now() - tableStart),
      ...(plan.mode === 'dry-run' ? { sampleRows } : {}),
      errors,
    };
  }
}
