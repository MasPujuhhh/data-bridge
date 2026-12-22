import { randomUUID } from 'node:crypto';
import {
  DEFAULT_MIGRATION_BATCH_SIZE,
  MAX_MIGRATION_BATCH_SIZE,
  MigrationPlanError,
  type ColumnSchema,
  type ForeignKeyResolutionRule,
  type MigrationPlan,
  type MigrationPlannerOptions,
  type NormalizedSchema,
  type PaginationStrategy,
  type PrimaryKeyMappingSpec,
  type SchemaMappingConfig,
  type TableMappingRule,
  type TableMigrationStep,
  type TableSchema,
} from '@databridge/contracts';
import { validateMergePolicy } from '@databridge/merge-engine';
import { indexTables, previewSchemaMapping, qualifiedTableName } from '@databridge/schema-engine';
import { buildDependencyGraph } from './dependency-graph.js';

const ID_REWRITING_TRANSFORMS = new Set([
  'generate_uuid',
  'generate_cuid',
  'int_to_uuid',
  'uuid_to_cuid',
]);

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
    (u) =>
      u.columns.length > 0 && u.columns.every((colName) => colMap.get(colName)?.nullable === false),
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
  const blockingErrors = [...preview.issues.filter((i) => i.severity === 'error')];
  const warnings = [...preview.issues.filter((i) => i.severity === 'warning')];

  const dependencyGraph = buildDependencyGraph(source, mapping);

  for (const cycle of dependencyGraph.cycles) {
    blockingErrors.push({
      severity: 'error',
      code: 'CYCLIC_DEPENDENCY_DETECTED',
      table: cycle.tables.join(' -> '),
      message: `Cyclic foreign key dependency detected among tables: ${cycle.tables.join(', ')}.${cycle.breakableViaNullableFk ? ` Suggested deferred nullable FK: ${cycle.suggestedDeferredEdge?.constraintName}.` : ''}`,
    });
  }

  for (const missing of dependencyGraph.missingParentTables) {
    warnings.push({
      severity: 'warning',
      code: 'MISSING_PARENT_TABLE',
      table: missing.childTable,
      message: `Table "${missing.childTable}" has foreign key "${missing.constraintName}" referencing "${missing.parentTable}", which is not included in this migration.`,
    });
  }

  for (const selfRef of dependencyGraph.selfReferences) {
    warnings.push({
      severity: 'warning',
      code: 'SELF_REFERENCING_FK',
      table: selfRef.childTable,
      message: `Table "${selfRef.childTable}" has self-referencing foreign key "${selfRef.constraintName}" (${selfRef.childColumns.join(', ')}). Deferred second-pass update may be required if parent rows appear after child rows.`,
    });
  }

  const srcIndex = indexTables(source);
  const tgtIndex = indexTables(target);

  const ruleBySourceKey = new Map<string, TableMappingRule>();
  const targetKeyBySourceKey = new Map<string, string>();
  for (const rule of mapping.tables) {
    if (rule.ignore) continue;
    const sKey = qualifiedTableName(rule.sourceSchema, rule.sourceTable);
    ruleBySourceKey.set(sKey, rule);
    targetKeyBySourceKey.set(sKey, qualifiedTableName(rule.targetSchema, rule.targetTable));
  }

  const referencedParentTables = new Set<string>(
    dependencyGraph.edges.map((e) => e.parentTable),
  );
  for (const sr of dependencyGraph.selfReferences) {
    referencedParentTables.add(sr.parentTable);
  }

  const steps: TableMigrationStep[] = [];
  let order = 1;

  for (const srcKey of dependencyGraph.orderedTables) {
    const tableRule = ruleBySourceKey.get(srcKey);
    if (!tableRule) continue;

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
    const srcColMap = new Map(srcTable.columns.map((c) => [c.name, c]));
    const targetColumns: string[] = [];
    const targetColumnSchemas: Record<string, ColumnSchema> = {};

    for (const colRule of activeColumnMappings) {
      targetColumns.push(colRule.targetColumn);
      const schema = tgtColMap.get(colRule.targetColumn);
      if (schema) {
        targetColumnSchemas[colRule.targetColumn] = schema;
      }
    }

    // Build primary key mapping spec for ID Mapping Registry
    const sourcePkColumns = srcTable.primaryKey?.columns ?? [];
    const targetPkColumns: string[] = [];
    let pkIsTransformed = false;

    for (const srcPkCol of sourcePkColumns) {
      const pkRule = activeColumnMappings.find(
        (r) => r.sourceColumns.length === 1 && r.sourceColumns[0] === srcPkCol,
      );
      if (pkRule) {
        targetPkColumns.push(pkRule.targetColumn);
        const tCol = tgtColMap.get(pkRule.targetColumn);
        const sCol = srcColMap.get(srcPkCol);
        if (
          (pkRule.transformation && ID_REWRITING_TRANSFORMS.has(pkRule.transformation.type)) ||
          (sCol && tCol && sCol.normalizedType !== tCol.normalizedType)
        ) {
          pkIsTransformed = true;
        }
      }
    }

    const mergePolicy = tableRule.mergePolicy;
    if (mergePolicy) {
      const mergeIssues = validateMergePolicy(tgtTable, mergePolicy);
      for (const issue of mergeIssues) {
        if (issue.severity === 'error') {
          blockingErrors.push(issue);
        } else if (issue.severity === 'warning') {
          warnings.push(issue);
          stepWarnings.push(issue.message);
        }
      }
    }

    const hasActiveMerge = Boolean(mergePolicy && mergePolicy.strategy !== 'none');

    const primaryKeyMapping: PrimaryKeyMappingSpec | undefined =
      sourcePkColumns.length > 0 && targetPkColumns.length === sourcePkColumns.length
        ? {
            sourcePkColumns,
            targetPkColumns,
            registerMapping:
              pkIsTransformed || referencedParentTables.has(srcKey) || hasActiveMerge,
          }
        : undefined;

    // Build foreign key resolution rules for non-self-referencing FKs whose parent is migrated
    const foreignKeyResolutions: ForeignKeyResolutionRule[] = [];
    for (const edge of dependencyGraph.edges) {
      if (edge.childTable !== srcKey) continue;
      if (edge.childColumns.length !== 1) continue;

      const srcFkCol = edge.childColumns[0]!;
      const fkRule = activeColumnMappings.find(
        (r) => r.sourceColumns.length === 1 && r.sourceColumns[0] === srcFkCol,
      );
      const referencedTargetTable = targetKeyBySourceKey.get(edge.parentTable);
      if (!fkRule || !referencedTargetTable) continue;

      foreignKeyResolutions.push({
        constraintName: edge.constraintName,
        sourceColumn: srcFkCol,
        targetColumn: fkRule.targetColumn,
        referencedSourceTable: edge.parentTable,
        referencedTargetTable,
        nullable: edge.nullable,
      });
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
      ...(primaryKeyMapping ? { primaryKeyMapping } : {}),
      ...(foreignKeyResolutions.length > 0 ? { foreignKeyResolutions } : {}),
      ...(mergePolicy ? { mergePolicy } : {}),
      ...(tgtTable.primaryKey?.columns.length
        ? { targetPkColumns: [...tgtTable.primaryKey.columns] }
        : {}),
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
    dependencyGraph,
    blockingErrors,
    warnings,
  };
}
