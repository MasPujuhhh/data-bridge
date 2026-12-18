export type DatabaseEngine = 'postgres' | 'mysql' | 'mariadb' | 'sqlite';

export type SslConfig =
  | boolean
  | {
      rejectUnauthorized?: boolean;
      ca?: string;
    };

export interface DatabaseConnectionConfig {
  readonly engine: DatabaseEngine;
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly username: string;
  readonly password: string;
  readonly ssl?: SslConfig;
  readonly connectTimeoutMs?: number;
  readonly queryTimeoutMs?: number;
  readonly schema?: string;
}

export interface RedactedConnectionConfig
  extends Omit<DatabaseConnectionConfig, 'password' | 'ssl'> {
  readonly password: '[REDACTED]';
  readonly ssl?: boolean | { readonly rejectUnauthorized?: boolean; readonly hasCa: boolean };
}

export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
export const DEFAULT_QUERY_TIMEOUT_MS = 30_000;

export function redactConnectionConfig(
  config: DatabaseConnectionConfig,
): RedactedConnectionConfig {
  const { password: _password, ssl, ...rest } = config;
  const redactedSsl =
    typeof ssl === 'object' && ssl !== null
      ? {
          rejectUnauthorized: ssl.rejectUnauthorized,
          hasCa: Boolean(ssl.ca),
        }
      : ssl;

  return {
    ...rest,
    password: '[REDACTED]',
    ...(redactedSsl !== undefined ? { ssl: redactedSsl } : {}),
  };
}

export interface ConnectionTestError {
  readonly code: string;
  readonly message: string;
}

export interface ConnectionTestResult {
  readonly ok: boolean;
  readonly engine: DatabaseEngine;
  readonly latencyMs: number;
  readonly databaseName?: string;
  readonly serverVersion?: string;
  readonly error?: ConnectionTestError;
}
