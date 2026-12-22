import { describe, expect, it } from 'vitest';
import { TransformationError } from '@databridge/contracts';
import { createDefaultTransformationRegistry } from './registry.js';

const baseCtx = {
  sourceTable: 'public.users',
  targetTable: 'public.accounts',
  targetColumn: 'col',
  sourceColumns: ['col'],
  sourceRow: { col: 'hello', first_name: 'Budi', last_name: 'Santoso', nick: null },
};

describe('@databridge/transformers', () => {
  const registry = createDefaultTransformationRegistry();

  it('executes identity, rename_column, and null_to_default', () => {
    expect(registry.apply({ type: 'identity' }, 'abc', baseCtx)).toBe('abc');
    expect(registry.apply({ type: 'rename_column' }, 42, baseCtx)).toBe(42);
    expect(
      registry.apply(
        { type: 'null_to_default' },
        null,
        { ...baseCtx, defaultValue: 'N/A' },
      ),
    ).toBe('N/A');
    expect(() => registry.apply({ type: 'null_to_default' }, null, baseCtx)).toThrow(
      TransformationError,
    );
  });

  it('executes mapping with strict mode, fallback, and nullValue', () => {
    const spec = {
      type: 'mapping' as const,
      params: { map: { A: 'active', I: 'inactive' }, strict: true },
    };
    expect(registry.apply(spec, 'A', baseCtx)).toBe('active');
    expect(registry.apply(spec, null, baseCtx)).toBeNull();
    expect(() => registry.apply(spec, 'UNKNOWN', baseCtx)).toThrow(TransformationError);

    const withFallback = {
      type: 'mapping' as const,
      params: { map: { A: 'active' }, defaultValue: 'pending' },
    };
    expect(registry.apply(withFallback, 'UNKNOWN', baseCtx)).toBe('pending');
  });

  it('formats dates accurately in UTC and rejects invalid dates', () => {
    const dt = new Date('2026-03-15T08:09:10.000Z');
    expect(
      registry.apply({ type: 'date_format', params: { format: 'YYYY-MM-DD' } }, dt, baseCtx),
    ).toBe('2026-03-15');
    expect(
      registry.apply(
        { type: 'date_format', params: { format: 'YYYY-MM-DD HH:mm:ss' } },
        dt,
        baseCtx,
      ),
    ).toBe('2026-03-15 08:09:10');
    expect(
      registry.apply({ type: 'date_format', params: { format: 'epoch_s' } }, dt, baseCtx),
    ).toBe(Math.floor(dt.getTime() / 1000));
    expect(() =>
      registry.apply({ type: 'date_format', params: { format: 'iso' } }, 'not-a-date', baseCtx),
    ).toThrow(TransformationError);
  });

  it('strictly validates and preserves UUIDs in string_to_uuid without generating new ones', () => {
    const valid = '550E8400-E29B-41D4-A716-446655440000';
    expect(registry.apply({ type: 'string_to_uuid' }, valid, baseCtx)).toBe(valid.toLowerCase());
    expect(registry.apply({ type: 'string_to_uuid' }, null, baseCtx)).toBeNull();
    expect(() => registry.apply({ type: 'string_to_uuid' }, 'not-a-uuid', baseCtx)).toThrow(
      TransformationError,
    );
    expect(() => registry.apply({ type: 'string_to_uuid' }, 12345, baseCtx)).toThrow(
      TransformationError,
    );
  });

  it('evaluates safe declarative custom_expression ops', () => {
    expect(
      registry.apply(
        { type: 'custom_expression', params: { op: 'concat', separator: ' ' } },
        ['Budi', 'Santoso'],
        { ...baseCtx, sourceColumns: ['first_name', 'last_name'] },
      ),
    ).toBe('Budi Santoso');

    expect(
      registry.apply(
        { type: 'custom_expression', params: { op: 'template', template: '{{last_name}}, {{first_name}}' } },
        undefined,
        baseCtx,
      ),
    ).toBe('Santoso, Budi');

    expect(
      registry.apply({ type: 'custom_expression', params: { op: 'lower' } }, 'TeSt@Mail.COM', baseCtx),
    ).toBe('test@mail.com');

    expect(
      registry.apply(
        { type: 'custom_expression', params: { op: 'coalesce', fallback: 'anon' } },
        undefined,
        { ...baseCtx, sourceColumns: ['nick'] },
      ),
    ).toBe('anon');

    expect(() =>
      registry.apply({ type: 'custom_expression', params: { op: 'eval' } }, '1+1', baseCtx),
    ).toThrow(TransformationError);
  });

  it('guards Sprint 4 identity-rewriting transforms against unmapped execution', () => {
    expect(() => registry.apply({ type: 'generate_uuid' }, 1, baseCtx)).toThrow(
      TransformationError,
    );
    expect(() => registry.apply({ type: 'int_to_uuid' }, 1, baseCtx)).toThrow(
      TransformationError,
    );
  });
});
