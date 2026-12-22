import type {
  ColumnSchema,
  NormalizedDataType,
  TransformationSpec,
  TransformationType,
  TypeCompatibilityResult,
} from '@databridge/contracts';

const INTEGER_TYPES = new Set<NormalizedDataType>(['smallint', 'integer', 'bigint']);
const STRING_LIKE_TYPES = new Set<NormalizedDataType>(['string', 'text']);
const UUID_TARGET_TYPES = new Set<NormalizedDataType>(['uuid', 'string', 'text']);
const CUID_TARGET_TYPES = new Set<NormalizedDataType>(['string', 'text']);

const MIN_UUID_STRING_LENGTH = 36;
const MIN_CUID_STRING_LENGTH = 24;

function checkTransformCompatibility(
  source: ColumnSchema,
  target: ColumnSchema,
  transformation: TransformationSpec,
): TypeCompatibilityResult | null {
  const sType = source.normalizedType;
  const tType = target.normalizedType;

  switch (transformation.type) {
    case 'generate_uuid': {
      if (!UUID_TARGET_TYPES.has(tType)) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Transformation "generate_uuid" produces a UUID, which cannot be written into target type "${tType}".`,
          warnings: [],
        };
      }
      const warnings: string[] = [];
      if (tType === 'string' && target.maxLength != null && target.maxLength < MIN_UUID_STRING_LENGTH) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Target string column "${target.name}" has maxLength=${target.maxLength}, which is too short for a 36-char UUID.`,
          warnings: [],
        };
      }
      return {
        status: 'compatible',
        sourceType: sType,
        targetType: tType,
        reason: 'Generates a new UUID and registers identity mapping.',
        warnings,
      };
    }

    case 'int_to_uuid': {
      if (!INTEGER_TYPES.has(sType)) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Transformation "int_to_uuid" requires an integer source column (received "${sType}").`,
          warnings: [],
        };
      }
      if (!UUID_TARGET_TYPES.has(tType)) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Transformation "int_to_uuid" requires a uuid/string/text target column (received "${tType}").`,
          warnings: [],
        };
      }
      if (tType === 'string' && target.maxLength != null && target.maxLength < MIN_UUID_STRING_LENGTH) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Target string column "${target.name}" has maxLength=${target.maxLength} (< 36 required for UUID).`,
          warnings: [],
        };
      }
      return {
        status: 'compatible',
        sourceType: sType,
        targetType: tType,
        reason: 'Converts integer identity to UUID with durable ID mapping.',
        warnings: [],
      };
    }

    case 'string_to_uuid': {
      // Strictly preserves existing valid UUID strings — never regenerates from non-string IDs.
      if (!STRING_LIKE_TYPES.has(sType) && sType !== 'uuid') {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Transformation "string_to_uuid" validates and preserves an existing UUID string; it cannot be used on "${sType}". Use "int_to_uuid" or "generate_uuid" instead.`,
          recommendedTransforms: INTEGER_TYPES.has(sType) ? ['int_to_uuid', 'generate_uuid'] : ['generate_uuid'],
          warnings: [],
        };
      }
      if (!UUID_TARGET_TYPES.has(tType)) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Transformation "string_to_uuid" requires a uuid/string/text target column (received "${tType}").`,
          warnings: [],
        };
      }
      return {
        status: 'compatible',
        sourceType: sType,
        targetType: tType,
        reason: 'Validates and preserves existing UUID string values.',
        warnings: [
          'Rows containing invalid UUID strings will fail validation during execution.',
        ],
      };
    }

    case 'generate_cuid': {
      if (!CUID_TARGET_TYPES.has(tType)) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Transformation "generate_cuid" produces a CUID string and cannot be stored in "${tType}".`,
          warnings: [],
        };
      }
      if (tType === 'string' && target.maxLength != null && target.maxLength < MIN_CUID_STRING_LENGTH) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Target string column "${target.name}" has maxLength=${target.maxLength} (< ${MIN_CUID_STRING_LENGTH} required for CUID).`,
          warnings: [],
        };
      }
      return {
        status: 'compatible',
        sourceType: sType,
        targetType: tType,
        reason: 'Generates a new CUID and registers identity mapping.',
        warnings: [],
      };
    }

    case 'uuid_to_cuid': {
      if (sType !== 'uuid' && !STRING_LIKE_TYPES.has(sType)) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Transformation "uuid_to_cuid" requires a uuid or string source column (received "${sType}").`,
          warnings: [],
        };
      }
      if (!CUID_TARGET_TYPES.has(tType)) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Transformation "uuid_to_cuid" requires a string/text target column (received "${tType}").`,
          warnings: [],
        };
      }
      if (tType === 'string' && target.maxLength != null && target.maxLength < MIN_CUID_STRING_LENGTH) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Target string column "${target.name}" has maxLength=${target.maxLength} (< ${MIN_CUID_STRING_LENGTH} required for CUID).`,
          warnings: [],
        };
      }
      return {
        status: 'compatible',
        sourceType: sType,
        targetType: tType,
        reason: 'Maps UUID values to generated CUIDs via ID Mapping Registry.',
        warnings: [],
      };
    }

    case 'date_format': {
      const validSources = new Set<NormalizedDataType>([
        'date',
        'time',
        'timestamp',
        'timestamptz',
        'string',
        'text',
      ]);
      const validTargets = new Set<NormalizedDataType>([
        'date',
        'time',
        'timestamp',
        'timestamptz',
        'string',
        'text',
      ]);
      if (!validSources.has(sType) || !validTargets.has(tType)) {
        return {
          status: 'incompatible',
          sourceType: sType,
          targetType: tType,
          reason: `Transformation "date_format" is only valid between temporal/string types (got "${sType}" -> "${tType}").`,
          warnings: [],
        };
      }
      return {
        status: 'compatible',
        sourceType: sType,
        targetType: tType,
        reason: 'Applies explicit date/time formatting transformation.',
        warnings: [],
      };
    }

    case 'mapping':
    case 'custom_expression': {
      return {
        status: 'compatible',
        sourceType: sType,
        targetType: tType,
        reason: `Uses explicit "${transformation.type}" transformation to bridge "${sType}" -> "${tType}".`,
        warnings:
          transformation.type === 'custom_expression'
            ? ['Custom expression output type cannot be statically proven; verify via dry-run.']
            : [],
      };
    }

    case 'identity':
    case 'rename_column':
    case 'null_to_default':
    default:
      // Value type is preserved; fall through to structural type compatibility check.
      return null;
  }
}

export function findMissingEnumValues(
  source: ColumnSchema,
  target: ColumnSchema,
): string[] {
  const srcVals = Array.isArray(source.enumValues) ? source.enumValues : [];
  const tgtVals = Array.isArray(target.enumValues) ? target.enumValues : [];
  if (srcVals.length === 0 || tgtVals.length === 0) {
    return [];
  }
  const targetSet = new Set(tgtVals);
  return srcVals.filter((val) => !targetSet.has(val));
}

export function isLengthTruncated(source: ColumnSchema, target: ColumnSchema): boolean {
  if (target.normalizedType !== 'string') {
    return false;
  }
  if (source.normalizedType === 'text' && target.maxLength != null) {
    return true;
  }
  if (
    source.normalizedType === 'string' &&
    source.maxLength != null &&
    target.maxLength != null &&
    source.maxLength > target.maxLength
  ) {
    return true;
  }
  if (
    source.normalizedType === 'uuid' &&
    target.maxLength != null &&
    target.maxLength < MIN_UUID_STRING_LENGTH
  ) {
    return true;
  }
  return false;
}

export function checkTypeCompatibility(
  source: ColumnSchema,
  target: ColumnSchema,
  transformation?: TransformationSpec,
): TypeCompatibilityResult {
  if (transformation) {
    const transformResult = checkTransformCompatibility(source, target, transformation);
    if (transformResult) {
      return transformResult;
    }
  }

  const sType = source.normalizedType;
  const tType = target.normalizedType;
  const warnings: string[] = [];

  if (sType === 'unknown' || tType === 'unknown') {
    return {
      status: 'requires_transform',
      sourceType: sType,
      targetType: tType,
      reason: `Unrecognized database type (${source.rawType} -> ${target.rawType}); explicit mapping or custom expression is required.`,
      recommendedTransforms: ['custom_expression'],
      warnings: [],
    };
  }

  // Exact same normalized type
  if (sType === tType) {
    if (isLengthTruncated(source, target)) {
      warnings.push(
        `Source length (${source.maxLength}) exceeds target maxLength (${target.maxLength}); values may be truncated.`,
      );
      return {
        status: 'lossy',
        sourceType: sType,
        targetType: tType,
        reason: 'Same type but target string length is smaller than source.',
        warnings,
      };
    }

    if (sType === 'decimal') {
      const sPrec = source.numericPrecision;
      const tPrec = target.numericPrecision;
      const sScale = source.numericScale;
      const tScale = target.numericScale;
      if (
        (sPrec != null && tPrec != null && sPrec > tPrec) ||
        (sScale != null && tScale != null && sScale > tScale)
      ) {
        warnings.push(
          `Decimal precision/scale narrowed from (${sPrec ?? '?'},${sScale ?? '?'}) to (${tPrec ?? '?'},${tScale ?? '?'}).`,
        );
        return {
          status: 'lossy',
          sourceType: sType,
          targetType: tType,
          reason: 'Decimal precision or scale is narrower in target.',
          warnings,
        };
      }
    }

    if (sType === 'enum') {
      const missing = findMissingEnumValues(source, target);
      if (missing.length > 0) {
        warnings.push(
          `Target enum is missing source values: ${missing.join(', ')}.`,
        );
        return {
          status: 'lossy',
          sourceType: sType,
          targetType: tType,
          reason: `Target enum does not include all source enum values (${missing.join(', ')}).`,
          recommendedTransforms: ['mapping'],
          warnings,
        };
      }
    }

    return {
      status: 'compatible',
      sourceType: sType,
      targetType: tType,
      reason: 'Source and target column types match.',
      warnings,
    };
  }

  // Numeric widening & narrowing
  if (sType === 'smallint' && (tType === 'integer' || tType === 'bigint' || tType === 'decimal' || tType === 'float')) {
    return {
      status: 'widening',
      sourceType: sType,
      targetType: tType,
      reason: `Safe numeric widening from ${sType} to ${tType}.`,
      warnings,
    };
  }
  if (sType === 'integer' && (tType === 'bigint' || tType === 'decimal' || tType === 'float')) {
    return {
      status: 'widening',
      sourceType: sType,
      targetType: tType,
      reason: `Safe numeric widening from ${sType} to ${tType}.`,
      warnings,
    };
  }
  if (sType === 'bigint' && tType === 'decimal') {
    return {
      status: 'widening',
      sourceType: sType,
      targetType: tType,
      reason: 'Numeric widening from bigint to decimal.',
      warnings,
    };
  }
  if (
    (sType === 'bigint' && (tType === 'integer' || tType === 'smallint' || tType === 'float')) ||
    (sType === 'integer' && tType === 'smallint') ||
    (sType === 'decimal' && (tType === 'float' || INTEGER_TYPES.has(tType))) ||
    (sType === 'float' && (tType === 'decimal' || INTEGER_TYPES.has(tType)))
  ) {
    warnings.push(`Converting "${sType}" to "${tType}" may overflow or lose numeric precision.`);
    return {
      status: 'lossy',
      sourceType: sType,
      targetType: tType,
      reason: `Narrowing or lossy numeric conversion from ${sType} to ${tType}.`,
      warnings,
    };
  }

  // String <-> Text
  if (sType === 'string' && tType === 'text') {
    return {
      status: 'widening',
      sourceType: sType,
      targetType: tType,
      reason: 'Safe widening from bounded string to unbounded text.',
      warnings,
    };
  }
  if (sType === 'text' && tType === 'string') {
    warnings.push(
      `Converting unbounded text to bounded string${target.maxLength != null ? `(${target.maxLength})` : ''} may truncate values.`,
    );
    return {
      status: 'lossy',
      sourceType: sType,
      targetType: tType,
      reason: 'Unbounded text mapped to bounded string.',
      warnings,
    };
  }

  // Enum -> String/Text vs String/Text -> Enum
  if (sType === 'enum' && STRING_LIKE_TYPES.has(tType)) {
    const longestEnum = (source.enumValues ?? []).reduce((max, v) => Math.max(max, v.length), 0);
    if (tType === 'string' && target.maxLength != null && longestEnum > target.maxLength) {
      warnings.push(
        `Longest enum value (${longestEnum} chars) exceeds target maxLength (${target.maxLength}).`,
      );
      return {
        status: 'lossy',
        sourceType: sType,
        targetType: tType,
        reason: 'Enum values may exceed target string length.',
        warnings,
      };
    }
    return {
      status: 'widening',
      sourceType: sType,
      targetType: tType,
      reason: 'Enum values can be represented as strings.',
      warnings,
    };
  }
  if (STRING_LIKE_TYPES.has(sType) && tType === 'enum') {
    warnings.push('Source string values must belong to the target enum set.');
    return {
      status: 'requires_transform',
      sourceType: sType,
      targetType: tType,
      reason: 'Free-form string mapped to constrained enum requires value mapping or validation.',
      recommendedTransforms: ['mapping'],
      warnings,
    };
  }

  // UUID transitions
  if (sType === 'uuid' && STRING_LIKE_TYPES.has(tType)) {
    if (isLengthTruncated(source, target)) {
      return {
        status: 'incompatible',
        sourceType: sType,
        targetType: tType,
        reason: `Target string maxLength (${target.maxLength}) cannot fit a 36-character UUID.`,
        warnings: [],
      };
    }
    return {
      status: 'widening',
      sourceType: sType,
      targetType: tType,
      reason: 'UUID can be stored in string/text column.',
      warnings,
    };
  }
  if (STRING_LIKE_TYPES.has(sType) && tType === 'uuid') {
    return {
      status: 'requires_transform',
      sourceType: sType,
      targetType: tType,
      reason: 'String to UUID requires explicit validation ("string_to_uuid") or ID generation ("generate_uuid").',
      recommendedTransforms: ['string_to_uuid', 'generate_uuid'],
      warnings,
    };
  }
  if (INTEGER_TYPES.has(sType) && tType === 'uuid') {
    return {
      status: 'requires_transform',
      sourceType: sType,
      targetType: tType,
      reason: `Integer (${sType}) to UUID requires explicit identity transformation ("int_to_uuid" or "generate_uuid").`,
      recommendedTransforms: ['int_to_uuid', 'generate_uuid'],
      warnings,
    };
  }

  // Temporal conversions
  if (sType === 'date' && (tType === 'timestamp' || tType === 'timestamptz')) {
    return {
      status: 'widening',
      sourceType: sType,
      targetType: tType,
      reason: `Date widened to ${tType}.`,
      warnings,
    };
  }
  if (sType === 'timestamp' && tType === 'timestamptz') {
    warnings.push('Source timestamp is timezone-naive; target timestamptz will assume session/UTC timezone.');
    return {
      status: 'widening',
      sourceType: sType,
      targetType: tType,
      reason: 'Timezone-naive timestamp mapped to timezone-aware timestamptz.',
      warnings,
    };
  }
  if (sType === 'timestamptz' && tType === 'timestamp') {
    warnings.push('Converting timestamptz to timezone-naive timestamp discards timezone offset metadata.');
    return {
      status: 'lossy',
      sourceType: sType,
      targetType: tType,
      reason: 'Timezone information may be lost when converting timestamptz to timestamp.',
      warnings,
    };
  }
  if ((sType === 'timestamp' || sType === 'timestamptz') && tType === 'date') {
    warnings.push('Time-of-day component will be discarded when converting to date.');
    return {
      status: 'lossy',
      sourceType: sType,
      targetType: tType,
      reason: 'Timestamp narrowed to date.',
      warnings,
    };
  }
  if (STRING_LIKE_TYPES.has(sType) && (tType === 'date' || tType === 'time' || tType === 'timestamp' || tType === 'timestamptz')) {
    return {
      status: 'requires_transform',
      sourceType: sType,
      targetType: tType,
      reason: `Parsing string into ${tType} requires explicit "date_format" transformation.`,
      recommendedTransforms: ['date_format'],
      warnings,
    };
  }

  // Boolean <-> Integer
  if (sType === 'boolean' && INTEGER_TYPES.has(tType)) {
    return {
      status: 'widening',
      sourceType: sType,
      targetType: tType,
      reason: 'Boolean mapped to integer (0/1).',
      warnings,
    };
  }
  if (INTEGER_TYPES.has(sType) && tType === 'boolean') {
    warnings.push('Non-0/1 integer values may behave unexpectedly when coerced to boolean.');
    return {
      status: 'requires_transform',
      sourceType: sType,
      targetType: tType,
      reason: 'Integer to boolean conversion should use explicit mapping or custom expression.',
      recommendedTransforms: ['mapping', 'custom_expression'],
      warnings,
    };
  }

  // JSON <-> String/Text
  if (sType === 'json' && STRING_LIKE_TYPES.has(tType)) {
    return {
      status: 'widening',
      sourceType: sType,
      targetType: tType,
      reason: 'JSON serialized to string/text.',
      warnings:
        tType === 'string' && target.maxLength != null
          ? [`Serialized JSON may exceed target maxLength (${target.maxLength}).`]
          : [],
    };
  }
  if (STRING_LIKE_TYPES.has(sType) && tType === 'json') {
    return {
      status: 'requires_transform',
      sourceType: sType,
      targetType: tType,
      reason: 'String/text to JSON requires parsing and JSON validity verification.',
      recommendedTransforms: ['custom_expression'],
      warnings,
    };
  }

  // Primitive -> String/Text fallback
  if (
    (INTEGER_TYPES.has(sType) || sType === 'decimal' || sType === 'float' || sType === 'boolean') &&
    STRING_LIKE_TYPES.has(tType)
  ) {
    return {
      status: 'widening',
      sourceType: sType,
      targetType: tType,
      reason: `Scalar type "${sType}" serialized to "${tType}".`,
      warnings,
    };
  }

  return {
    status: 'incompatible',
    sourceType: sType,
    targetType: tType,
    reason: `Type "${sType}" (${source.rawType}) is incompatible with "${tType}" (${target.rawType}).`,
    recommendedTransforms: ['custom_expression'] as readonly TransformationType[],
    warnings,
  };
}
