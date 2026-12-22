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
): { sqlType: string; pgEnumDef?: { typeName: string; values: readonly string[] } } {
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
      return { sqlType: `VARCHAR(${len})` };
    }
    case 'text':
      return { sqlType: 'TEXT' };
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
      return { sqlType: 'TEXT' };
    }
    case 'array':
      return { sqlType: isMySqlTarget ? 'JSON' : 'TEXT[]' };
    case 'unknown':
    default:
      return { sqlType: 'TEXT' };
  }
}

function mapSafeDefaultValue(
  col: ColumnSchema,
  targetEngine: DatabaseEngine,
): string | null {
  if (col.isAutoIncrement || col.defaultValue === null) {
    return null;
  }

  const trimmed = col.defaultValue.trim();
  if (/^nextval\(/i.test(trimmed)) {
    return null;
  }

  const isMySqlTarget = targetEngine === 'mysql' || targetEngine === 'mariadb';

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

  for (const table of selectedTables) {
    const qualifiedTable = `${quoteIdent(targetEngine, targetSchema)}.${quoteIdent(targetEngine, table.name)}`;
    const colLines: string[] = [];

    for (const col of table.columns) {
      const { sqlType, pgEnumDef } = mapColumnTypeForTarget(
        col,
        sourceSchema.engine,
        targetEngine,
        targetSchema,
        table.name,
      );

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

      const safeDefault = mapSafeDefaultValue(col, targetEngine);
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
      const pkCols = table.primaryKey.columns.map((c) => quoteIdent(targetEngine, c)).join(', ');
      colLines.push(`  PRIMARY KEY (${pkCols})`);
    }

    for (const uq of table.uniqueConstraints) {
      if (uq.columns.length === 0) continue;
      const uqCols = uq.columns.map((c) => quoteIdent(targetEngine, c)).join(', ');
      const uqName = quoteIdent(targetEngine, uq.name);
      colLines.push(`  CONSTRAINT ${uqName} UNIQUE (${uqCols})`);
    }

    const engineSuffix = isMySqlTarget ? ' ENGINE=InnoDB' : '';
    preDataStatements.push(
      `CREATE TABLE IF NOT EXISTS ${qualifiedTable} (\n${colLines.join(',\n')}\n)${engineSuffix};`,
    );

    if (includeIndexes) {
      for (const idx of table.indexes) {
        if (idx.isPrimary || idx.isUnique) continue;
        // Skip expression indexes that cannot be trivially quoted as column names
        if (idx.columns.some((c) => c.includes('(') || c.includes('<expression>'))) {
          warnings.push(`Skipped expression index "${idx.name}" on "${table.name}".`);
          continue;
        }
        const idxCols = idx.columns.map((c) => quoteIdent(targetEngine, c)).join(', ');
        if (isMySqlTarget) {
          preDataStatements.push(
            `CREATE INDEX ${quoteIdent(targetEngine, idx.name)} ON ${qualifiedTable} (${idxCols});`,
          );
        } else {
          preDataStatements.push(
            `CREATE INDEX IF NOT EXISTS ${quoteIdent(targetEngine, idx.name)} ON ${qualifiedTable} (${idxCols});`,
          );
        }
      }
    }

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
