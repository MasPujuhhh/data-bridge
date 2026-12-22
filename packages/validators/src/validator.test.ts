import { describe, expect, it, vi } from 'vitest';
import type {
  DatabaseAdapter,
  MigrationExecutionResult,
  MigrationPlan,
  NormalizedSchema,
} from '@databridge/contracts';
import {
  formatMigrationReportMarkdown,
  generateMigrationReport,
  validateMigration,
} from './index.js';

function createValidationAdapter(handlers: {
  counts: Record<string, number>;
  queryFn?: (sql: string) => Record<string, unknown>[];
}): DatabaseAdapter {
  return {
    engine: 'postgres',
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    isConnected: () => true,
    testConnection: vi.fn(async () => ({ ok: true, engine: 'postgres' as const, latencyMs: 1 })),
    inspectSchema: vi.fn(async () => ({
      engine: 'postgres' as const,
      databaseName: 'db',
      serverVersion: '16',
      schemas: ['public'],
      tables: [],
      inspectedAt: '2026-01-01T00:00:00.000Z',
    })),
    quoteIdentifier: (id) => `"${id}"`,
    executeReadOnlyQuery: vi.fn(async (sql) => (handlers.queryFn ? handlers.queryFn(sql) : []) as never),
    countRows: vi.fn(async (_s, table) => handlers.counts[table] ?? 0),
    readBatch: vi.fn(async () => ({ rows: [], nextCursor: null, hasMore: false })),
    writeBatch: vi.fn(async () => ({ rowsWritten: 0 })),
    findExistingByKeys: vi.fn(async () => []),
    updateBatch: vi.fn(async () => ({ rowsUpdated: 0 })),
    executeDdlStatements: vi.fn(async () => ({ executedCount: 0 })),
  };
}

const samplePlan: MigrationPlan = {
  planId: 'val-plan-1',
  mode: 'execute',
  batchSize: 500,
  createdAt: '2026-01-01T00:00:00.000Z',
  canExecute: true,
  blockingErrors: [],
  warnings: [],
  steps: [
    {
      order: 1,
      sourceSchema: 'src',
      sourceTable: 'orders',
      targetSchema: 'public',
      targetTable: 'orders',
      paginationStrategy: 'keyset',
      keyColumns: ['id'],
      sourceColumnsToRead: ['id', 'user_id'],
      targetColumns: ['id', 'user_id'],
      columnMappings: [
        { sourceColumns: ['id'], targetColumn: 'id' },
        { sourceColumns: ['user_id'], targetColumn: 'user_id' },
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
      },
      estimatedRowCount: 10,
      warnings: [],
    },
  ],
};

const targetSchema: NormalizedSchema = {
  engine: 'postgres',
  databaseName: 'tgt',
  serverVersion: '16',
  schemas: ['public'],
  inspectedAt: '2026-01-01T00:00:00.000Z',
  tables: [
    {
      schema: 'public',
      name: 'orders',
      columns: Object.values(samplePlan.steps[0]!.targetColumnSchemas),
      primaryKey: { name: 'orders_pkey', columns: ['id'] },
      foreignKeys: [
        {
          name: 'fk_orders_user',
          columns: ['user_id'],
          referencedSchema: 'public',
          referencedTable: 'users',
          referencedColumns: ['id'],
          onDelete: 'CASCADE',
          onUpdate: 'NO ACTION',
        },
      ],
      uniqueConstraints: [{ name: 'orders_id_key', columns: ['id'] }],
      indexes: [],
    },
  ],
};

const successExec: MigrationExecutionResult = {
  planId: 'val-plan-1',
  mode: 'execute',
  status: 'completed',
  startedAt: '2026-01-01T00:00:00.000Z',
  finishedAt: '2026-01-01T00:00:01.000Z',
  durationMs: 1000,
  tables: [
    {
      sourceTable: 'src.orders',
      targetTable: 'public.orders',
      status: 'completed',
      batchesProcessed: 1,
      rowsRead: 10,
      rowsTransformed: 10,
      rowsWritten: 10,
      rowsInserted: 10,
      rowsMatched: 0,
      rowsUpdated: 0,
      rowsSkipped: 0,
      rowsWouldWrite: 10,
      rowsFailed: 0,
      durationMs: 900,
      errors: [],
    },
  ],
  totals: {
    rowsRead: 10,
    rowsTransformed: 10,
    rowsWritten: 10,
    rowsInserted: 10,
    rowsMatched: 0,
    rowsUpdated: 0,
    rowsSkipped: 0,
    rowsWouldWrite: 10,
    rowsFailed: 0,
  },
};

describe('@databridge/validators', () => {
  it('passes validation when counts, FKs, duplicates, and nullability are clean and formats Markdown report', async () => {
    const sourceAdapter = createValidationAdapter({ counts: { orders: 10 } });
    const targetAdapter = createValidationAdapter({
      counts: { orders: 10 },
      queryFn: (sql) => {
        if (sql.includes('orphan_count')) return [{ orphan_count: 0 }];
        if (sql.includes('dup_groups')) return [{ dup_groups: 0 }];
        if (sql.includes('null_count')) return [{ null_count: 0 }];
        return [];
      },
    });

    const validation = await validateMigration({
      plan: samplePlan,
      execution: successExec,
      sourceAdapter,
      targetAdapter,
      targetSchema,
    });

    expect(validation.passed).toBe(true);
    expect(validation.summary.totalErrors).toBe(0);

    const report = generateMigrationReport(samplePlan, successExec, validation);
    expect(report.verdict).toBe('SUCCESS');

    const md = formatMigrationReportMarkdown(report);
    expect(md).toContain('**SUCCESS**');
    expect(md).toContain('`public.orders`');
  });

  it('fails validation when orphan FKs, duplicates, nullability violations, or row mismatches exist', async () => {
    const sourceAdapter = createValidationAdapter({ counts: { orders: 10 } });
    const targetAdapter = createValidationAdapter({
      counts: { orders: 8 }, // mismatch!
      queryFn: (sql) => {
        if (sql.includes('orphan_count')) return [{ orphan_count: 2 }];
        if (sql.includes('dup_groups')) return [{ dup_groups: 1 }];
        if (sql.includes('null_count') && sql.includes('"user_id"')) return [{ null_count: 1 }];
        return [{ null_count: 0 }];
      },
    });

    const validation = await validateMigration({
      plan: samplePlan,
      execution: successExec,
      sourceAdapter,
      targetAdapter,
      targetSchema,
    });

    expect(validation.passed).toBe(false);
    const codes = new Set(validation.issues.map((i) => i.code));
    expect(codes.has('TARGET_ROW_COUNT_MISMATCH')).toBe(true);
    expect(codes.has('ORPHAN_FOREIGN_KEY')).toBe(true);
    expect(codes.has('DUPLICATE_TARGET_RECORDS')).toBe(true);
    expect(codes.has('NULLABILITY_VIOLATION')).toBe(true);

    const report = generateMigrationReport(samplePlan, successExec, validation);
    expect(report.verdict).toBe('VALIDATION_FAILED');
  });
});
