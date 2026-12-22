import { describe, expect, it } from 'vitest';
import type { ColumnSchema } from '@databridge/contracts';
import { checkTypeCompatibility, findMissingEnumValues } from './type-compatibility.js';

function col(overrides: Partial<ColumnSchema>): ColumnSchema {
  return {
    name: 'col',
    ordinalPosition: 1,
    rawType: 'integer',
    normalizedType: 'integer',
    nullable: false,
    defaultValue: null,
    isAutoIncrement: false,
    ...overrides,
  };
}

describe('checkTypeCompatibility', () => {
  it('marks identical types as compatible and detects string length truncation as lossy', () => {
    const exact = checkTypeCompatibility(
      col({ normalizedType: 'string', rawType: 'varchar(100)', maxLength: 100 }),
      col({ normalizedType: 'string', rawType: 'varchar(255)', maxLength: 255 }),
    );
    expect(exact.status).toBe('compatible');

    const truncated = checkTypeCompatibility(
      col({ normalizedType: 'string', rawType: 'varchar(500)', maxLength: 500 }),
      col({ normalizedType: 'string', rawType: 'varchar(100)', maxLength: 100 }),
    );
    expect(truncated.status).toBe('lossy');
    expect(truncated.warnings[0]).toContain('truncated');
  });

  it('distinguishes numeric widening from lossy narrowing', () => {
    expect(
      checkTypeCompatibility(
        col({ normalizedType: 'smallint' }),
        col({ normalizedType: 'bigint' }),
      ).status,
    ).toBe('widening');

    expect(
      checkTypeCompatibility(
        col({ normalizedType: 'bigint' }),
        col({ normalizedType: 'integer' }),
      ).status,
    ).toBe('lossy');

    expect(
      checkTypeCompatibility(
        col({ normalizedType: 'decimal', numericPrecision: 14, numericScale: 4 }),
        col({ normalizedType: 'decimal', numericPrecision: 10, numericScale: 2 }),
      ).status,
    ).toBe('lossy');
  });

  it('handles temporal timezone semantics properly', () => {
    const tzToNaive = checkTypeCompatibility(
      col({ normalizedType: 'timestamptz', rawType: 'timestamptz' }),
      col({ normalizedType: 'timestamp', rawType: 'datetime' }),
    );
    expect(tzToNaive.status).toBe('lossy');

    const naiveToTz = checkTypeCompatibility(
      col({ normalizedType: 'timestamp', rawType: 'datetime' }),
      col({ normalizedType: 'timestamptz', rawType: 'timestamptz' }),
    );
    expect(naiveToTz.status).toBe('widening');
    expect(naiveToTz.warnings.length).toBeGreaterThan(0);
  });

  it('strictly distinguishes string_to_uuid from int_to_uuid and generate_uuid', () => {
    const intCol = col({ name: 'id', normalizedType: 'integer', rawType: 'int' });
    const strCol = col({ name: 'id', normalizedType: 'string', rawType: 'varchar(36)', maxLength: 36 });
    const uuidCol = col({ name: 'id', normalizedType: 'uuid', rawType: 'uuid' });

    // Without transform, int -> uuid requires explicit transform
    const noTransform = checkTypeCompatibility(intCol, uuidCol);
    expect(noTransform.status).toBe('requires_transform');
    expect(noTransform.recommendedTransforms).toEqual(['int_to_uuid', 'generate_uuid']);

    // string_to_uuid MUST reject integer source
    const invalidStringToUuid = checkTypeCompatibility(intCol, uuidCol, {
      type: 'string_to_uuid',
    });
    expect(invalidStringToUuid.status).toBe('incompatible');

    // string_to_uuid succeeds on string -> uuid with validation warning
    const validStringToUuid = checkTypeCompatibility(strCol, uuidCol, {
      type: 'string_to_uuid',
    });
    expect(validStringToUuid.status).toBe('compatible');
    expect(validStringToUuid.warnings.length).toBeGreaterThan(0);

    // int_to_uuid and generate_uuid succeed on int -> uuid
    expect(
      checkTypeCompatibility(intCol, uuidCol, { type: 'int_to_uuid' }).status,
    ).toBe('compatible');
    expect(
      checkTypeCompatibility(intCol, uuidCol, { type: 'generate_uuid' }).status,
    ).toBe('compatible');
  });

  it('validates target string maxLength for UUID and CUID transforms', () => {
    const uuidCol = col({ normalizedType: 'uuid', rawType: 'uuid' });
    const shortStr = col({ normalizedType: 'string', rawType: 'varchar(16)', maxLength: 16 });
    const cuidStr = col({ normalizedType: 'string', rawType: 'varchar(30)', maxLength: 30 });

    expect(
      checkTypeCompatibility(uuidCol, shortStr, { type: 'uuid_to_cuid' }).status,
    ).toBe('incompatible');
    expect(
      checkTypeCompatibility(uuidCol, cuidStr, { type: 'uuid_to_cuid' }).status,
    ).toBe('compatible');
  });

  it('detects missing target enum values and hard incompatibilities', () => {
    const srcEnum = col({
      normalizedType: 'enum',
      rawType: "enum('active','pending','archived')",
      enumValues: ['active', 'pending', 'archived'],
    });
    const tgtEnum = col({
      normalizedType: 'enum',
      rawType: 'user_status',
      enumValues: ['active', 'pending'],
    });

    expect(findMissingEnumValues(srcEnum, tgtEnum)).toEqual(['archived']);
    expect(checkTypeCompatibility(srcEnum, tgtEnum).status).toBe('lossy');

    expect(
      checkTypeCompatibility(
        col({ normalizedType: 'binary', rawType: 'bytea' }),
        col({ normalizedType: 'integer', rawType: 'int4' }),
      ).status,
    ).toBe('incompatible');
  });
});
