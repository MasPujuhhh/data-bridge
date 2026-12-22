import type {
  ColumnSchema,
  DatabaseEngine,
  GeneratedDdlPlan,
  NormalizedSchema,
  TableSchema,
} from '@databridge/contracts';

export interface GenerateDdlOptions {
  readonly targetEngine: DatabaseEngine;
  readonly targetSchema?: string;
  readonly includeTables?: readonly string[];
  readonly excludeTables?: readonly string[];
  readonly includeForeignKeys?: boolean;
  readonly includeIndexes?: boolean;
}

const MYSQL_SAFE_KEY_VARCHAR_LEN = 191;
const MYSQL_MAX_KEY_BYTES = 3072;
const MYSQL_UTF8MB4_BYTES_PER_CHAR = 4;

function quoteIdent(engine: DatabaseEngine, ident: string): string {
  if (engine === 'mysql' || engine === 'mariadb') {
    return `\`${ident.replace(/`/g, '``')}\``;
  }
  return `"${ident.replace(/"/g, '""')}"`;
}

function escapeSqlLiteral(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

function normalizeEnumValues(raw: readonly string[] | string | undefined): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((v) => String(v));
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const inner = trimmed.slice(1, -1);
    if (!inner) return [];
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
  return trimmed.length > 0 ? [trimmed] : [];
}

function shouldKeepTable(
  table: TableSchema,
  includeTables?: readonly string[],
  excludeTables?: readonly string[],
): boolean {
  const qualified = `${table.schema}.${table.name}`;
  if (includeTables && includeTables.length > 0) {
    const matched = includeTables.some((entry) => entry === table.name || entry === qualified);
    if (!matched) return false;
  }
  if (excludeTables && excludeTables.length > 0) {
    const excluded = excludeTables.some((entry) => entry === table.name || entry === qualified);
    if (excluded) return false;
  }
  return true;
}

function mapColumnTypeForTarget(
  col: ColumnSchema,
  sourceEngine: DatabaseEngine,
  targetEngine: DatabaseEngine,
  targetSchema: string,
  tableName: string,
  isMySqlStrictKeyCol: boolean,
): { sqlType: string; pgEnumDef?: { typeName: string; values: readonly string[] }; warning?: string } {
  const isMySqlTarget = targetEngine === 'mysql' || targetEngine === 'mariadb';

  const enumValues = normalizeEnumValues(col.enumValues as readonly string[] | string | undefined);

  // Preserve native PostgreSQL array/custom types when cloning Postgres -> Postgres
  if (sourceEngine === 'postgres' && targetEngine === 'postgres') {
    if (col.normalizedType === 'enum' && enumValues.length > 0) {
      const typeName = `${tableName}_${col.name}_enum`;
      return {
        sqlType: `${quoteIdent('postgres', targetSchema)}.${quoteIdent('postgres', typeName)}`,
        pgEnumDef: { typeName, values: enumValues },
      };
    }
    if (col.normalizedType === 'array') {
      return { sqlType: col.rawType };
    }
  }

  switch (col.normalizedType) {
    case 'smallint':
      return { sqlType: 'SMALLINT' };
    case 'integer':
      return { sqlType: isMySqlTarget ? 'INT' : 'INTEGER' };
    case 'bigint':
      return { sqlType: 'BIGINT' };
    case 'decimal': {
      const p = col.numericPrecision ?? 18;
      const s = col.numericScale ?? 2;
      return { sqlType: isMySqlTarget ? `DECIMAL(${p}, ${s})` : `NUMERIC(${p}, ${s})` };
    }
    case 'float':
      return { sqlType: 'DOUBLE PRECISION' };
    case 'boolean':
      return { sqlType: isMySqlTarget ? 'TINYINT(1)' : 'BOOLEAN' };
    case 'string': {
      const len = col.maxLength ?? 255;
      if (isMySqlTarget && isMySqlStrictKeyCol && len > MYSQL_SAFE_KEY_VARCHAR_LEN) {
        return {
          sqlType: `VARCHAR(${MYSQL_SAFE_KEY_VARCHAR_LEN})`,
          warning: `Capped key column "${tableName}.${col.name}" from VARCHAR(${len}) to VARCHAR(${MYSQL_SAFE_KEY_VARCHAR_LEN}) for MySQL InnoDB 3072-byte key limit.`,
        };
      }
      if (isMySqlTarget && !isMySqlStrictKeyCol && len > 4000) {
        return {
          sqlType: 'TEXT',
          warning: `Mapped wide string column "${tableName}.${col.name}" (VARCHAR(${len})) to MySQL TEXT to avoid InnoDB row-size limits.`,
        };
      }
      return { sqlType: `VARCHAR(${len})` };
    }
    case 'text': {
      if (isMySqlTarget && isMySqlStrictKeyCol) {
        return {
          sqlType: `VARCHAR(${MYSQL_SAFE_KEY_VARCHAR_LEN})`,
          warning: `Mapped key column "${tableName}.${col.name}" (${col.rawType}) to VARCHAR(${MYSQL_SAFE_KEY_VARCHAR_LEN}) for MySQL PK/FK compatibility.`,
        };
      }
      return { sqlType: 'TEXT' };
    }
    case 'uuid':
      return { sqlType: isMySqlTarget ? 'CHAR(36)' : 'UUID' };
    case 'date':
      return { sqlType: 'DATE' };
    case 'time':
      return { sqlType: 'TIME' };
    case 'timestamp':
      return { sqlType: isMySqlTarget ? 'DATETIME' : 'TIMESTAMP' };
    case 'timestamptz':
      return { sqlType: isMySqlTarget ? 'TIMESTAMP' : 'TIMESTAMPTZ' };
    case 'json':
      return { sqlType: isMySqlTarget ? 'JSON' : 'JSONB' };
    case 'binary':
      return { sqlType: isMySqlTarget ? 'LONGBLOB' : 'BYTEA' };
    case 'enum': {
      if (enumValues.length > 0) {
        if (isMySqlTarget) {
          const vals = enumValues.map(escapeSqlLiteral).join(', ');
          return { sqlType: `ENUM(${vals})` };
        }
        const typeName = `${tableName}_${col.name}_enum`;
        return {
          sqlType: `${quoteIdent('postgres', targetSchema)}.${quoteIdent('postgres', typeName)}`,
          pgEnumDef: { typeName, values: enumValues },
        };
      }
      if (isMySqlTarget && isMySqlStrictKeyCol) {
        return {
          sqlType: `VARCHAR(${MYSQL_SAFE_KEY_VARCHAR_LEN})`,
          warning: `Mapped enum key column "${tableName}.${col.name}" without enum values to VARCHAR(${MYSQL_SAFE_KEY_VARCHAR_LEN}) for MySQL PK/FK compatibility.`,
        };
      }
      return { sqlType: 'TEXT' };
    }
    case 'array':
      return { sqlType: isMySqlTarget ? 'JSON' : 'TEXT[]' };
    case 'unknown':
    default: {
      if (isMySqlTarget && isMySqlStrictKeyCol) {
        return {
          sqlType: `VARCHAR(${MYSQL_SAFE_KEY_VARCHAR_LEN})`,
          warning: `Mapped unknown key column "${tableName}.${col.name}" (${col.rawType}) to VARCHAR(${MYSQL_SAFE_KEY_VARCHAR_LEN}) for MySQL PK/FK compatibility.`,
        };
      }
      return { sqlType: 'TEXT' };
    }
  }
}

function formatIndexColumnList(
  engine: DatabaseEngine,
  colNames: readonly string[],
  colMap: ReadonlyMap<string, ColumnSchema>,
  strictKeyCols: ReadonlySet<string>,
): string {
  const isMySqlTarget = engine === 'mysql' || engine === 'mariadb';
  if (!isMySqlTarget) {
    return colNames.map((c) => quoteIdent(engine, c)).join(', ');
  }

  // Estimate utf8mb4 key byte size across columns and apply safe prefix lengths when needed
  const estimatedBytes = colNames.map((name) => {
    const col = colMap.get(name);
    if (!col) return 32;
    if (col.normalizedType === 'text' || col.normalizedType === 'unknown' || col.normalizedType === 'binary') {
      return strictKeyCols.has(name)
        ? MYSQL_SAFE_KEY_VARCHAR_LEN * MYSQL_UTF8MB4_BYTES_PER_CHAR
        : MYSQL_MAX_KEY_BYTES + 1; // force prefix for TEXT/BLOB
    }
    if (col.normalizedType === 'string') {
      const effLen = strictKeyCols.has(name)
        ? Math.min(col.maxLength ?? 255, MYSQL_SAFE_KEY_VARCHAR_LEN)
        : (col.maxLength ?? 255);
      return effLen * MYSQL_UTF8MB4_BYTES_PER_CHAR;
    }
    if (col.normalizedType === 'uuid') return 36 * MYSQL_UTF8MB4_BYTES_PER_CHAR;
    return 16;
  });

  const totalBytes = estimatedBytes.reduce((sum, b) => sum + b, 0);
  const needsPrefixing = totalBytes > MYSQL_MAX_KEY_BYTES;
  const maxCharsPerStringCol = Math.max(
    32,
    Math.min(
      MYSQL_SAFE_KEY_VARCHAR_LEN,
      Math.floor(MYSQL_MAX_KEY_BYTES / (Math.max(1, colNames.length) * MYSQL_UTF8MB4_BYTES_PER_CHAR)),
    ),
  );

  return colNames
    .map((name) => {
      const quoted = quoteIdent(engine, name);
      const col = colMap.get(name);
      if (!col) return quoted;

      const isWideMappedToText =
        col.normalizedType === 'string' && !strictKeyCols.has(name) && (col.maxLength ?? 0) > 4000;
      const isTextLike =
        isWideMappedToText ||
        ((col.normalizedType === 'text' || col.normalizedType === 'unknown' || col.normalizedType === 'binary') &&
          !strictKeyCols.has(name));
      const effectiveStringLen =
        strictKeyCols.has(name) &&
        (col.normalizedType === 'text' || col.normalizedType === 'unknown' || col.normalizedType === 'string')
          ? Math.min(col.maxLength ?? MYSQL_SAFE_KEY_VARCHAR_LEN, MYSQL_SAFE_KEY_VARCHAR_LEN)
          : (col.maxLength ?? 255);
      const isLongVarchar =
        (col.normalizedType === 'string' ||
          (strictKeyCols.has(name) && (col.normalizedType === 'text' || col.normalizedType === 'unknown'))) &&
        effectiveStringLen > maxCharsPerStringCol &&
        needsPrefixing;

      if (isTextLike) {
        return `${quoted}(${maxCharsPerStringCol})`;
      }
      if (isLongVarchar) {
        return `${quoted}(${maxCharsPerStringCol})`;
      }
      return quoted;
    })
    .join(', ');
}

function mapSafeDefaultValue(
  col: ColumnSchema,
  targetEngine: DatabaseEngine,
  resolvedSqlType: string,
): string | null {
  if (col.isAutoIncrement || col.defaultValue === null) {
    return null;
  }

  const trimmed = col.defaultValue.trim();
  if (/^nextval\(/i.test(trimmed)) {
    return null;
  }

  const isMySqlTarget = targetEngine === 'mysql' || targetEngine === 'mariadb';
  const upperType = resolvedSqlType.toUpperCase();

  // MySQL forbids literal DEFAULT values on TEXT, BLOB, and JSON columns
  if (
    isMySqlTarget &&
    (upperType === 'TEXT' || upperType === 'JSON' || upperType === 'LONGBLOB')
  ) {
    return null;
  }

  if (/^(now\(\)|current_timestamp(\(\d*\))?)$/i.test(trimmed)) {
    return 'CURRENT_TIMESTAMP';
  }
  if (/^(true|false)$/i.test(trimmed)) {
    return isMySqlTarget
      ? trimmed.toLowerCase() === 'true'
        ? '1'
        : '0'
      : trimmed.toUpperCase();
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return trimmed;
  }
  // Simple string literal (stripping PostgreSQL ::type casts)
  const pgCastMatch = /^'((?:''|[^'])*)'::[a-zA-Z0-9_.\s"[\]]+$/.exec(trimmed);
  if (pgCastMatch) {
    return `'${pgCastMatch[1]!}'`;
  }
  if (/^'(?:''|[^'])*'$/.test(trimmed)) {
    return trimmed;
  }
  if (!isMySqlTarget && /^(gen_random_uuid\(\)|uuid_generate_v4\(\))$/i.test(trimmed)) {
    return trimmed;
  }

  return null;
}

/**
 * Generates safe, idempotent target DDL statements from an inspected NormalizedSchema.
 * Splits output into:
 * - `preDataStatements`: schema/enum creation, CREATE TABLE (with PK & UNIQUE), CREATE INDEX
 * - `postDataForeignKeyStatements`: ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY
 *   (deferred until after data copy in `schema_and_data` clones so even self-referencing
 *    or complex graphs load cleanly before enforcing FKs).
 */
export function generateTargetDdl(
  sourceSchema: NormalizedSchema,
  options: GenerateDdlOptions,
): GeneratedDdlPlan {
  const targetEngine = options.targetEngine;
  const isMySqlTarget = targetEngine === 'mysql' || targetEngine === 'mariadb';
  const targetSchema =
    options.targetSchema?.trim() || (isMySqlTarget ? sourceSchema.databaseName : 'public');
  const includeForeignKeys = options.includeForeignKeys !== false;
  const includeIndexes = options.includeIndexes !== false;

  const selectedTables = sourceSchema.tables.filter((t) =>
    shouldKeepTable(t, options.includeTables, options.excludeTables),
  );
  const selectedTableNames = new Set(selectedTables.map((t) => t.name));

  const preDataStatements: string[] = [];
  const postDataForeignKeyStatements: string[] = [];
  const warnings: string[] = [];

  if (!isMySqlTarget && targetSchema !== 'public') {
    preDataStatements.push(
      `CREATE SCHEMA IF NOT EXISTS ${quoteIdent('postgres', targetSchema)};`,
    );
  }

  const createdPgEnums = new Set<string>();

  // Pre-collect columns referenced as FK targets so parent & child key types stay identical in MySQL
  const referencedColsByTable = new Map<string, Set<string>>();
  for (const t of selectedTables) {
    for (const fk of t.foreignKeys) {
      const set = referencedColsByTable.get(fk.referencedTable) ?? new Set<string>();
      for (const refCol of fk.referencedColumns) {
        set.add(refCol);
      }
      referencedColsByTable.set(fk.referencedTable, set);
    }
  }

  for (const table of selectedTables) {
    const qualifiedTable = `${quoteIdent(targetEngine, targetSchema)}.${quoteIdent(targetEngine, table.name)}`;
    const colLines: string[] = [];
    const colMap = new Map(table.columns.map((c) => [c.name, c]));

    // Columns that MUST be fixed VARCHAR(<=191) in MySQL (PK, FK child, or FK referenced parent)
    const strictKeyCols = new Set<string>(table.primaryKey?.columns ?? []);
    for (const fk of table.foreignKeys) {
      for (const fkCol of fk.columns) strictKeyCols.add(fkCol);
    }
    for (const refCol of referencedColsByTable.get(table.name) ?? []) {
      strictKeyCols.add(refCol);
    }

    for (const col of table.columns) {
      const { sqlType, pgEnumDef, warning } = mapColumnTypeForTarget(
        col,
        sourceSchema.engine,
        targetEngine,
        targetSchema,
        table.name,
        strictKeyCols.has(col.name),
      );
      if (warning) {
        warnings.push(warning);
      }

      if (pgEnumDef && !createdPgEnums.has(pgEnumDef.typeName)) {
        createdPgEnums.add(pgEnumDef.typeName);
        const vals = pgEnumDef.values.map(escapeSqlLiteral).join(', ');
        const qEnum = `${quoteIdent('postgres', targetSchema)}.${quoteIdent('postgres', pgEnumDef.typeName)}`;
        preDataStatements.push(
          `DO $$ BEGIN CREATE TYPE ${qEnum} AS ENUM (${vals}); EXCEPTION WHEN duplicate_object THEN NULL; END $$;`,
        );
      }

      const parts: string[] = [quoteIdent(targetEngine, col.name), sqlType];

      if (col.isAutoIncrement) {
        if (isMySqlTarget) {
          parts.push('AUTO_INCREMENT');
        } else {
          // GENERATED BY DEFAULT allows inserting explicit existing IDs during data clone!
          parts.push('GENERATED BY DEFAULT AS IDENTITY');
        }
      }

      if (!col.nullable) {
        parts.push('NOT NULL');
      }

      const safeDefault = mapSafeDefaultValue(col, targetEngine, sqlType);
      if (safeDefault !== null) {
        parts.push(`DEFAULT ${safeDefault}`);
      } else if (col.defaultValue !== null && !col.isAutoIncrement && !/^nextval\(/i.test(col.defaultValue.trim())) {
        warnings.push(
          `Skipped engine-specific default on "${table.name}.${col.name}" (${col.defaultValue}).`,
        );
      }

      colLines.push(`  ${parts.join(' ')}`);
    }

    if (table.primaryKey && table.primaryKey.columns.length > 0) {
      const pkCols = formatIndexColumnList(
        targetEngine,
        table.primaryKey.columns,
        colMap,
        strictKeyCols,
      );
      colLines.push(`  PRIMARY KEY (${pkCols})`);
    }

    const hasMySqlUnindexableCol = (colNames: readonly string[]): boolean =>
      isMySqlTarget &&
      colNames.some((c) => {
        const col = colMap.get(c);
        return col?.normalizedType === 'json' || col?.normalizedType === 'array';
      });

    for (const uq of table.uniqueConstraints) {
      if (uq.columns.length === 0) continue;
      if (hasMySqlUnindexableCol(uq.columns)) {
        warnings.push(
          `Skipped UNIQUE constraint "${uq.name}" on "${table.name}" because MySQL cannot directly index JSON columns.`,
        );
        continue;
      }
      const uqCols = formatIndexColumnList(targetEngine, uq.columns, colMap, strictKeyCols);
      const uqName = quoteIdent(targetEngine, uq.name);
      colLines.push(`  CONSTRAINT ${uqName} UNIQUE (${uqCols})`);
    }

    const pgStandaloneIndexes: string[] = [];
    if (includeIndexes) {
      for (const idx of table.indexes) {
        if (idx.isPrimary || idx.isUnique) continue;
        // Skip expression indexes that cannot be trivially quoted as column names
        if (idx.columns.some((c) => c.includes('(') || c.includes('<expression>'))) {
          warnings.push(`Skipped expression index "${idx.name}" on "${table.name}".`);
          continue;
        }
        if (hasMySqlUnindexableCol(idx.columns)) {
          warnings.push(
            `Skipped index "${idx.name}" on "${table.name}" because MySQL cannot directly index JSON columns.`,
          );
          continue;
        }
        const idxCols = formatIndexColumnList(targetEngine, idx.columns, colMap, strictKeyCols);
        if (isMySqlTarget) {
          // Embed non-unique indexes inside CREATE TABLE IF NOT EXISTS for idempotency in MySQL
          colLines.push(`  INDEX ${quoteIdent(targetEngine, idx.name)} (${idxCols})`);
        } else {
          pgStandaloneIndexes.push(
            `CREATE INDEX IF NOT EXISTS ${quoteIdent(targetEngine, idx.name)} ON ${qualifiedTable} (${idxCols});`,
          );
        }
      }
    }

    const engineSuffix = isMySqlTarget ? ' ENGINE=InnoDB' : '';
    preDataStatements.push(
      `CREATE TABLE IF NOT EXISTS ${qualifiedTable} (\n${colLines.join(',\n')}\n)${engineSuffix};`,
    );
    preDataStatements.push(...pgStandaloneIndexes);

    if (includeForeignKeys) {
      for (const fk of table.foreignKeys) {
        if (!selectedTableNames.has(fk.referencedTable)) {
          warnings.push(
            `Skipped foreign key "${fk.name}" on "${table.name}" because referenced table "${fk.referencedTable}" is not included in clone.`,
          );
          continue;
        }
        const fkCols = fk.columns.map((c) => quoteIdent(targetEngine, c)).join(', ');
        const refCols = fk.referencedColumns.map((c) => quoteIdent(targetEngine, c)).join(', ');
        const refTable = `${quoteIdent(targetEngine, targetSchema)}.${quoteIdent(targetEngine, fk.referencedTable)}`;
        const fkName = quoteIdent(targetEngine, fk.name);

        if (isMySqlTarget) {
          postDataForeignKeyStatements.push(
            `ALTER TABLE ${qualifiedTable} ADD CONSTRAINT ${fkName} FOREIGN KEY (${fkCols}) REFERENCES ${refTable} (${refCols}) ON DELETE ${fk.onDelete} ON UPDATE ${fk.onUpdate};`,
          );
        } else {
          // Idempotent FK creation in PostgreSQL
          postDataForeignKeyStatements.push(
            `DO $$ BEGIN ALTER TABLE ${qualifiedTable} ADD CONSTRAINT ${fkName} FOREIGN KEY (${fkCols}) REFERENCES ${refTable} (${refCols}) ON DELETE ${fk.onDelete} ON UPDATE ${fk.onUpdate}; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`,
          );
        }
      }
    }
  }

  return {
    targetEngine,
    targetSchema,
    tablesIncluded: selectedTables.map((t) => t.name),
    preDataStatements,
    postDataForeignKeyStatements,
    allStatements: [...preDataStatements, ...postDataForeignKeyStatements],
    warnings,
  };
}
