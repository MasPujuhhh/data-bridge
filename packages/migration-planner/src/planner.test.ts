import { describe, expect, it } from 'vitest';
import type { NormalizedSchema, SchemaMappingConfig } from '@databridge/contracts';
import { buildMigrationPlan } from './planner.js';

const sourceSchema: NormalizedSchema = {
  engine: 'mysql',
  databaseName: 'src',
  serverVersion: '8.4',
  schemas: ['src'],
  inspectedAt: '2026-01-01T00:00:00.000Z',
  tables: [
    {
      schema: 'src',
      name: 'users',
      columns: [
        {
          name: 'id',
          ordinalPosition: 1,
          rawType: 'int',
          normalizedType: 'integer',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: true,
        },
        {
          name: 'email',
          ordinalPosition: 2,
          rawType: 'varchar(255)',
          normalizedType: 'string',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
          maxLength: 255,
        },
        {
          name: 'unused_blob',
          ordinalPosition: 3,
          rawType: 'blob',
          normalizedType: 'binary',
          nullable: true,
          defaultValue: null,
          isAutoIncrement: false,
        },
      ],
      primaryKey: { name: 'PRIMARY', columns: ['id'] },
      foreignKeys: [],
      uniqueConstraints: [],
      indexes: [],
      estimatedRowCount: 1500,
    },
    {
      schema: 'src',
      name: 'audit_logs',
      columns: [
        {
          name: 'message',
          ordinalPosition: 1,
          rawType: 'text',
          normalizedType: 'text',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
        },
      ],
      primaryKey: null,
      foreignKeys: [],
      uniqueConstraints: [],
      indexes: [],
    },
  ],
};

const targetSchema: NormalizedSchema = {
  engine: 'postgres',
  databaseName: 'tgt',
  serverVersion: '16.4',
  schemas: ['public'],
  inspectedAt: '2026-01-01T00:00:00.000Z',
  tables: [
    {
      schema: 'public',
      name: 'users',
      columns: [
        {
          name: 'id',
          ordinalPosition: 1,
          rawType: 'bigint',
          normalizedType: 'bigint',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
        },
        {
          name: 'email',
          ordinalPosition: 2,
          rawType: 'varchar(255)',
          normalizedType: 'string',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
          maxLength: 255,
        },
      ],
      primaryKey: { name: 'users_pkey', columns: ['id'] },
      foreignKeys: [],
      uniqueConstraints: [],
      indexes: [],
    },
    {
      schema: 'public',
      name: 'audit_logs',
      columns: [
        {
          name: 'message',
          ordinalPosition: 1,
          rawType: 'text',
          normalizedType: 'text',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
        },
      ],
      primaryKey: null,
      foreignKeys: [],
      uniqueConstraints: [],
      indexes: [],
    },
  ],
};

describe('@databridge/migration-planner', () => {
  it('defaults to dry-run, selects keyset vs offset_fallback, and projects minimal source columns', () => {
    const mapping: SchemaMappingConfig = {
      tables: [
        {
          sourceSchema: 'src',
          sourceTable: 'users',
          targetSchema: 'public',
          targetTable: 'users',
          ignoredSourceColumns: ['unused_blob'],
          columnMappings: [
            { sourceColumns: ['id'], targetColumn: 'id' },
            { sourceColumns: ['email'], targetColumn: 'email' },
          ],
        },
        {
          sourceSchema: 'src',
          sourceTable: 'audit_logs',
          targetSchema: 'public',
          targetTable: 'audit_logs',
          columnMappings: [{ sourceColumns: ['message'], targetColumn: 'message' }],
        },
      ],
    };

    const plan = buildMigrationPlan(sourceSchema, targetSchema, mapping, { batchSize: 250 });

    expect(plan.mode).toBe('dry-run');
    expect(plan.batchSize).toBe(250);
    expect(plan.canExecute).toBe(true);
    expect(plan.steps).toHaveLength(2);

    const usersStep = plan.steps.find((s) => s.sourceTable === 'users')!;
    expect(usersStep.paginationStrategy).toBe('keyset');
    expect(usersStep.keyColumns).toEqual(['id']);
    // Must not project ignored `unused_blob`
    expect(usersStep.sourceColumnsToRead).toEqual(['id', 'email']);

    const logsStep = plan.steps.find((s) => s.sourceTable === 'audit_logs')!;
    expect(logsStep.paginationStrategy).toBe('offset_fallback');
    expect(logsStep.warnings.length).toBeGreaterThan(0);
    expect(plan.warnings.some((w) => w.code === 'PAGINATION_FALLBACK')).toBe(true);
  });

  it('marks plan as non-executable when mapping preview has blocking errors', () => {
    const invalidMapping: SchemaMappingConfig = {
      tables: [
        {
          sourceSchema: 'src',
          sourceTable: 'users',
          targetSchema: 'public',
          targetTable: 'users',
          columnMappings: [
            // Missing required `email` target column
            { sourceColumns: ['id'], targetColumn: 'id' },
          ],
        },
      ],
    };

    const plan = buildMigrationPlan(sourceSchema, targetSchema, invalidMapping);
    expect(plan.canExecute).toBe(false);
    expect(plan.blockingErrors.some((e) => e.code === 'UNMAPPED_REQUIRED_TARGET_COLUMN')).toBe(true);
  });
});
