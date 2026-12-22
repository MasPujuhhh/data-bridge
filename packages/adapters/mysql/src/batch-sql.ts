import {
  BatchIoError,
  MAX_MIGRATION_BATCH_SIZE,
  type BatchReadRequest,
  type BatchWriteRequest,
  type RowRecord,
} from '@databridge/contracts';
import { quoteMySqlIdentifier } from './schema-mapper.js';

export const MYSQL_MAX_PARAMS_PER_STATEMENT = 30_000;

export interface BuiltMySqlQuery {
  readonly sql: string;
  readonly params: readonly unknown[];
}

export function buildMySqlCountRowsSql(schema: string, table: string): BuiltMySqlQuery {
  const qualified = `${quoteMySqlIdentifier(schema)}.${quoteMySqlIdentifier(table)}`;
  return {
    sql: `SELECT COUNT(*) AS total FROM ${qualified}`,
    params: [],
  };
}

export function buildMySqlReadBatchSql(request: BatchReadRequest): BuiltMySqlQuery {
  if (
    !Number.isInteger(request.batchSize) ||
    request.batchSize < 1 ||
    request.batchSize > MAX_MIGRATION_BATCH_SIZE
  ) {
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

  const selectCols = request.columns.map(quoteMySqlIdentifier).join(', ');
  const qualified = `${quoteMySqlIdentifier(request.schema)}.${quoteMySqlIdentifier(request.table)}`;
  const orderBy = request.orderByColumns.map((c) => `${quoteMySqlIdentifier(c)} ASC`).join(', ');
  const limitPlusOne = request.batchSize + 1;

  const params: unknown[] = [];
  let whereClause = '';
  let limitClause = '';

  if (request.cursor?.strategy === 'keyset') {
    const { lastKeyValues } = request.cursor;
    if (lastKeyValues.length !== request.orderByColumns.length) {
      throw new BatchIoError(
        `Keyset cursor length (${lastKeyValues.length}) does not match orderByColumns length (${request.orderByColumns.length}).`,
      );
    }

    if (request.orderByColumns.length === 1) {
      params.push(lastKeyValues[0]);
      whereClause = ` WHERE ${quoteMySqlIdentifier(request.orderByColumns[0]!)} > ?`;
    } else {
      const leftTuple = request.orderByColumns.map(quoteMySqlIdentifier).join(', ');
      const rightPlaceholders = lastKeyValues.map((val) => {
        params.push(val);
        return '?';
      });
      whereClause = ` WHERE (${leftTuple}) > (${rightPlaceholders.join(', ')})`;
    }
    params.push(limitPlusOne);
    limitClause = ' LIMIT ?';
  } else if (request.cursor?.strategy === 'offset_fallback') {
    if (!Number.isInteger(request.cursor.offset) || request.cursor.offset < 0) {
      throw new BatchIoError(`Invalid offset cursor value: ${String(request.cursor.offset)}.`);
    }
    params.push(limitPlusOne, request.cursor.offset);
    limitClause = ' LIMIT ? OFFSET ?';
  } else {
    params.push(limitPlusOne);
    limitClause = ' LIMIT ?';
  }

  const sql = `SELECT ${selectCols} FROM ${qualified}${whereClause} ORDER BY ${orderBy}${limitClause}`;
  return { sql, params };
}

export function buildMySqlWriteBatchChunks(
  request: BatchWriteRequest,
  maxParamsPerStatement: number = MYSQL_MAX_PARAMS_PER_STATEMENT,
): BuiltMySqlQuery[] {
  if (request.columns.length === 0) {
    throw new BatchIoError('BatchWriteRequest.columns must not be empty.');
  }
  if (request.rows.length === 0) {
    return [];
  }

  const qualified = `${quoteMySqlIdentifier(request.schema)}.${quoteMySqlIdentifier(request.table)}`;
  const quotedCols = request.columns.map(quoteMySqlIdentifier).join(', ');
  const maxRowsPerChunk = Math.max(1, Math.floor(maxParamsPerStatement / request.columns.length));
  const rowPlaceholder = `(${request.columns.map(() => '?').join(', ')})`;
  const queries: BuiltMySqlQuery[] = [];

  for (let start = 0; start < request.rows.length; start += maxRowsPerChunk) {
    const chunk: readonly RowRecord[] = request.rows.slice(start, start + maxRowsPerChunk);
    const params: unknown[] = [];
    const valueTuples: string[] = [];

    for (const row of chunk) {
      for (const col of request.columns) {
        params.push(row[col] ?? null);
      }
      valueTuples.push(rowPlaceholder);
    }

    queries.push({
      sql: `INSERT INTO ${qualified} (${quotedCols}) VALUES ${valueTuples.join(', ')}`,
      params,
    });
  }

  return queries;
}
