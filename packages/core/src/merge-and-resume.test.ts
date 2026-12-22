import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BatchIoError,
  type BatchLookupRequest,
  type BatchReadRequest,
  type BatchReadResult,
  type BatchUpdateRequest,
  type DatabaseAdapter,
  type MigrationPlan,
  type RowRecord,
} from '@databridge/contracts';
import { SqliteCheckpointStore } from './checkpoint-store.js';
import { SqliteIdMappingRegistry } from './id-mapping-registry.js';
import { MigrationExecutor } from './migration-executor.js';

function createStatefulAdapter(initialTables: Record<string, RowRecord[]>): {
  adapter: DatabaseAdapter;
  tables: Record<string, RowRecord[]>;
} {
  const tables: Record<string, RowRecord[]> = {};
  for (const [k, rows] of Object.entries(initialTables)) {
    tables[k] = rows.map((r) => ({ ...r }));
  }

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
    countRows: vi.fn(async (_s, table) => (tables[table] ?? []).length),
    readBatch: vi.fn(async (req: BatchReadRequest): Promise<BatchReadResult> => {
      let rows = [...(tables[req.table] ?? [])];
      if (req.cursor?.strategy === 'keyset') {
        const lastVal = Number(req.cursor.lastKeyValues[0]);
        rows = rows.filter((r) => Number(r[req.orderByColumns[0]!]) > lastVal);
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
      const bucket = tables[req.table] ?? [];
      for (const r of req.rows) {
        bucket.push({ ...r });
      }
      tables[req.table] = bucket;
      return { rowsWritten: req.rows.length };
    }),
    findExistingByKeys: vi.fn(async (req: BatchLookupRequest) => {
      const bucket = tables[req.table] ?? [];
      return bucket.filter((row) =>
        req.keyTuples.some((tuple) =>
          req.matchColumns.every((col, idx) => row[col] === tuple[idx]),
        ),
      );
    }),
    updateBatch: vi.fn(async (req: BatchUpdateRequest) => {
      const bucket = tables[req.table] ?? [];
      let updated = 0;
      for (const item of req.updates) {
        for (const row of bucket) {
          if (req.keyColumns.every((k) => row[k] === item.keyValues[k])) {
            Object.assign(row, item.setValues);
            updated++;
          }
        }
      }
      return { rowsUpdated: updated };
    }),
    executeDdlStatements: vi.fn(async () => ({ executedCount: 0 })),
  };

  return { adapter, tables };
}

describe('Sprint 5 Merge + FK Reuse & Sprint 6 Checkpoint/Retry/Resume', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('reuses existing destination UUID on email match and resolves child orders.user_id to reused UUID', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'databridge-merge-'));
    tempDirs.push(dir);

    const source = createStatefulAdapter({
      users: [
        { id: 1, email: 'andi@mail.com', name: 'Legacy Andi', phone: '08111' },
        { id: 2, email: 'budi@mail.com', name: 'New Budi', phone: '08222' },
      ],
      orders: [
        { id: 10, user_id: 1, total: 500 },
        { id: 20, user_id: 2, total: 900 },
      ],
    });

    // Destination already has Andi with UUID-001 (prod name preserved, empty phone filled!)
    const target = createStatefulAdapter({
      users: [{ id: 'UUID-001', email: 'andi@mail.com', name: 'Prod Andi', phone: null }],
      orders: [],
    });

    const plan: MigrationPlan = {
      planId: 'merge-plan-1',
      mode: 'execute',
      batchSize: 10,
      createdAt: '2026-01-01T00:00:00.000Z',
      canExecute: true,
      blockingErrors: [],
      warnings: [],
      steps: [
        {
          order: 1,
          sourceSchema: 'legacy',
          sourceTable: 'users',
          targetSchema: 'public',
          targetTable: 'users',
          paginationStrategy: 'keyset',
          keyColumns: ['id'],
          sourceColumnsToRead: ['id', 'email', 'name', 'phone'],
          targetColumns: ['id', 'email', 'name', 'phone'],
          targetPkColumns: ['id'],
          mergePolicy: {
            strategy: 'unique_column',
            matchColumns: ['email'],
            conflictPolicy: 'preserve_destination',
            columnPolicies: { phone: 'update_if_empty' },
          },
          primaryKeyMapping: {
            sourcePkColumns: ['id'],
            targetPkColumns: ['id'],
            registerMapping: true,
          },
          columnMappings: [
            { sourceColumns: ['id'], targetColumn: 'id', transformation: { type: 'generate_uuid' } },
            { sourceColumns: ['email'], targetColumn: 'email' },
            { sourceColumns: ['name'], targetColumn: 'name' },
            { sourceColumns: ['phone'], targetColumn: 'phone' },
          ],
          targetColumnSchemas: {},
          estimatedRowCount: 2,
          warnings: [],
        },
        {
          order: 2,
          sourceSchema: 'legacy',
          sourceTable: 'orders',
          targetSchema: 'public',
          targetTable: 'orders',
          paginationStrategy: 'keyset',
          keyColumns: ['id'],
          sourceColumnsToRead: ['id', 'user_id', 'total'],
          targetColumns: ['id', 'user_id', 'total'],
          targetPkColumns: ['id'],
          primaryKeyMapping: {
            sourcePkColumns: ['id'],
            targetPkColumns: ['id'],
            registerMapping: false,
          },
          foreignKeyResolutions: [
            {
              constraintName: 'fk_orders_user',
              sourceColumn: 'user_id',
              targetColumn: 'user_id',
              referencedSourceTable: 'legacy.users',
              referencedTargetTable: 'public.users',
              nullable: false,
            },
          ],
          columnMappings: [
            { sourceColumns: ['id'], targetColumn: 'id', transformation: { type: 'generate_uuid' } },
            { sourceColumns: ['user_id'], targetColumn: 'user_id' },
            { sourceColumns: ['total'], targetColumn: 'total' },
          ],
          targetColumnSchemas: {},
          estimatedRowCount: 2,
          warnings: [],
        },
      ],
    };

    const idRegistry = new SqliteIdMappingRegistry(join(dir, 'ids.sqlite'));
    await idRegistry.init();

    const executor = new MigrationExecutor();
    const result = await executor.execute(plan, source.adapter, target.adapter, {
      idMappingRegistry: idRegistry,
    });

    expect(result.status).toBe('completed');
    expect(target.tables.users).toHaveLength(2); // No duplicate Andi!

    const andi = target.tables.users!.find((u) => u.email === 'andi@mail.com')!;
    expect(andi.id).toBe('UUID-001');
    expect(andi.name).toBe('Prod Andi'); // Preserved!
    expect(andi.phone).toBe('08111'); // Filled via update_if_empty!

    const budi = target.tables.users!.find((u) => u.email === 'budi@mail.com')!;
    expect(budi.id).not.toBe('UUID-001');

    // Verify orders FK resolved to reused UUID-001 and new Budi UUID
    const orderForAndi = target.tables.orders!.find((o) => o.total === 500)!;
    const orderForBudi = target.tables.orders!.find((o) => o.total === 900)!;
    expect(orderForAndi.user_id).toBe('UUID-001');
    expect(orderForBudi.user_id).toBe(budi.id);

    const mappingRecord = await idRegistry.lookupOne('merge-plan-1', 'legacy.users', '1');
    expect(mappingRecord?.targetId).toBe('UUID-001');
    expect(mappingRecord?.matchType).toBe('matched');

    await idRegistry.close();
  });

  it('recovers from failed batch using disk checkpoints on resume and retries transient BatchIoError', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'databridge-resume-'));
    tempDirs.push(dir);
    const checkpointFile = join(dir, 'checkpoints.sqlite');

    const source = createStatefulAdapter({
      items: [
        { id: 1, name: 'A' },
        { id: 2, name: 'B' },
        { id: 3, name: 'C' },
        { id: 4, name: 'D' },
      ],
    });
    const target = createStatefulAdapter({ items: [] });

    // Fail on the 2nd writeBatch call during initial run
    let writeCalls = 0;
    const origWrite = target.adapter.writeBatch;
    target.adapter.writeBatch = vi.fn(async (req) => {
      writeCalls++;
      if (writeCalls === 2) {
        throw new BatchIoError('Simulated network drop on batch 2');
      }
      return origWrite(req);
    });

    const plan: MigrationPlan = {
      planId: 'resume-plan-1',
      mode: 'execute',
      batchSize: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
      canExecute: true,
      blockingErrors: [],
      warnings: [],
      steps: [
        {
          order: 1,
          sourceSchema: 'src',
          sourceTable: 'items',
          targetSchema: 'public',
          targetTable: 'items',
          paginationStrategy: 'keyset',
          keyColumns: ['id'],
          sourceColumnsToRead: ['id', 'name'],
          targetColumns: ['id', 'name'],
          columnMappings: [
            { sourceColumns: ['id'], targetColumn: 'id' },
            { sourceColumns: ['name'], targetColumn: 'name' },
          ],
          targetColumnSchemas: {},
          estimatedRowCount: 4,
          warnings: [],
        },
      ],
    };

    const store1 = new SqliteCheckpointStore(checkpointFile);
    await store1.init();

    const executor = new MigrationExecutor();
    const firstRun = await executor.execute(plan, source.adapter, target.adapter, {
      checkpointStore: store1,
    });

    expect(firstRun.status).toBe('failed');
    expect(target.tables.items).toHaveLength(2); // Batch 1 committed cleanly
    const failedCp = await store1.load('resume-plan-1', 'public.items');
    expect(failedCp?.status).toBe('failed');
    expect(failedCp?.lastCursor).toEqual({ strategy: 'keyset', lastKeyValues: [2] });
    await store1.close();

    // Reopen checkpoint store from disk; simulate 1 transient glitch then succeed via retry!
    let resumeWriteAttempts = 0;
    target.adapter.writeBatch = vi.fn(async (req) => {
      resumeWriteAttempts++;
      if (resumeWriteAttempts === 1) {
        throw new BatchIoError('Transient connection hiccup');
      }
      return origWrite(req);
    });

    const store2 = new SqliteCheckpointStore(checkpointFile);
    await store2.init();
    try {
      const resumed = await executor.execute(plan, source.adapter, target.adapter, {
        checkpointStore: store2,
        resume: true,
        batchRetry: { maxAttempts: 3, baseDelayMs: 1 },
      });

      expect(resumed.status).toBe('completed');
      // Total target rows must be exactly 4 (no duplicate batch 1 rows!)
      expect(target.tables.items?.map((r) => r.id)).toEqual([1, 2, 3, 4]);
      const finalCp = await store2.load('resume-plan-1', 'public.items');
      expect(finalCp?.status).toBe('completed');
      expect(finalCp?.rowsRead).toBe(4);
      expect(finalCp?.rowsInserted).toBe(4);
    } finally {
      await store2.close();
    }
  });
});
