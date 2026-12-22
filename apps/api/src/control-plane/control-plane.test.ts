import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NormalizedSchema } from '@databridge/contracts';
import { AppModule } from '../app.module.js';
import { CryptoService } from '../security/crypto.service.js';
import { MetadataStore } from '../store/metadata.store.js';
import { ControlPlaneService } from './control-plane.service.js';

const samplePgSchema: NormalizedSchema = {
  engine: 'postgres',
  databaseName: 'app',
  serverVersion: '16.4',
  schemas: ['public'],
  inspectedAt: '2026-01-01T00:00:00.000Z',
  tables: [
    {
      schema: 'public',
      name: 'users',
      columns: [
        {
          name: 'id',
          ordinalPosition: 1,
          rawType: 'uuid',
          normalizedType: 'uuid',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
        },
        {
          name: 'email',
          ordinalPosition: 2,
          rawType: 'varchar(255)',
          normalizedType: 'string',
          nullable: false,
          defaultValue: null,
          isAutoIncrement: false,
          maxLength: 255,
        },
      ],
      primaryKey: { name: 'users_pkey', columns: ['id'] },
      foreignKeys: [],
      uniqueConstraints: [{ name: 'users_email_key', columns: ['email'] }],
      indexes: [],
    },
  ],
};

describe('@databridge/api ControlPlaneService', () => {
  let store: MetadataStore;
  let crypto: CryptoService;
  let service: ControlPlaneService;

  beforeEach(() => {
    store = new MetadataStore(':memory:');
    store.init();
    crypto = new CryptoService('test-master-encryption-key');
    service = new ControlPlaneService(store, crypto);
  });

  afterEach(() => {
    store.close();
  });

  it('encrypts credentials with AES-256-GCM and never leaks plaintext passwords in summaries or logs', () => {
    const encrypted = crypto.encrypt('ultra-secret-pass');
    expect(encrypted).not.toContain('ultra-secret-pass');
    expect(crypto.decrypt(encrypted)).toBe('ultra-secret-pass');

    // Tampered ciphertext must throw authentication failure
    const tampered = `${encrypted.slice(0, -2)}AA`;
    expect(() => crypto.decrypt(tampered)).toThrow();

    const project = service.createProject({ name: 'Core Migration' });
    const conn = service.createConnection(project.id, {
      name: 'Prod PG',
      role: 'target',
      config: {
        engine: 'postgres',
        host: '10.0.0.5',
        port: 5432,
        database: 'prod',
        username: 'migrator',
        password: 'ultra-secret-pass',
      },
    });

    expect(conn.config.password).toBe('[REDACTED]');
    expect(JSON.stringify(conn)).not.toContain('ultra-secret-pass');
    expect(JSON.stringify(service.listAuditLogs())).not.toContain('ultra-secret-pass');
  });

  it('authenticates outbound agents, claims tasks atomically, and enforces execute-mode approval', () => {
    const project = service.createProject({ name: 'Shop Move' });
    const src = service.createConnection(project.id, {
      name: 'Source',
      role: 'source',
      config: {
        engine: 'postgres',
        host: '127.0.0.1',
        port: 5433,
        database: 'src',
        username: 'u',
        password: 'p',
      },
    });
    const tgt = service.createConnection(project.id, {
      name: 'Target',
      role: 'target',
      config: {
        engine: 'postgres',
        host: '127.0.0.1',
        port: 5434,
        database: 'tgt',
        username: 'u',
        password: 'p',
      },
    });

    const { agentToken } = service.registerAgent({ name: 'local-agent-1' });
    expect(() => service.authenticateAgent('Bearer wrong-token')).toThrow(UnauthorizedException);
    const agent = service.authenticateAgent(`Bearer ${agentToken}`);

    // Enqueue and complete schema inspections for both source & target
    const t1 = service.enqueueInspectSchema(project.id, src.id);
    const claimed1 = service.claimTask(agent)!;
    expect(claimed1.taskId).toBe(t1.taskId);
    // Second claim while queue is empty returns null
    expect(service.claimTask(agent)).toBeNull();

    service.completeTask(agent, claimed1.taskId, {
      ok: true,
      result: { type: 'INSPECT_SCHEMA', schema: samplePgSchema },
    });

    const t2 = service.enqueueInspectSchema(project.id, tgt.id);
    const claimed2 = service.claimTask(agent)!;
    expect(claimed2.taskId).toBe(t2.taskId);
    service.completeTask(agent, claimed2.taskId, {
      ok: true,
      result: { type: 'INSPECT_SCHEMA', schema: samplePgSchema },
    });

    const mapping = service.autoMapSchemas({
      sourceSchema: samplePgSchema,
      targetSchema: samplePgSchema,
    });

    // Attempting execute mode WITHOUT confirmDestructiveExecution must fail!
    expect(() =>
      service.createAndEnqueueMigration(project.id, {
        name: 'Unsafe Execute',
        sourceConnectionId: src.id,
        targetConnectionId: tgt.id,
        mapping,
        mode: 'execute',
      }),
    ).toThrow(BadRequestException);

    // Dry-run succeeds by default and queues RUN_MIGRATION task
    const dryRun = service.createAndEnqueueMigration(project.id, {
      name: 'Safe Dry Run',
      sourceConnectionId: src.id,
      targetConnectionId: tgt.id,
      mapping,
    });
    expect(dryRun.mode).toBe('dry-run');
    expect(dryRun.status).toBe('queued');

    const claimedMig = service.claimTask(agent)!;
    expect(claimedMig.type).toBe('RUN_MIGRATION');
  });

  it('supports pre-save draft connection testing (redacting transient credentials) and in-place connection editing', async () => {
    const project = service.createProject({ name: 'Draft Test Proj' });

    // Fast-fail cleanly when no agent is online
    const offline = await service.testDraftConnection(project.id, {
      config: {
        engine: 'postgres',
        host: '127.0.0.1',
        port: 5432,
        database: 'demo',
        username: 'postgres',
        password: 'draft-secret-password',
      },
    });
    expect(offline.result.ok).toBe(false);
    expect(offline.result.error?.message).toContain('No local DataBridge agent');

    // Bring agent online via heartbeat
    const { agentToken } = service.registerAgent({ name: 'local-runner' });
    const authedAgent = service.authenticateAgent(`Bearer ${agentToken}`);
    service.recordHeartbeat(authedAgent);

    // Run draft test concurrently while agent claims & completes the task
    const testPromise = service.testDraftConnection(project.id, {
      config: {
        engine: 'postgres',
        host: '127.0.0.1',
        port: 5432,
        database: 'demo',
        username: 'postgres',
        password: 'draft-secret-password',
      },
      timeoutMs: 3000,
    });

    // Claim and complete from agent side
    await new Promise((r) => setTimeout(r, 30));
    const claimed = service.claimTask(authedAgent);
    expect(claimed?.type).toBe('TEST_CONNECTION');
    service.completeTask(authedAgent, claimed!.taskId, {
      ok: true,
      result: {
        type: 'TEST_CONNECTION',
        result: {
          ok: true,
          engine: 'postgres',
          serverVersion: 'PostgreSQL 16.4',
          latencyMs: 9,
        },
      },
    });

    const outcome = await testPromise;
    expect(outcome.result.ok).toBe(true);
    expect(outcome.result.serverVersion).toBe('PostgreSQL 16.4');

    // Verify transient draft password was scrubbed from agent_tasks storage
    const storedTask = store.getTask(claimed!.taskId)!;
    expect(storedTask.payloadJson).not.toContain('draft-secret-password');

    // Verify in-place connection update preserves existing encrypted password when password omitted
    const created = service.createConnection(project.id, {
      name: 'Initial DB',
      role: 'source',
      config: {
        engine: 'postgres',
        host: '127.0.0.1',
        port: 5432,
        database: 'old_db',
        username: 'postgres',
        password: 'keep-this-password',
      },
    });
    const updated = service.updateConnection(created.id, {
      name: 'Renamed DB',
      role: 'both',
      config: {
        engine: 'postgres',
        host: '127.0.0.1',
        port: 5433,
        database: 'new_db',
        username: 'postgres',
        password: '',
      },
    });
    expect(updated.name).toBe('Renamed DB');
    expect(updated.config.port).toBe(5433);
    expect(updated.config.database).toBe('new_db');
    expect(crypto.decrypt(store.getConnection(created.id)!.encryptedPassword)).toBe(
      'keep-this-password',
    );
  });

  it('bootstraps NestJS AppModule DI container cleanly', async () => {
    const prev = process.env.DATABRIDGE_METADATA_SQLITE;
    process.env.DATABRIDGE_METADATA_SQLITE = ':memory:';
    try {
      const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
      const resolved = app.get(ControlPlaneService);
      expect(resolved).toBeInstanceOf(ControlPlaneService);
      expect(resolved.listProjects()).toEqual([]);
      await app.close();
    } finally {
      if (prev === undefined) {
        delete process.env.DATABRIDGE_METADATA_SQLITE;
      } else {
        process.env.DATABRIDGE_METADATA_SQLITE = prev;
      }
    }
  });
});
