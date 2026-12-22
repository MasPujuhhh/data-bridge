import type {
  ColumnMappingRule,
  NormalizedSchema,
  SchemaMappingConfig,
  TableMappingRule,
  TableSchema,
} from '@databridge/contracts';

export interface AutoMappingOptions {
  /** Match table & column names case-insensitively (default: false for safety). */
  readonly caseInsensitive?: boolean;
  /** Ignore listed source tables (`table` or `schema.table`). */
  readonly ignoredSourceTables?: readonly string[];
}

function normalizeName(name: string, caseInsensitive: boolean): string {
  return caseInsensitive ? name.toLowerCase() : name;
}

function isIgnoredTable(table: TableSchema, ignored?: readonly string[]): boolean {
  if (!ignored || ignored.length === 0) return false;
  const qualified = `${table.schema}.${table.name}`;
  return ignored.some((entry) => entry === table.name || entry === qualified);
}

/**
 * Generates an initial, conservative SchemaMappingConfig by matching tables and
 * columns by name. Intentionally avoids guessing destructive or identity-changing
 * transformations (such as integer -> uuid PK conversion) so the engineer explicitly
 * confirms them after reviewing the preview.
 */
export function generateDefaultMapping(
  source: NormalizedSchema,
  target: NormalizedSchema,
  options: AutoMappingOptions = {},
): SchemaMappingConfig {
  const caseInsensitive = options.caseInsensitive ?? false;

  const targetTablesByName = new Map<string, TableSchema[]>();
  for (const t of target.tables) {
    const key = normalizeName(t.name, caseInsensitive);
    const bucket = targetTablesByName.get(key) ?? [];
    bucket.push(t);
    targetTablesByName.set(key, bucket);
  }

  const tableRules: TableMappingRule[] = [];

  for (const srcTable of source.tables) {
    if (isIgnoredTable(srcTable, options.ignoredSourceTables)) {
      continue;
    }

    const candidates = targetTablesByName.get(normalizeName(srcTable.name, caseInsensitive)) ?? [];
    // Prefer exact schema match when multiple target schemas share a table name.
    const tgtTable =
      candidates.find((c) => c.schema === srcTable.schema) ??
      (candidates.length === 1 ? candidates[0] : undefined);

    if (!tgtTable) {
      continue;
    }

    const tgtColumnsByName = new Map(
      tgtTable.columns.map((c) => [normalizeName(c.name, caseInsensitive), c]),
    );

    const columnMappings: ColumnMappingRule[] = [];
    for (const srcCol of srcTable.columns) {
      const tgtCol = tgtColumnsByName.get(normalizeName(srcCol.name, caseInsensitive));
      if (!tgtCol) continue;

      const isRenamed = srcCol.name !== tgtCol.name;
      columnMappings.push({
        sourceColumns: [srcCol.name],
        targetColumn: tgtCol.name,
        transformation: { type: isRenamed ? 'rename_column' : 'identity' },
      });
    }

    tableRules.push({
      sourceSchema: srcTable.schema,
      sourceTable: srcTable.name,
      targetSchema: tgtTable.schema,
      targetTable: tgtTable.name,
      columnMappings,
    });
  }

  return {
    tables: tableRules,
    ...(options.ignoredSourceTables
      ? { ignoredSourceTables: [...options.ignoredSourceTables] }
      : {}),
  };
}
