import { describe, expect, it } from 'vitest';
import type { NormalizedSchema, SchemaMappingConfig } from '@databridge/contracts';
import { diffSchemas, generateDefaultMapping, previewSchemaMapping } from './index.js';

const mysqlSourceSchema: NormalizedSchema = {
  engine: 'mysql',
  databaseName: 'legacy_shop',
  serverVersion: '8.4.0',
  schemas: ['legacy_shop'],
  inspectedAt: '2026-01-01T00:00:00.000Z',
  tables: [
    {
      schema: 'legacy_shop',
      name: 'users',
      columns: [
        {
          name: 'id',
          ordinalPosition: 1,
          rawType: 'int unsigned',
          normalizedType: 'integer',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: true,
        },
        {
          name: 'first_name',
          ordinalPosition: 2,
          rawType: 'varchar(100)',
          normalizedType: 'string',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
          maxLength: 100,
        },
        {
          name: 'last_name',
          ordinalPosition: 3,
          rawType: 'varchar(100)',
          normalizedType: 'string',
          nullable: true,
          defaultValue: null,
          isAutoIncrement: false,
          maxLength: 100,
        },
        {
          name: 'email',
          ordinalPosition: 4,
          rawType: 'varchar(255)',
          normalizedType: 'string',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
          maxLength: 255,
        },
        {
          name: 'bio',
          ordinalPosition: 5,
          rawType: 'text',
          normalizedType: 'text',
          nullable: true,
          defaultValue: null,
          isAutoIncrement: false,
        },
        {
          name: 'legacy_flag',
          ordinalPosition: 6,
          rawType: 'tinyint(1)',
          normalizedType: 'boolean',
          nullable: false,
          defaultValue: '0',
          isAutoIncrement: false,
        },
      ],
      primaryKey: { name: 'PRIMARY', columns: ['id'] },
      foreignKeys: [],
      uniqueConstraints: [{ name: 'uq_email', columns: ['email'] }],
      indexes: [],
    },
    {
      schema: 'legacy_shop',
      name: 'temp_logs',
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
      ],
      primaryKey: { name: 'PRIMARY', columns: ['id'] },
      foreignKeys: [],
      uniqueConstraints: [],
      indexes: [],
    },
  ],
};

const postgresTargetSchema: NormalizedSchema = {
  engine: 'postgres',
  databaseName: 'modern_app',
  serverVersion: 'PostgreSQL 16.4',
  schemas: ['public'],
  inspectedAt: '2026-01-01T00:00:00.000Z',
  tables: [
    {
      schema: 'public',
      name: 'accounts',
      columns: [
        {
          name: 'id',
          ordinalPosition: 1,
          rawType: 'uuid',
          normalizedType: 'uuid',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
        },
        {
          name: 'full_name',
          ordinalPosition: 2,
          rawType: 'character varying(255)',
          normalizedType: 'string',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
          maxLength: 255,
        },
        {
          name: 'email',
          ordinalPosition: 3,
          rawType: 'character varying(255)',
          normalizedType: 'string',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
          maxLength: 255,
        },
        {
          name: 'normalized_email',
          ordinalPosition: 4,
          rawType: 'character varying(255)',
          normalizedType: 'string',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
          maxLength: 255,
        },
        {
          name: 'bio',
          ordinalPosition: 5,
          rawType: 'character varying(500)',
          normalizedType: 'string',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
          maxLength: 500,
        },
        {
          name: 'tenant_code',
          ordinalPosition: 6,
          rawType: 'character varying(32)',
          normalizedType: 'string',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
          maxLength: 32,
        },
      ],
      primaryKey: { name: 'accounts_pkey', columns: ['id'] },
      foreignKeys: [],
      uniqueConstraints: [{ name: 'accounts_email_key', columns: ['email'] }],
      indexes: [],
    },
    {
      schema: 'public',
      name: 'audit_events',
      columns: [
        {
          name: 'id',
          ordinalPosition: 1,
          rawType: 'uuid',
          normalizedType: 'uuid',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
        },
      ],
      primaryKey: { name: 'audit_events_pkey', columns: ['id'] },
      foreignKeys: [],
      uniqueConstraints: [],
      indexes: [],
    },
  ],
};

describe('@databridge/schema-engine', () => {
  it('generates conservative default mappings and ignores specified tables', () => {
    const targetSameName: NormalizedSchema = {
      ...postgresTargetSchema,
      tables: [
        { ...postgresTargetSchema.tables[0]!, name: 'users' },
      ],
    };

    const mapping = generateDefaultMapping(mysqlSourceSchema, targetSameName, {
      ignoredSourceTables: ['temp_logs'],
    });

    expect(mapping.tables).toHaveLength(1);
    expect(mapping.tables[0]?.sourceTable).toBe('users');
    expect(mapping.tables[0]?.targetTable).toBe('users');
    // Does not silently guess generate_uuid for id (int -> uuid)
    const idRule = mapping.tables[0]?.columnMappings.find((c) => c.targetColumn === 'id');
    expect(idRule?.transformation).toEqual({ type: 'identity' });

    // Previewing that default mapping MUST flag TRANSFORMATION_REQUIRED for id!
    const preview = previewSchemaMapping(mysqlSourceSchema, targetSameName, mapping);
    expect(preview.valid).toBe(false);
    expect(preview.issues.some((i) => i.code === 'TRANSFORMATION_REQUIRED' && i.column === 'id')).toBe(true);
  });

  it('supports table rename, column rename, many-to-one, one-to-many, defaults, ignore, and PK UUID transform', () => {
    const mapping: SchemaMappingConfig = {
      ignoredSourceTables: ['temp_logs'],
      tables: [
        {
          sourceSchema: 'legacy_shop',
          sourceTable: 'users',
          targetSchema: 'public',
          targetTable: 'accounts',
          ignoredSourceColumns: ['legacy_flag'],
          columnMappings: [
            {
              sourceColumns: ['id'],
              targetColumn: 'id',
              transformation: { type: 'int_to_uuid' },
            },
            {
              sourceColumns: ['first_name', 'last_name'],
              targetColumn: 'full_name',
              defaultValue: 'Unknown',
              transformation: {
                type: 'custom_expression',
                params: { expr: "trim(concat(first_name, ' ', coalesce(last_name, '')))" },
              },
            },
            {
              sourceColumns: ['email'],
              targetColumn: 'email',
              transformation: { type: 'identity' },
            },
            {
              sourceColumns: ['email'],
              targetColumn: 'normalized_email',
              transformation: { type: 'custom_expression', params: { expr: 'lower(email)' } },
            },
            {
              sourceColumns: ['bio'],
              targetColumn: 'bio',
              defaultValue: '',
              transformation: { type: 'null_to_default' },
            },
            {
              sourceColumns: [],
              targetColumn: 'tenant_code',
              defaultValue: 'DEFAULT',
            },
          ],
        },
      ],
    };

    const preview = previewSchemaMapping(mysqlSourceSchema, postgresTargetSchema, mapping);

    expect(preview.valid).toBe(true);
    expect(preview.summary).toMatchObject({
      totalSourceTables: 2,
      mappedTables: 1,
      ignoredTables: 1,
      totalMappedColumns: 6,
      errors: 0,
    });

    const accountsPreview = preview.tablePreviews.find((t) => !t.ignored)!;
    expect(accountsPreview.primaryKeyTransformationRequired).toBe(true);
    expect(accountsPreview.unmappedSourceColumns).toEqual([]);
    expect(accountsPreview.unmappedTargetColumns).toEqual([]);

    expect(
      accountsPreview.columns.find((c) => c.targetColumn === 'full_name')?.kind,
    ).toBe('many_to_one');
    expect(
      accountsPreview.columns.find((c) => c.targetColumn === 'email')?.kind,
    ).toBe('one_to_many');
    expect(
      accountsPreview.columns.find((c) => c.targetColumn === 'normalized_email')?.kind,
    ).toBe('one_to_many');
    expect(
      accountsPreview.columns.find((c) => c.targetColumn === 'tenant_code')?.kind,
    ).toBe('default_only');

    // text -> varchar(500) must still emit a lossy warning, while nullability is handled by null_to_default
    expect(
      preview.issues.some((i) => i.code === 'LOSSY_TYPE_CONVERSION' && i.column === 'bio'),
    ).toBe(true);
    expect(
      preview.issues.some((i) => i.code === 'NULLABILITY_TIGHTENING' && i.column === 'bio'),
    ).toBe(false);

    // Schema diff should reflect renamed table & unmatched tables
    expect(preview.diff.sourceOnlyTables).toEqual(['legacy_shop.temp_logs']);
    expect(preview.diff.targetOnlyTables).toEqual(['public.audit_events']);
    expect(preview.diff.matchedTables[0]?.primaryKeyChanged).toBe(true);
  });

  it('catches unmapped required target columns, invalid many-to-one, duplicate target columns, and nullability tightening', () => {
    const badMapping: SchemaMappingConfig = {
      tables: [
        {
          sourceSchema: 'legacy_shop',
          sourceTable: 'users',
          targetSchema: 'public',
          targetTable: 'accounts',
          columnMappings: [
            {
              sourceColumns: ['id'],
              targetColumn: 'id',
              transformation: { type: 'string_to_uuid' }, // invalid on int!
            },
            {
              sourceColumns: ['first_name', 'last_name'],
              targetColumn: 'full_name', // missing combining transform!
            },
            {
              sourceColumns: ['email'],
              targetColumn: 'email',
            },
            {
              sourceColumns: ['email'],
              targetColumn: 'email', // duplicate target column!
            },
            {
              sourceColumns: ['bio'],
              targetColumn: 'bio', // nullable -> NOT NULL without default!
            },
            // normalized_email and tenant_code are NOT NULL with no default -> unmapped required errors!
          ],
        },
      ],
    };

    const preview = previewSchemaMapping(mysqlSourceSchema, postgresTargetSchema, badMapping);
    expect(preview.valid).toBe(false);

    const codes = new Set(preview.issues.map((i) => i.code));
    expect(codes.has('TYPE_INCOMPATIBLE')).toBe(true);
    expect(codes.has('MANY_TO_ONE_REQUIRES_TRANSFORM')).toBe(true);
    expect(codes.has('DUPLICATE_TARGET_COLUMN')).toBe(true);
    expect(codes.has('NULLABILITY_TIGHTENING')).toBe(true);
    expect(codes.has('UNMAPPED_REQUIRED_TARGET_COLUMN')).toBe(true);
  });

  it('diffs schemas cleanly when no explicit mapping is provided', () => {
    const diff = diffSchemas(mysqlSourceSchema, postgresTargetSchema);
    expect(diff.matchedTables).toHaveLength(0);
    expect(diff.sourceOnlyTables).toEqual(['legacy_shop.users', 'legacy_shop.temp_logs']);
    expect(diff.targetOnlyTables).toEqual(['public.accounts', 'public.audit_events']);
  });
});
