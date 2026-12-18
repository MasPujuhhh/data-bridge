import { describe, expect, it } from 'vitest';
import { InvalidIdentifierError } from '@databridge/contracts';
import {
  assembleMySqlTables,
  normalizeMySqlType,
  parseMySqlEnumValues,
  quoteMySqlIdentifier,
} from './schema-mapper.js';

describe('MySQL schema mapper & utilities', () => {
  it('quotes identifiers safely and rejects empty or null-byte identifiers', () => {
    expect(quoteMySqlIdentifier('users')).toBe('`users`');
    expect(quoteMySqlIdentifier('weird`table')).toBe('`weird``table`');
    expect(() => quoteMySqlIdentifier('')).toThrow(InvalidIdentifierError);
    expect(() => quoteMySqlIdentifier('bad\0name')).toThrow(InvalidIdentifierError);
  });

  it('parses ENUM values including escaped quotes', () => {
    expect(parseMySqlEnumValues("enum('active','pending','don''t_ship')")).toEqual([
      'active',
      'pending',
      "don't_ship",
    ]);
    expect(parseMySqlEnumValues('varchar(50)')).toBeUndefined();
  });

  it('normalizes MySQL and MariaDB data types accurately', () => {
    expect(normalizeMySqlType('tinyint', 'tinyint(1)')).toBe('boolean');
    expect(normalizeMySqlType('tinyint', 'tinyint(4)')).toBe('smallint');
    expect(normalizeMySqlType('bit', 'bit(1)')).toBe('boolean');
    expect(normalizeMySqlType('int', 'int unsigned')).toBe('integer');
    expect(normalizeMySqlType('bigint', 'bigint')).toBe('bigint');
    expect(normalizeMySqlType('decimal', 'decimal(10,2)')).toBe('decimal');
    expect(normalizeMySqlType('double', 'double')).toBe('float');
    expect(normalizeMySqlType('varchar', 'varchar(191)')).toBe('string');
    expect(normalizeMySqlType('longtext', 'longtext')).toBe('text');
    expect(normalizeMySqlType('uuid', 'uuid')).toBe('uuid');
    expect(normalizeMySqlType('datetime', 'datetime(6)')).toBe('timestamp');
    expect(normalizeMySqlType('timestamp', 'timestamp')).toBe('timestamptz');
    expect(normalizeMySqlType('json', 'json')).toBe('json');
    expect(normalizeMySqlType('varbinary', 'varbinary(16)')).toBe('binary');
    expect(normalizeMySqlType('enum', "enum('a','b')")).toBe('enum');
  });

  it('assembles tables with PKs, composite FKs, unique constraints, and indexes', () => {
    const tables = assembleMySqlTables({
      tables: [
        { schema_name: 'shop', table_name: 'orders', estimated_row_count: 1200 },
      ],
      columns: [
        {
          schema_name: 'shop',
          table_name: 'orders',
          column_name: 'id',
          ordinal_position: 1,
          column_type: 'bigint unsigned',
          data_type: 'bigint',
          is_nullable: 'NO',
          column_default: null,
          extra: 'auto_increment',
          char_max_length: null,
          numeric_precision: 20,
          numeric_scale: 0,
        },
        {
          schema_name: 'shop',
          table_name: 'orders',
          column_name: 'user_id',
          ordinal_position: 2,
          column_type: 'bigint unsigned',
          data_type: 'bigint',
          is_nullable: 'NO',
          column_default: null,
          extra: '',
          char_max_length: null,
          numeric_precision: 20,
          numeric_scale: 0,
        },
        {
          schema_name: 'shop',
          table_name: 'orders',
          column_name: 'status',
          ordinal_position: 3,
          column_type: "enum('new','paid')",
          data_type: 'enum',
          is_nullable: 'NO',
          column_default: 'new',
          extra: '',
          char_max_length: 4,
          numeric_precision: null,
          numeric_scale: null,
        },
      ],
      foreignKeys: [
        {
          schema_name: 'shop',
          table_name: 'orders',
          constraint_name: 'fk_orders_user',
          key_position: 1,
          column_name: 'user_id',
          referenced_schema: 'shop',
          referenced_table: 'users',
          referenced_column: 'id',
          delete_rule: 'RESTRICT',
          update_rule: 'CASCADE',
        },
      ],
      statistics: [
        {
          schema_name: 'shop',
          table_name: 'orders',
          index_name: 'PRIMARY',
          non_unique: 0,
          seq_in_index: 1,
          column_name: 'id',
          index_type: 'BTREE',
        },
        {
          schema_name: 'shop',
          table_name: 'orders',
          index_name: 'uq_user_status',
          non_unique: 0,
          seq_in_index: 2,
          column_name: 'status',
          index_type: 'BTREE',
        },
        {
          schema_name: 'shop',
          table_name: 'orders',
          index_name: 'uq_user_status',
          non_unique: 0,
          seq_in_index: 1,
          column_name: 'user_id',
          index_type: 'BTREE',
        },
        {
          schema_name: 'shop',
          table_name: 'orders',
          index_name: 'idx_status',
          non_unique: 1,
          seq_in_index: 1,
          column_name: 'status',
          index_type: 'BTREE',
        },
      ],
    });

    expect(tables).toHaveLength(1);
    const table = tables[0]!;
    expect(table.columns[0]?.isAutoIncrement).toBe(true);
    expect(table.columns[2]?.enumValues).toEqual(['new', 'paid']);
    expect(table.primaryKey).toEqual({ name: 'PRIMARY', columns: ['id'] });
    expect(table.uniqueConstraints).toEqual([
      { name: 'uq_user_status', columns: ['user_id', 'status'] },
    ]);
    expect(table.foreignKeys).toEqual([
      {
        name: 'fk_orders_user',
        columns: ['user_id'],
        referencedSchema: 'shop',
        referencedTable: 'users',
        referencedColumns: ['id'],
        onDelete: 'RESTRICT',
        onUpdate: 'CASCADE',
      },
    ]);
    expect(table.indexes).toHaveLength(3);
  });
});
