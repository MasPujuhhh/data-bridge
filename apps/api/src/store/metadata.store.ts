import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Inject, Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

export const METADATA_DB_PATH_TOKEN = 'DATABRIDGE_METADATA_DB_PATH';
import type {
  AgentTaskStatus,
  AgentTaskType,
  AuditLogDto,
  CloneOptions,
  ConnectionTestResult,
  DatabaseEngine,
  MigrationExecutionMode,
  MigrationProgressEvent,
  MigrationReport,
  MigrationRunDto,
  NormalizedSchema,
  ProjectDto,
  SchemaMappingConfig,
} from '@databridge/contracts';

export interface StoredConnection {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly role: 'source' | 'target' | 'both';
  readonly engine: DatabaseEngine;
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly username: string;
  readonly encryptedPassword: string;
  readonly optionsJson: string | null;
  readonly lastTestOk: boolean | null;
  readonly lastTestedAt: string | null;
  readonly lastTestResultJson: string | null;
  readonly lastSchemaJson: string | null;
  readonly lastInspectedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StoredAgent {
  readonly id: string;
  readonly name: string;
  readonly tokenHash: string;
  readonly version: string;
  readonly supportedEngines: readonly DatabaseEngine[];
  readonly lastHeartbeatAt: string | null;
  readonly createdAt: string;
}

export interface StoredTask {
  readonly id: string;
  readonly projectId: string;
  readonly agentId: string | null;
  readonly type: AgentTaskType;
  readonly status: AgentTaskStatus;
  readonly payloadJson: string;
  readonly resultJson: string | null;
  readonly error: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Durable Control Plane metadata repository backed by SQLite WAL for zero-friction
 * local/dev execution, aligned 1-to-1 with `apps/api/prisma/schema.prisma`.
 */
@Injectable()
export class MetadataStore implements OnModuleInit, OnModuleDestroy {
  private db: DatabaseSync | null = null;
  private readonly filePath: string;

  constructor(@Optional() @Inject(METADATA_DB_PATH_TOKEN) filePath?: string) {
    this.filePath =
      filePath ?? process.env.DATABRIDGE_METADATA_SQLITE ?? '.databridge-control-plane.sqlite';
  }

  public onModuleInit(): void {
    this.init();
  }

  public onModuleDestroy(): void {
    this.close();
  }

  public init(): void {
    if (this.db) return;
    const db = new DatabaseSync(this.filePath);
    if (this.filePath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA foreign_keys = ON;');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connections (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        engine TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        database_name TEXT NOT NULL,
        username TEXT NOT NULL,
        encrypted_password TEXT NOT NULL,
        options_json TEXT,
        last_test_ok INTEGER,
        last_tested_at TEXT,
        last_test_result_json TEXT,
        last_schema_json TEXT,
        last_inspected_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        version TEXT NOT NULL,
        supported_engines TEXT NOT NULL,
        last_heartbeat_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        agent_id TEXT,
        type TEXT NOT NULL,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        result_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS migration_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        source_connection_id TEXT NOT NULL,
        target_connection_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        batch_size INTEGER NOT NULL,
        status TEXT NOT NULL,
        task_id TEXT,
        mapping_json TEXT NOT NULL,
        latest_progress_json TEXT,
        report_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    // Backward-compatible migration for existing local SQLite dev databases
    const connColumns = db.prepare('PRAGMA table_info(connections)').all() as { name: string }[];
    if (!connColumns.some((c) => c.name === 'last_test_result_json')) {
      db.exec('ALTER TABLE connections ADD COLUMN last_test_result_json TEXT');
    }

    this.db = db;
  }

  public close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  // ---- Projects ----

  public createProject(input: { name: string; description?: string | null }): ProjectDto {
    const db = this.ensureDb();
    const id = randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO projects (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).run(id, input.name, input.description ?? null, now, now);
    return {
      id,
      name: input.name,
      description: input.description ?? null,
      createdAt: now,
      updatedAt: now,
    };
  }

  public listProjects(): ProjectDto[] {
    const db = this.ensureDb();
    const rows = db
      .prepare('SELECT * FROM projects ORDER BY created_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: r.description ? String(r.description) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  public getProject(id: string): ProjectDto | null {
    const db = this.ensureDb();
    const r = db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      name: String(r.name),
      description: r.description ? String(r.description) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  // ---- Connections ----

  public createConnection(input: {
    projectId: string;
    name: string;
    role: 'source' | 'target' | 'both';
    engine: DatabaseEngine;
    host: string;
    port: number;
    databaseName: string;
    username: string;
    encryptedPassword: string;
    optionsJson?: string | null;
  }): StoredConnection {
    const db = this.ensureDb();
    const id = randomUUID();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO connections (
        id, project_id, name, role, engine, host, port, database_name,
        username, encrypted_password, options_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      input.projectId,
      input.name,
      input.role,
      input.engine,
      input.host,
      input.port,
      input.databaseName,
      input.username,
      input.encryptedPassword,
      input.optionsJson ?? null,
      now,
      now,
    );
    return this.getConnection(id)!;
  }

  public getConnection(id: string): StoredConnection | null {
    const db = this.ensureDb();
    const r = db.prepare('SELECT * FROM connections WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.mapConnection(r) : null;
  }

  public listConnectionsByProject(projectId: string): StoredConnection[] {
    const db = this.ensureDb();
    const rows = db
      .prepare('SELECT * FROM connections WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Record<string, unknown>[];
    return rows.map((r) => this.mapConnection(r));
  }

  public updateConnection(
    id: string,
    input: {
      name: string;
      role: 'source' | 'target' | 'both';
      engine: DatabaseEngine;
      host: string;
      port: number;
      databaseName: string;
      username: string;
      encryptedPassword: string;
      optionsJson?: string | null;
    },
  ): StoredConnection | null {
    const db = this.ensureDb();
    const now = new Date().toISOString();
    const res = db
      .prepare(`
        UPDATE connections
        SET name = ?, role = ?, engine = ?, host = ?, port = ?, database_name = ?,
            username = ?, encrypted_password = ?, options_json = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        input.name,
        input.role,
        input.engine,
        input.host,
        input.port,
        input.databaseName,
        input.username,
        input.encryptedPassword,
        input.optionsJson ?? null,
        now,
        id,
      );
    if (Number(res.changes) === 0) return null;
    return this.getConnection(id);
  }

  public deleteConnection(id: string): boolean {
    const db = this.ensureDb();
    const res = db.prepare('DELETE FROM connections WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public updateConnectionTestResult(id: string, result: ConnectionTestResult): void {
    const db = this.ensureDb();
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE connections SET last_test_ok = ?, last_tested_at = ?, last_test_result_json = ?, updated_at = ? WHERE id = ?',
    ).run(result.ok ? 1 : 0, now, JSON.stringify(result), now, id);
  }

  public updateConnectionSchema(id: string, schema: NormalizedSchema): void {
    const db = this.ensureDb();
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE connections SET last_schema_json = ?, last_inspected_at = ?, updated_at = ? WHERE id = ?',
    ).run(JSON.stringify(schema), now, now, id);
  }

  // ---- Agents ----

  public createAgent(input: {
    name: string;
    tokenHash: string;
    version: string;
    supportedEngines: readonly DatabaseEngine[];
  }): StoredAgent {
    const db = this.ensureDb();
    const id = randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO agents (id, name, token_hash, version, supported_engines, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, input.name, input.tokenHash, input.version, JSON.stringify(input.supportedEngines), now);
    return {
      id,
      name: input.name,
      tokenHash: input.tokenHash,
      version: input.version,
      supportedEngines: [...input.supportedEngines],
      lastHeartbeatAt: null,
      createdAt: now,
    };
  }

  public findAgentByTokenHash(tokenHash: string): StoredAgent | null {
    const db = this.ensureDb();
    const r = db.prepare('SELECT * FROM agents WHERE token_hash = ?').get(tokenHash) as
      | Record<string, unknown>
      | undefined;
    return r ? this.mapAgent(r) : null;
  }

  public listAgents(): StoredAgent[] {
    const db = this.ensureDb();
    const rows = db
      .prepare('SELECT * FROM agents ORDER BY created_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapAgent(r));
  }

  public updateAgentHeartbeat(
    id: string,
    version?: string,
    supportedEngines?: readonly DatabaseEngine[],
  ): void {
    const db = this.ensureDb();
    const now = new Date().toISOString();
    if (version && supportedEngines) {
      db.prepare(
        'UPDATE agents SET last_heartbeat_at = ?, version = ?, supported_engines = ? WHERE id = ?',
      ).run(now, version, JSON.stringify(supportedEngines), id);
    } else {
      db.prepare('UPDATE agents SET last_heartbeat_at = ? WHERE id = ?').run(now, id);
    }
  }

  // ---- Agent Tasks ----

  public enqueueTask(input: {
    projectId: string;
    type: AgentTaskType;
    payloadJson: string;
  }): StoredTask {
    const db = this.ensureDb();
    const id = randomUUID();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO agent_tasks (id, project_id, type, status, payload_json, created_at, updated_at)
      VALUES (?, ?, ?, 'queued', ?, ?, ?)
    `).run(id, input.projectId, input.type, input.payloadJson, now, now);
    return this.getTask(id)!;
  }

  public getTask(id: string): StoredTask | null {
    const db = this.ensureDb();
    const r = db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.mapTask(r) : null;
  }

  /**
   * Atomically claims the oldest queued task for an authenticated agent.
   */
  public claimNextQueuedTask(agentId: string): StoredTask | null {
    const db = this.ensureDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db
        .prepare("SELECT * FROM agent_tasks WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1")
        .get() as Record<string, unknown> | undefined;
      if (!row) {
        db.exec('COMMIT');
        return null;
      }
      const now = new Date().toISOString();
      db.prepare(
        "UPDATE agent_tasks SET status = 'running', agent_id = ?, updated_at = ? WHERE id = ?",
      ).run(agentId, now, String(row.id));
      db.exec('COMMIT');
      return this.getTask(String(row.id));
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  public completeTask(
    taskId: string,
    status: 'completed' | 'failed',
    resultJson: string | null,
    error: string | null,
  ): void {
    const db = this.ensureDb();
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE agent_tasks SET status = ?, result_json = ?, error = ?, updated_at = ? WHERE id = ?',
    ).run(status, resultJson, error, now, taskId);
  }

  public redactTaskPayload(taskId: string): void {
    const db = this.ensureDb();
    db.prepare('UPDATE agent_tasks SET payload_json = ? WHERE id = ?').run(
      JSON.stringify({ redacted: true }),
      taskId,
    );
  }

  // ---- Migration Runs ----

  public createMigrationRun(input: {
    projectId: string;
    name: string;
    sourceConnectionId: string;
    targetConnectionId: string;
    mode: MigrationExecutionMode;
    batchSize: number;
    mappingJson: string;
  }): MigrationRunDto {
    const db = this.ensureDb();
    const id = randomUUID();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO migration_runs (
        id, project_id, name, source_connection_id, target_connection_id,
        mode, batch_size, status, mapping_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)
    `).run(
      id,
      input.projectId,
      input.name,
      input.sourceConnectionId,
      input.targetConnectionId,
      input.mode,
      input.batchSize,
      input.mappingJson,
      now,
      now,
    );
    return this.getMigrationRun(id)!;
  }

  public attachTaskToMigrationRun(runId: string, taskId: string): void {
    const db = this.ensureDb();
    db.prepare('UPDATE migration_runs SET task_id = ?, updated_at = ? WHERE id = ?').run(
      taskId,
      new Date().toISOString(),
      runId,
    );
  }

  public updateMigrationRunProgress(runId: string, progress: MigrationProgressEvent): void {
    const db = this.ensureDb();
    db.prepare(
      "UPDATE migration_runs SET status = 'running', latest_progress_json = ?, updated_at = ? WHERE id = ?",
    ).run(JSON.stringify(progress), new Date().toISOString(), runId);
  }

  public completeMigrationRun(
    runId: string,
    status: AgentTaskStatus,
    report: MigrationReport | null,
    error: string | null,
  ): void {
    const db = this.ensureDb();
    db.prepare(
      'UPDATE migration_runs SET status = ?, report_json = ?, error = ?, updated_at = ? WHERE id = ?',
    ).run(
      status,
      report ? JSON.stringify(report) : null,
      error,
      new Date().toISOString(),
      runId,
    );
  }

  public getMigrationRun(id: string): MigrationRunDto | null {
    const db = this.ensureDb();
    const r = db.prepare('SELECT * FROM migration_runs WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.mapMigrationRun(r) : null;
  }

  public findMigrationRunByTaskId(taskId: string): MigrationRunDto | null {
    const db = this.ensureDb();
    const r = db.prepare('SELECT * FROM migration_runs WHERE task_id = ?').get(taskId) as
      | Record<string, unknown>
      | undefined;
    return r ? this.mapMigrationRun(r) : null;
  }

  public listMigrationRuns(projectId?: string): MigrationRunDto[] {
    const db = this.ensureDb();
    const rows = projectId
      ? (db
          .prepare('SELECT * FROM migration_runs WHERE project_id = ? ORDER BY created_at DESC')
          .all(projectId) as Record<string, unknown>[])
      : (db
          .prepare('SELECT * FROM migration_runs ORDER BY created_at DESC LIMIT 50')
          .all() as Record<string, unknown>[]);
    return rows.map((r) => this.mapMigrationRun(r));
  }

  // ---- Audit Logs ----

  public appendAuditLog(input: {
    projectId?: string | null;
    actor: string;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    metadata?: Record<string, unknown>;
  }): AuditLogDto {
    const db = this.ensureDb();
    const id = randomUUID();
    const now = new Date().toISOString();
    const metadata = input.metadata ?? {};
    db.prepare(`
      INSERT INTO audit_logs (id, project_id, actor, action, resource_type, resource_id, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      input.projectId ?? null,
      input.actor,
      input.action,
      input.resourceType,
      input.resourceId ?? null,
      JSON.stringify(metadata),
      now,
    );
    return {
      id,
      projectId: input.projectId ?? null,
      actor: input.actor,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      metadata,
      createdAt: now,
    };
  }

  public listAuditLogs(limit: number = 100): AuditLogDto[] {
    const db = this.ensureDb();
    const rows = db
      .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      projectId: r.project_id ? String(r.project_id) : null,
      actor: String(r.actor),
      action: String(r.action),
      resourceType: String(r.resource_type),
      resourceId: r.resource_id ? String(r.resource_id) : null,
      metadata: JSON.parse(String(r.metadata_json)) as Record<string, unknown>,
      createdAt: String(r.created_at),
    }));
  }

  private mapConnection(r: Record<string, unknown>): StoredConnection {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      name: String(r.name),
      role: String(r.role) as 'source' | 'target' | 'both',
      engine: String(r.engine) as DatabaseEngine,
      host: String(r.host),
      port: Number(r.port),
      databaseName: String(r.database_name),
      username: String(r.username),
      encryptedPassword: String(r.encrypted_password),
      optionsJson: r.options_json ? String(r.options_json) : null,
      lastTestOk: r.last_test_ok === null || r.last_test_ok === undefined ? null : Number(r.last_test_ok) === 1,
      lastTestedAt: r.last_tested_at ? String(r.last_tested_at) : null,
      lastTestResultJson: r.last_test_result_json ? String(r.last_test_result_json) : null,
      lastSchemaJson: r.last_schema_json ? String(r.last_schema_json) : null,
      lastInspectedAt: r.last_inspected_at ? String(r.last_inspected_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private mapAgent(r: Record<string, unknown>): StoredAgent {
    return {
      id: String(r.id),
      name: String(r.name),
      tokenHash: String(r.token_hash),
      version: String(r.version),
      supportedEngines: JSON.parse(String(r.supported_engines)) as DatabaseEngine[],
      lastHeartbeatAt: r.last_heartbeat_at ? String(r.last_heartbeat_at) : null,
      createdAt: String(r.created_at),
    };
  }

  private mapTask(r: Record<string, unknown>): StoredTask {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      agentId: r.agent_id ? String(r.agent_id) : null,
      type: String(r.type) as AgentTaskType,
      status: String(r.status) as AgentTaskStatus,
      payloadJson: String(r.payload_json),
      resultJson: r.result_json ? String(r.result_json) : null,
      error: r.error ? String(r.error) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private mapMigrationRun(r: Record<string, unknown>): MigrationRunDto {
    let mapping: SchemaMappingConfig | null = null;
    let cloneOptions: CloneOptions | null = null;
    if (r.mapping_json) {
      try {
        const parsed = JSON.parse(String(r.mapping_json)) as Record<string, unknown>;
        if (parsed && Array.isArray(parsed.tables)) {
          mapping = parsed as unknown as SchemaMappingConfig;
        } else if (parsed && parsed.cloneOptions && typeof parsed.cloneOptions === 'object') {
          cloneOptions = parsed.cloneOptions as CloneOptions;
        }
      } catch {
        // Ignore malformed legacy JSON
      }
    }

    return {
      id: String(r.id),
      projectId: String(r.project_id),
      name: String(r.name),
      sourceConnectionId: String(r.source_connection_id),
      targetConnectionId: String(r.target_connection_id),
      mode: String(r.mode) as MigrationExecutionMode,
      batchSize: Number(r.batch_size),
      status: String(r.status) as AgentTaskStatus,
      taskId: r.task_id ? String(r.task_id) : null,
      mapping,
      cloneOptions,
      latestProgress: r.latest_progress_json
        ? (JSON.parse(String(r.latest_progress_json)) as MigrationProgressEvent)
        : null,
      report: r.report_json ? (JSON.parse(String(r.report_json)) as MigrationReport) : null,
      error: r.error ? String(r.error) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private ensureDb(): DatabaseSync {
    if (!this.db) {
      this.init();
    }
    return this.db!;
  }
}
