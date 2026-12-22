import { describe, expect, it } from 'vitest';
import type { TableMergePolicy, TableSchema } from '@databridge/contracts';
import {
  evaluateBatchMerge,
  previewMerge,
  resolveRecordConflict,
  validateMergePolicy,
} from './merge-engine.js';

const targetUsersTable: TableSchema = {
  schema: 'public',
  name: 'users',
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
      name: 'name',
      ordinalPosition: 3,
      rawType: 'varchar(255)',
      normalizedType: 'string',
      nullable: true,
      defaultValue: null,
      isAutoIncrement: false,
    },
    {
      name: 'phone',
      ordinalPosition: 4,
      rawType: 'varchar(50)',
      normalizedType: 'string',
      nullable: true,
      defaultValue: null,
      isAutoIncrement: false,
    },
  ],
  primaryKey: { name: 'users_pkey', columns: ['id'] },
  foreignKeys: [],
  uniqueConstraints: [{ name: 'users_email_key', columns: ['email'] }],
  indexes: [],
};

describe('@databridge/merge-engine', () => {
  it('validates merge policy columns and warns when matching columns lack unique index', () => {
    expect(
      validateMergePolicy(targetUsersTable, {
        strategy: 'unique_column',
        matchColumns: ['email'],
      }),
    ).toEqual([]);

    const unindexedIssues = validateMergePolicy(targetUsersTable, {
      strategy: 'custom_rule',
      matchColumns: ['phone'],
    });
    expect(unindexedIssues.some((i) => i.code === 'MERGE_MATCH_NOT_UNIQUE_INDEXED')).toBe(true);

    const missingCol = validateMergePolicy(targetUsersTable, {
      strategy: 'unique_column',
      matchColumns: ['nonexistent'],
    });
    expect(missingCol.some((i) => i.code === 'MERGE_MATCH_COLUMN_NOT_FOUND')).toBe(true);
  });

  it('preserves destination by default and supports per-column conflict policies', () => {
    const existing = { id: 'UUID-001', email: 'andi@mail.com', name: 'Prod Andi', phone: null };
    const incoming = { id: 'UUID-NEW', email: 'andi@mail.com', name: 'Legacy Andi', phone: '0811' };

    // Default preserve_destination -> zero changes
    const preserved = resolveRecordConflict(existing, incoming, ['id'], {
      strategy: 'unique_column',
      matchColumns: ['email'],
    });
    expect(preserved.changed).toBe(false);

    // Table preserve_destination + column phone update_if_empty -> only phone updated, PK untouched!
    const selective = resolveRecordConflict(existing, incoming, ['id'], {
      strategy: 'unique_column',
      matchColumns: ['email'],
      conflictPolicy: 'preserve_destination',
      columnPolicies: { phone: 'update_if_empty' },
    });
    expect(selective.changed).toBe(true);
    expect(selective.setValues).toEqual({ phone: '0811' });
    expect(selective.resolvedRow.id).toBe('UUID-001');
    expect(selective.resolvedRow.name).toBe('Prod Andi');
  });

  it('detects duplicate source records, rejects ambiguous target matches, and previews merge accurately', () => {
    const policy: TableMergePolicy = {
      strategy: 'custom_rule',
      matchColumns: ['email'],
      caseInsensitiveMatch: true,
      trimMatchStrings: true,
      conflictPolicy: 'update_if_empty',
    };

    const preview = previewMerge({
      table: 'public.users',
      targetPkColumns: ['id'],
      policy,
      existingTargetRows: [
        { id: 'UUID-001', email: 'andi@mail.com', name: 'Prod Andi', phone: null },
        // Two destination rows with same email -> ambiguous!
        { id: 'UUID-DUP-1', email: 'ambig@mail.com', name: 'A1', phone: null },
        { id: 'UUID-DUP-2', email: 'ambig@mail.com', name: 'A2', phone: null },
      ],
      incomingRows: [
        { id: 'UUID-NEW-1', email: ' ANDI@mail.com ', name: 'Old Andi', phone: '0812' }, // update
        { id: 'UUID-NEW-2', email: 'andi@mail.com', name: 'Dup Source', phone: '0899' }, // duplicate source!
        { id: 'UUID-NEW-3', email: 'ambig@mail.com', name: 'Ambig', phone: '0800' }, // ambiguous target!
        { id: 'UUID-NEW-4', email: 'brandnew@mail.com', name: 'New', phone: '0855' }, // insert
      ],
    });

    expect(preview.summary).toEqual({
      totalSourceRows: 4,
      toInsert: 1,
      toUpdate: 1,
      matchedUnchanged: 0,
      toSkip: 0,
      duplicateSourceRows: 1,
      ambiguousMatches: 1,
    });

    const updateItem = preview.items.find((i) => i.action === 'update')!;
    expect(updateItem.existingTargetId).toBe('UUID-001');
    expect(updateItem.columnDiffs).toHaveLength(1);
    expect(updateItem.columnDiffs?.[0]?.column).toBe('phone');
  });

  it('supports missingRecordPolicy="skip" and composite key matching', () => {
    const evalRes = evaluateBatchMerge({
      table: 'public.inventory',
      targetPkColumns: ['id'],
      policy: {
        strategy: 'composite_key',
        matchColumns: ['tenant_id', 'sku'],
        conflictPolicy: 'overwrite_with_source',
        missingRecordPolicy: 'skip',
      },
      existingTargetRows: [{ id: 'inv-1', tenant_id: 't1', sku: 'A', qty: 5 }],
      candidates: [
        {
          rowIndexInBatch: 0,
          sourceId: '1',
          sourceKey: { id: 1 },
          targetRow: { id: 'new-1', tenant_id: 't1', sku: 'A', qty: 12 },
        },
        {
          rowIndexInBatch: 1,
          sourceId: '2',
          sourceKey: { id: 2 },
          targetRow: { id: 'new-2', tenant_id: 't1', sku: 'UNKNOWN', qty: 3 },
        },
      ],
      seenSourceMatchKeys: new Set(),
    });

    expect(evalRes.updates).toHaveLength(1);
    expect(evalRes.updates[0]?.resolvedTargetId).toBe('inv-1');
    expect(evalRes.skipped).toHaveLength(1);
    expect(evalRes.inserts).toHaveLength(0);
  });
});
