import { describe, expect, it, vi } from 'vitest';
import {
  MigrationPlanError,
  type BatchReadRequest,
  type BatchReadResult,
  type DatabaseAdapter,
  type MigrationPlan,
  type RowRecord,
} from '@databridge/contracts';
import { MigrationExecutor } from './migration-executor.js';

function createMemoryAdapter(sourceRows: readonly RowRecord[]): {
  adapter: DatabaseAdapter;
  writtenBatches: RowRecord[][];
} {
  const writtenBatches: RowRecord[][] = [];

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
    countRows: vi.fn(async () => sourceRows.length),
    readBatch: vi.fn(async (req: BatchReadRequest): Promise<BatchReadResult> => {
      let filtered = [...sourceRows];
      if (req.cursor?.strategy === 'keyset') {
        const lastId = Number(req.cursor.lastKeyValues[0]);
        filtered = filtered.filter((r) => Number(r.id) > lastId);
      } else if (req.cursor?.strategy === 'offset_fallback') {
        filtered = filtered.slice(req.cursor.offset);
      }

      const hasMore = filtered.length > req.batchSize;
      const rows = hasMore ? filtered.slice(0, req.batchSize) : filtered;
      const nextCursor =
        hasMore && rows.length > 0
          ? req.cursor?.strategy === 'offset_fallback'
            ? { strategy: 'offset_fallback' as const, offset: req.cursor.offset + rows.length }
            : {
                strategy: 'keyset' as const,
                lastKeyValues: req.orderByColumns.map((col) => rows[rows.length - 1]![col]),
              }
          : null;

      return { rows, nextCursor, hasMore };
    }),
    writeBatch: vi.fn(async (req) => {
      writtenBatches.push([...req.rows]);
      return { rowsWritten: req.rows.length };
    }),
    findExistingByKeys: vi.fn(async () => []),
    updateBatch: vi.fn(async () => ({ rowsUpdated: 0 })),
    executeDdlStatements: vi.fn(async () => ({ executedCount: 0 })),
  };

  return { adapter, writtenBatches };
}

function createSamplePlan(mode: 'dry-run' | 'execute' = 'dry-run'): MigrationPlan {
  return {
    planId: 'plan-001',
    mode,
    batchSize: 2,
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
        targetTable: 'accounts',
        paginationStrategy: 'keyset',
        keyColumns: ['id'],
        sourceColumnsToRead: ['id', 'first_name', 'last_name', 'email', 'status'],
        targetColumns: ['id', 'full_name', 'email', 'status'],
        columnMappings: [
          { sourceColumns: ['id'], targetColumn: 'id' },
          {
            sourceColumns: ['first_name', 'last_name'],
            targetColumn: 'full_name',
            transformation: {
              type: 'custom_expression',
              params: { op: 'concat', separator: ' ' },
            },
          },
          {
            sourceColumns: ['email'],
            targetColumn: 'email',
            transformation: { type: 'custom_expression', params: { op: 'lower' } },
          },
          {
            sourceColumns: ['status'],
            targetColumn: 'status',
            defaultValue: 'active',
            transformation: { type: 'null_to_default' },
          },
        ],
        targetColumnSchemas: {
          id: {
            name: 'id',
            ordinalPosition: 1,
            rawType: 'bigint',
            normalizedType: 'bigint',
            nullable: false,
            defaultValue: null,
            isAutoIncrement: false,
          },
          full_name: {
            name: 'full_name',
            ordinalPosition: 2,
            rawType: 'varchar(20)',
            normalizedType: 'string',
            nullable: false,
            defaultValue: null,
            isAutoIncrement: false,
            maxLength: 20,
          },
          email: {
            name: 'email',
            ordinalPosition: 3,
            rawType: 'varchar(255)',
            normalizedType: 'string',
            nullable: false,
            defaultValue: null,
            isAutoIncrement: false,
            maxLength: 255,
          },
          status: {
            name: 'status',
            ordinalPosition: 4,
            rawType: 'user_status',
            normalizedType: 'enum',
            nullable: false,
            defaultValue: null,
            isAutoIncrement: false,
            enumValues: ['active', 'suspended'],
          },
        },
        estimatedRowCount: 5,
        warnings: [],
      },
    ],
  };
}

describe('MigrationExecutor', () => {
  it('refuses to execute a non-executable plan', async () => {
    const executor = new MigrationExecutor();
    const { adapter } = createMemoryAdapter([]);
    const blockedPlan: MigrationPlan = { ...createSamplePlan(), canExecute: false };

    await expect(executor.execute(blockedPlan, adapter, adapter)).rejects.toThrow(
      MigrationPlanError,
    );
  });

  it('executes dry-run across multiple batches without ever calling targetAdapter.writeBatch', async () => {
    const rows: RowRecord[] = [
      { id: 1, first_name: 'Andi', last_name: 'Wijaya', email: 'ANDI@Mail.com', status: null },
      { id: 2, first_name: 'Budi', last_name: 'Hartono', email: 'BUDI@Mail.com', status: 'active' },
      { id: 3, first_name: 'Citra', last_name: 'Dewi', email: 'CITRA@Mail.com', status: 'suspended' },
    ];
    const source = createMemoryAdapter(rows);
    const target = createMemoryAdapter([]);
    const executor = new MigrationExecutor();

    const result = await executor.execute(createSamplePlan('dry-run'), source.adapter, target.adapter, {
      dryRunSampleSize: 2,
    });

    expect(result.status).toBe('completed');
    expect(result.mode).toBe('dry-run');
    expect(result.totals).toMatchObject({
      rowsRead: 3,
      rowsTransformed: 3,
      rowsWritten: 0,
      rowsWouldWrite: 3,
      rowsFailed: 0,
    });
    expect(target.adapter.writeBatch).not.toHaveBeenCalled();
    expect(result.tables[0]?.batchesProcessed).toBe(2);
    expect(result.tables[0]?.sampleRows).toEqual([
      { id: 1, full_name: 'Andi Wijaya', email: 'andi@mail.com', status: 'active' },
      { id: 2, full_name: 'Budi Hartono', email: 'budi@mail.com', status: 'active' },
    ]);
  });

  it('detects target constraint violations (maxLength, enum, NOT NULL) during dry-run', async () => {
    const rows: RowRecord[] = [
      { id: 1, first_name: 'VeryLongFirstNameHere', last_name: 'TooLong', email: 'a@b.com', status: 'active' },
      { id: 2, first_name: 'Ok', last_name: 'User', email: 'b@b.com', status: 'deleted' },
      { id: 3, first_name: 'Good', last_name: 'User', email: null, status: 'active' },
    ];
    const source = createMemoryAdapter(rows);
    const target = createMemoryAdapter([]);
    const executor = new MigrationExecutor();

    const result = await executor.execute(createSamplePlan('dry-run'), source.adapter, target.adapter, {
      stopOnError: false,
    });

    expect(result.status).toBe('failed');
    expect(result.totals.rowsFailed).toBe(3);
    expect(result.tables[0]?.errors.map((e) => e.code)).toEqual([
      'TARGET_LENGTH_EXCEEDED',
      'TARGET_ENUM_VIOLATION',
      'TARGET_NOT_NULL_VIOLATION',
    ]);
  });

  it('writes batches in execute mode and reports progress events', async () => {
    const rows: RowRecord[] = [
      { id: 1, first_name: 'Andi', last_name: 'A', email: 'A@MAIL.COM', status: 'active' },
      { id: 2, first_name: 'Budi', last_name: 'B', email: 'B@MAIL.COM', status: 'active' },
      { id: 3, first_name: 'Citra', last_name: 'C', email: 'C@MAIL.COM', status: 'suspended' },
    ];
    const source = createMemoryAdapter(rows);
    const target = createMemoryAdapter([]);
    const progressEvents: number[] = [];
    const executor = new MigrationExecutor();

    const result = await executor.execute(createSamplePlan('execute'), source.adapter, target.adapter, {
      onProgress: (ev) => progressEvents.push(ev.rowsWrittenSoFar),
    });

    expect(result.status).toBe('completed');
    expect(result.totals.rowsWritten).toBe(3);
    expect(target.writtenBatches).toHaveLength(2);
    expect(target.writtenBatches[0]).toHaveLength(2);
    expect(target.writtenBatches[1]).toHaveLength(1);
    expect(progressEvents).toEqual([2, 3]);
  });

  it('supports cooperative cancellation via AbortSignal', async () => {
    const rows: RowRecord[] = [
      { id: 1, first_name: 'A', last_name: '1', email: 'a@x.com', status: 'active' },
      { id: 2, first_name: 'B', last_name: '2', email: 'b@x.com', status: 'active' },
      { id: 3, first_name: 'C', last_name: '3', email: 'c@x.com', status: 'active' },
    ];
    const source = createMemoryAdapter(rows);
    const target = createMemoryAdapter([]);
    const controller = new AbortController();
    const executor = new MigrationExecutor();

    const result = await executor.execute(createSamplePlan('execute'), source.adapter, target.adapter, {
      signal: controller.signal,
      onProgress: () => controller.abort(),
    });

    expect(result.status).toBe('cancelled');
    expect(result.totals.rowsWritten).toBe(2);
    expect(target.writtenBatches).toHaveLength(1);
  });

  it('serializes JS arrays, objects, and plain strings safely for target JSON columns', async () => {
    const rows: RowRecord[] = [
      { id: 1, layout: [{ seat: 1 }, { seat: 2 }], meta: { floor: 1 }, note_json: 'plain-text' },
      { id: 2, layout: null, meta: '{"already":"json"}', note_json: '' },
    ];
    const source = createMemoryAdapter(rows);
    const target = createMemoryAdapter([]);
    const executor = new MigrationExecutor();

    const jsonPlan: MigrationPlan = {
      planId: 'plan-json-1',
      mode: 'execute',
      batchSize: 10,
      createdAt: '2026-01-01T00:00:00.000Z',
      canExecute: true,
      blockingErrors: [],
      warnings: [],
      steps: [
        {
          order: 1,
          sourceSchema: 'public',
          sourceTable: 'ms_tables',
          targetSchema: 'public',
          targetTable: 'ms_tables',
          paginationStrategy: 'keyset',
          keyColumns: ['id'],
          sourceColumnsToRead: ['id', 'layout', 'meta', 'note_json'],
          targetColumns: ['id', 'layout', 'meta', 'note_json'],
          columnMappings: [
            { sourceColumns: ['id'], targetColumn: 'id' },
            { sourceColumns: ['layout'], targetColumn: 'layout' },
            { sourceColumns: ['meta'], targetColumn: 'meta' },
            { sourceColumns: ['note_json'], targetColumn: 'note_json' },
          ],
          targetColumnSchemas: {
            id: {
              name: 'id',
              ordinalPosition: 1,
              rawType: 'integer',
              normalizedType: 'integer',
              nullable: false,
              defaultValue: null,
              isAutoIncrement: false,
            },
            layout: {
              name: 'layout',
              ordinalPosition: 2,
              rawType: 'json',
              normalizedType: 'json',
              nullable: true,
              defaultValue: null,
              isAutoIncrement: false,
            },
            meta: {
              name: 'meta',
              ordinalPosition: 3,
              rawType: 'jsonb',
              normalizedType: 'json',
              nullable: true,
              defaultValue: null,
              isAutoIncrement: false,
            },
            note_json: {
              name: 'note_json',
              ordinalPosition: 4,
              rawType: 'json',
              normalizedType: 'json',
              nullable: true,
              defaultValue: null,
              isAutoIncrement: false,
            },
          },
          estimatedRowCount: 2,
          warnings: [],
        },
      ],
    };

    const result = await executor.execute(jsonPlan, source.adapter, target.adapter);
    expect(result.status).toBe('completed');
    expect(target.writtenBatches[0]).toEqual([
      {
        id: 1,
        layout: '[{"seat":1},{"seat":2}]',
        meta: '{"floor":1}',
        note_json: '"plain-text"',
      },
      {
        id: 2,
        layout: null,
        meta: '{"already":"json"}',
        note_json: '""',
      },
    ]);
  });
});
