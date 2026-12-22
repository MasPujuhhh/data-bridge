import { describe, expect, it } from 'vitest';
import { BatchIoError } from '@databridge/contracts';
import {
  buildPgCountRowsSql,
  buildPgLookupByKeysChunks,
  buildPgReadBatchSql,
  buildPgUpdateBatchQueries,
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

  it('builds parameterized lookup-by-keys and update batch SQL', () => {
    const singleLookup = buildPgLookupByKeysChunks({
      schema: 'public',
      table: 'users',
      selectColumns: ['id', 'email'],
      matchColumns: ['email'],
      keyTuples: [['a@mail.com'], ['b@mail.com']],
    });
    expect(singleLookup[0]).toEqual({
      sql: 'SELECT "id", "email" FROM "public"."users" WHERE "email" IN ($1, $2)',
      params: ['a@mail.com', 'b@mail.com'],
    });

    const compositeLookup = buildPgLookupByKeysChunks({
      schema: 'public',
      table: 'products',
      selectColumns: ['id', 'tenant_id', 'sku'],
      matchColumns: ['tenant_id', 'sku'],
      keyTuples: [['t1', 'SKU-1']],
    });
    expect(compositeLookup[0]).toEqual({
      sql: 'SELECT "id", "tenant_id", "sku" FROM "public"."products" WHERE ("tenant_id", "sku") IN (($1, $2))',
      params: ['t1', 'SKU-1'],
    });

    const updates = buildPgUpdateBatchQueries({
      schema: 'public',
      table: 'users',
      keyColumns: ['id'],
      updates: [{ keyValues: { id: 'uuid-1' }, setValues: { phone: '08123' } }],
    });
    expect(updates[0]).toEqual({
      sql: 'UPDATE "public"."users" SET "phone" = $1 WHERE "id" = $2',
      params: ['08123', 'uuid-1'],
    });
  });
});
