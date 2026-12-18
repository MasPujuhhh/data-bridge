import {
  ConfigurationError,
  type DatabaseConnectionConfig,
  type SchemaInspectionOptions,
} from '@databridge/contracts';

const VALID_ENGINES = new Set(['postgres', 'mysql', 'mariadb', 'sqlite']);

export function validateConnectionConfig(config: DatabaseConnectionConfig): void {
  if (!VALID_ENGINES.has(config.engine)) {
    throw new ConfigurationError(`Invalid database engine: "${String(config.engine)}"`);
  }

  if (config.engine !== 'sqlite') {
    if (!config.host || config.host.trim().length === 0) {
      throw new ConfigurationError('Connection host must be a non-empty string.');
    }

    if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
      throw new ConfigurationError(
        `Connection port must be an integer between 1 and 65535 (received ${String(config.port)}).`,
      );
    }

    if (!config.username || config.username.trim().length === 0) {
      throw new ConfigurationError('Connection username must be a non-empty string.');
    }
  }

  if (!config.database || config.database.trim().length === 0) {
    throw new ConfigurationError('Connection database name must be a non-empty string.');
  }

  if (
    config.connectTimeoutMs !== undefined &&
    (!Number.isFinite(config.connectTimeoutMs) || config.connectTimeoutMs <= 0)
  ) {
    throw new ConfigurationError('connectTimeoutMs must be a positive number.');
  }

  if (
    config.queryTimeoutMs !== undefined &&
    (!Number.isFinite(config.queryTimeoutMs) || config.queryTimeoutMs <= 0)
  ) {
    throw new ConfigurationError('queryTimeoutMs must be a positive number.');
  }
}

export function shouldIncludeTable(
  schema: string,
  tableName: string,
  options?: SchemaInspectionOptions,
): boolean {
  const qualified = `${schema}.${tableName}`;

  if (options?.includeTables && options.includeTables.length > 0) {
    const matched = options.includeTables.some(
      (entry) => entry === tableName || entry === qualified,
    );
    if (!matched) {
      return false;
    }
  }

  if (options?.excludeTables && options.excludeTables.length > 0) {
    const excluded = options.excludeTables.some(
      (entry) => entry === tableName || entry === qualified,
    );
    if (excluded) {
      return false;
    }
  }

  return true;
}
