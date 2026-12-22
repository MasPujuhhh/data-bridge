import {
  TransformationError,
  type RowRecord,
  type TransformationSpec,
  type TransformationType,
} from '@databridge/contracts';

export interface TransformationContext {
  readonly sourceTable: string;
  readonly targetTable: string;
  readonly targetColumn: string;
  readonly sourceColumns: readonly string[];
  readonly sourceRow: Readonly<RowRecord>;
  readonly defaultValue?: unknown;
  readonly params?: Readonly<Record<string, unknown>>;
}

export type TransformerFn = (input: unknown, context: TransformationContext) => unknown;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toDate(value: unknown, column: string): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new TransformationError(`Invalid Date instance for column "${column}".`);
    }
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new TransformationError(
        `Cannot parse date value "${String(value)}" for column "${column}".`,
      );
    }
    return parsed;
  }
  throw new TransformationError(
    `Unsupported date input type "${typeof value}" for column "${column}".`,
  );
}

export const identityTransformer: TransformerFn = (input, context) => {
  if (input === undefined && context.defaultValue !== undefined) {
    return context.defaultValue;
  }
  return input;
};

export const renameColumnTransformer: TransformerFn = (input, context) => {
  return identityTransformer(input, context);
};

export const nullToDefaultTransformer: TransformerFn = (input, context) => {
  if (input !== null && input !== undefined) {
    return input;
  }
  if (context.params && 'defaultValue' in context.params && context.params.defaultValue !== undefined) {
    return context.params.defaultValue;
  }
  if (context.defaultValue !== undefined) {
    return context.defaultValue;
  }
  throw new TransformationError(
    `Transformation "null_to_default" on column "${context.targetColumn}" requires a defaultValue.`,
  );
};

export const mappingTransformer: TransformerFn = (input, context) => {
  const mapObj = context.params?.map;
  if (!mapObj || typeof mapObj !== 'object' || Array.isArray(mapObj)) {
    throw new TransformationError(
      `Transformation "mapping" on column "${context.targetColumn}" requires params.map object.`,
    );
  }
  const lookup = mapObj as Record<string, unknown>;

  if (input === null || input === undefined) {
    if (context.params && 'nullValue' in context.params) {
      return context.params.nullValue;
    }
    return input;
  }

  const key = String(input);
  if (Object.prototype.hasOwnProperty.call(lookup, key)) {
    return lookup[key];
  }

  if (context.params && 'defaultValue' in context.params) {
    return context.params.defaultValue;
  }
  if (context.defaultValue !== undefined) {
    return context.defaultValue;
  }

  const strict = context.params?.strict !== false;
  if (strict) {
    throw new TransformationError(
      `Unmapped value "${key}" for column "${context.targetColumn}" in "mapping" transformation.`,
    );
  }
  return input;
};

export const dateFormatTransformer: TransformerFn = (input, context) => {
  if (input === null || input === undefined) {
    return input;
  }
  const date = toDate(input, context.targetColumn);
  const format = typeof context.params?.format === 'string' ? context.params.format : 'iso';

  switch (format) {
    case 'iso':
      return date.toISOString();
    case 'date':
    case 'YYYY-MM-DD':
      return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
    case 'datetime':
    case 'YYYY-MM-DD HH:mm:ss':
      return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())} ${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`;
    case 'epoch_ms':
      return date.getTime();
    case 'epoch_s':
      return Math.floor(date.getTime() / 1000);
    default:
      throw new TransformationError(
        `Unsupported date_format "${format}" on column "${context.targetColumn}".`,
      );
  }
};

/**
 * Strictly validates and preserves an existing UUID string (lowercased).
 * Never generates a new UUID.
 */
export const stringToUuidTransformer: TransformerFn = (input, context) => {
  if (input === null || input === undefined) {
    return input;
  }
  if (typeof input !== 'string') {
    throw new TransformationError(
      `Transformation "string_to_uuid" on column "${context.targetColumn}" expects a string, received "${typeof input}".`,
    );
  }
  const trimmed = input.trim();
  if (!UUID_REGEX.test(trimmed)) {
    throw new TransformationError(
      `Invalid UUID string "${trimmed}" for column "${context.targetColumn}".`,
    );
  }
  return trimmed.toLowerCase();
};

/**
 * Safe, explicitly scoped declarative expression evaluator.
 * Never evaluates arbitrary JavaScript or SQL strings.
 */
export const customExpressionTransformer: TransformerFn = (input, context) => {
  const op = context.params?.op;
  if (typeof op !== 'string') {
    throw new TransformationError(
      `Transformation "custom_expression" on column "${context.targetColumn}" requires a safe declarative params.op (e.g. concat, template, lower, upper, trim, coalesce, replace, substring).`,
    );
  }

  switch (op) {
    case 'concat': {
      const separator =
        typeof context.params?.separator === 'string' ? context.params.separator : ' ';
      const skipNulls = context.params?.skipNulls !== false;
      const parts = context.sourceColumns.map((col) => context.sourceRow[col]);
      const filtered = skipNulls
        ? parts.filter((v) => v !== null && v !== undefined && String(v).length > 0)
        : parts.map((v) => (v === null || v === undefined ? '' : v));
      if (filtered.length === 0 && context.defaultValue !== undefined) {
        return context.defaultValue;
      }
      return filtered.map((v) => String(v)).join(separator);
    }

    case 'template': {
      const template = context.params?.template;
      if (typeof template !== 'string') {
        throw new TransformationError(
          `custom_expression op="template" requires string params.template on column "${context.targetColumn}".`,
        );
      }
      return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, colName: string) => {
        const val = context.sourceRow[colName];
        return val === null || val === undefined ? '' : String(val);
      });
    }

    case 'lower':
      return input === null || input === undefined ? input : String(input).toLowerCase();

    case 'upper':
      return input === null || input === undefined ? input : String(input).toUpperCase();

    case 'trim':
      return input === null || input === undefined ? input : String(input).trim();

    case 'coalesce': {
      for (const col of context.sourceColumns) {
        const val = context.sourceRow[col];
        if (val !== null && val !== undefined) {
          return val;
        }
      }
      if (context.params && 'fallback' in context.params) {
        return context.params.fallback;
      }
      return context.defaultValue ?? null;
    }

    case 'replace': {
      if (input === null || input === undefined) return input;
      const search = context.params?.search;
      const replaceWith = context.params?.replaceWith;
      if (typeof search !== 'string' || typeof replaceWith !== 'string') {
        throw new TransformationError(
          `custom_expression op="replace" requires string params.search and params.replaceWith on column "${context.targetColumn}".`,
        );
      }
      return String(input).split(search).join(replaceWith);
    }

    case 'substring': {
      if (input === null || input === undefined) return input;
      const start = context.params?.start;
      const end = context.params?.end;
      if (typeof start !== 'number') {
        throw new TransformationError(
          `custom_expression op="substring" requires numeric params.start on column "${context.targetColumn}".`,
        );
      }
      return typeof end === 'number'
        ? String(input).slice(start, end)
        : String(input).slice(start);
    }

    default:
      throw new TransformationError(
        `Unsupported custom_expression op "${op}" on column "${context.targetColumn}".`,
      );
  }
};

function createIdentityRegistryRequiredStub(type: TransformationType): TransformerFn {
  return (_input, context) => {
    throw new TransformationError(
      `Transformation "${type}" on "${context.targetTable}.${context.targetColumn}" requires a durable ID Mapping Registry (Sprint 4) so foreign keys stay consistent.`,
    );
  };
}

export class TransformationRegistry {
  private readonly handlers = new Map<TransformationType, TransformerFn>();

  public register(type: TransformationType, handler: TransformerFn): void {
    this.handlers.set(type, handler);
  }

  public has(type: TransformationType): boolean {
    return this.handlers.has(type);
  }

  public get(type: TransformationType): TransformerFn {
    const handler = this.handlers.get(type);
    if (!handler) {
      throw new TransformationError(`No transformer registered for type "${type}".`);
    }
    return handler;
  }

  public apply(
    spec: TransformationSpec,
    input: unknown,
    context: Omit<TransformationContext, 'params'>,
  ): unknown {
    const handler = this.get(spec.type);
    return handler(input, {
      ...context,
      ...(spec.params ? { params: spec.params } : {}),
    });
  }
}

export function createDefaultTransformationRegistry(): TransformationRegistry {
  const registry = new TransformationRegistry();
  registry.register('identity', identityTransformer);
  registry.register('rename_column', renameColumnTransformer);
  registry.register('null_to_default', nullToDefaultTransformer);
  registry.register('mapping', mappingTransformer);
  registry.register('date_format', dateFormatTransformer);
  registry.register('string_to_uuid', stringToUuidTransformer);
  registry.register('custom_expression', customExpressionTransformer);

  // Guard against accidental unmapped ID regeneration before Sprint 4 ID Mapping Registry is wired.
  registry.register('generate_uuid', createIdentityRegistryRequiredStub('generate_uuid'));
  registry.register('generate_cuid', createIdentityRegistryRequiredStub('generate_cuid'));
  registry.register('int_to_uuid', createIdentityRegistryRequiredStub('int_to_uuid'));
  registry.register('uuid_to_cuid', createIdentityRegistryRequiredStub('uuid_to_cuid'));
  return registry;
}
