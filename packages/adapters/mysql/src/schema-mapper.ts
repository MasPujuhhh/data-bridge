import {
  InvalidIdentifierError,
  type ColumnSchema,
  type ForeignKeySchema,
  type IndexSchema,
  type NormalizedDataType,
  type PrimaryKeySchema,
  type ReferentialAction,
  type SchemaInspectionOptions,
  type TableSchema,
  type UniqueConstraintSchema,
} from '@databridge/contracts';
import { shouldIncludeTable } from '@databridge/core';

export interface MySqlTableRow {
  schema_name: string;
  table_name: string;
  estimated_row_count: string | number | null;
}

export interface MySqlColumnRow {
  schema_name: string;
  table_name: string;
  column_name: string;
  ordinal_position: number;
  column_type: string;
  data_type: string;
  is_nullable: string;
  column_default: string | null;
  extra: string;
  char_max_length: string | number | null;
  numeric_precision: string | number | null;
  numeric_scale: string | number | null;
}

export interface MySqlForeignKeyRow {
  schema_name: string;
  table_name: string;
  constraint_name: string;
  key_position: number;
  column_name: string;
  referenced_schema: string;
  referenced_table: string;
  referenced_column: string;
  delete_rule: string;
  update_rule: string;
}

export interface MySqlStatisticRow {
  schema_name: string;
  table_name: string;
  index_name: string;
  non_unique: number;
  seq_in_index: number;
  column_name: string | null;
  index_type: string;
}

export function quoteMySqlIdentifier(identifier: string): string {
  if (identifier.length === 0) {
    throw new InvalidIdentifierError(identifier, 'Identifier cannot be empty.');
  }
  if (identifier.includes('\0')) {
    throw new InvalidIdentifierError(identifier, 'Identifier cannot contain null bytes.');
  }
  return `\`${identifier.replace(/`/g, '``')}\``;
}

export function parseMySqlEnumValues(columnType: string): string[] | undefined {
  const match = /^enum\((.*)\)$/i.exec(columnType.trim());
  if (!match || !match[1]) {
    return undefined;
  }

  const inner = match[1];
  const values: string[] = [];
  let i = 0;

  while (i < inner.length) {
    while (i < inner.length && (inner[i] === ',' || inner[i] === ' ')) {
      i++;
    }
    if (i >= inner.length || inner[i] !== "'") {
      break;
    }
    i++; // skip opening quote
    let value = '';
    while (i < inner.length) {
      const ch = inner[i];
      if (ch === "'") {
        if (inner[i + 1] === "'") {
          value += "'";
          i += 2;
          continue;
        }
        i++; // closing quote
        break;
      }
      if (ch === '\\' && i + 1 < inner.length) {
        value += inner[i + 1];
        i += 2;
        continue;
      }
      value += ch;
      i++;
    }
    values.push(value);
  }

  return values.length > 0 ? values : undefined;
}

export function normalizeMySqlType(
  dataType: string,
  columnType: string,
): NormalizedDataType {
  const base = dataType.toLowerCase();
  const full = columnType.toLowerCase().trim();

  if (base === 'tinyint' && /^tinyint\(1\)(\s+unsigned)?$/.test(full)) {
    return 'boolean';
  }
  if (base === 'bit' && full === 'bit(1)') {
    return 'boolean';
  }

  switch (base) {
    case 'tinyint':
    case 'smallint':
      return 'smallint';
    case 'mediumint':
    case 'int':
    case 'integer':
      return 'integer';
    case 'bigint':
      return 'bigint';
    case 'decimal':
    case 'numeric':
    case 'dec':
    case 'fixed':
      return 'decimal';
    case 'float':
    case 'double':
    case 'real':
      return 'float';
    case 'bool':
    case 'boolean':
      return 'boolean';
    case 'char':
    case 'varchar':
    case 'set':
      return 'string';
    case 'tinytext':
    case 'text':
    case 'mediumtext':
    case 'longtext':
      return 'text';
    case 'uuid':
      return 'uuid';
    case 'date':
    case 'year':
      return 'date';
    case 'time':
      return 'time';
    case 'datetime':
      return 'timestamp';
    case 'timestamp':
      return 'timestamptz';
    case 'json':
      return 'json';
    case 'bit':
    case 'binary':
    case 'varbinary':
    case 'tinyblob':
    case 'blob':
    case 'mediumblob':
    case 'longblob':
      return 'binary';
    case 'enum':
      return 'enum';
    default:
      return 'unknown';
  }
}

export function mapMySqlReferentialAction(rule: string): ReferentialAction {
  switch (rule.toUpperCase()) {
    case 'RESTRICT':
      return 'RESTRICT';
    case 'CASCADE':
      return 'CASCADE';
    case 'SET NULL':
      return 'SET NULL';
    case 'SET DEFAULT':
      return 'SET DEFAULT';
    case 'NO ACTION':
    default:
      return 'NO ACTION';
  }
}

function tableKey(schema: string, table: string): string {
  return `${schema}\0${table}`;
}

export function assembleMySqlTables(params: {
  tables: readonly MySqlTableRow[];
  columns: readonly MySqlColumnRow[];
  foreignKeys: readonly MySqlForeignKeyRow[];
  statistics: readonly MySqlStatisticRow[];
  options?: SchemaInspectionOptions;
}): TableSchema[] {
  const includedTables = params.tables.filter((t) =>
    shouldIncludeTable(t.schema_name, t.table_name, params.options),
  );
  const includedKeys = new Set(includedTables.map((t) => tableKey(t.schema_name, t.table_name)));

  const columnsByTable = new Map<string, ColumnSchema[]>();
  for (const row of params.columns) {
    const key = tableKey(row.schema_name, row.table_name);
    if (!includedKeys.has(key)) continue;

    const normalizedType = normalizeMySqlType(row.data_type, row.column_type);
    const enumValues =
      normalizedType === 'enum' ? parseMySqlEnumValues(row.column_type) : undefined;

    const list = columnsByTable.get(key) ?? [];
    list.push({
      name: row.column_name,
      ordinalPosition: Number(row.ordinal_position),
      rawType: row.column_type,
      normalizedType,
      nullable: row.is_nullable.toUpperCase() === 'YES',
      defaultValue: row.column_default,
      isAutoIncrement: row.extra.toLowerCase().includes('auto_increment'),
      ...(row.char_max_length !== null && row.char_max_length !== undefined
        ? { maxLength: Number(row.char_max_length) }
        : {}),
      ...(row.numeric_precision !== null && row.numeric_precision !== undefined
        ? { numericPrecision: Number(row.numeric_precision) }
        : {}),
      ...(row.numeric_scale !== null && row.numeric_scale !== undefined
        ? { numericScale: Number(row.numeric_scale) }
        : {}),
      ...(enumValues ? { enumValues } : {}),
    });
    columnsByTable.set(key, list);
  }

  interface FkBuilder {
    name: string;
    referencedSchema: string;
    referencedTable: string;
    onDelete: ReferentialAction;
    onUpdate: ReferentialAction;
    pairs: { pos: number; col: string; refCol: string }[];
  }
  const fksByTable = new Map<string, Map<string, FkBuilder>>();
  for (const row of params.foreignKeys) {
    const key = tableKey(row.schema_name, row.table_name);
    if (!includedKeys.has(key)) continue;

    const tableFks = fksByTable.get(key) ?? new Map<string, FkBuilder>();
    const builder = tableFks.get(row.constraint_name) ?? {
      name: row.constraint_name,
      referencedSchema: row.referenced_schema,
      referencedTable: row.referenced_table,
      onDelete: mapMySqlReferentialAction(row.delete_rule),
      onUpdate: mapMySqlReferentialAction(row.update_rule),
      pairs: [],
    };
    builder.pairs.push({
      pos: Number(row.key_position),
      col: row.column_name,
      refCol: row.referenced_column,
    });
    tableFks.set(row.constraint_name, builder);
    fksByTable.set(key, tableFks);
  }

  interface IndexBuilder {
    name: string;
    isUnique: boolean;
    isPrimary: boolean;
    method: string;
    cols: { pos: number; name: string }[];
  }
  const indexesByTable = new Map<string, Map<string, IndexBuilder>>();
  for (const row of params.statistics) {
    const key = tableKey(row.schema_name, row.table_name);
    if (!includedKeys.has(key)) continue;

    const tableIndexes = indexesByTable.get(key) ?? new Map<string, IndexBuilder>();
    const isPrimary = row.index_name === 'PRIMARY';
    const isUnique = Number(row.non_unique) === 0;
    const builder = tableIndexes.get(row.index_name) ?? {
      name: row.index_name,
      isUnique,
      isPrimary,
      method: row.index_type.toLowerCase(),
      cols: [],
    };
    builder.cols.push({
      pos: Number(row.seq_in_index),
      name: row.column_name ?? '<expression>',
    });
    tableIndexes.set(row.index_name, builder);
    indexesByTable.set(key, tableIndexes);
  }

  return includedTables.map((t): TableSchema => {
    const key = tableKey(t.schema_name, t.table_name);
    const cols = (columnsByTable.get(key) ?? []).sort(
      (a, b) => a.ordinalPosition - b.ordinalPosition,
    );

    const indexes: IndexSchema[] = Array.from(
      indexesByTable.get(key)?.values() ?? [],
    ).map((idx) => ({
      name: idx.name,
      columns: idx.cols.sort((a, b) => a.pos - b.pos).map((c) => c.name),
      isUnique: idx.isUnique,
      isPrimary: idx.isPrimary,
      method: idx.method,
    }));

    const pkIndex = indexes.find((idx) => idx.isPrimary);
    const primaryKey: PrimaryKeySchema | null = pkIndex
      ? { name: pkIndex.name, columns: pkIndex.columns }
      : null;

    const uniqueConstraints: UniqueConstraintSchema[] = indexes
      .filter((idx) => idx.isUnique && !idx.isPrimary)
      .map((idx) => ({ name: idx.name, columns: idx.columns }));

    const foreignKeys: ForeignKeySchema[] = Array.from(
      fksByTable.get(key)?.values() ?? [],
    ).map((fk) => {
      const sorted = fk.pairs.sort((a, b) => a.pos - b.pos);
      return {
        name: fk.name,
        columns: sorted.map((p) => p.col),
        referencedSchema: fk.referencedSchema,
        referencedTable: fk.referencedTable,
        referencedColumns: sorted.map((p) => p.refCol),
        onDelete: fk.onDelete,
        onUpdate: fk.onUpdate,
      };
    });

    return {
      schema: t.schema_name,
      name: t.table_name,
      columns: cols,
      primaryKey,
      foreignKeys,
      uniqueConstraints,
      indexes,
      estimatedRowCount:
        t.estimated_row_count !== null && t.estimated_row_count !== undefined
          ? Number(t.estimated_row_count)
          : null,
    };
  });
}
