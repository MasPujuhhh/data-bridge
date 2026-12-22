#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { sanitizeErrorMessage } from '@databridge/contracts';
import { AgentRuntime } from './agent-runtime.js';
import { parseAgentCliArgs } from './config.js';
import { AgentWorker } from './worker.js';

const USAGE = `DataBridge Local Execution Agent

Usage:
  databridge-agent info
  databridge-agent test-connection --engine <postgres|mysql|mariadb> --host <host> --port <port> --database <db> --username <user> [--password-env DB_PASSWORD] [--ssl true|false|insecure]
  databridge-agent inspect-schema  --engine <postgres|mysql|mariadb> --host <host> --port <port> --database <db> --username <user> [--schemas s1,s2] [--include-tables t1,t2] [--exclude-tables t3]
  databridge-agent worker          --api-url <http://localhost:4000> [--token-env DATABRIDGE_AGENT_TOKEN] [--data-dir .databridge-agent]

Notes:
  - Passwords and agent tokens are read from environment variables to avoid exposing credentials in shell history or process lists.
  - All connection flags can also be supplied via DB_ENGINE, DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD, DB_SCHEMA, DB_SSL.
`;

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

export async function runCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  runtime: AgentRuntime = new AgentRuntime(),
  io: CliIo = {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
  },
): Promise<number> {
  try {
    const parsed = parseAgentCliArgs(argv, env);

    if (parsed.command === 'help') {
      io.stdout(USAGE);
      return 0;
    }

    if (parsed.command === 'info') {
      io.stdout(JSON.stringify(runtime.getInfo(), null, 2));
      return 0;
    }

    if (parsed.command === 'test-connection' && parsed.connection) {
      const result = await runtime.testConnection(parsed.connection);
      io.stdout(JSON.stringify(result, null, 2));
      return result.ok ? 0 : 1;
    }

    if (parsed.command === 'inspect-schema' && parsed.connection) {
      const schema = await runtime.inspectSchema(parsed.connection, parsed.inspectionOptions);
      io.stdout(JSON.stringify(schema, null, 2));
      return 0;
    }

    if (parsed.command === 'worker' && parsed.workerConfig) {
      const worker = new AgentWorker(parsed.workerConfig, runtime);
      io.stdout(
        `DataBridge Agent worker connected outbound to ${parsed.workerConfig.apiUrl} (dataDir=${parsed.workerConfig.dataDir})`,
      );
      await worker.start();
      return 0;
    }

    io.stderr('Invalid command invocation.');
    return 1;
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const sanitized = sanitizeErrorMessage(rawMessage, [env.DB_PASSWORD]);
    io.stderr(JSON.stringify({ ok: false, error: sanitized }, null, 2));
    return 1;
  }
}

const isDirectExecution =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
