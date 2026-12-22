import type {
  ColumnDiff,
  NormalizedSchema,
  SchemaDiff,
  SchemaMappingConfig,
  TableDiff,
  TableSchema,
} from '@databridge/contracts';
import { generateDefaultMapping } from './auto-mapper.js';
import {
  checkTypeCompatibility,
  findMissingEnumValues,
  isLengthTruncated,
} from './type-compatibility.js';

export function qualifiedTableName(schema: string, table: string): string {
  return `${schema}.${table}`;
}

export function indexTables(schema: NormalizedSchema): Map<string, TableSchema> {
  const map = new Map<string, TableSchema>();
  for (const table of schema.tables) {
    map.set(qualifiedTableName(table.schema, table.name), table);
  }
  return map;
}

export function diffSchemas(
  source: NormalizedSchema,
  target: NormalizedSchema,
  mapping?: SchemaMappingConfig,
): SchemaDiff {
  const effectiveMapping = mapping ?? generateDefaultMapping(source, target);
  const srcIndex = indexTables(source);
  const tgtIndex = indexTables(target);

  const matchedSourceKeys = new Set<string>();
  const matchedTargetKeys = new Set<string>();
  const matchedTables: TableDiff[] = [];

  for (const tableRule of effectiveMapping.tables) {
    if (tableRule.ignore) continue;

    const srcKey = qualifiedTableName(tableRule.sourceSchema, tableRule.sourceTable);
    const tgtKey = qualifiedTableName(tableRule.targetSchema, tableRule.targetTable);
    const srcTable = srcIndex.get(srcKey);
    const tgtTable = tgtIndex.get(tgtKey);

    if (!srcTable || !tgtTable) continue;

    matchedSourceKeys.add(srcKey);
    matchedTargetKeys.add(tgtKey);

    const srcColMap = new Map(srcTable.columns.map((c) => [c.name, c]));
    const tgtColMap = new Map(tgtTable.columns.map((c) => [c.name, c]));
    const mappedSourceCols = new Set<string>();
    const mappedTargetCols = new Set<string>();
    const columnDiffs: ColumnDiff[] = [];

    for (const colRule of tableRule.columnMappings) {
      if (colRule.ignore) continue;
      const tgtCol = tgtColMap.get(colRule.targetColumn);
      if (!tgtCol) continue;

      mappedTargetCols.add(tgtCol.name);
      for (const srcColName of colRule.sourceColumns) {
        mappedSourceCols.add(srcColName);
      }

      if (colRule.sourceColumns.length === 1) {
        const srcCol = srcColMap.get(colRule.sourceColumns[0]!);
        if (!srcCol) continue;

        const compatibility = checkTypeCompatibility(srcCol, tgtCol, colRule.transformation);
        columnDiffs.push({
          sourceColumns: [srcCol.name],
          targetColumn: tgtCol.name,
          compatibility,
          nullableChanged: srcCol.nullable !== tgtCol.nullable,
          lengthTruncated: isLengthTruncated(srcCol, tgtCol),
          enumValuesMissingInTarget: findMissingEnumValues(srcCol, tgtCol),
        });
      } else if (colRule.sourceColumns.length > 1) {
        const presentSources = colRule.sourceColumns
          .map((name) => srcColMap.get(name))
          .filter((c): c is NonNullable<typeof c> => c !== undefined);
        const firstSource = presentSources[0];
        if (!firstSource) continue;

        const hasCombiner =
          colRule.transformation?.type === 'custom_expression' ||
          colRule.transformation?.type === 'mapping';

        const compatibility = hasCombiner
          ? {
              status: 'compatible' as const,
              sourceType: firstSource.normalizedType,
              targetType: tgtCol.normalizedType,
              reason: `Combines ${colRule.sourceColumns.length} source columns via "${colRule.transformation!.type}".`,
              warnings:
                colRule.transformation?.type === 'custom_expression'
                  ? ['Verify many-to-one custom expression output via dry-run.']
                  : [],
            }
          : {
              status: 'requires_transform' as const,
              sourceType: firstSource.normalizedType,
              targetType: tgtCol.normalizedType,
              reason:
                'Mapping multiple source columns to one target column requires "custom_expression" or "mapping".',
              recommendedTransforms: ['custom_expression' as const, 'mapping' as const],
              warnings: [],
            };

        columnDiffs.push({
          sourceColumns: [...colRule.sourceColumns],
          targetColumn: tgtCol.name,
          compatibility,
          nullableChanged: presentSources.some((c) => c.nullable) && !tgtCol.nullable,
          lengthTruncated: false,
          enumValuesMissingInTarget: [],
        });
      } else {
        // Generated or default-only column (0 source columns)
        columnDiffs.push({
          sourceColumns: [],
          targetColumn: tgtCol.name,
          compatibility: {
            status: 'compatible',
            sourceType: tgtCol.normalizedType,
            targetType: tgtCol.normalizedType,
            reason: colRule.transformation
              ? `Generated via "${colRule.transformation.type}".`
              : 'Populated via explicit defaultValue.',
            warnings: [],
          },
          nullableChanged: false,
          lengthTruncated: false,
          enumValuesMissingInTarget: [],
        });
      }
    }

    const ignoredSourceSet = new Set(tableRule.ignoredSourceColumns ?? []);
    const sourceOnlyColumns = srcTable.columns
      .map((c) => c.name)
      .filter((name) => !mappedSourceCols.has(name) && !ignoredSourceSet.has(name));
    const targetOnlyColumns = tgtTable.columns
      .map((c) => c.name)
      .filter((name) => !mappedTargetCols.has(name));

    const srcPkCols = srcTable.primaryKey?.columns ?? [];
    const tgtPkCols = tgtTable.primaryKey?.columns ?? [];

    const pkTypeChanged =
      srcPkCols.length !== tgtPkCols.length ||
      srcPkCols.some((srcPkCol, idx) => {
        const tgtPkCol = tgtPkCols[idx];
        const sCol = srcColMap.get(srcPkCol);
        const tCol = tgtPkCol ? tgtColMap.get(tgtPkCol) : undefined;
        return !sCol || !tCol || sCol.normalizedType !== tCol.normalizedType;
      });

    matchedTables.push({
      sourceTable: srcKey,
      targetTable: tgtKey,
      sourceOnlyColumns,
      targetOnlyColumns,
      columnDiffs,
      primaryKeyChanged: pkTypeChanged,
      sourcePrimaryKey: srcPkCols,
      targetPrimaryKey: tgtPkCols,
    });
  }

  const sourceOnlyTables = source.tables
    .map((t) => qualifiedTableName(t.schema, t.name))
    .filter((key) => !matchedSourceKeys.has(key));
  const targetOnlyTables = target.tables
    .map((t) => qualifiedTableName(t.schema, t.name))
    .filter((key) => !matchedTargetKeys.has(key));

  return {
    sourceOnlyTables,
    targetOnlyTables,
    matchedTables,
  };
}
