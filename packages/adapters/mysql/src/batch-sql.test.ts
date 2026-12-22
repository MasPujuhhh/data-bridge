import { describe, expect, it } from 'vitest';
import { BatchIoError } from '@databridge/contracts';
import {
  buildMySqlCountRowsSql,
  buildMySqlLookupByKeysChunks,
  buildMySqlReadBatchSql,
  buildMySqlUpdateBatchQueries,
  buildMySqlWriteBatchChunks,
} from './batch-sql.js';

describe('MySQL batch SQL builders', () => {
  it('builds safely quoted count and composite keyset SQL', () => {
    expect(buildMySqlCountRowsSql('shop', 'order`items').sql).toBe(
      'SELECT COUNT(*) AS total FROM `shop`.`order``items`',
    );

    const nextComposite = buildMySqlReadBatchSql({
      schema: 'shop',
      table: 'order_items',
      columns: ['tenant_id', 'order_id', 'qty'],
      orderByColumns: ['tenant_id', 'order_id'],
      batchSize: 20,
      cursor: { strategy: 'keyset', lastKeyValues: [1, 500] },
    });

    expect(nextComposite.sql).toBe(
      'SELECT `tenant_id`, `order_id`, `qty` FROM `shop`.`order_items` WHERE (`tenant_id`, `order_id`) > (?, ?) ORDER BY `tenant_id` ASC, `order_id` ASC LIMIT ?',
    );
    expect(nextComposite.params).toEqual([1, 500, 21]);
  });

  it('builds offset fallback and rejects invalid batchSize', () => {
    const offsetPage = buildMySqlReadBatchSql({
      schema: 'shop',
      table: 'events',
      columns: ['ts', 'payload'],
      orderByColumns: ['ts'],
      batchSize: 10,
      cursor: { strategy: 'offset_fallback', offset: 30 },
    });
    expect(offsetPage.sql).toBe(
      'SELECT `ts`, `payload` FROM `shop`.`events` ORDER BY `ts` ASC LIMIT ? OFFSET ?',
    );
    expect(offsetPage.params).toEqual([11, 30]);

    expect(() =>
      buildMySqlReadBatchSql({
        schema: 'shop',
        table: 'events',
        columns: ['ts'],
        orderByColumns: ['ts'],
        batchSize: 0,
      }),
    ).toThrow(BatchIoError);
  });

  it('chunks parameterized multi-row INSERT statements', () => {
    const chunks = buildMySqlWriteBatchChunks(
      {
        schema: 'shop',
        table: 'users',
        columns: ['id', 'email'],
        rows: [
          { id: 1, email: 'a@mail.com' },
          { id: 2, email: 'b@mail.com' },
          { id: 3, email: 'c@mail.com' },
        ],
      },
      4,
    );

    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toEqual({
      sql: 'INSERT INTO `shop`.`users` (`id`, `email`) VALUES (?, ?), (?, ?)',
      params: [1, 'a@mail.com', 2, 'b@mail.com'],
    });
    expect(chunks[1]).toEqual({
      sql: 'INSERT INTO `shop`.`users` (`id`, `email`) VALUES (?, ?)',
      params: [3, 'c@mail.com'],
    });
  });

  it('builds parameterized lookup-by-keys and update batch SQL', () => {
    const compositeLookup = buildMySqlLookupByKeysChunks({
      schema: 'shop',
      table: 'products',
      selectColumns: ['id', 'tenant_id', 'sku'],
      matchColumns: ['tenant_id', 'sku'],
      keyTuples: [
        ['t1', 'A'],
        ['t1', 'B'],
      ],
    });
    expect(compositeLookup[0]).toEqual({
      sql: 'SELECT `id`, `tenant_id`, `sku` FROM `shop`.`products` WHERE (`tenant_id`, `sku`) IN ((?, ?), (?, ?))',
      params: ['t1', 'A', 't1', 'B'],
    });

    const updates = buildMySqlUpdateBatchQueries({
      schema: 'shop',
      table: 'users',
      keyColumns: ['id'],
      updates: [{ keyValues: { id: 'uuid-1' }, setValues: { phone: '08123' } }],
    });
    expect(updates[0]).toEqual({
      sql: 'UPDATE `shop`.`users` SET `phone` = ? WHERE `id` = ?',
      params: ['08123', 'uuid-1'],
    });
  });
});
