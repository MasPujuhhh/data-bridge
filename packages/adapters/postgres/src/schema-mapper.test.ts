import { describe, expect, it } from 'vitest';
import { InvalidIdentifierError } from '@databridge/contracts';
import {
  assemblePgTables,
  isPgAutoIncrement,
  mapPgReferentialAction,
  normalizePgType,
  quotePgIdentifier,
} from './schema-mapper.js';

describe('PostgreSQL schema mapper & utilities', () => {
  it('quotes identifiers safely and rejects empty or null-byte identifiers', () => {
    expect(quotePgIdentifier('users')).toBe('"users"');
    expect(quotePgIdentifier('user"orders')).toBe('"user""orders"');
    expect(() => quotePgIdentifier('')).toThrow(InvalidIdentifierError);
    expect(() => quotePgIdentifier('bad\0name')).toThrow(InvalidIdentifierError);
  });

  it('normalizes PostgreSQL types accurately', () => {
    expect(normalizePgType('int2', 'smallint', 'b')).toBe('smallint');
    expect(normalizePgType('int4', 'integer', 'b')).toBe('integer');
    expect(normalizePgType('int8', 'bigint', 'b')).toBe('bigint');
    expect(normalizePgType('numeric', 'numeric(12,2)', 'b')).toBe('decimal');
    expect(normalizePgType('float8', 'double precision', 'b')).toBe('float');
    expect(normalizePgType('bool', 'boolean', 'b')).toBe('boolean');
    expect(normalizePgType('varchar', 'character varying(255)', 'b')).toBe('string');
    expect(normalizePgType('text', 'text', 'b')).toBe('text');
    expect(normalizePgType('uuid', 'uuid', 'b')).toBe('uuid');
    expect(normalizePgType('timestamptz', 'timestamp with time zone', 'b')).toBe('timestamptz');
    expect(normalizePgType('timestamp', 'timestamp without time zone', 'b')).toBe('timestamp');
    expect(normalizePgType('jsonb', 'jsonb', 'b')).toBe('json');
    expect(normalizePgType('bytea', 'bytea', 'b')).toBe('binary');
    expect(normalizePgType('order_status', 'order_status', 'e')).toBe('enum');
    expect(normalizePgType('_text', 'text[]', 'b')).toBe('array');
  });

  it('detects identity and serial auto-increment columns', () => {
    expect(isPgAutoIncrement('a', null)).toBe(true);
    expect(isPgAutoIncrement('d', null)).toBe(true);
    expect(isPgAutoIncrement('', "nextval('users_id_seq'::regclass)")).toBe(true);
    expect(isPgAutoIncrement('', 'gen_random_uuid()')).toBe(false);
    expect(isPgAutoIncrement('', null)).toBe(false);
  });

  it('maps referential action codes', () => {
    expect(mapPgReferentialAction('c')).toBe('CASCADE');
    expect(mapPgReferentialAction('r')).toBe('RESTRICT');
    expect(mapPgReferentialAction('n')).toBe('SET NULL');
    expect(mapPgReferentialAction('d')).toBe('SET DEFAULT');
    expect(mapPgReferentialAction('a')).toBe('NO ACTION');
  });

  it('assembles tables with ordered composite PKs, composite FKs, uniques, indexes, and enums', () => {
    const tables = assemblePgTables({
      tables: [
        { schema_name: 'public', table_name: 'order_items', estimated_row_count: '250' },
        { schema_name: 'public', table_name: 'ignored_table', estimated_row_count: '10' },
      ],
      columns: [
        {
          schema_name: 'public',
          table_name: 'order_items',
          column_name: 'status',
          ordinal_position: 3,
          formatted_type: 'item_status',
          udt_name: 'item_status',
          type_kind: 'e',
          is_nullable: false,
          column_default: "'pending'::item_status",
          identity_mode: '',
          char_max_length: null,
          numeric_precision: null,
          numeric_scale: null,
          enum_values: ['pending', 'shipped'],
        },
        {
          schema_name: 'public',
          table_name: 'order_items',
          column_name: 'tenant_id',
          ordinal_position: 1,
          formatted_type: 'uuid',
          udt_name: 'uuid',
          type_kind: 'b',
          is_nullable: false,
          column_default: null,
          identity_mode: '',
          char_max_length: null,
          numeric_precision: null,
          numeric_scale: null,
          enum_values: null,
        },
        {
          schema_name: 'public',
          table_name: 'order_items',
          column_name: 'order_id',
          ordinal_position: 2,
          formatted_type: 'bigint',
          udt_name: 'int8',
          type_kind: 'b',
          is_nullable: false,
          column_default: null,
          identity_mode: '',
          char_max_length: null,
          numeric_precision: null,
          numeric_scale: null,
          enum_values: null,
        },
      ],
      constraints: [
        // Intentionally out-of-order key_position to verify ordering
        {
          schema_name: 'public',
          table_name: 'order_items',
          constraint_name: 'order_items_pkey',
          constraint_type: 'p',
          key_position: 2,
          column_name: 'order_id',
        },
        {
          schema_name: 'public',
          table_name: 'order_items',
          constraint_name: 'order_items_pkey',
          constraint_type: 'p',
          key_position: 1,
          column_name: 'tenant_id',
        },
        {
          schema_name: 'public',
          table_name: 'order_items',
          constraint_name: 'order_items_unique_code',
          constraint_type: 'u',
          key_position: 1,
          column_name: 'tenant_id',
        },
      ],
      foreignKeys: [
        {
          schema_name: 'public',
          table_name: 'order_items',
          constraint_name: 'fk_order_items_orders',
          key_position: 2,
          column_name: 'order_id',
          referenced_schema: 'public',
          referenced_table: 'orders',
          referenced_column: 'id',
          delete_rule: 'c',
          update_rule: 'a',
        },
        {
          schema_name: 'public',
          table_name: 'order_items',
          constraint_name: 'fk_order_items_orders',
          key_position: 1,
          column_name: 'tenant_id',
          referenced_schema: 'public',
          referenced_table: 'orders',
          referenced_column: 'tenant_id',
          delete_rule: 'c',
          update_rule: 'a',
        },
      ],
      indexes: [
        {
          schema_name: 'public',
          table_name: 'order_items',
          index_name: 'idx_lower_status',
          is_unique: false,
          is_primary: false,
          index_method: 'btree',
          key_position: 1,
          column_name: null,
          expression: 'lower((status)::text)',
        },
      ],
      options: { excludeTables: ['ignored_table'] },
    });

    expect(tables).toHaveLength(1);
    const table = tables[0]!;
    expect(table.name).toBe('order_items');
    expect(table.estimatedRowCount).toBe(250);
    expect(table.columns.map((c) => c.name)).toEqual(['tenant_id', 'order_id', 'status']);
    expect(table.columns[2]?.enumValues).toEqual(['pending', 'shipped']);
    expect(table.primaryKey).toEqual({
      name: 'order_items_pkey',
      columns: ['tenant_id', 'order_id'],
    });
    expect(table.foreignKeys).toEqual([
      {
        name: 'fk_order_items_orders',
        columns: ['tenant_id', 'order_id'],
        referencedSchema: 'public',
        referencedTable: 'orders',
        referencedColumns: ['tenant_id', 'id'],
        onDelete: 'CASCADE',
        onUpdate: 'NO ACTION',
      },
    ]);
    expect(table.uniqueConstraints).toEqual([
      { name: 'order_items_unique_code', columns: ['tenant_id'] },
    ]);
    expect(table.indexes).toEqual([
      {
        name: 'idx_lower_status',
        columns: ['lower((status)::text)'],
        isUnique: false,
        isPrimary: false,
        method: 'btree',
      },
    ]);
  });
});
