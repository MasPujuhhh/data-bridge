export type DataBridgeErrorCode =
  | 'CONFIGURATION_ERROR'
  | 'UNSUPPORTED_ENGINE'
  | 'CONNECTION_ERROR'
  | 'QUERY_TIMEOUT'
  | 'SCHEMA_INSPECTION_ERROR'
  | 'INVALID_IDENTIFIER'
  | 'ADAPTER_NOT_CONNECTED'
  | 'TRANSFORMATION_ERROR'
  | 'MIGRATION_PLAN_ERROR'
  | 'MIGRATION_EXECUTION_ERROR'
  | 'BATCH_IO_ERROR'
  | 'IDENTITY_MAPPING_ERROR'
  | 'CYCLIC_DEPENDENCY_ERROR'
  | 'MISSING_REFERENCE_ERROR'
  | 'MERGE_CONFLICT_ERROR'
  | 'CHECKPOINT_ERROR'
  | 'VALIDATION_ERROR';

export class DataBridgeError extends Error {
  public readonly code: DataBridgeErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: DataBridgeErrorCode,
    message: string,
    options?: { cause?: unknown; details?: Record<string, unknown> },
  ) {
    super(message, { cause: options?.cause });
    this.name = new.target.name;
    this.code = code;
    this.details = options?.details;
  }
}

export class ConfigurationError extends DataBridgeError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('CONFIGURATION_ERROR', message, { details });
  }
}

export class UnsupportedEngineError extends DataBridgeError {
  constructor(engine: string) {
    super('UNSUPPORTED_ENGINE', `Unsupported database engine: "${engine}"`, {
      details: { engine },
    });
  }
}

export class ConnectionError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('CONNECTION_ERROR', message, options);
  }
}

export class SchemaInspectionError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('SCHEMA_INSPECTION_ERROR', message, options);
  }
}

export class InvalidIdentifierError extends DataBridgeError {
  constructor(identifier: string, reason: string) {
    super('INVALID_IDENTIFIER', `Invalid SQL identifier: ${reason}`, {
      details: { length: identifier.length },
    });
  }
}

export class TransformationError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('TRANSFORMATION_ERROR', message, options);
  }
}

export class MigrationPlanError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('MIGRATION_PLAN_ERROR', message, options);
  }
}

export class MigrationExecutionError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('MIGRATION_EXECUTION_ERROR', message, options);
  }
}

export class BatchIoError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('BATCH_IO_ERROR', message, options);
  }
}

export class IdentityMappingError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('IDENTITY_MAPPING_ERROR', message, options);
  }
}

export class CyclicDependencyError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('CYCLIC_DEPENDENCY_ERROR', message, options);
  }
}

export class MissingReferenceError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('MISSING_REFERENCE_ERROR', message, options);
  }
}

export class MergeConflictError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('MERGE_CONFLICT_ERROR', message, options);
  }
}

export class CheckpointError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('CHECKPOINT_ERROR', message, options);
  }
}

export class ValidationError extends DataBridgeError {
  constructor(message: string, options?: { cause?: unknown; details?: Record<string, unknown> }) {
    super('VALIDATION_ERROR', message, options);
  }
}

/**
 * Redacts known secret values (such as database passwords) from error messages
 * before surfacing or logging them.
 */
export function sanitizeErrorMessage(
  message: string,
  secrets: readonly (string | undefined | null)[] = [],
): string {
  let sanitized = message;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      sanitized = sanitized.split(secret).join('[REDACTED]');
    }
  }
  // Also redact password portions in URI-style error messages (protocol://user:pass@host),
  // handling passwords that themselves contain '@'.
  sanitized = sanitized.replace(
    /(\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^:\s/]+:)([^\s/]+)(@[^@\s/]+)/g,
    '$1[REDACTED]$3',
  );
  return sanitized;
}
