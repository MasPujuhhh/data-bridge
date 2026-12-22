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

  it('generates UUID v4/v5 and CUID2 and reuses existingTargetId on retry/resume', () => {
    const uuid = registry.apply({ type: 'generate_uuid' }, 1, baseCtx);
    expect(typeof uuid).toBe('string');
    expect(String(uuid)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );

    const existing = '11111111-2222-4333-8444-555555555555';
    expect(
      registry.apply({ type: 'generate_uuid' }, 1, { ...baseCtx, existingTargetId: existing }),
    ).toBe(existing);

    const cuid = registry.apply({ type: 'generate_cuid' }, 1, baseCtx);
    expect(String(cuid)).toMatch(/^[a-z][a-z0-9]{23}$/);
    expect(
      registry.apply({ type: 'generate_cuid' }, 1, { ...baseCtx, existingTargetId: 'cm123existingcuid45678901' }),
    ).toBe('cm123existingcuid45678901');

    // int_to_uuid deterministic v5 produces stable UUID for same table + int
    const det1 = registry.apply(
      { type: 'int_to_uuid', params: { deterministic: true } },
      42,
      baseCtx,
    );
    const det2 = registry.apply(
      { type: 'int_to_uuid', params: { deterministic: true } },
      '42',
      baseCtx,
    );
    expect(det1).toBe(det2);
    expect(() => registry.apply({ type: 'int_to_uuid' }, 'not-an-int', baseCtx)).toThrow(
      TransformationError,
    );

    // uuid_to_cuid validates UUID input
    const cuidFromUuid = registry.apply(
      { type: 'uuid_to_cuid' },
      '550e8400-e29b-41d4-a716-446655440000',
      baseCtx,
    );
    expect(String(cuidFromUuid)).toMatch(/^[a-z][a-z0-9]{23}$/);
    expect(() => registry.apply({ type: 'uuid_to_cuid' }, 'bad-uuid', baseCtx)).toThrow(
      TransformationError,
    );
  });

  it('supports declarative json_to_array, split, and json_parse custom expressions', () => {
    expect(
      registry.apply(
        { type: 'custom_expression', params: { op: 'json_to_array' } },
        '["admin", "billing"]',
        baseCtx,
      ),
    ).toEqual(['admin', 'billing']);

    expect(
      registry.apply(
        { type: 'custom_expression', params: { op: 'json_to_array' } },
        'alpha, beta, gamma',
        baseCtx,
      ),
    ).toEqual(['alpha', 'beta', 'gamma']);

    expect(
      registry.apply(
        { type: 'custom_expression', params: { op: 'split', separator: '|' } },
        'one | two | three',
        baseCtx,
      ),
    ).toEqual(['one', 'two', 'three']);

    expect(
      registry.apply(
        { type: 'custom_expression', params: { op: 'json_parse' } },
        '{"plan":"pro","seats":5}',
        baseCtx,
      ),
    ).toEqual({ plan: 'pro', seats: 5 });
  });
});
