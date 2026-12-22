import { describe, expect, it, vi } from 'vitest';
import {
  ConfigurationError,
  UnsupportedEngineError,
  type AdapterFactory,
  type ConnectionTestResult,
  type DatabaseAdapter,
  type DatabaseConnectionConfig,
  type NormalizedSchema,
} from '@databridge/contracts';
import { ConnectionManager, shouldIncludeTable, validateConnectionConfig } from './index.js';

function createBaseConfig(
  overrides: Partial<DatabaseConnectionConfig> = {},
): DatabaseConnectionConfig {
  return {
    engine: 'postgres',
    host: '127.0.0.1',
    port: 5432,
    database: 'app_db',
    username: 'app_user',
    password: 'top-secret-password',
    ...overrides,
  };
}

function createFakeAdapter(overrides: Partial<DatabaseAdapter> = {}): DatabaseAdapter {
  let connected = false;
  return {
    engine: 'postgres',
    connect: vi.fn(async () => {
      connected = true;
    }),
    disconnect: vi.fn(async () => {
      connected = false;
    }),
    isConnected: vi.fn(() => connected),
    testConnection: vi.fn(
      async (): Promise<ConnectionTestResult> => ({
        ok: true,
        engine: 'postgres',
        latencyMs: 5,
        databaseName: 'app_db',
        serverVersion: 'PostgreSQL 16.4',
      }),
    ),
    inspectSchema: vi.fn(
      async (): Promise<NormalizedSchema> => ({
        engine: 'postgres',
        databaseName: 'app_db',
        serverVersion: 'PostgreSQL 16.4',
        schemas: ['public'],
        tables: [],
        inspectedAt: '2026-01-01T00:00:00.000Z',
      }),
    ),
    quoteIdentifier: (id) => `"${id}"`,
    executeReadOnlyQuery: vi.fn(async () => []),
    countRows: vi.fn(async () => 0),
    readBatch: vi.fn(async () => ({ rows: [], nextCursor: null, hasMore: false })),
    writeBatch: vi.fn(async () => ({ rowsWritten: 0 })),
    findExistingByKeys: vi.fn(async () => []),
    updateBatch: vi.fn(async () => ({ rowsUpdated: 0 })),
    executeDdlStatements: vi.fn(async () => ({ executedCount: 0 })),
    ...overrides,
  };
}

describe('validateConnectionConfig', () => {
  it('accepts valid config', () => {
    expect(() => validateConnectionConfig(createBaseConfig())).not.toThrow();
  });

  it('rejects invalid port and empty required fields', () => {
    expect(() => validateConnectionConfig(createBaseConfig({ port: 0 }))).toThrow(
      ConfigurationError,
    );
    expect(() => validateConnectionConfig(createBaseConfig({ port: 70000 }))).toThrow(
      ConfigurationError,
    );
    expect(() => validateConnectionConfig(createBaseConfig({ host: '   ' }))).toThrow(
      ConfigurationError,
    );
    expect(() => validateConnectionConfig(createBaseConfig({ database: '' }))).toThrow(
      ConfigurationError,
    );
    expect(() => validateConnectionConfig(createBaseConfig({ connectTimeoutMs: -1 }))).toThrow(
      ConfigurationError,
    );
  });
});

describe('shouldIncludeTable', () => {
  it('supports unqualified and schema-qualified include/exclude filters', () => {
    expect(shouldIncludeTable('public', 'users')).toBe(true);
    expect(
      shouldIncludeTable('public', 'users', { includeTables: ['users'] }),
    ).toBe(true);
    expect(
      shouldIncludeTable('billing', 'invoices', { includeTables: ['billing.invoices'] }),
    ).toBe(true);
    expect(
      shouldIncludeTable('public', 'invoices', { includeTables: ['billing.invoices'] }),
    ).toBe(false);
    expect(
      shouldIncludeTable('public', 'audit_logs', { excludeTables: ['audit_logs'] }),
    ).toBe(false);
    expect(
      shouldIncludeTable('public', 'users', {
        includeTables: ['users', 'orders'],
        excludeTables: ['public.users'],
      }),
    ).toBe(false);
  });
});

describe('ConnectionManager', () => {
  it('throws UnsupportedEngineError when no factory is registered', () => {
    const manager = new ConnectionManager();
    expect(() => manager.createAdapter(createBaseConfig())).toThrow(UnsupportedEngineError);
  });

  it('always disconnects even when operation throws', async () => {
    const adapter = createFakeAdapter();
    const factory: AdapterFactory = {
      supportedEngines: ['postgres'],
      create: () => adapter,
    };
    const manager = new ConnectionManager([factory]);

    await expect(
      manager.withConnection(createBaseConfig(), async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(adapter.connect).toHaveBeenCalledTimes(1);
    expect(adapter.disconnect).toHaveBeenCalledTimes(1);
  });

  it('returns sanitized failure result when connection fails and leaks password in message', async () => {
    const adapter = createFakeAdapter({
      connect: vi.fn(async () => {
        throw new Error('password authentication failed for top-secret-password');
      }),
    });
    const factory: AdapterFactory = {
      supportedEngines: ['postgres'],
      create: () => adapter,
    };
    const manager = new ConnectionManager([factory]);

    const result = await manager.testConnection(createBaseConfig());
    expect(result.ok).toBe(false);
    expect(result.error?.message).not.toContain('top-secret-password');
    expect(result.error?.message).toContain('[REDACTED]');
    expect(adapter.disconnect).toHaveBeenCalledTimes(1);
  });

  it('inspects schema through registered adapter and closes connection', async () => {
    const adapter = createFakeAdapter();
    const factory: AdapterFactory = {
      supportedEngines: ['postgres'],
      create: () => adapter,
    };
    const manager = new ConnectionManager([factory]);

    const schema = await manager.inspectSchema(createBaseConfig(), { schemas: ['public'] });
    expect(schema.databaseName).toBe('app_db');
    expect(adapter.inspectSchema).toHaveBeenCalledWith({ schemas: ['public'] });
    expect(adapter.disconnect).toHaveBeenCalledTimes(1);
  });
});
