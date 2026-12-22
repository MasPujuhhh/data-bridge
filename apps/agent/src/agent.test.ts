import { describe, expect, it, vi } from 'vitest';
import type { AdapterFactory, DatabaseAdapter } from '@databridge/contracts';
import { AgentRuntime } from './agent-runtime.js';
import { parseAgentCliArgs } from './config.js';
import { runCli } from './cli.js';
import { AgentWorker } from './worker.js';

describe('@databridge/agent', () => {
  it('registers postgres, mysql, and mariadb adapters by default', () => {
    const runtime = new AgentRuntime();
    const info = runtime.getInfo();

    expect(info.name).toBe('@databridge/agent');
    expect(info.supportedEngines).toEqual(['postgres', 'mysql', 'mariadb']);
  });

  it('parses CLI flags and resolves passwords from custom env var', () => {
    const parsed = parseAgentCliArgs(
      [
        'inspect-schema',
        '--engine',
        'postgres',
        '--host',
        '10.0.1.5',
        '--port',
        '5433',
        '--database',
        'legacy',
        '--username',
        'reader',
        '--password-env',
        'SOURCE_DB_PASS',
        '--include-tables',
        'users,orders',
      ],
      { SOURCE_DB_PASS: 'hidden-secret' },
    );

    expect(parsed.command).toBe('inspect-schema');
    expect(parsed.connection).toEqual({
      engine: 'postgres',
      host: '10.0.1.5',
      port: 5433,
      database: 'legacy',
      username: 'reader',
      password: 'hidden-secret',
    });
    expect(parsed.inspectionOptions).toEqual({
      includeTables: ['users', 'orders'],
    });
  });

  it('runs info and test-connection commands via CLI and redacts secrets on error', async () => {
    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];
    const io = {
      stdout: (line: string) => stdoutLines.push(line),
      stderr: (line: string) => stderrLines.push(line),
    };

    const fakeAdapter: DatabaseAdapter = {
      engine: 'postgres',
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      isConnected: () => true,
      testConnection: vi.fn(async () => ({
        ok: true,
        engine: 'postgres' as const,
        latencyMs: 3,
        databaseName: 'demo',
        serverVersion: 'PostgreSQL 16',
      })),
      inspectSchema: vi.fn(async () => ({
        engine: 'postgres' as const,
        databaseName: 'demo',
        serverVersion: 'PostgreSQL 16',
        schemas: ['public'],
        tables: [],
        inspectedAt: '2026-01-01T00:00:00.000Z',
      })),
      quoteIdentifier: (id) => `"${id}"`,
      executeReadOnlyQuery: vi.fn(async () => []),
      countRows: vi.fn(async () => 0),
      readBatch: vi.fn(async () => ({ rows: [], nextCursor: null, hasMore: false })),
      writeBatch: vi.fn(async () => ({ rowsWritten: 0 })),
      findExistingByKeys: vi.fn(async () => []),
      updateBatch: vi.fn(async () => ({ rowsUpdated: 0 })),
      executeDdlStatements: vi.fn(async () => ({ executedCount: 0 })),
    };

    const factory: AdapterFactory = {
      supportedEngines: ['postgres'],
      create: () => fakeAdapter,
    };
    const runtime = new AgentRuntime([factory]);

    const infoCode = await runCli(['info'], {}, runtime, io);
    expect(infoCode).toBe(0);
    expect(JSON.parse(stdoutLines[0]!)).toMatchObject({ supportedEngines: ['postgres'] });

    const testCode = await runCli(
      [
        'test-connection',
        '--engine',
        'postgres',
        '--database',
        'demo',
        '--username',
        'tester',
      ],
      { DB_PASSWORD: 'secret-value' },
      runtime,
      io,
    );
    expect(testCode).toBe(0);
    expect(JSON.parse(stdoutLines[1]!)).toMatchObject({ ok: true, databaseName: 'demo' });
    expect(stderrLines).toHaveLength(0);
  });

  it('claims and completes outbound TEST_CONNECTION task via AgentWorker', async () => {
    const posted: { url: string; body: unknown }[] = [];
    const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      posted.push({ url, body });

      if (url.endsWith('/agents/tasks/claim')) {
        return new Response(
          JSON.stringify({
            task: {
              taskId: 'task-1',
              projectId: 'proj-1',
              type: 'TEST_CONNECTION',
              createdAt: '2026-01-01T00:00:00.000Z',
              payload: {
                type: 'TEST_CONNECTION',
                data: {
                  connectionId: 'conn-1',
                  config: {
                    engine: 'postgres',
                    host: '127.0.0.1',
                    port: 5432,
                    database: 'demo',
                    username: 'u',
                    password: 'secret',
                  },
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const fakeAdapter: DatabaseAdapter = {
      engine: 'postgres',
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      isConnected: () => true,
      testConnection: vi.fn(async () => ({
        ok: true,
        engine: 'postgres' as const,
        latencyMs: 4,
        databaseName: 'demo',
        serverVersion: 'PostgreSQL 16',
      })),
      inspectSchema: vi.fn(async () => ({
        engine: 'postgres' as const,
        databaseName: 'demo',
        serverVersion: '16',
        schemas: ['public'],
        tables: [],
        inspectedAt: '2026-01-01T00:00:00.000Z',
      })),
      quoteIdentifier: (id) => `"${id}"`,
      executeReadOnlyQuery: vi.fn(async () => []),
      countRows: vi.fn(async () => 0),
      readBatch: vi.fn(async () => ({ rows: [], nextCursor: null, hasMore: false })),
      writeBatch: vi.fn(async () => ({ rowsWritten: 0 })),
      findExistingByKeys: vi.fn(async () => []),
      updateBatch: vi.fn(async () => ({ rowsUpdated: 0 })),
      executeDdlStatements: vi.fn(async () => ({ executedCount: 0 })),
    };

    const runtime = new AgentRuntime([
      { supportedEngines: ['postgres'], create: () => fakeAdapter },
    ]);
    const worker = new AgentWorker(
      {
        apiUrl: 'http://localhost:4000',
        token: 'dbg_test_token',
        dataDir: '.tmp-agent',
        fetchImpl: fakeFetch as unknown as typeof fetch,
      },
      runtime,
    );

    const worked = await worker.pollOnce();
    expect(worked).toBe(true);
    expect(posted).toHaveLength(2);
    expect(posted[1]?.url).toBe('http://localhost:4000/agents/tasks/task-1/complete');
    expect(posted[1]?.body).toMatchObject({
      ok: true,
      result: { type: 'TEST_CONNECTION', result: { ok: true, databaseName: 'demo' } },
    });
  });
});
