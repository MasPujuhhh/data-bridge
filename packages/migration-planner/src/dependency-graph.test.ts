import { describe, expect, it } from 'vitest';
import type { NormalizedSchema, SchemaMappingConfig } from '@databridge/contracts';
import { buildDependencyGraph } from './dependency-graph.js';
import { buildMigrationPlan } from './planner.js';

function makeIntCol(name: string, nullable = false) {
  return {
    name,
    ordinalPosition: 1,
    rawType: 'int',
    normalizedType: 'integer' as const,
    nullable,
    defaultValue: null,
    isAutoIncrement: false,
  };
}

function makeUuidCol(name: string, nullable = false) {
  return {
    name,
    ordinalPosition: 1,
    rawType: 'uuid',
    normalizedType: 'uuid' as const,
    nullable,
    defaultValue: null,
    isAutoIncrement: false,
  };
}

describe('Foreign Key Dependency Graph & Planner Ordering', () => {
  it('orders parent tables strictly before children regardless of mapping input order', () => {
    const source: NormalizedSchema = {
      engine: 'mysql',
      databaseName: 'shop',
      serverVersion: '8.4',
      schemas: ['shop'],
      inspectedAt: '2026-01-01T00:00:00.000Z',
      tables: [
        {
          schema: 'shop',
          name: 'order_items',
          columns: [makeIntCol('id'), makeIntCol('order_id')],
          primaryKey: { name: 'PRIMARY', columns: ['id'] },
          foreignKeys: [
            {
              name: 'fk_items_order',
              columns: ['order_id'],
              referencedSchema: 'shop',
              referencedTable: 'orders',
              referencedColumns: ['id'],
              onDelete: 'CASCADE',
              onUpdate: 'NO ACTION',
            },
          ],
          uniqueConstraints: [],
          indexes: [],
        },
        {
          schema: 'shop',
          name: 'orders',
          columns: [makeIntCol('id'), makeIntCol('user_id')],
          primaryKey: { name: 'PRIMARY', columns: ['id'] },
          foreignKeys: [
            {
              name: 'fk_orders_user',
              columns: ['user_id'],
              referencedSchema: 'shop',
              referencedTable: 'users',
              referencedColumns: ['id'],
              onDelete: 'CASCADE',
              onUpdate: 'NO ACTION',
            },
          ],
          uniqueConstraints: [],
          indexes: [],
        },
        {
          schema: 'shop',
          name: 'users',
          columns: [makeIntCol('id')],
          primaryKey: { name: 'PRIMARY', columns: ['id'] },
          foreignKeys: [],
          uniqueConstraints: [],
          indexes: [],
        },
      ],
    };

    const target: NormalizedSchema = {
      engine: 'postgres',
      databaseName: 'modern',
      serverVersion: '16.4',
      schemas: ['public'],
      inspectedAt: '2026-01-01T00:00:00.000Z',
      tables: [
        {
          schema: 'public',
          name: 'users',
          columns: [makeUuidCol('id')],
          primaryKey: { name: 'users_pkey', columns: ['id'] },
          foreignKeys: [],
          uniqueConstraints: [],
          indexes: [],
        },
        {
          schema: 'public',
          name: 'orders',
          columns: [makeUuidCol('id'), makeUuidCol('user_id')],
          primaryKey: { name: 'orders_pkey', columns: ['id'] },
          foreignKeys: [],
          uniqueConstraints: [],
          indexes: [],
        },
        {
          schema: 'public',
          name: 'order_items',
          columns: [makeUuidCol('id'), makeUuidCol('order_id')],
          primaryKey: { name: 'order_items_pkey', columns: ['id'] },
          foreignKeys: [],
          uniqueConstraints: [],
          indexes: [],
        },
      ],
    };

    // Intentionally pass tables in WRONG reverse order: order_items -> orders -> users
    const mapping: SchemaMappingConfig = {
      tables: [
        {
          sourceSchema: 'shop',
          sourceTable: 'order_items',
          targetSchema: 'public',
          targetTable: 'order_items',
          columnMappings: [
            { sourceColumns: ['id'], targetColumn: 'id', transformation: { type: 'int_to_uuid' } },
            { sourceColumns: ['order_id'], targetColumn: 'order_id' },
          ],
        },
        {
          sourceSchema: 'shop',
          sourceTable: 'orders',
          targetSchema: 'public',
          targetTable: 'orders',
          columnMappings: [
            { sourceColumns: ['id'], targetColumn: 'id', transformation: { type: 'int_to_uuid' } },
            { sourceColumns: ['user_id'], targetColumn: 'user_id' },
          ],
        },
        {
          sourceSchema: 'shop',
          sourceTable: 'users',
          targetSchema: 'public',
          targetTable: 'users',
          columnMappings: [
            { sourceColumns: ['id'], targetColumn: 'id', transformation: { type: 'int_to_uuid' } },
          ],
        },
      ],
    };

    const plan = buildMigrationPlan(source, target, mapping);
    expect(plan.canExecute).toBe(true);
    expect(plan.steps.map((s) => s.sourceTable)).toEqual(['users', 'orders', 'order_items']);
    expect(plan.steps[0]?.primaryKeyMapping?.registerMapping).toBe(true);
    expect(plan.steps[1]?.foreignKeyResolutions).toEqual([
      expect.objectContaining({
        sourceColumn: 'user_id',
        targetColumn: 'user_id',
        referencedSourceTable: 'shop.users',
        referencedTargetTable: 'public.users',
      }),
    ]);
    expect(plan.steps[2]?.foreignKeyResolutions).toEqual([
      expect.objectContaining({
        sourceColumn: 'order_id',
        targetColumn: 'order_id',
        referencedSourceTable: 'shop.orders',
        referencedTargetTable: 'public.orders',
      }),
    ]);
  });

  it('detects cyclic dependencies and identifies breakable nullable FK edges', () => {
    const cyclicSchema: NormalizedSchema = {
      engine: 'postgres',
      databaseName: 'app',
      serverVersion: '16.4',
      schemas: ['public'],
      inspectedAt: '2026-01-01T00:00:00.000Z',
      tables: [
        {
          schema: 'public',
          name: 'departments',
          columns: [makeIntCol('id'), makeIntCol('head_employee_id', true)],
          primaryKey: { name: 'dept_pkey', columns: ['id'] },
          foreignKeys: [
            {
              name: 'fk_dept_head',
              columns: ['head_employee_id'],
              referencedSchema: 'public',
              referencedTable: 'employees',
              referencedColumns: ['id'],
              onDelete: 'SET NULL',
              onUpdate: 'NO ACTION',
            },
          ],
          uniqueConstraints: [],
          indexes: [],
        },
        {
          schema: 'public',
          name: 'employees',
          columns: [makeIntCol('id'), makeIntCol('department_id', false), makeIntCol('manager_id', true)],
          primaryKey: { name: 'emp_pkey', columns: ['id'] },
          foreignKeys: [
            {
              name: 'fk_emp_dept',
              columns: ['department_id'],
              referencedSchema: 'public',
              referencedTable: 'departments',
              referencedColumns: ['id'],
              onDelete: 'RESTRICT',
              onUpdate: 'NO ACTION',
            },
            {
              name: 'fk_emp_manager',
              columns: ['manager_id'],
              referencedSchema: 'public',
              referencedTable: 'employees',
              referencedColumns: ['id'],
              onDelete: 'SET NULL',
              onUpdate: 'NO ACTION',
            },
          ],
          uniqueConstraints: [],
          indexes: [],
        },
      ],
    };

    const mapping: SchemaMappingConfig = {
      tables: [
        {
          sourceSchema: 'public',
          sourceTable: 'departments',
          targetSchema: 'public',
          targetTable: 'departments',
          columnMappings: [
            { sourceColumns: ['id'], targetColumn: 'id' },
            { sourceColumns: ['head_employee_id'], targetColumn: 'head_employee_id' },
          ],
        },
        {
          sourceSchema: 'public',
          sourceTable: 'employees',
          targetSchema: 'public',
          targetTable: 'employees',
          columnMappings: [
            { sourceColumns: ['id'], targetColumn: 'id' },
            { sourceColumns: ['department_id'], targetColumn: 'department_id' },
            { sourceColumns: ['manager_id'], targetColumn: 'manager_id' },
          ],
        },
      ],
    };

    const graph = buildDependencyGraph(cyclicSchema, mapping);
    expect(graph.selfReferences).toHaveLength(1);
    expect(graph.selfReferences[0]?.constraintName).toBe('fk_emp_manager');
    expect(graph.cycles).toHaveLength(1);
    expect(graph.cycles[0]?.tables).toEqual(['public.departments', 'public.employees']);
    expect(graph.cycles[0]?.breakableViaNullableFk).toBe(true);
    expect(graph.cycles[0]?.suggestedDeferredEdge?.constraintName).toBe('fk_dept_head');

    const plan = buildMigrationPlan(cyclicSchema, cyclicSchema, mapping);
    expect(plan.canExecute).toBe(false);
    expect(plan.blockingErrors.some((e) => e.code === 'CYCLIC_DEPENDENCY_DETECTED')).toBe(true);
  });

  it('detects missing parent table when child is migrated without its parent', () => {
    const schema: NormalizedSchema = {
      engine: 'postgres',
      databaseName: 'app',
      serverVersion: '16.4',
      schemas: ['public'],
      inspectedAt: '2026-01-01T00:00:00.000Z',
      tables: [
        {
          schema: 'public',
          name: 'users',
          columns: [makeIntCol('id')],
          primaryKey: { name: 'users_pkey', columns: ['id'] },
          foreignKeys: [],
          uniqueConstraints: [],
          indexes: [],
        },
        {
          schema: 'public',
          name: 'orders',
          columns: [makeIntCol('id'), makeIntCol('user_id')],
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
          uniqueConstraints: [],
          indexes: [],
        },
      ],
    };

    const mapping: SchemaMappingConfig = {
      ignoredSourceTables: ['users'],
      tables: [
        {
          sourceSchema: 'public',
          sourceTable: 'orders',
          targetSchema: 'public',
          targetTable: 'orders',
          columnMappings: [
            { sourceColumns: ['id'], targetColumn: 'id' },
            { sourceColumns: ['user_id'], targetColumn: 'user_id' },
          ],
        },
      ],
    };

    const graph = buildDependencyGraph(schema, mapping);
    expect(graph.missingParentTables).toEqual([
      {
        childTable: 'public.orders',
        parentTable: 'public.users',
        constraintName: 'fk_orders_user',
      },
    ]);
  });
});
