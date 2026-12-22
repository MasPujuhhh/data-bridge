import { randomUUID } from 'node:crypto';
import {
  DEFAULT_MIGRATION_BATCH_SIZE,
  MAX_MIGRATION_BATCH_SIZE,
  MigrationPlanError,
  type ColumnSchema,
  type MigrationPlan,
  type MigrationPlannerOptions,
  type NormalizedSchema,
  type PaginationStrategy,
  type SchemaMappingConfig,
  type TableMigrationStep,
  type TableSchema,
} from '@databridge/contracts';
import { indexTables, previewSchemaMapping, qualifiedTableName } from '@databridge/schema-engine';

function selectPaginationStrategy(srcTable: TableSchema): {
  strategy: PaginationStrategy;
  keyColumns: readonly string[];
  warning?: string;
} {
  if (srcTable.primaryKey && srcTable.primaryKey.columns.length > 0) {
    return {
      strategy: 'keyset',
      keyColumns: [...srcTable.primaryKey.columns],
    };
  }

  const colMap = new Map(srcTable.columns.map((c) => [c.name, c]));
  const nonNullUnique = srcTable.uniqueConstraints.find(
    (u) => u.columns.length > 0 && u.columns.every((colName) => colMap.get(colName)?.nullable === false),
  );
  if (nonNullUnique) {
    return {
      strategy: 'keyset',
      keyColumns: [...nonNullUnique.columns],
      warning: `Table "${srcTable.schema}.${srcTable.name}" has no primary key; using NOT NULL unique constraint "${nonNullUnique.name}" for keyset pagination.`,
    };
  }

  const firstCol = srcTable.columns[0];
  if (!firstCol) {
    throw new MigrationPlanError(
      `Source table "${srcTable.schema}.${srcTable.name}" has no columns to paginate.`,
    );
  }

  return {
    strategy: 'offset_fallback',
    keyColumns: [firstCol.name],
    warning: `Table "${srcTable.schema}.${srcTable.name}" has no primary key or non-null unique key; falling back to OFFSET pagination (slower on large tables and sensitive to concurrent writes).`,
  };
}

export function buildMigrationPlan(
  source: NormalizedSchema,
  target: NormalizedSchema,
  mapping: SchemaMappingConfig,
  options: MigrationPlannerOptions = {},
): MigrationPlan {
  const mode = options.mode ?? 'dry-run';
  const batchSize = options.batchSize ?? DEFAULT_MIGRATION_BATCH_SIZE;

  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_MIGRATION_BATCH_SIZE) {
    throw new MigrationPlanError(
      `Invalid batchSize=${String(batchSize)}. Must be an integer between 1 and ${MAX_MIGRATION_BATCH_SIZE}.`,
    );
  }

  const preview = previewSchemaMapping(source, target, mapping);
  const blockingErrors = preview.issues.filter((i) => i.severity === 'error');
  const warnings = [...preview.issues.filter((i) => i.severity === 'warning')];

  const srcIndex = indexTables(source);
  const tgtIndex = indexTables(target);
  const steps: TableMigrationStep[] = [];

  let order = 1;
  for (const tableRule of mapping.tables) {
    if (tableRule.ignore) continue;

    const srcKey = qualifiedTableName(tableRule.sourceSchema, tableRule.sourceTable);
    const tgtKey = qualifiedTableName(tableRule.targetSchema, tableRule.targetTable);
    const srcTable = srcIndex.get(srcKey);
    const tgtTable = tgtIndex.get(tgtKey);
    if (!srcTable || !tgtTable) continue;

    const activeColumnMappings = tableRule.columnMappings.filter((c) => !c.ignore);
    if (activeColumnMappings.length === 0) continue;

    const pagination = selectPaginationStrategy(srcTable);
    const stepWarnings: string[] = [];
    if (pagination.warning) {
      stepWarnings.push(pagination.warning);
      warnings.push({
        severity: 'warning',
        code: 'PAGINATION_FALLBACK',
        table: srcKey,
        message: pagination.warning,
      });
    }

    // Project only needed source columns (key columns + mapped source columns)
    const sourceColsOrdered: string[] = [];
    const seenSrcCols = new Set<string>();
    const addSourceCol = (colName: string) => {
      if (!seenSrcCols.has(colName)) {
        seenSrcCols.add(colName);
        sourceColsOrdered.push(colName);
      }
    };

    for (const keyCol of pagination.keyColumns) {
      addSourceCol(keyCol);
    }
    for (const colRule of activeColumnMappings) {
      for (const sc of colRule.sourceColumns) {
        addSourceCol(sc);
      }
    }

    const tgtColMap = new Map(tgtTable.columns.map((c) => [c.name, c]));
    const targetColumns: string[] = [];
    const targetColumnSchemas: Record<string, ColumnSchema> = {};

    for (const colRule of activeColumnMappings) {
      targetColumns.push(colRule.targetColumn);
      const schema = tgtColMap.get(colRule.targetColumn);
      if (schema) {
        targetColumnSchemas[colRule.targetColumn] = schema;
      }
    }

    steps.push({
      order: order++,
      sourceSchema: tableRule.sourceSchema,
      sourceTable: tableRule.sourceTable,
      targetSchema: tableRule.targetSchema,
      targetTable: tableRule.targetTable,
      paginationStrategy: pagination.strategy,
      keyColumns: pagination.keyColumns,
      sourceColumnsToRead: sourceColsOrdered,
      targetColumns,
      columnMappings: activeColumnMappings,
      targetColumnSchemas,
      estimatedRowCount: srcTable.estimatedRowCount ?? null,
      warnings: stepWarnings,
    });
  }

  return {
    planId: options.planId ?? randomUUID(),
    mode,
    batchSize,
    createdAt: new Date().toISOString(),
    canExecute: blockingErrors.length === 0 && steps.length > 0,
    steps,
    blockingErrors,
    warnings,
  };
}
