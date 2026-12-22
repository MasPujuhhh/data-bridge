import {
  BatchIoError,
  MAX_MIGRATION_BATCH_SIZE,
  type BatchReadRequest,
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
