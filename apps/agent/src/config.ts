import {
  ConfigurationError,
  type DatabaseConnectionConfig,
  type DatabaseEngine,
  type SchemaInspectionOptions,
} from '@databridge/contracts';

export type AgentCommand = 'info' | 'test-connection' | 'inspect-schema' | 'worker' | 'help';

export interface ParsedAgentInvocation {
  readonly command: AgentCommand;
  readonly connection?: DatabaseConnectionConfig;
  readonly inspectionOptions?: SchemaInspectionOptions;
  readonly workerConfig?: {
    readonly apiUrl: string;
    readonly token: string;
    readonly dataDir: string;
    readonly pollIntervalMs: number;
  };
}

const DEFAULT_PORTS: Record<DatabaseEngine, number> = {
  postgres: 5432,
  mysql: 3306,
  mariadb: 3306,
  sqlite: 0,
};

function parseFlags(args: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token || !token.startsWith('--')) continue;

    const eqIndex = token.indexOf('=');
    if (eqIndex !== -1) {
      const key = token.slice(2, eqIndex);
      const value = token.slice(eqIndex + 1);
      flags.set(key, value);
    } else {
      const key = token.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith('--')) {
        flags.set(key, next);
        i++;
      } else {
        flags.set(key, 'true');
      }
    }
  }
  return flags;
}

function splitCsv(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const items = value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return items.length > 0 ? items : undefined;
}

function parseOptionalPositiveInt(
  raw: string | undefined,
  fieldName: string,
): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ConfigurationError(`${fieldName} must be a positive integer.`);
  }
  return parsed;
}

export function parseAgentCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): ParsedAgentInvocation {
  const [rawCommand, ...rest] = argv;
  if (!rawCommand || rawCommand === '--help' || rawCommand === '-h' || rawCommand === 'help') {
    return { command: 'help' };
  }

  if (rawCommand === 'info') {
    return { command: 'info' };
  }

  if (rawCommand === 'worker') {
    const flags = parseFlags(rest);
    const apiUrl = flags.get('api-url') ?? env.DATABRIDGE_API_URL ?? 'http://localhost:4000';
    const tokenEnv = flags.get('token-env') ?? 'DATABRIDGE_AGENT_TOKEN';
    const token = env[tokenEnv] ?? '';
    if (!token) {
      throw new ConfigurationError(
        `Missing agent token in environment variable "${tokenEnv}". Register an agent first via Control Plane.`,
      );
    }
    const dataDir = flags.get('data-dir') ?? env.DATABRIDGE_AGENT_DATA_DIR ?? '.databridge-agent';
    const pollIntervalMs =
      parseOptionalPositiveInt(flags.get('poll-interval'), 'poll-interval') ?? 2_000;
    return {
      command: 'worker',
      workerConfig: { apiUrl, token, dataDir, pollIntervalMs },
    };
  }

  if (rawCommand !== 'test-connection' && rawCommand !== 'inspect-schema') {
    throw new ConfigurationError(
      `Unknown command "${rawCommand}". Expected one of: info, test-connection, inspect-schema, worker, help.`,
    );
  }

  const flags = parseFlags(rest);

  const engineRaw = (flags.get('engine') ?? env.DB_ENGINE ?? '').toLowerCase();
  if (
    engineRaw !== 'postgres' &&
    engineRaw !== 'mysql' &&
    engineRaw !== 'mariadb' &&
    engineRaw !== 'sqlite'
  ) {
    throw new ConfigurationError(
      'Missing or invalid --engine (or DB_ENGINE). Expected: postgres, mysql, mariadb.',
    );
  }
  const engine: DatabaseEngine = engineRaw;

  const host = flags.get('host') ?? env.DB_HOST ?? '127.0.0.1';
  const portRaw = flags.get('port') ?? env.DB_PORT;
  const port = portRaw ? Number(portRaw) : DEFAULT_PORTS[engine];
  const database = flags.get('database') ?? env.DB_NAME ?? '';
  const username = flags.get('username') ?? env.DB_USER ?? '';

  // Prefer reading passwords from environment variables rather than command-line args.
  const passwordEnvKey = flags.get('password-env') ?? 'DB_PASSWORD';
  const password = env[passwordEnvKey] ?? '';

  const schema = flags.get('schema') ?? env.DB_SCHEMA;
  const sslFlag = flags.get('ssl') ?? env.DB_SSL;
  const ssl =
    sslFlag === 'true'
      ? true
      : sslFlag === 'false'
        ? false
        : sslFlag === 'insecure'
          ? { rejectUnauthorized: false }
          : undefined;

  const connectTimeoutMs = parseOptionalPositiveInt(
    flags.get('connect-timeout') ?? env.DB_CONNECT_TIMEOUT_MS,
    'connect-timeout',
  );
  const queryTimeoutMs = parseOptionalPositiveInt(
    flags.get('query-timeout') ?? env.DB_QUERY_TIMEOUT_MS,
    'query-timeout',
  );

  const connection: DatabaseConnectionConfig = {
    engine,
    host,
    port,
    database,
    username,
    password,
    ...(schema ? { schema } : {}),
    ...(ssl !== undefined ? { ssl } : {}),
    ...(connectTimeoutMs !== undefined ? { connectTimeoutMs } : {}),
    ...(queryTimeoutMs !== undefined ? { queryTimeoutMs } : {}),
  };

  const schemas = splitCsv(flags.get('schemas'));
  const includeTables = splitCsv(flags.get('include-tables'));
  const excludeTables = splitCsv(flags.get('exclude-tables'));

  const inspectionOptions: SchemaInspectionOptions | undefined =
    schemas || includeTables || excludeTables
      ? {
          ...(schemas ? { schemas } : {}),
          ...(includeTables ? { includeTables } : {}),
          ...(excludeTables ? { excludeTables } : {}),
        }
      : undefined;

  return {
    command: rawCommand,
    connection,
    ...(inspectionOptions ? { inspectionOptions } : {}),
  };
}
