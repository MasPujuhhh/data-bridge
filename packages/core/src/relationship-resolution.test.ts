import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MigrationPlanError,
  type BatchReadRequest,
  type BatchReadResult,
  type DatabaseAdapter,
  type MigrationPlan,
  type RowRecord,
} from '@databridge/contracts';
import { SqliteIdMappingRegistry } from './id-mapping-registry.js';
import { MigrationExecutor } from './migration-executor.js';

function createMultiTableAdapter(dataByTable: Record<string, readonly RowRecord[]>): {
  adapter: DatabaseAdapter;
  writtenByTable: Record<string, RowRecord[]>;
} {
  const writtenByTable: Record<string, RowRecord[]> = {};

  const adapter: DatabaseAdapter = {
    engine: 'postgres',
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    isConnected: () => true,
    testConnection: vi.fn(async () => ({ ok: true, engine: 'postgres' as const, latencyMs: 1 })),
    inspectSchema: vi.fn(async () => ({
      engine: 'postgres' as const,
      databaseName: 'test',
      serverVersion: '16',
      schemas: ['public'],
      tables: [],
      inspectedAt: '2026-01-01T00:00:00.000Z',
    })),
    quoteIdentifier: (id) => `"${id}"`,
    executeReadOnlyQuery: vi.fn(async () => []),
    countRows: vi.fn(async (_s, table) => (dataByTable[table] ?? []).length),
    readBatch: vi.fn(async (req: BatchReadRequest): Promise<BatchReadResult> => {
      let rows = [...(dataByTable[req.table] ?? [])];
      if (req.cursor?.strategy === 'keyset') {
        const lastKey = req.cursor.lastKeyValues[0];
        rows = rows.filter((r) => String(r[req.orderByColumns[0]!]) > String(lastKey));
      }
      const hasMore = rows.length > req.batchSize;
      const page = hasMore ? rows.slice(0, req.batchSize) : rows;
      return {
        rows: page,
        hasMore,
        nextCursor:
          hasMore && page.length > 0
            ? {
                strategy: 'keyset',
                lastKeyValues: req.orderByColumns.map((c) => page[page.length - 1]![c]),
              }
            : null,
      };
    }),
    writeBatch: vi.fn(async (req) => {
      const bucket = writtenByTable[req.table] ?? [];
      bucket.push(...req.rows);
      writtenByTable[req.table] = bucket;
      return { rowsWritten: req.rows.length };
    }),
    findExistingByKeys: vi.fn(async () => []),
    updateBatch: vi.fn(async () => ({ rowsUpdated: 0 })),
    executeDdlStatements: vi.fn(async () => ({ executedCount: 0 })),
  };

  return { adapter, writtenByTable };
}

function createThreeTierPlan(mode: 'dry-run' | 'execute'): MigrationPlan {
  return {
    planId: 'mig-int-to-uuid',
    mode,
    batchSize: 10,
    createdAt: '2026-01-01T00:00:00.000Z',
    canExecute: true,
    blockingErrors: [],
    warnings: [],
    steps: [
      {
        order: 1,
        sourceSchema: 'shop',
        sourceTable: 'users',
        targetSchema: 'public',
        targetTable: 'users',
        paginationStrategy: 'keyset',
        keyColumns: ['id'],
        sourceColumnsToRead: ['id', 'email'],
        targetColumns: ['id', 'email'],
        columnMappings: [
          { sourceColumns: ['id'], targetColumn: 'id', transformation: { type: 'int_to_uuid' } },
          { sourceColumns: ['email'], targetColumn: 'email' },
        ],
        targetColumnSchemas: {
          id: {
            name: 'id',
            ordinalPosition: 1,
            rawType: 'uuid',
            normalizedType: 'uuid',
            nullable: false,
            defaultValue: null,
            isAutoIncrement: false,
          },
          email: {
            name: 'email',
            ordinalPosition: 2,
            rawType: 'varchar(255)',
            normalizedType: 'string',
            nullable: false,
            defaultValue: null,
            isAutoIncrement: false,
            maxLength: 255,
          },
        },
        primaryKeyMapping: {
          sourcePkColumns: ['id'],
          targetPkColumns: ['id'],
          registerMapping: true,
        },
        estimatedRowCount: 2,
        warnings: [],
      },
      {
        order: 2,
        sourceSchema: 'shop',
        sourceTable: 'orders',
        targetSchema: 'public',
        targetTable: 'orders',
        paginationStrategy: 'keyset',
        keyColumns: ['id'],
        sourceColumnsToRead: ['id', 'user_id', 'referrer_user_id'],
        targetColumns: ['id', 'user_id', 'referrer_user_id'],
        columnMappings: [
          { sourceColumns: ['id'], targetColumn: 'id', transformation: { type: 'generate_uuid' } },
          { sourceColumns: ['user_id'], targetColumn: 'user_id' },
          { sourceColumns: ['referrer_user_id'], targetColumn: 'referrer_user_id' },
        ],
        targetColumnSchemas: {
          id: {
            name: 'id',
            ordinalPosition: 1,
            rawType: 'uuid',
            normalizedType: 'uuid',
            nullable: false,
            defaultValue: null,
            isAutoIncrement: false,
          },
          user_id: {
            name: 'user_id',
            ordinalPosition: 2,
            rawType: 'uuid',
            normalizedType: 'uuid',
            nullable: false,
            defaultValue: null,
            isAutoIncrement: false,
          },
          referrer_user_id: {
            name: 'referrer_user_id',
            ordinalPosition: 3,
            rawType: 'uuid',
            normalizedType: 'uuid',
            nullable: true,
            defaultValue: null,
            isAutoIncrement: false,
          },
        },
        primaryKeyMapping: {
          sourcePkColumns: ['id'],
          targetPkColumns: ['id'],
          registerMapping: true,
        },
        foreignKeyResolutions: [
          {
            constraintName: 'fk_orders_user',
            sourceColumn: 'user_id',
            targetColumn: 'user_id',
            referencedSourceTable: 'shop.users',
            referencedTargetTable: 'public.users',
            nullable: false,
          },
          {
            constraintName: 'fk_orders_referrer',
            sourceColumn: 'referrer_user_id',
            targetColumn: 'referrer_user_id',
            referencedSourceTable: 'shop.users',
            referencedTargetTable: 'public.users',
            nullable: true,
          },
        ],
        estimatedRowCount: 2,
        warnings: [],
      },
      {
        order: 3,
        sourceSchema: 'shop',
        sourceTable: 'order_items',
        targetSchema: 'public',
        targetTable: 'order_items',
        paginationStrategy: 'keyset',
        keyColumns: ['id'],
        sourceColumnsToRead: ['id', 'order_id', 'sku'],
        targetColumns: ['id', 'order_id', 'sku'],
        columnMappings: [
          { sourceColumns: ['id'], targetColumn: 'id', transformation: { type: 'generate_uuid' } },
          { sourceColumns: ['order_id'], targetColumn: 'order_id' },
          { sourceColumns: ['sku'], targetColumn: 'sku' },
        ],
        targetColumnSchemas: {
          id: {
            name: 'id',
            ordinalPosition: 1,
            rawType: 'uuid',
            normalizedType: 'uuid',
            nullable: false,
            defaultValue: null,
            isAutoIncrement: false,
          },
          order_id: {
            name: 'order_id',
            ordinalPosition: 2,
            rawType: 'uuid',
            normalizedType: 'uuid',
            nullable: false,
            defaultValue: null,
            isAutoIncrement: false,
          },
          sku: {
            name: 'sku',
            ordinalPosition: 3,
            rawType: 'varchar(64)',
            normalizedType: 'string',
            nullable: false,
            defaultValue: null,
            isAutoIncrement: false,
            maxLength: 64,
          },
        },
        primaryKeyMapping: {
          sourcePkColumns: ['id'],
          targetPkColumns: ['id'],
          registerMapping: false,
        },
        foreignKeyResolutions: [
          {
            constraintName: 'fk_items_order',
            sourceColumn: 'order_id',
            targetColumn: 'order_id',
            referencedSourceTable: 'shop.orders',
            referencedTargetTable: 'public.orders',
            nullable: false,
          },
        ],
        estimatedRowCount: 2,
        warnings: [],
      },
    ],
  };
}

describe('End-to-End Foreign Key Preservation & ID Mapping', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('requires a durable IdMappingRegistry in execute mode when PK/FK mappings are needed', async () => {
    const source = createMultiTableAdapter({ users: [], orders: [], order_items: [] });
    const target = createMultiTableAdapter({});
    const executor = new MigrationExecutor();

    await expect(
      executor.execute(createThreeTierPlan('execute'), source.adapter, target.adapter),
    ).rejects.toThrow(MigrationPlanError);
  });

  it('preserves 3-tier FK integrity (users -> orders -> order_items) across INT -> UUID and reuses IDs on retry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'databridge-fk-'));
    tempDirs.push(dir);
    const dbFile = join(dir, 'mappings.sqlite');

    const sourceData = {
      users: [
        { id: 1, email: 'andi@mail.com' },
        { id: 2, email: 'budi@mail.com' },
      ],
      orders: [
        { id: 10, user_id: 1, referrer_user_id: null },
        { id: 20, user_id: 2, referrer_user_id: 1 },
      ],
      order_items: [
        { id: 100, order_id: 10, sku: 'SKU-A' },
        { id: 101, order_id: 20, sku: 'SKU-B' },
      ],
    };

    const source = createMultiTableAdapter(sourceData);
    const target = createMultiTableAdapter({});
    const registry = new SqliteIdMappingRegistry(dbFile);
    await registry.init();

    const executor = new MigrationExecutor();
    const res = await executor.execute(
      createThreeTierPlan('execute'),
      source.adapter,
      target.adapter,
      { idMappingRegistry: registry },
    );

    expect(res.status).toBe('completed');
    expect(res.totals.rowsWritten).toBe(6);

    const writtenUsers = target.writtenByTable.users!;
    const writtenOrders = target.writtenByTable.orders!;
    const writtenItems = target.writtenByTable.order_items!;

    const andiUuid = writtenUsers.find((u) => u.email === 'andi@mail.com')!.id as string;
    const budiUuid = writtenUsers.find((u) => u.email === 'budi@mail.com')!.id as string;
    expect(andiUuid).not.toBe(budiUuid);

    const order10 = writtenOrders.find((o) => o.user_id === andiUuid)!;
    const order20 = writtenOrders.find((o) => o.user_id === budiUuid)!;
    expect(order10.referrer_user_id).toBeNull();
    expect(order20.referrer_user_id).toBe(andiUuid);

    const itemA = writtenItems.find((i) => i.sku === 'SKU-A')!;
    const itemB = writtenItems.find((i) => i.sku === 'SKU-B')!;
    expect(itemA.order_id).toBe(order10.id);
    expect(itemB.order_id).toBe(order20.id);

    await registry.close();

    // Simulate retry after restart: reopen SQLite registry and re-run dry-run -> MUST reuse identical UUIDs!
    const reopened = new SqliteIdMappingRegistry(dbFile);
    await reopened.init();
    const retryRes = await executor.execute(
      createThreeTierPlan('dry-run'),
      source.adapter,
      target.adapter,
      { idMappingRegistry: reopened },
    );
    expect(retryRes.status).toBe('completed');
    const retryUsers = retryRes.tables[0]?.sampleRows ?? [];
    expect(retryUsers.find((u) => u.email === 'andi@mail.com')?.id).toBe(andiUuid);
    expect(retryUsers.find((u) => u.email === 'budi@mail.com')?.id).toBe(budiUuid);
    await reopened.close();
  });

  it('fails loudly with MISSING_REFERENCE_ERROR when a child row references an orphan parent ID', async () => {
    const sourceData = {
      users: [{ id: 1, email: 'andi@mail.com' }],
      orders: [
        { id: 10, user_id: 999, referrer_user_id: null }, // orphan user_id!
      ],
      order_items: [],
    };

    const source = createMultiTableAdapter(sourceData);
    const target = createMultiTableAdapter({});
    const executor = new MigrationExecutor();

    // Even in dry-run mode, missing FK references MUST be caught!
    const res = await executor.execute(
      createThreeTierPlan('dry-run'),
      source.adapter,
      target.adapter,
    );

    expect(res.status).toBe('failed');
    const ordersResult = res.tables.find((t) => t.targetTable === 'public.orders')!;
    expect(ordersResult.status).toBe('failed');
    expect(ordersResult.errors[0]?.code).toBe('MISSING_REFERENCE_ERROR');
    expect(ordersResult.errors[0]?.message).toContain('999');
  });
});
