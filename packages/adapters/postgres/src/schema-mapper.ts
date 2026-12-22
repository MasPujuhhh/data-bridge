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

export interface PgTableRow {
  schema_name: string;
  table_name: string;
  estimated_row_count: string | number | null;
}

export interface PgColumnRow {
  schema_name: string;
  table_name: string;
  column_name: string;
  ordinal_position: number;
  formatted_type: string;
  udt_name: string;
  type_kind: string;
  is_nullable: boolean;
  column_default: string | null;
  identity_mode: string;
  char_max_length: number | null;
  numeric_precision: number | null;
  numeric_scale: number | null;
  enum_values: string[] | string | null;
}

export interface PgConstraintColumnRow {
  schema_name: string;
  table_name: string;
  constraint_name: string;
  constraint_type: 'p' | 'u';
  key_position: number;
  column_name: string;
}

export interface PgForeignKeyRow {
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

export interface PgIndexRow {
  schema_name: string;
  table_name: string;
  index_name: string;
  is_unique: boolean;
  is_primary: boolean;
  index_method: string;
  key_position: number;
  column_name: string | null;
  expression: string | null;
}

export function quotePgIdentifier(identifier: string): string {
  if (identifier.length === 0) {
    throw new InvalidIdentifierError(identifier, 'Identifier cannot be empty.');
  }
  if (identifier.includes('\0')) {
    throw new InvalidIdentifierError(identifier, 'Identifier cannot contain null bytes.');
  }
  return `"${identifier.replace(/"/g, '""')}"`;
}

export function normalizePgType(
  udtName: string,
  formattedType: string,
  typeKind: string,
): NormalizedDataType {
  if (typeKind === 'e') {
    return 'enum';
  }
  if (udtName.startsWith('_') || formattedType.endsWith('[]')) {
    return 'array';
  }

  const normalized = udtName.toLowerCase();
  switch (normalized) {
    case 'int2':
    case 'smallint':
    case 'smallserial':
      return 'smallint';
    case 'int4':
    case 'integer':
    case 'serial':
      return 'integer';
    case 'int8':
    case 'bigint':
    case 'bigserial':
      return 'bigint';
    case 'numeric':
    case 'decimal':
    case 'money':
      return 'decimal';
    case 'float4':
    case 'float8':
    case 'real':
    case 'double precision':
      return 'float';
    case 'bool':
    case 'boolean':
      return 'boolean';
    case 'varchar':
    case 'bpchar':
    case 'char':
    case 'character':
    case 'character varying':
    case 'citext':
    case 'name':
      return 'string';
    case 'text':
      return 'text';
    case 'uuid':
      return 'uuid';
    case 'date':
      return 'date';
    case 'time':
    case 'timetz':
      return 'time';
    case 'timestamp':
      return 'timestamp';
    case 'timestamptz':
      return 'timestamptz';
    case 'json':
    case 'jsonb':
      return 'json';
    case 'bytea':
      return 'binary';
    default:
      return 'unknown';
  }
}

export function mapPgReferentialAction(code: string): ReferentialAction {
  switch (code) {
    case 'r':
      return 'RESTRICT';
    case 'c':
      return 'CASCADE';
    case 'n':
      return 'SET NULL';
    case 'd':
      return 'SET DEFAULT';
    case 'a':
    default:
      return 'NO ACTION';
  }
}

export function isPgAutoIncrement(identityMode: string, columnDefault: string | null): boolean {
  if (identityMode === 'a' || identityMode === 'd') {
    return true;
  }
  if (columnDefault && /^nextval\(/i.test(columnDefault.trim())) {
    return true;
  }
  return false;
}

export function parsePgArray(raw: string[] | string | null | undefined): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v));
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return trimmed.length > 0 ? [trimmed] : [];
  }
  const inner = trimmed.slice(1, -1);
  if (inner.length === 0) return [];

  const values: string[] = [];
  let i = 0;
  while (i < inner.length) {
    if (inner[i] === '"') {
      i++;
      let val = '';
      while (i < inner.length) {
        if (inner[i] === '\\' && i + 1 < inner.length) {
          val += inner[i + 1];
          i += 2;
          continue;
        }
        if (inner[i] === '"') {
          i++;
          break;
        }
        val += inner[i];
        i++;
      }
      values.push(val);
      if (inner[i] === ',') i++;
    } else {
      const nextComma = inner.indexOf(',', i);
      if (nextComma === -1) {
        values.push(inner.slice(i));
        break;
      }
      values.push(inner.slice(i, nextComma));
      i = nextComma + 1;
    }
  }
  return values;
}

function tableKey(schema: string, table: string): string {
  return `${schema}\0${table}`;
}

export function assemblePgTables(params: {
  tables: readonly PgTableRow[];
  columns: readonly PgColumnRow[];
  constraints: readonly PgConstraintColumnRow[];
  foreignKeys: readonly PgForeignKeyRow[];
  indexes: readonly PgIndexRow[];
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

    const enumValues = parsePgArray(row.enum_values);
    const list = columnsByTable.get(key) ?? [];
    list.push({
      name: row.column_name,
      ordinalPosition: Number(row.ordinal_position),
      rawType: row.formatted_type,
      normalizedType: normalizePgType(row.udt_name, row.formatted_type, row.type_kind),
      nullable: Boolean(row.is_nullable),
      defaultValue: row.column_default,
      isAutoIncrement: isPgAutoIncrement(row.identity_mode, row.column_default),
      ...(row.char_max_length !== null ? { maxLength: Number(row.char_max_length) } : {}),
      ...(row.numeric_precision !== null
        ? { numericPrecision: Number(row.numeric_precision) }
        : {}),
      ...(row.numeric_scale !== null ? { numericScale: Number(row.numeric_scale) } : {}),
      ...(enumValues.length > 0 ? { enumValues } : {}),
    });
    columnsByTable.set(key, list);
  }

  const pkByTable = new Map<string, { name: string; cols: { pos: number; name: string }[] }>();
  const uniquesByTable = new Map<
    string,
    Map<string, { pos: number; name: string }[]>
  >();

  for (const row of params.constraints) {
    const key = tableKey(row.schema_name, row.table_name);
    if (!includedKeys.has(key)) continue;

    if (row.constraint_type === 'p') {
      const existing = pkByTable.get(key) ?? { name: row.constraint_name, cols: [] };
      existing.cols.push({ pos: Number(row.key_position), name: row.column_name });
      pkByTable.set(key, existing);
    } else if (row.constraint_type === 'u') {
      const tableUniques = uniquesByTable.get(key) ?? new Map<string, { pos: number; name: string }[]>();
      const cols = tableUniques.get(row.constraint_name) ?? [];
      cols.push({ pos: Number(row.key_position), name: row.column_name });
      tableUniques.set(row.constraint_name, cols);
      uniquesByTable.set(key, tableUniques);
    }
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
      onDelete: mapPgReferentialAction(row.delete_rule),
      onUpdate: mapPgReferentialAction(row.update_rule),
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
  for (const row of params.indexes) {
    const key = tableKey(row.schema_name, row.table_name);
    if (!includedKeys.has(key)) continue;

    const tableIndexes = indexesByTable.get(key) ?? new Map<string, IndexBuilder>();
    const builder = tableIndexes.get(row.index_name) ?? {
      name: row.index_name,
      isUnique: Boolean(row.is_unique),
      isPrimary: Boolean(row.is_primary),
      method: row.index_method,
      cols: [],
    };
    const colLabel = row.column_name ?? row.expression ?? '<expression>';
    builder.cols.push({ pos: Number(row.key_position), name: colLabel });
    tableIndexes.set(row.index_name, builder);
    indexesByTable.set(key, tableIndexes);
  }

  return includedTables.map((t): TableSchema => {
    const key = tableKey(t.schema_name, t.table_name);
    const cols = (columnsByTable.get(key) ?? []).sort(
      (a, b) => a.ordinalPosition - b.ordinalPosition,
    );

    const pkBuilder = pkByTable.get(key);
    const primaryKey: PrimaryKeySchema | null = pkBuilder
      ? {
          name: pkBuilder.name,
          columns: pkBuilder.cols.sort((a, b) => a.pos - b.pos).map((c) => c.name),
        }
      : null;

    const uniqueConstraints: UniqueConstraintSchema[] = Array.from(
      uniquesByTable.get(key)?.entries() ?? [],
    ).map(([name, colList]) => ({
      name,
      columns: colList.sort((a, b) => a.pos - b.pos).map((c) => c.name),
    }));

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

    const indexes: IndexSchema[] = Array.from(
      indexesByTable.get(key)?.values() ?? [],
    ).map((idx) => ({
      name: idx.name,
      columns: idx.cols.sort((a, b) => a.pos - b.pos).map((c) => c.name),
      isUnique: idx.isUnique,
      isPrimary: idx.isPrimary,
      method: idx.method,
    }));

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
