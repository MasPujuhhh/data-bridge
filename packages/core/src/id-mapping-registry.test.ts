import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { IdentityMappingError, canonicalizeId } from '@databridge/contracts';
import {
  InMemoryIdMappingRegistry,
  SqliteIdMappingRegistry,
} from './id-mapping-registry.js';

describe('ID Mapping Registries', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists mappings durably to SQLite on disk across close/reopen and supports chunked batch lookups', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'databridge-idreg-'));
    tempDirs.push(dir);
    const dbFile = join(dir, 'id-mappings.sqlite');

    const reg1 = new SqliteIdMappingRegistry(dbFile);
    await reg1.init();

    // Register 620 mappings to exercise >500 lookup chunking
    const entries = Array.from({ length: 620 }, (_, i) => ({
      sourceTable: 'legacy.users',
      sourceId: String(i + 1),
      targetTable: 'public.users',
      targetId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      matchType: 'inserted' as const,
    }));

    await reg1.registerBatch('mig-1', entries);
    expect(await reg1.countByMigration('mig-1', 'legacy.users')).toBe(620);

    // Idempotent re-registration (retry/resume) must succeed cleanly
    await reg1.registerBatch('mig-1', entries.slice(0, 10));
    expect(await reg1.countByMigration('mig-1')).toBe(620);

    // Conflicting remap must roll back and throw IdentityMappingError
    await expect(
      reg1.registerBatch('mig-1', [
        {
          sourceTable: 'legacy.users',
          sourceId: '1',
          targetTable: 'public.users',
          targetId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
          matchType: 'inserted',
        },
      ]),
    ).rejects.toThrow(IdentityMappingError);

    await reg1.close();

    // Reopen from disk to prove durability across restarts
    const reg2 = new SqliteIdMappingRegistry(dbFile);
    await reg2.init();
    const lookupIds = entries.map((e) => e.sourceId);
    const found = await reg2.lookupBatch('mig-1', 'legacy.users', lookupIds);
    expect(found.size).toBe(620);
    expect(found.get('1')?.targetId).toBe('00000000-0000-4000-8000-000000000001');
    expect(found.get('620')?.targetId).toBe('00000000-0000-4000-8000-000000000620');
    expect(await reg2.lookupOne('mig-other', 'legacy.users', '1')).toBeNull();
    await reg2.close();
  });

  it('enforces uniqueness and idempotency in InMemoryIdMappingRegistry and canonicalizes composite IDs', async () => {
    expect(canonicalizeId([42])).toBe('42');
    expect(canonicalizeId(['tenant-a', 99])).toBe('["tenant-a","99"]');

    const reg = new InMemoryIdMappingRegistry();
    await reg.init();

    await reg.registerBatch('mig-mem', [
      {
        sourceTable: 'src.users',
        sourceId: '10',
        targetTable: 'tgt.users',
        targetId: 'uuid-10',
        matchType: 'matched',
      },
    ]);

    // Idempotent duplicate
    await reg.registerBatch('mig-mem', [
      {
        sourceTable: 'src.users',
        sourceId: '10',
        targetTable: 'tgt.users',
        targetId: 'uuid-10',
        matchType: 'matched',
      },
    ]);

    // Conflicting target ID throws
    await expect(
      reg.registerBatch('mig-mem', [
        {
          sourceTable: 'src.users',
          sourceId: '10',
          targetTable: 'tgt.users',
          targetId: 'uuid-DIFFERENT',
          matchType: 'inserted',
        },
      ]),
    ).rejects.toThrow(IdentityMappingError);

    expect((await reg.lookupOne('mig-mem', 'src.users', '10'))?.matchType).toBe('matched');
  });
});
