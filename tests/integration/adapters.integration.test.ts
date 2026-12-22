import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool as PgPool } from 'pg';
import { createPool as createMySqlPool, type Pool as MySqlPool } from 'mysql2/promise';
import { MySqlAdapterFactory } from '../../packages/adapters/mysql/src/index.js';
import { PostgresAdapterFactory } from '../../packages/adapters/postgres/src/index.js';
import { ConnectionManager } from '../../packages/core/src/index.js';
import type { DatabaseConnectionConfig } from '../../packages/contracts/src/index.js';

const runIntegration = process.env.RUN_INTEGRATION_TESTS === 'true';

const pgConfig: DatabaseConnectionConfig = {
  engine: 'postgres',
  host: process.env.PG_TEST_HOST ?? '127.0.0.1',
  port: Number(process.env.PG_TEST_PORT ?? 5433),
  database: process.env.PG_TEST_DB ?? 'databridge_source',
  username: process.env.PG_TEST_USER ?? 'databridge',
  password: process.env.PG_TEST_PASSWORD ?? 'databridge_dev_password',
};

const mysqlConfig: DatabaseConnectionConfig = {
  engine: 'mysql',
  host: process.env.MYSQL_TEST_HOST ?? '127.0.0.1',
  port: Number(process.env.MYSQL_TEST_PORT ?? 3307),
  database: process.env.MYSQL_TEST_DB ?? 'databridge_source',
  username: process.env.MYSQL_TEST_USER ?? 'databridge',
  password: process.env.MYSQL_TEST_PASSWORD ?? 'databridge_dev_password',
};

describe.skipIf(!runIntegration)('PostgreSQL Adapter Integration', () => {
  const manager = new ConnectionManager([new PostgresAdapterFactory()]);
  let adminPool: PgPool;
  const testSchema = 'db_int_test';

  beforeAll(async () => {
    adminPool = new PgPool({
      host: pgConfig.host,
      port: pgConfig.port,
      database: pgConfig.database,
      user: pgConfig.username,
      password: pgConfig.password,
    });

    await adminPool.query(`DROP SCHEMA IF EXISTS ${testSchema} CASCADE`);
    await adminPool.query(`CREATE SCHEMA ${testSchema}`);
    await adminPool.query(`CREATE TYPE ${testSchema}.user_role AS ENUM ('admin', 'member')`);
    await adminPool.query(`
      CREATE TABLE ${testSchema}.users (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255) NOT NULL UNIQUE,
        role ${testSchema}.user_role NOT NULL DEFAULT 'member',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await adminPool.query(`
      CREATE TABLE ${testSchema}.orders (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES ${testSchema}.users(id) ON DELETE CASCADE,
        total_amount NUMERIC(12, 2) NOT NULL,
        metadata JSONB
      )
    `);
    await adminPool.query(`CREATE INDEX idx_orders_user_id ON ${testSchema}.orders (user_id)`);
  });

  afterAll(async () => {
    await adminPool.query(`DROP SCHEMA IF EXISTS ${testSchema} CASCADE`);
    await adminPool.end();
  });

  it('tests connection and inspects full PostgreSQL schema', async () => {
    const testResult = await manager.testConnection(pgConfig);
    expect(testResult.ok).toBe(true);
    expect(testResult.databaseName).toBe(pgConfig.database);

    const schema = await manager.inspectSchema(pgConfig, { schemas: [testSchema] });
    expect(schema.tables.map((t) => t.name)).toEqual(['orders', 'users']);

    const users = schema.tables.find((t) => t.name === 'users')!;
    expect(users.primaryKey?.columns).toEqual(['id']);
    expect(users.columns.find((c) => c.name === 'id')?.isAutoIncrement).toBe(true);
    expect(users.columns.find((c) => c.name === 'role')?.enumValues).toEqual(['admin', 'member']);
    expect(users.uniqueConstraints.some((u) => u.columns.includes('email'))).toBe(true);

    const orders = schema.tables.find((t) => t.name === 'orders')!;
    expect(orders.columns.find((c) => c.name === 'id')?.isAutoIncrement).toBe(true);
    expect(orders.columns.find((c) => c.name === 'total_amount')).toMatchObject({
      normalizedType: 'decimal',
      numericPrecision: 12,
      numericScale: 2,
    });
    expect(orders.foreignKeys).toEqual([
      expect.objectContaining({
        columns: ['user_id'],
        referencedSchema: testSchema,
        referencedTable: 'users',
        referencedColumns: ['id'],
        onDelete: 'CASCADE',
      }),
    ]);
    expect(orders.indexes.some((i) => i.name === 'idx_orders_user_id')).toBe(true);
  });

  it('returns sanitized error on invalid credentials', async () => {
    const wrongPass = 'wrong-pg-secret-123';
    const result = await manager.testConnection({ ...pgConfig, password: wrongPass });
    expect(result.ok).toBe(false);
    expect(result.error?.message).not.toContain(wrongPass);
  });

  it('reads and writes batches with keyset pagination', async () => {
    await manager.withConnection(pgConfig, async (adapter) => {
      const writeRes = await adapter.writeBatch({
        schema: testSchema,
        table: 'users',
        columns: ['email', 'role'],
        rows: [
          { email: 'pg1@example.com', role: 'admin' },
          { email: 'pg2@example.com', role: 'member' },
          { email: 'pg3@example.com', role: 'member' },
        ],
      });
      expect(writeRes.rowsWritten).toBe(3);
      expect(await adapter.countRows(testSchema, 'users')).toBe(3);

      const page1 = await adapter.readBatch({
        schema: testSchema,
        table: 'users',
        columns: ['id', 'email'],
        orderByColumns: ['id'],
        batchSize: 2,
      });
      expect(page1.rows).toHaveLength(2);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = await adapter.readBatch({
        schema: testSchema,
        table: 'users',
        columns: ['id', 'email'],
        orderByColumns: ['id'],
        batchSize: 2,
        cursor: page1.nextCursor!,
      });
      expect(page2.rows).toHaveLength(1);
      expect(page2.hasMore).toBe(false);
    });
  });
});

describe.skipIf(!runIntegration)('MySQL Adapter Integration', () => {
  const manager = new ConnectionManager([new MySqlAdapterFactory()]);
  let adminPool: MySqlPool;

  beforeAll(async () => {
    adminPool = createMySqlPool({
      host: mysqlConfig.host,
      port: mysqlConfig.port,
      database: mysqlConfig.database,
      user: mysqlConfig.username,
      password: mysqlConfig.password,
    });

    await adminPool.query('DROP TABLE IF EXISTS db_int_orders');
    await adminPool.query('DROP TABLE IF EXISTS db_int_users');
    await adminPool.query(`
      CREATE TABLE db_int_users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        email VARCHAR(255) NOT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        role ENUM('admin', 'member') NOT NULL DEFAULT 'member',
        UNIQUE KEY uq_users_email (email)
      ) ENGINE=InnoDB
    `);
    await adminPool.query(`
      CREATE TABLE db_int_orders (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        total_amount DECIMAL(12, 2) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_orders_user_id (user_id),
        CONSTRAINT fk_int_orders_user FOREIGN KEY (user_id) REFERENCES db_int_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);
  });

  afterAll(async () => {
    await adminPool.query('DROP TABLE IF EXISTS db_int_orders');
    await adminPool.query('DROP TABLE IF EXISTS db_int_users');
    await adminPool.end();
  });

  it('tests connection and inspects full MySQL schema', async () => {
    const testResult = await manager.testConnection(mysqlConfig);
    expect(testResult.ok).toBe(true);

    const schema = await manager.inspectSchema(mysqlConfig, {
      includeTables: ['db_int_users', 'db_int_orders'],
    });
    expect(schema.tables.map((t) => t.name)).toEqual(['db_int_orders', 'db_int_users']);

    const users = schema.tables.find((t) => t.name === 'db_int_users')!;
    expect(users.primaryKey?.columns).toEqual(['id']);
    expect(users.columns.find((c) => c.name === 'id')?.isAutoIncrement).toBe(true);
    expect(users.columns.find((c) => c.name === 'is_active')?.normalizedType).toBe('boolean');
    expect(users.columns.find((c) => c.name === 'role')?.enumValues).toEqual(['admin', 'member']);
    expect(users.uniqueConstraints).toEqual([{ name: 'uq_users_email', columns: ['email'] }]);

    const orders = schema.tables.find((t) => t.name === 'db_int_orders')!;
    expect(orders.foreignKeys).toEqual([
      expect.objectContaining({
        name: 'fk_int_orders_user',
        columns: ['user_id'],
        referencedTable: 'db_int_users',
        referencedColumns: ['id'],
        onDelete: 'CASCADE',
      }),
    ]);
  });

  it('returns sanitized error on invalid credentials', async () => {
    const wrongPass = 'wrong-mysql-secret-123';
    const result = await manager.testConnection({ ...mysqlConfig, password: wrongPass });
    expect(result.ok).toBe(false);
    expect(result.error?.message).not.toContain(wrongPass);
  });

  it('reads and writes batches with keyset pagination', async () => {
    await manager.withConnection(mysqlConfig, async (adapter) => {
      const writeRes = await adapter.writeBatch({
        schema: mysqlConfig.database,
        table: 'db_int_users',
        columns: ['email', 'is_active', 'role'],
        rows: [
          { email: 'my1@example.com', is_active: 1, role: 'admin' },
          { email: 'my2@example.com', is_active: 1, role: 'member' },
          { email: 'my3@example.com', is_active: 0, role: 'member' },
        ],
      });
      expect(writeRes.rowsWritten).toBe(3);
      expect(await adapter.countRows(mysqlConfig.database, 'db_int_users')).toBe(3);

      const page1 = await adapter.readBatch({
        schema: mysqlConfig.database,
        table: 'db_int_users',
        columns: ['id', 'email'],
        orderByColumns: ['id'],
        batchSize: 2,
      });
      expect(page1.rows).toHaveLength(2);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = await adapter.readBatch({
        schema: mysqlConfig.database,
        table: 'db_int_users',
        columns: ['id', 'email'],
        orderByColumns: ['id'],
        batchSize: 2,
        cursor: page1.nextCursor!,
      });
      expect(page2.rows).toHaveLength(1);
      expect(page2.hasMore).toBe(false);
    });
  });
});
