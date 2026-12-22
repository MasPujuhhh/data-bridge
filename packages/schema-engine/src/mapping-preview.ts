import type {
  ColumnMappingKind,
  ColumnMappingPreview,
  MappingIssue,
  MappingPreview,
  NormalizedSchema,
  SchemaMappingConfig,
  TableMappingPreview,
  TransformationSpec,
  TypeCompatibilityResult,
} from '@databridge/contracts';
import { diffSchemas, indexTables, qualifiedTableName } from './schema-diff.js';
import { checkTypeCompatibility, findMissingEnumValues } from './type-compatibility.js';

const GENERATOR_TRANSFORMS = new Set(['generate_uuid', 'generate_cuid']);
const COMBINER_TRANSFORMS = new Set(['custom_expression', 'mapping']);
const ID_REWRITING_TRANSFORMS = new Set([
  'generate_uuid',
  'generate_cuid',
  'int_to_uuid',
  'uuid_to_cuid',
]);

function isIgnoredSourceTable(
  schema: string,
  table: string,
  ignored?: readonly string[],
): boolean {
  if (!ignored || ignored.length === 0) return false;
  const qualified = qualifiedTableName(schema, table);
  return ignored.some((item) => item === table || item === qualified);
}

export function previewSchemaMapping(
  source: NormalizedSchema,
  target: NormalizedSchema,
  mapping: SchemaMappingConfig,
): MappingPreview {
  const srcIndex = indexTables(source);
  const tgtIndex = indexTables(target);
  const issues: MappingIssue[] = [];
  const tablePreviews: TableMappingPreview[] = [];

  const seenTargetTables = new Set<string>();
  let mappedTablesCount = 0;
  let ignoredTablesCount = 0;
  let totalMappedColumns = 0;

  // Pre-index target PK types for mapped tables so child FK columns referencing a transformed
  // parent PK (e.g. users.id INT -> UUID) are recognized as bridged by the ID Mapping Registry.
  const mappedParentPkTypeBySourceTable = new Map<string, string>();
  for (const tRule of mapping.tables) {
    if (tRule.ignore) continue;
    const sKey = qualifiedTableName(tRule.sourceSchema, tRule.sourceTable);
    const tKey = qualifiedTableName(tRule.targetSchema, tRule.targetTable);
    const tTable = tgtIndex.get(tKey);
    if (tTable?.primaryKey && tTable.primaryKey.columns.length === 1) {
      const pkCol = tTable.columns.find((c) => c.name === tTable.primaryKey!.columns[0]);
      if (pkCol) {
        mappedParentPkTypeBySourceTable.set(sKey, pkCol.normalizedType);
      }
    }
  }

  // Count explicitly ignored tables from ignoredSourceTables list that aren't in mapping.tables
  const ruleSourceKeys = new Set(
    mapping.tables.map((t) => qualifiedTableName(t.sourceSchema, t.sourceTable)),
  );
  for (const srcTable of source.tables) {
    const key = qualifiedTableName(srcTable.schema, srcTable.name);
    if (!ruleSourceKeys.has(key) && isIgnoredSourceTable(srcTable.schema, srcTable.name, mapping.ignoredSourceTables)) {
      ignoredTablesCount++;
      tablePreviews.push({
        sourceTable: key,
        targetTable: '',
        ignored: true,
        primaryKeyTransformationRequired: false,
        columns: [],
        unmappedSourceColumns: [],
        unmappedTargetColumns: [],
      });
    }
  }

  for (const tableRule of mapping.tables) {
    const srcKey = qualifiedTableName(tableRule.sourceSchema, tableRule.sourceTable);
    const tgtKey = qualifiedTableName(tableRule.targetSchema, tableRule.targetTable);

    if (
      tableRule.ignore ||
      isIgnoredSourceTable(tableRule.sourceSchema, tableRule.sourceTable, mapping.ignoredSourceTables)
    ) {
      ignoredTablesCount++;
      tablePreviews.push({
        sourceTable: srcKey,
        targetTable: tgtKey,
        ignored: true,
        primaryKeyTransformationRequired: false,
        columns: [],
        unmappedSourceColumns: [],
        unmappedTargetColumns: [],
      });
      continue;
    }

    const srcTable = srcIndex.get(srcKey);
    const tgtTable = tgtIndex.get(tgtKey);

    if (!srcTable) {
      issues.push({
        severity: 'error',
        code: 'SOURCE_TABLE_NOT_FOUND',
        table: srcKey,
        message: `Source table "${srcKey}" does not exist in source schema.`,
      });
      continue;
    }

    if (!tgtTable) {
      issues.push({
        severity: 'error',
        code: 'TARGET_TABLE_NOT_FOUND',
        table: tgtKey,
        message: `Target table "${tgtKey}" does not exist in destination schema.`,
      });
      continue;
    }

    if (seenTargetTables.has(tgtKey)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_TARGET_TABLE',
        table: tgtKey,
        message: `Multiple active table rules target "${tgtKey}".`,
      });
    }
    seenTargetTables.add(tgtKey);
    mappedTablesCount++;

    const srcColMap = new Map(srcTable.columns.map((c) => [c.name, c]));
    const tgtColMap = new Map(tgtTable.columns.map((c) => [c.name, c]));
    const ignoredSrcColSet = new Set(tableRule.ignoredSourceColumns ?? []);

    // Pre-count source column fan-out to classify 1:N mappings accurately.
    const sourceColUsageCount = new Map<string, number>();
    for (const colRule of tableRule.columnMappings) {
      if (colRule.ignore) continue;
      for (const sc of colRule.sourceColumns) {
        sourceColUsageCount.set(sc, (sourceColUsageCount.get(sc) ?? 0) + 1);
      }
    }

    const seenTargetCols = new Set<string>();
    const mappedSourceCols = new Set<string>();
    const columnPreviews: ColumnMappingPreview[] = [];
    let pkTransformRequired = false;

    const tgtPkSet = new Set(tgtTable.primaryKey?.columns ?? []);

    for (const colRule of tableRule.columnMappings) {
      if (colRule.ignore) {
        for (const sc of colRule.sourceColumns) {
          ignoredSrcColSet.add(sc);
        }
        continue;
      }

      const colIssues: MappingIssue[] = [];
      const tgtCol = tgtColMap.get(colRule.targetColumn);

      if (!tgtCol) {
        const issue: MappingIssue = {
          severity: 'error',
          code: 'TARGET_COLUMN_NOT_FOUND',
          table: tgtKey,
          column: colRule.targetColumn,
          message: `Target column "${colRule.targetColumn}" does not exist on "${tgtKey}".`,
        };
        colIssues.push(issue);
        issues.push(issue);
        continue;
      }

      if (seenTargetCols.has(tgtCol.name)) {
        const issue: MappingIssue = {
          severity: 'error',
          code: 'DUPLICATE_TARGET_COLUMN',
          table: tgtKey,
          column: tgtCol.name,
          message: `Target column "${tgtKey}.${tgtCol.name}" is mapped more than once.`,
        };
        colIssues.push(issue);
        issues.push(issue);
      }
      seenTargetCols.add(tgtCol.name);

      // Verify all referenced source columns exist
      const missingSources: string[] = [];
      for (const sc of colRule.sourceColumns) {
        if (!srcColMap.has(sc)) {
          missingSources.push(sc);
        } else {
          mappedSourceCols.add(sc);
        }
      }

      if (missingSources.length > 0) {
        const issue: MappingIssue = {
          severity: 'error',
          code: 'SOURCE_COLUMN_NOT_FOUND',
          table: srcKey,
          column: missingSources.join(', '),
          message: `Source column(s) "${missingSources.join(', ')}" not found on "${srcKey}".`,
        };
        colIssues.push(issue);
        issues.push(issue);
        continue;
      }

      const defaultTransform: TransformationSpec =
        colRule.transformation ??
        (colRule.sourceColumns.length === 1 && colRule.sourceColumns[0] !== tgtCol.name
          ? { type: 'rename_column' }
          : { type: 'identity' });

      let kind: ColumnMappingKind;
      let compatibility: TypeCompatibilityResult;

      if (colRule.sourceColumns.length === 0) {
        const isGenerator = GENERATOR_TRANSFORMS.has(defaultTransform.type);
        const hasDefault = colRule.defaultValue !== undefined;

        if (!isGenerator && !hasDefault && defaultTransform.type !== 'custom_expression') {
          const issue: MappingIssue = {
            severity: 'error',
            code: 'EMPTY_SOURCE_WITHOUT_GENERATOR',
            table: tgtKey,
            column: tgtCol.name,
            message: `Column "${tgtCol.name}" has no sourceColumns and no defaultValue or generator transformation.`,
          };
          colIssues.push(issue);
          issues.push(issue);
        }

        kind = isGenerator ? 'generated' : 'default_only';
        compatibility = checkTypeCompatibility(
          {
            ...tgtCol,
            name: '<generated>',
          },
          tgtCol,
          colRule.transformation,
        );
      } else if (colRule.sourceColumns.length > 1) {
        kind = 'many_to_one';
        const firstSrc = srcColMap.get(colRule.sourceColumns[0]!)!;
        if (!COMBINER_TRANSFORMS.has(defaultTransform.type)) {
          const issue: MappingIssue = {
            severity: 'error',
            code: 'MANY_TO_ONE_REQUIRES_TRANSFORM',
            table: tgtKey,
            column: tgtCol.name,
            message: `Mapping multiple source columns (${colRule.sourceColumns.join(', ')}) to "${tgtCol.name}" requires "custom_expression" or "mapping" transformation.`,
          };
          colIssues.push(issue);
          issues.push(issue);
          compatibility = {
            status: 'requires_transform',
            sourceType: firstSrc.normalizedType,
            targetType: tgtCol.normalizedType,
            reason: issue.message,
            recommendedTransforms: ['custom_expression', 'mapping'],
            warnings: [],
          };
        } else {
          compatibility = {
            status: 'compatible',
            sourceType: firstSrc.normalizedType,
            targetType: tgtCol.normalizedType,
            reason: `Combines ${colRule.sourceColumns.length} source columns via "${defaultTransform.type}".`,
            warnings:
              defaultTransform.type === 'custom_expression'
                ? ['Verify many-to-one custom expression output via dry-run.']
                : [],
          };
        }

        const anyNullable = colRule.sourceColumns.some((sc) => srcColMap.get(sc)?.nullable);
        if (anyNullable && !tgtCol.nullable && colRule.defaultValue === undefined) {
          const issue: MappingIssue = {
            severity: 'warning',
            code: 'NULLABILITY_TIGHTENING',
            table: tgtKey,
            column: tgtCol.name,
            message: `One or more source columns for "${tgtCol.name}" are nullable while target is NOT NULL.`,
          };
          colIssues.push(issue);
          issues.push(issue);
        }
      } else {
        // Exactly 1 source column
        const srcCol = srcColMap.get(colRule.sourceColumns[0]!)!;
        const fanOut = sourceColUsageCount.get(srcCol.name) ?? 1;
        kind =
          fanOut > 1
            ? 'one_to_many'
            : srcCol.name !== tgtCol.name
              ? 'rename'
              : 'one_to_one';

        // Check if this column is a single-column FK referencing a mapped parent table whose
        // target PK type matches this target FK column (resolved via ID Mapping Registry).
        const matchingFk = srcTable.foreignKeys.find(
          (fk) => fk.columns.length === 1 && fk.columns[0] === srcCol.name,
        );
        const fkParentKey = matchingFk
          ? qualifiedTableName(matchingFk.referencedSchema, matchingFk.referencedTable)
          : undefined;
        const parentTargetPkType = fkParentKey
          ? mappedParentPkTypeBySourceTable.get(fkParentKey)
          : undefined;
        const isFkResolvedByRegistry =
          Boolean(matchingFk) &&
          parentTargetPkType !== undefined &&
          parentTargetPkType === tgtCol.normalizedType &&
          (defaultTransform.type === 'identity' || defaultTransform.type === 'rename_column');

        if (isFkResolvedByRegistry) {
          compatibility = {
            status: 'compatible',
            sourceType: srcCol.normalizedType,
            targetType: tgtCol.normalizedType,
            reason: `Foreign key resolved via ID Mapping Registry from parent "${fkParentKey}".`,
            warnings: [],
          };
          if (srcCol.normalizedType !== tgtCol.normalizedType) {
            const fkInfo: MappingIssue = {
              severity: 'info',
              code: 'FK_RESOLVED_VIA_ID_MAPPING',
              table: tgtKey,
              column: tgtCol.name,
              message: `Foreign key "${tgtKey}.${tgtCol.name}" will be resolved from "${fkParentKey}" via ID Mapping Registry.`,
            };
            colIssues.push(fkInfo);
            issues.push(fkInfo);
          }
        } else {
          compatibility = checkTypeCompatibility(srcCol, tgtCol, colRule.transformation);
        }

        if (compatibility.status === 'incompatible') {
          const issue: MappingIssue = {
            severity: 'error',
            code: 'TYPE_INCOMPATIBLE',
            table: tgtKey,
            column: tgtCol.name,
            message: compatibility.reason,
          };
          colIssues.push(issue);
          issues.push(issue);
        } else if (compatibility.status === 'requires_transform') {
          const rec = compatibility.recommendedTransforms?.length
            ? ` Recommended: ${compatibility.recommendedTransforms.join(', ')}.`
            : '';
          const issue: MappingIssue = {
            severity: 'error',
            code: 'TRANSFORMATION_REQUIRED',
            table: tgtKey,
            column: tgtCol.name,
            message: `${compatibility.reason}${rec}`,
          };
          colIssues.push(issue);
          issues.push(issue);
        } else if (compatibility.status === 'lossy') {
          const issue: MappingIssue = {
            severity: 'warning',
            code: 'LOSSY_TYPE_CONVERSION',
            table: tgtKey,
            column: tgtCol.name,
            message: compatibility.warnings[0] ?? compatibility.reason,
          };
          colIssues.push(issue);
          issues.push(issue);
        } else if (compatibility.warnings.length > 0) {
          for (const warn of compatibility.warnings) {
            const issue: MappingIssue = {
              severity: 'warning',
              code: 'TYPE_CONVERSION_WARNING',
              table: tgtKey,
              column: tgtCol.name,
              message: warn,
            };
            colIssues.push(issue);
            issues.push(issue);
          }
        }

        // Nullability tightening check
        const handlesNull =
          colRule.defaultValue !== undefined || defaultTransform.type === 'null_to_default';
        if (srcCol.nullable && !tgtCol.nullable && !handlesNull) {
          const issue: MappingIssue = {
            severity: 'warning',
            code: 'NULLABILITY_TIGHTENING',
            table: tgtKey,
            column: tgtCol.name,
            message: `Source "${srcKey}.${srcCol.name}" is nullable, but target "${tgtKey}.${tgtCol.name}" is NOT NULL without a defaultValue or null_to_default transform.`,
          };
          colIssues.push(issue);
          issues.push(issue);
        }

        // Enum value subset check
        const missingEnums = findMissingEnumValues(srcCol, tgtCol);
        if (missingEnums.length > 0 && defaultTransform.type !== 'mapping') {
          const issue: MappingIssue = {
            severity: 'warning',
            code: 'ENUM_VALUES_MISSING',
            table: tgtKey,
            column: tgtCol.name,
            message: `Target enum "${tgtCol.name}" is missing source values: ${missingEnums.join(', ')}.`,
          };
          colIssues.push(issue);
          issues.push(issue);
        }

        // Detect PK identity transformation requirement
        if (
          tgtPkSet.has(tgtCol.name) &&
          (srcCol.normalizedType !== tgtCol.normalizedType ||
            ID_REWRITING_TRANSFORMS.has(defaultTransform.type))
        ) {
          pkTransformRequired = true;
        }
      }

      if (tgtPkSet.has(tgtCol.name) && ID_REWRITING_TRANSFORMS.has(defaultTransform.type)) {
        pkTransformRequired = true;
      }

      columnPreviews.push({
        sourceColumns: [...colRule.sourceColumns],
        targetColumn: tgtCol.name,
        kind,
        transformation: defaultTransform,
        compatibility,
        issues: colIssues,
      });
      totalMappedColumns++;
    }

    // Check for unmapped required target columns (NOT NULL, no DB default, not auto-increment)
    const unmappedTargetColumns: string[] = [];
    for (const tgtCol of tgtTable.columns) {
      if (seenTargetCols.has(tgtCol.name)) continue;
      unmappedTargetColumns.push(tgtCol.name);

      if (!tgtCol.nullable && tgtCol.defaultValue === null && !tgtCol.isAutoIncrement) {
        issues.push({
          severity: 'error',
          code: 'UNMAPPED_REQUIRED_TARGET_COLUMN',
          table: tgtKey,
          column: tgtCol.name,
          message: `Required target column "${tgtKey}.${tgtCol.name}" (NOT NULL, no default, not auto-increment) is not mapped.`,
        });
      }
    }

    const unmappedSourceColumns = srcTable.columns
      .map((c) => c.name)
      .filter((name) => !mappedSourceCols.has(name) && !ignoredSrcColSet.has(name));

    if (pkTransformRequired) {
      issues.push({
        severity: 'info',
        code: 'PK_IDENTITY_MAPPING_REQUIRED',
        table: tgtKey,
        message: `Primary key transformation detected on "${tgtKey}"; dependent foreign keys will require durable ID Mapping Registry resolution.`,
      });
    }

    tablePreviews.push({
      sourceTable: srcKey,
      targetTable: tgtKey,
      ignored: false,
      primaryKeyTransformationRequired: pkTransformRequired,
      columns: columnPreviews,
      unmappedSourceColumns,
      unmappedTargetColumns,
    });
  }

  const diff = diffSchemas(source, target, mapping);
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;

  return {
    valid: errors === 0,
    summary: {
      totalSourceTables: source.tables.length,
      mappedTables: mappedTablesCount,
      ignoredTables: ignoredTablesCount,
      totalMappedColumns,
      errors,
      warnings,
    },
    tablePreviews,
    issues,
    diff,
  };
}
