import {
  BatchIoError,
  MAX_MIGRATION_BATCH_SIZE,
  type BatchLookupRequest,
  type BatchReadRequest,
  type BatchUpdateRequest,
  type BatchWriteRequest,
  type RowRecord,
} from '@databridge/contracts';
import { quotePgIdentifier } from './schema-mapper.js';

export const PG_MAX_PARAMS_PER_STATEMENT = 30_000;

export interface BuiltQuery {
  readonly sql: string;
  readonly params: readonly unknown[];
}

export function buildPgCountRowsSql(schema: string, table: string): BuiltQuery {
  const qualified = `${quotePgIdentifier(schema)}.${quotePgIdentifier(table)}`;
  return {
    sql: `SELECT COUNT(*)::bigint AS total FROM ${qualified}`,
    params: [],
  };
}

export function buildPgReadBatchSql(request: BatchReadRequest): BuiltQuery {
  if (!Number.isInteger(request.batchSize) || request.batchSize < 1 || request.batchSize > MAX_MIGRATION_BATCH_SIZE) {
    throw new BatchIoError(
      `Invalid batchSize=${String(request.batchSize)}. Must be an integer between 1 and ${MAX_MIGRATION_BATCH_SIZE}.`,
    );
  }
  if (request.columns.length === 0) {
    throw new BatchIoError('BatchReadRequest.columns must not be empty.');
  }
  if (request.orderByColumns.length === 0) {
    throw new BatchIoError('BatchReadRequest.orderByColumns must not be empty.');
  }

  const colSet = new Set(request.columns);
  for (const keyCol of request.orderByColumns) {
    if (!colSet.has(keyCol)) {
      throw new BatchIoError(
        `orderByColumn "${keyCol}" must also be included in BatchReadRequest.columns.`,
      );
    }
  }

  const selectCols = request.columns.map(quotePgIdentifier).join(', ');
  const qualified = `${quotePgIdentifier(request.schema)}.${quotePgIdentifier(request.table)}`;
  const orderBy = request.orderByColumns.map((c) => `${quotePgIdentifier(c)} ASC`).join(', ');
  const limitPlusOne = request.batchSize + 1;

  const params: unknown[] = [];
  let whereClause = '';
  let offsetClause = '';

  if (request.cursor?.strategy === 'keyset') {
    const { lastKeyValues } = request.cursor;
    if (lastKeyValues.length !== request.orderByColumns.length) {
      throw new BatchIoError(
        `Keyset cursor length (${lastKeyValues.length}) does not match orderByColumns length (${request.orderByColumns.length}).`,
      );
    }

    if (request.orderByColumns.length === 1) {
      params.push(lastKeyValues[0]);
      whereClause = ` WHERE ${quotePgIdentifier(request.orderByColumns[0]!)} > $1`;
    } else {
      const leftTuple = request.orderByColumns.map(quotePgIdentifier).join(', ');
      const rightPlaceholders = lastKeyValues.map((val, idx) => {
        params.push(val);
        return `$${idx + 1}`;
      });
      whereClause = ` WHERE (${leftTuple}) > (${rightPlaceholders.join(', ')})`;
    }
  } else if (request.cursor?.strategy === 'offset_fallback') {
    if (!Number.isInteger(request.cursor.offset) || request.cursor.offset < 0) {
      throw new BatchIoError(`Invalid offset cursor value: ${String(request.cursor.offset)}.`);
    }
    params.push(request.cursor.offset);
    offsetClause = ` OFFSET $${params.length}`;
  }

  params.push(limitPlusOne);
  const limitParamIdx = params.length;

  const sql = `SELECT ${selectCols} FROM ${qualified}${whereClause} ORDER BY ${orderBy} LIMIT $${limitParamIdx}${offsetClause}`;
  return { sql, params };
}

export function buildPgWriteBatchChunks(
  request: BatchWriteRequest,
  maxParamsPerStatement: number = PG_MAX_PARAMS_PER_STATEMENT,
): BuiltQuery[] {
  if (request.columns.length === 0) {
    throw new BatchIoError('BatchWriteRequest.columns must not be empty.');
  }
  if (request.rows.length === 0) {
    return [];
  }

  const qualified = `${quotePgIdentifier(request.schema)}.${quotePgIdentifier(request.table)}`;
  const quotedCols = request.columns.map(quotePgIdentifier).join(', ');
  const maxRowsPerChunk = Math.max(1, Math.floor(maxParamsPerStatement / request.columns.length));
  const queries: BuiltQuery[] = [];

  for (let start = 0; start < request.rows.length; start += maxRowsPerChunk) {
    const chunk: readonly RowRecord[] = request.rows.slice(start, start + maxRowsPerChunk);
    const params: unknown[] = [];
    const valueTuples: string[] = [];

    for (const row of chunk) {
      const placeholders: string[] = [];
      for (const col of request.columns) {
        params.push(row[col] ?? null);
        placeholders.push(`$${params.length}`);
      }
      valueTuples.push(`(${placeholders.join(', ')})`);
    }

    queries.push({
      sql: `INSERT INTO ${qualified} (${quotedCols}) VALUES ${valueTuples.join(', ')}`,
      params,
    });
  }

  return queries;
}

export function buildPgLookupByKeysChunks(
  request: BatchLookupRequest,
  maxParamsPerStatement: number = PG_MAX_PARAMS_PER_STATEMENT,
): BuiltQuery[] {
  if (request.selectColumns.length === 0) {
    throw new BatchIoError('BatchLookupRequest.selectColumns must not be empty.');
  }
  if (request.matchColumns.length === 0) {
    throw new BatchIoError('BatchLookupRequest.matchColumns must not be empty.');
  }
  if (request.keyTuples.length === 0) {
    return [];
  }

  const qualified = `${quotePgIdentifier(request.schema)}.${quotePgIdentifier(request.table)}`;
  const selectSql = request.selectColumns.map(quotePgIdentifier).join(', ');
  const maxTuplesPerChunk = Math.max(
    1,
    Math.floor(maxParamsPerStatement / request.matchColumns.length),
  );
  const queries: BuiltQuery[] = [];

  for (let start = 0; start < request.keyTuples.length; start += maxTuplesPerChunk) {
    const chunk = request.keyTuples.slice(start, start + maxTuplesPerChunk);
    const params: unknown[] = [];

    if (request.matchColumns.length === 1) {
      const placeholders = chunk.map((tuple) => {
        params.push(tuple[0] ?? null);
        return `$${params.length}`;
      });
      queries.push({
        sql: `SELECT ${selectSql} FROM ${qualified} WHERE ${quotePgIdentifier(request.matchColumns[0]!)} IN (${placeholders.join(', ')})`,
        params,
      });
    } else {
      const leftCols = request.matchColumns.map(quotePgIdentifier).join(', ');
      const tuplePlaceholders = chunk.map((tuple) => {
        const inner = request.matchColumns.map((_, idx) => {
          params.push(tuple[idx] ?? null);
          return `$${params.length}`;
        });
        return `(${inner.join(', ')})`;
      });
      queries.push({
        sql: `SELECT ${selectSql} FROM ${qualified} WHERE (${leftCols}) IN (${tuplePlaceholders.join(', ')})`,
        params,
      });
    }
  }

  return queries;
}

export function buildPgUpdateBatchQueries(request: BatchUpdateRequest): BuiltQuery[] {
  if (request.keyColumns.length === 0) {
    throw new BatchIoError('BatchUpdateRequest.keyColumns must not be empty.');
  }
  const qualified = `${quotePgIdentifier(request.schema)}.${quotePgIdentifier(request.table)}`;
  const queries: BuiltQuery[] = [];

  for (const item of request.updates) {
    const setEntries = Object.entries(item.setValues);
    if (setEntries.length === 0) continue;

    const params: unknown[] = [];
    const setClauses = setEntries.map(([col, val]) => {
      params.push(val ?? null);
      return `${quotePgIdentifier(col)} = $${params.length}`;
    });
    const whereClauses = request.keyColumns.map((keyCol) => {
      params.push(item.keyValues[keyCol] ?? null);
      return `${quotePgIdentifier(keyCol)} = $${params.length}`;
    });

    queries.push({
      sql: `UPDATE ${qualified} SET ${setClauses.join(', ')} WHERE ${whereClauses.join(' AND ')}`,
      params,
    });
  }

  return queries;
}
