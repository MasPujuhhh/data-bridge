import { describe, expect, it } from 'vitest';
import { BatchIoError } from '@databridge/contracts';
import {
  buildPgCountRowsSql,
  buildPgReadBatchSql,
  buildPgWriteBatchChunks,
} from './batch-sql.js';

describe('PostgreSQL batch SQL builders', () => {
  it('builds safely quoted row count SQL', () => {
    const q = buildPgCountRowsSql('public', 'user"orders');
    expect(q.sql).toBe('SELECT COUNT(*)::bigint AS total FROM "public"."user""orders"');
    expect(q.params).toEqual([]);
  });

  it('builds single-column and composite keyset pagination SQL with LIMIT batchSize+1', () => {
    const firstPage = buildPgReadBatchSql({
      schema: 'public',
      table: 'users',
      columns: ['id', 'email'],
      orderByColumns: ['id'],
      batchSize: 100,
    });
    expect(firstPage.sql).toBe(
      'SELECT "id", "email" FROM "public"."users" ORDER BY "id" ASC LIMIT $1',
    );
    expect(firstPage.params).toEqual([101]);

    const nextSingle = buildPgReadBatchSql({
      schema: 'public',
      table: 'users',
      columns: ['id', 'email'],
      orderByColumns: ['id'],
      batchSize: 100,
      cursor: { strategy: 'keyset', lastKeyValues: [42] },
    });
    expect(nextSingle.sql).toBe(
      'SELECT "id", "email" FROM "public"."users" WHERE "id" > $1 ORDER BY "id" ASC LIMIT $2',
    );
    expect(nextSingle.params).toEqual([42, 101]);

    const nextComposite = buildPgReadBatchSql({
      schema: 'public',
      table: 'order_items',
      columns: ['tenant_id', 'order_id', 'sku'],
      orderByColumns: ['tenant_id', 'order_id'],
      batchSize: 50,
      cursor: { strategy: 'keyset', lastKeyValues: ['t-1', 99] },
    });
    expect(nextComposite.sql).toBe(
      'SELECT "tenant_id", "order_id", "sku" FROM "public"."order_items" WHERE ("tenant_id", "order_id") > ($1, $2) ORDER BY "tenant_id" ASC, "order_id" ASC LIMIT $3',
    );
    expect(nextComposite.params).toEqual(['t-1', 99, 51]);
  });

  it('builds offset fallback pagination SQL and validates inputs', () => {
    const page2 = buildPgReadBatchSql({
      schema: 'public',
      table: 'logs',
      columns: ['created_at', 'msg'],
      orderByColumns: ['created_at'],
      batchSize: 25,
      cursor: { strategy: 'offset_fallback', offset: 25 },
    });
    expect(page2.sql).toBe(
      'SELECT "created_at", "msg" FROM "public"."logs" ORDER BY "created_at" ASC LIMIT $2 OFFSET $1',
    );
    expect(page2.params).toEqual([25, 26]);

    expect(() =>
      buildPgReadBatchSql({
        schema: 'public',
        table: 'users',
        columns: ['email'],
        orderByColumns: ['id'],
        batchSize: 10,
      }),
    ).toThrow(BatchIoError);
  });

  it('chunks parameterized multi-row INSERT statements under parameter ceiling', () => {
    const chunks = buildPgWriteBatchChunks(
      {
        schema: 'public',
        table: 'users',
        columns: ['id', 'email'],
        rows: [
          { id: 1, email: 'a@example.com' },
          { id: 2, email: 'b@example.com' },
          { id: 3, email: 'c@example.com' },
        ],
      },
      4, // max 4 params -> 2 rows per chunk
    );

    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toEqual({
      sql: 'INSERT INTO "public"."users" ("id", "email") VALUES ($1, $2), ($3, $4)',
      params: [1, 'a@example.com', 2, 'b@example.com'],
    });
    expect(chunks[1]).toEqual({
      sql: 'INSERT INTO "public"."users" ("id", "email") VALUES ($1, $2)',
      params: [3, 'c@example.com'],
    });
  });
});
