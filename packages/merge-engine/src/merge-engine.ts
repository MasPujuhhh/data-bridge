import {
  canonicalizeId,
  type BatchUpdateItem,
  type ConflictResolutionPolicy,
  type MappingIssue,
  type MergeColumnDiff,
  type MergePreview,
  type MergePreviewItem,
  type RowRecord,
  type TableMergePolicy,
  type TableSchema,
} from '@databridge/contracts';

export type CustomConflictResolver = (
  column: string,
  existingValue: unknown,
  incomingValue: unknown,
) => unknown;

export interface IncomingMergeCandidate {
  readonly rowIndexInBatch: number;
  readonly sourceId: string;
  readonly sourceKey: Readonly<Record<string, unknown>>;
  readonly targetRow: RowRecord;
}

export interface MergeBatchError {
  readonly rowIndexInBatch: number;
  readonly sourceKey: Readonly<Record<string, unknown>>;
  readonly code: 'DUPLICATE_SOURCE_RECORD' | 'AMBIGUOUS_MERGE_MATCH';
  readonly message: string;
}

export interface ResolvedMergeRecord {
  readonly action: 'insert' | 'update' | 'matched_unchanged' | 'skip';
  readonly sourceId: string;
  readonly resolvedTargetId: string;
  readonly matchType: 'inserted' | 'matched' | 'preserved';
  readonly targetRow: RowRecord;
  readonly updateItem?: BatchUpdateItem;
  readonly columnDiffs?: readonly MergeColumnDiff[];
}

export interface BatchMergeEvaluation {
  readonly inserts: readonly ResolvedMergeRecord[];
  readonly updates: readonly ResolvedMergeRecord[];
  readonly matchedUnchanged: readonly ResolvedMergeRecord[];
  readonly skipped: readonly ResolvedMergeRecord[];
  readonly errors: readonly MergeBatchError[];
}

function sameColumnSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((col) => setA.has(col));
}

function isEmptyValue(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === 'string' && val.trim().length === 0) return true;
  return false;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

/**
 * Validates that a TableMergePolicy references valid destination columns and warns
 * if the matching columns are not backed by a primary key or unique constraint/index.
 */
export function validateMergePolicy(
  targetTable: TableSchema,
  policy: TableMergePolicy,
): MappingIssue[] {
  const issues: MappingIssue[] = [];
  const tableLabel = `${targetTable.schema}.${targetTable.name}`;

  if (policy.strategy === 'none') {
    return issues;
  }

  if (policy.matchColumns.length === 0) {
    issues.push({
      severity: 'error',
      code: 'MERGE_MATCH_COLUMNS_EMPTY',
      table: tableLabel,
      message: `Merge strategy "${policy.strategy}" on "${tableLabel}" requires at least one matchColumn.`,
    });
    return issues;
  }

  const colNames = new Set(targetTable.columns.map((c) => c.name));
  for (const col of policy.matchColumns) {
    if (!colNames.has(col)) {
      issues.push({
        severity: 'error',
        code: 'MERGE_MATCH_COLUMN_NOT_FOUND',
        table: tableLabel,
        column: col,
        message: `Merge matchColumn "${col}" does not exist on target table "${tableLabel}".`,
      });
    }
  }

  const backedByPk =
    targetTable.primaryKey !== null &&
    sameColumnSet(targetTable.primaryKey.columns, policy.matchColumns);
  const backedByUnique = targetTable.uniqueConstraints.some((u) =>
    sameColumnSet(u.columns, policy.matchColumns),
  );
  const backedByUniqueIndex = targetTable.indexes.some(
    (idx) => idx.isUnique && sameColumnSet(idx.columns, policy.matchColumns),
  );

  if (!backedByPk && !backedByUnique && !backedByUniqueIndex) {
    issues.push({
      severity: 'warning',
      code: 'MERGE_MATCH_NOT_UNIQUE_INDEXED',
      table: tableLabel,
      column: policy.matchColumns.join(', '),
      message: `Merge match columns (${policy.matchColumns.join(', ')}) on "${tableLabel}" are not backed by a PRIMARY KEY or UNIQUE constraint/index; lookups may be slow or produce ambiguous matches.`,
    });
  }

  return issues;
}

/**
 * Computes a normalized canonical match key for a row under the given TableMergePolicy.
 * Returns `null` if any match column is NULL/undefined (NULL never matches in merge).
 */
export function buildMatchKey(row: RowRecord, policy: TableMergePolicy): string | null {
  if (policy.strategy === 'none' || policy.matchColumns.length === 0) {
    return null;
  }

  const normalizedValues: unknown[] = [];
  for (const col of policy.matchColumns) {
    const raw = row[col];
    if (raw === null || raw === undefined) {
      return null;
    }
    if (typeof raw === 'string') {
      let str = raw;
      if (policy.trimMatchStrings) str = str.trim();
      if (policy.caseInsensitiveMatch) str = str.toLowerCase();
      normalizedValues.push(str);
    } else {
      normalizedValues.push(raw);
    }
  }

  return canonicalizeId(normalizedValues);
}

/**
 * Resolves column-level conflicts between an existing destination row and an incoming
 * source row. Defaults strictly to `'preserve_destination'` so production data is never
 * silently overwritten.
 */
export function resolveRecordConflict(
  existingRow: RowRecord,
  incomingRow: RowRecord,
  targetPkColumns: readonly string[],
  policy: TableMergePolicy,
  customResolver?: CustomConflictResolver,
): {
  readonly changed: boolean;
  readonly setValues: Record<string, unknown>;
  readonly resolvedRow: RowRecord;
  readonly columnDiffs: readonly MergeColumnDiff[];
} {
  const defaultPolicy: ConflictResolutionPolicy =
    policy.conflictPolicy ?? 'preserve_destination';
  const pkSet = new Set(targetPkColumns);
  const setValues: Record<string, unknown> = {};
  const resolvedRow: RowRecord = { ...existingRow };
  const columnDiffs: MergeColumnDiff[] = [];

  for (const [col, incomingVal] of Object.entries(incomingRow)) {
    if (pkSet.has(col)) {
      // Never overwrite destination primary keys on a matched record
      continue;
    }

    const existingVal = existingRow[col];
    const colPolicy: ConflictResolutionPolicy =
      policy.columnPolicies?.[col] ?? defaultPolicy;

    let resolvedVal: unknown;
    switch (colPolicy) {
      case 'preserve_destination':
        resolvedVal = existingVal;
        break;
      case 'overwrite_with_source':
        resolvedVal = incomingVal;
        break;
      case 'update_if_empty':
        resolvedVal = isEmptyValue(existingVal) ? incomingVal : existingVal;
        break;
      case 'custom':
        resolvedVal = customResolver
          ? customResolver(col, existingVal, incomingVal)
          : existingVal;
        break;
    }

    resolvedRow[col] = resolvedVal;

    if (!valuesEqual(existingVal, resolvedVal)) {
      setValues[col] = resolvedVal;
      columnDiffs.push({
        column: col,
        existingValue: existingVal,
        incomingValue: incomingVal,
        resolvedValue: resolvedVal,
        policy: colPolicy,
      });
    }
  }

  return {
    changed: Object.keys(setValues).length > 0,
    setValues,
    resolvedRow,
    columnDiffs,
  };
}

/**
 * Evaluates a batch of incoming rows against existing destination rows fetched by match keys.
 * Enforces duplicate source detection, ambiguous match rejection, existing destination ID reuse,
 * and configurable conflict resolution policies.
 */
export function evaluateBatchMerge(params: {
  readonly table: string;
  readonly candidates: readonly IncomingMergeCandidate[];
  readonly existingTargetRows: readonly RowRecord[];
  readonly targetPkColumns: readonly string[];
  readonly policy: TableMergePolicy;
  readonly seenSourceMatchKeys: Set<string>;
  readonly customResolver?: CustomConflictResolver;
}): BatchMergeEvaluation {
  const {
    table,
    candidates,
    existingTargetRows,
    targetPkColumns,
    policy,
    seenSourceMatchKeys,
    customResolver,
  } = params;

  const missingPolicy = policy.missingRecordPolicy ?? 'insert';
  const rejectDuplicates = policy.rejectDuplicateSource !== false;

  // Index existing destination rows by normalized match key
  const existingByKey = new Map<string, RowRecord[]>();
  for (const row of existingTargetRows) {
    const key = buildMatchKey(row, policy);
    if (key === null) continue;
    const bucket = existingByKey.get(key) ?? [];
    bucket.push(row);
    existingByKey.set(key, bucket);
  }

  const inserts: ResolvedMergeRecord[] = [];
  const updates: ResolvedMergeRecord[] = [];
  const matchedUnchanged: ResolvedMergeRecord[] = [];
  const skipped: ResolvedMergeRecord[] = [];
  const errors: MergeBatchError[] = [];

  for (const candidate of candidates) {
    const matchKey = buildMatchKey(candidate.targetRow, policy);

    if (matchKey !== null && rejectDuplicates) {
      if (seenSourceMatchKeys.has(matchKey)) {
        errors.push({
          rowIndexInBatch: candidate.rowIndexInBatch,
          sourceKey: candidate.sourceKey,
          code: 'DUPLICATE_SOURCE_RECORD',
          message: `Duplicate source record detected on "${table}" for match key (${policy.matchColumns.join(', ')}) = "${matchKey}".`,
        });
        continue;
      }
      seenSourceMatchKeys.add(matchKey);
    }

    const matches = matchKey !== null ? (existingByKey.get(matchKey) ?? []) : [];

    if (matches.length > 1) {
      errors.push({
        rowIndexInBatch: candidate.rowIndexInBatch,
        sourceKey: candidate.sourceKey,
        code: 'AMBIGUOUS_MERGE_MATCH',
        message: `Ambiguous merge match on "${table}": ${matches.length} destination rows matched key (${policy.matchColumns.join(', ')}) = "${matchKey}". Refusing to resolve silently.`,
      });
      continue;
    }

    if (matches.length === 1) {
      const existingRow = matches[0]!;
      const existingTargetId =
        targetPkColumns.length > 0
          ? canonicalizeId(targetPkColumns.map((c) => existingRow[c]))
          : candidate.sourceId;

      const conflict = resolveRecordConflict(
        existingRow,
        candidate.targetRow,
        targetPkColumns,
        policy,
        customResolver,
      );

      if (conflict.changed) {
        const keyValues: Record<string, unknown> = {};
        for (const pkCol of targetPkColumns) {
          keyValues[pkCol] = existingRow[pkCol];
        }
        updates.push({
          action: 'update',
          sourceId: candidate.sourceId,
          resolvedTargetId: existingTargetId,
          matchType: 'matched',
          targetRow: conflict.resolvedRow,
          updateItem: { keyValues, setValues: conflict.setValues },
          columnDiffs: conflict.columnDiffs,
        });
      } else {
        matchedUnchanged.push({
          action: 'matched_unchanged',
          sourceId: candidate.sourceId,
          resolvedTargetId: existingTargetId,
          matchType: 'matched',
          targetRow: existingRow,
          columnDiffs: [],
        });
      }
      continue;
    }

    // No matching record in destination
    if (missingPolicy === 'skip') {
      skipped.push({
        action: 'skip',
        sourceId: candidate.sourceId,
        resolvedTargetId: '',
        matchType: 'preserved',
        targetRow: candidate.targetRow,
      });
      continue;
    }

    const newTargetId =
      targetPkColumns.length > 0
        ? canonicalizeId(targetPkColumns.map((c) => candidate.targetRow[c]))
        : candidate.sourceId;

    inserts.push({
      action: 'insert',
      sourceId: candidate.sourceId,
      resolvedTargetId: newTargetId,
      matchType: candidate.sourceId === newTargetId ? 'preserved' : 'inserted',
      targetRow: candidate.targetRow,
    });
  }

  return { inserts, updates, matchedUnchanged, skipped, errors };
}

/**
 * Builds a complete MergePreview comparing incoming rows against existing target rows
 * before executing any writes.
 */
export function previewMerge(params: {
  readonly table: string;
  readonly incomingRows: readonly RowRecord[];
  readonly existingTargetRows: readonly RowRecord[];
  readonly targetPkColumns: readonly string[];
  readonly policy: TableMergePolicy;
  readonly customResolver?: CustomConflictResolver;
}): MergePreview {
  const candidates: IncomingMergeCandidate[] = params.incomingRows.map((row, idx) => ({
    rowIndexInBatch: idx,
    sourceId:
      params.targetPkColumns.length > 0
        ? canonicalizeId(params.targetPkColumns.map((c) => row[c]))
        : String(idx),
    sourceKey: { rowIndex: idx },
    targetRow: row,
  }));

  const evalResult = evaluateBatchMerge({
    table: params.table,
    candidates,
    existingTargetRows: params.existingTargetRows,
    targetPkColumns: params.targetPkColumns,
    policy: params.policy,
    seenSourceMatchKeys: new Set<string>(),
    customResolver: params.customResolver,
  });

  const items: MergePreviewItem[] = [
    ...evalResult.inserts.map(
      (r): MergePreviewItem => ({
        action: 'insert',
        matchKey: buildMatchKey(r.targetRow, params.policy),
        incomingRow: r.targetRow,
        resolvedRow: r.targetRow,
      }),
    ),
    ...evalResult.updates.map(
      (r): MergePreviewItem => ({
        action: 'update',
        matchKey: buildMatchKey(r.targetRow, params.policy),
        existingTargetId: r.resolvedTargetId,
        incomingRow: r.targetRow,
        resolvedRow: r.targetRow,
        columnDiffs: r.columnDiffs,
      }),
    ),
    ...evalResult.matchedUnchanged.map(
      (r): MergePreviewItem => ({
        action: 'matched_unchanged',
        matchKey: buildMatchKey(r.targetRow, params.policy),
        existingTargetId: r.resolvedTargetId,
        incomingRow: r.targetRow,
        resolvedRow: r.targetRow,
      }),
    ),
    ...evalResult.skipped.map(
      (r): MergePreviewItem => ({
        action: 'skip',
        matchKey: buildMatchKey(r.targetRow, params.policy),
        incomingRow: r.targetRow,
      }),
    ),
    ...evalResult.errors.map(
      (e): MergePreviewItem => ({
        action: 'error',
        matchKey: null,
        incomingRow: params.incomingRows[e.rowIndexInBatch] ?? {},
        errorCode: e.code,
        errorMessage: e.message,
      }),
    ),
  ];

  const duplicateSourceRows = evalResult.errors.filter(
    (e) => e.code === 'DUPLICATE_SOURCE_RECORD',
  ).length;
  const ambiguousMatches = evalResult.errors.filter(
    (e) => e.code === 'AMBIGUOUS_MERGE_MATCH',
  ).length;

  return {
    table: params.table,
    summary: {
      totalSourceRows: params.incomingRows.length,
      toInsert: evalResult.inserts.length,
      toUpdate: evalResult.updates.length,
      matchedUnchanged: evalResult.matchedUnchanged.length,
      toSkip: evalResult.skipped.length,
      duplicateSourceRows,
      ambiguousMatches,
    },
    items,
  };
}
