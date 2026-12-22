import type {
  DatabaseAdapter,
  MigrationExecutionResult,
  MigrationPlan,
  NormalizedSchema,
  TableSchema,
  TableValidationResult,
  ValidationIssue,
  ValidationReport,
} from '@databridge/contracts';

export interface ValidateMigrationParams {
  readonly plan: MigrationPlan;
  readonly execution: MigrationExecutionResult;
  readonly sourceAdapter: DatabaseAdapter;
  readonly targetAdapter: DatabaseAdapter;
  readonly targetSchema: NormalizedSchema;
}

function quoteQualified(adapter: DatabaseAdapter, schema: string, table: string): string {
  return `${adapter.quoteIdentifier(schema)}.${adapter.quoteIdentifier(table)}`;
}

function findTargetTable(
  schema: NormalizedSchema,
  schemaName: string,
  tableName: string,
): TableSchema | undefined {
  return schema.tables.find((t) => t.schema === schemaName && t.name === tableName);
}

/**
 * Post-migration validation engine.
 * Verifies row counts, execution failure counts, foreign key referential integrity
 * (orphan anti-join), duplicate groups on match/unique keys, and NOT NULL integrity.
 * Never claims success merely because database inserts returned without throwing.
 */
export async function validateMigration(
  params: ValidateMigrationParams,
): Promise<ValidationReport> {
  const { plan, execution, sourceAdapter, targetAdapter, targetSchema } = params;
  const allIssues: ValidationIssue[] = [];
  const tableResults: TableValidationResult[] = [];

  const execByTarget = new Map(execution.tables.map((t) => [t.targetTable, t]));

  for (const step of plan.steps) {
    const sourceLabel = `${step.sourceSchema}.${step.sourceTable}`;
    const targetLabel = `${step.targetSchema}.${step.targetTable}`;
    const tableIssues: ValidationIssue[] = [];
    const execResult = execByTarget.get(targetLabel);

    const sourceRowCount = await sourceAdapter.countRows(step.sourceSchema, step.sourceTable);
    const targetRowCount = await targetAdapter.countRows(step.targetSchema, step.targetTable);

    // 1. Execution error & row count reconciliation
    if (!execResult) {
      tableIssues.push({
        severity: 'error',
        code: 'TABLE_NOT_EXECUTED',
        table: targetLabel,
        message: `Planned table "${targetLabel}" has no execution record.`,
      });
    } else {
      if (execResult.rowsFailed > 0) {
        tableIssues.push({
          severity: 'error',
          code: 'EXECUTION_ROW_ERRORS',
          table: targetLabel,
          count: execResult.rowsFailed,
          message: `${execResult.rowsFailed} row(s) failed transformation or write on "${targetLabel}".`,
        });
      }

      if (execResult.rowsRead !== sourceRowCount) {
        tableIssues.push({
          severity: 'warning',
          code: 'SOURCE_ROW_COUNT_DRIFT',
          table: sourceLabel,
          count: Math.abs(sourceRowCount - execResult.rowsRead),
          message: `Source row count (${sourceRowCount}) differs from rows read during migration (${execResult.rowsRead}); source data may have changed concurrently.`,
        });
      }

      const expectedMinTarget =
        (execResult.rowsInserted ?? execResult.rowsWritten) +
        (execResult.rowsMatched ?? 0);
      if (plan.mode === 'execute' && targetRowCount < expectedMinTarget) {
        tableIssues.push({
          severity: 'error',
          code: 'TARGET_ROW_COUNT_MISMATCH',
          table: targetLabel,
          count: expectedMinTarget - targetRowCount,
          message: `Destination row count (${targetRowCount}) is lower than expected minimum (${expectedMinTarget}) on "${targetLabel}".`,
        });
      }
    }

    const targetTableMeta = findTargetTable(targetSchema, step.targetSchema, step.targetTable);
    const targetQualified = quoteQualified(targetAdapter, step.targetSchema, step.targetTable);

    // 2. Foreign key referential integrity check (anti-join on destination)
    let orphanForeignKeyCount = 0;
    const fkChecks: {
      name: string;
      childCols: readonly string[];
      parentSchema: string;
      parentTable: string;
      parentCols: readonly string[];
    }[] = [];

    if (targetTableMeta && targetTableMeta.foreignKeys.length > 0) {
      for (const fk of targetTableMeta.foreignKeys) {
        fkChecks.push({
          name: fk.name,
          childCols: fk.columns,
          parentSchema: fk.referencedSchema,
          parentTable: fk.referencedTable,
          parentCols: fk.referencedColumns,
        });
      }
    } else if (step.foreignKeyResolutions) {
      for (const fkRes of step.foreignKeyResolutions) {
        const [pSchema, pTable] = fkRes.referencedTargetTable.split('.');
        const parentMeta =
          pSchema && pTable ? findTargetTable(targetSchema, pSchema, pTable) : undefined;
        const parentPk = parentMeta?.primaryKey?.columns[0] ?? 'id';
        if (pSchema && pTable) {
          fkChecks.push({
            name: fkRes.constraintName,
            childCols: [fkRes.targetColumn],
            parentSchema: pSchema,
            parentTable: pTable,
            parentCols: [parentPk],
          });
        }
      }
    }

    for (const fk of fkChecks) {
      const parentQualified = quoteQualified(targetAdapter, fk.parentSchema, fk.parentTable);
      const joinOn = fk.childCols
        .map(
          (col, idx) =>
            `c.${targetAdapter.quoteIdentifier(col)} = p.${targetAdapter.quoteIdentifier(fk.parentCols[idx]!)}`,
        )
        .join(' AND ');
      const childNotNull = fk.childCols
        .map((col) => `c.${targetAdapter.quoteIdentifier(col)} IS NOT NULL`)
        .join(' AND ');
      const parentIsNull = `p.${targetAdapter.quoteIdentifier(fk.parentCols[0]!)} IS NULL`;

      const sql = `SELECT COUNT(*) AS orphan_count FROM ${targetQualified} c LEFT JOIN ${parentQualified} p ON ${joinOn} WHERE ${childNotNull} AND ${parentIsNull}`;
      const rows = await targetAdapter.executeReadOnlyQuery<{ orphan_count: string | number }>(sql);
      const orphans = Number(rows[0]?.orphan_count ?? 0);
      if (orphans > 0) {
        orphanForeignKeyCount += orphans;
        tableIssues.push({
          severity: 'error',
          code: 'ORPHAN_FOREIGN_KEY',
          table: targetLabel,
          column: fk.childCols.join(', '),
          count: orphans,
          message: `Foreign key "${fk.name}" on "${targetLabel}" has ${orphans} orphan reference(s) missing from "${fk.parentSchema}.${fk.parentTable}".`,
        });
      }
    }

    // 3. Duplicate detection on merge match columns & unique constraints
    let duplicateGroupCount = 0;
    const uniqueSets: readonly (readonly string[])[] = [
      ...(step.mergePolicy && step.mergePolicy.strategy !== 'none' && step.mergePolicy.matchColumns.length > 0
        ? [step.mergePolicy.matchColumns]
        : []),
      ...(targetTableMeta?.uniqueConstraints.map((u) => u.columns) ?? []),
    ];

    const seenKeySets = new Set<string>();
    for (const cols of uniqueSets) {
      if (cols.length === 0) continue;
      const sig = cols.join(',');
      if (seenKeySets.has(sig)) continue;
      seenKeySets.add(sig);

      const quotedCols = cols.map((c) => targetAdapter.quoteIdentifier(c)).join(', ');
      const notNullPred = cols
        .map((c) => `${targetAdapter.quoteIdentifier(c)} IS NOT NULL`)
        .join(' AND ');
      const sql = `SELECT COUNT(*) AS dup_groups FROM (SELECT ${quotedCols} FROM ${targetQualified} WHERE ${notNullPred} GROUP BY ${quotedCols} HAVING COUNT(*) > 1) db_dup_check`;
      const rows = await targetAdapter.executeReadOnlyQuery<{ dup_groups: string | number }>(sql);
      const dups = Number(rows[0]?.dup_groups ?? 0);
      if (dups > 0) {
        duplicateGroupCount += dups;
        tableIssues.push({
          severity: 'error',
          code: 'DUPLICATE_TARGET_RECORDS',
          table: targetLabel,
          column: cols.join(', '),
          count: dups,
          message: `Detected ${dups} duplicate group(s) on "${targetLabel}" for columns (${cols.join(', ')}).`,
        });
      }
    }

    // 4. Nullability violation checks on NOT NULL mapped columns
    let nullabilityViolationCount = 0;
    for (const [colName, colSchema] of Object.entries(step.targetColumnSchemas)) {
      if (colSchema.nullable) continue;
      const sql = `SELECT COUNT(*) AS null_count FROM ${targetQualified} WHERE ${targetAdapter.quoteIdentifier(colName)} IS NULL`;
      const rows = await targetAdapter.executeReadOnlyQuery<{ null_count: string | number }>(sql);
      const nulls = Number(rows[0]?.null_count ?? 0);
      if (nulls > 0) {
        nullabilityViolationCount += nulls;
        tableIssues.push({
          severity: 'error',
          code: 'NULLABILITY_VIOLATION',
          table: targetLabel,
          column: colName,
          count: nulls,
          message: `NOT NULL column "${targetLabel}.${colName}" contains ${nulls} NULL value(s).`,
        });
      }
    }

    allIssues.push(...tableIssues);
    const hasTableError = tableIssues.some((i) => i.severity === 'error');
    tableResults.push({
      sourceTable: sourceLabel,
      targetTable: targetLabel,
      passed: !hasTableError,
      sourceRowCount,
      targetRowCount,
      orphanForeignKeyCount,
      duplicateGroupCount,
      nullabilityViolationCount,
      issues: tableIssues,
    });
  }

  const totalErrors = allIssues.filter((i) => i.severity === 'error').length;
  const totalWarnings = allIssues.filter((i) => i.severity === 'warning').length;
  const tablesPassed = tableResults.filter((t) => t.passed).length;

  return {
    planId: plan.planId,
    passed: totalErrors === 0,
    checkedAt: new Date().toISOString(),
    tables: tableResults,
    issues: allIssues,
    summary: {
      totalTablesChecked: tableResults.length,
      tablesPassed,
      tablesFailed: tableResults.length - tablesPassed,
      totalErrors,
      totalWarnings,
    },
  };
}
