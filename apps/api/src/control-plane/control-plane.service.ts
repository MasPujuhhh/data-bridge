import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  DEFAULT_MIGRATION_BATCH_SIZE,
  redactConnectionConfig,
  type AgentSummaryDto,
  type AgentTaskCompleteRequest,
  type AgentTaskPayload,
  type AuditLogDto,
  type ClaimedAgentTask,
  type CloneOptions,
  type ConnectionSummaryDto,
  type ConnectionTestResult,
  type DatabaseConnectionConfig,
  type DatabaseEngine,
  type GeneratedDdlPlan,
  type MappingPreview,
  type MigrationExecutionMode,
  type MigrationPlan,
  type MigrationProgressEvent,
  type MigrationRunDto,
  type NormalizedSchema,
  type ProjectDto,
  type SchemaInspectionOptions,
  type SchemaMappingConfig,
} from '@databridge/contracts';
import { buildMigrationPlan } from '@databridge/migration-planner';
import {
  generateDefaultMapping,
  generateTargetDdl,
  previewSchemaMapping,
} from '@databridge/schema-engine';
import { CryptoService } from '../security/crypto.service.js';
import { MetadataStore, type StoredAgent, type StoredConnection } from '../store/metadata.store.js';

const AGENT_ONLINE_THRESHOLD_MS = 60_000;

export interface CreateConnectionInput {
  readonly name: string;
  readonly role?: 'source' | 'target' | 'both';
  readonly config: DatabaseConnectionConfig;
}

export interface UpdateConnectionInput {
  readonly name?: string;
  readonly role?: 'source' | 'target' | 'both';
  readonly config: Omit<DatabaseConnectionConfig, 'password'> & { readonly password?: string };
}

export interface TestDraftConnectionInput {
  /** Optional existing connectionId so blank password reuses the stored encrypted password when testing edits. */
  readonly connectionId?: string;
  readonly config: Omit<DatabaseConnectionConfig, 'password'> & { readonly password?: string };
  readonly timeoutMs?: number;
}

export interface CreateMigrationInput {
  readonly name: string;
  readonly sourceConnectionId: string;
  readonly targetConnectionId: string;
  readonly mapping: SchemaMappingConfig;
  readonly mode?: MigrationExecutionMode;
  readonly batchSize?: number;
  readonly resume?: boolean;
  /** Required explicitly as `true` when `mode === 'execute'` (Security Requirement 12). */
  readonly confirmDestructiveExecution?: boolean;
}

export interface PreviewCloneInput {
  readonly sourceConnectionId: string;
  readonly targetConnectionId: string;
  readonly options: CloneOptions;
}

export interface CreateCloneInput extends PreviewCloneInput {
  readonly name?: string;
  readonly confirmCloneExecution?: boolean;
}

@Injectable()
export class ControlPlaneService {
  constructor(
    @Inject(MetadataStore) private readonly store: MetadataStore,
    @Inject(CryptoService) private readonly crypto: CryptoService,
  ) {}

  // ---- Projects ----

  public createProject(input: { name: string; description?: string }): ProjectDto {
    if (!input.name || input.name.trim().length === 0) {
      throw new BadRequestException('Project name is required.');
    }
    const project = this.store.createProject({
      name: input.name.trim(),
      description: input.description?.trim() ?? null,
    });
    this.store.appendAuditLog({
      projectId: project.id,
      actor: 'operator',
      action: 'PROJECT_CREATED',
      resourceType: 'project',
      resourceId: project.id,
      metadata: { name: project.name },
    });
    return project;
  }

  public listProjects(): ProjectDto[] {
    return this.store.listProjects();
  }

  public getProject(id: string): ProjectDto {
    const project = this.store.getProject(id);
    if (!project) throw new NotFoundException(`Project "${id}" not found.`);
    return project;
  }

  // ---- Connections ----

  public createConnection(projectId: string, input: CreateConnectionInput): ConnectionSummaryDto {
    this.getProject(projectId);
    const { config } = input;
    if (!input.name?.trim()) {
      throw new BadRequestException('Connection name is required.');
    }
    if (!config?.engine || !config.host || !config.database || !config.username) {
      throw new BadRequestException('Incomplete database connection configuration.');
    }

    const encryptedPassword = this.crypto.encrypt(config.password ?? '');
    const optionsJson = JSON.stringify({
      ...(config.ssl !== undefined ? { ssl: config.ssl } : {}),
      ...(config.schema ? { schema: config.schema } : {}),
      ...(config.connectTimeoutMs ? { connectTimeoutMs: config.connectTimeoutMs } : {}),
      ...(config.queryTimeoutMs ? { queryTimeoutMs: config.queryTimeoutMs } : {}),
    });

    const stored = this.store.createConnection({
      projectId,
      name: input.name.trim(),
      role: input.role ?? 'both',
      engine: config.engine,
      host: config.host,
      port: Number(config.port),
      databaseName: config.database,
      username: config.username,
      encryptedPassword,
      optionsJson,
    });

    this.store.appendAuditLog({
      projectId,
      actor: 'operator',
      action: 'CONNECTION_CREATED',
      resourceType: 'connection',
      resourceId: stored.id,
      metadata: {
        name: stored.name,
        engine: stored.engine,
        host: stored.host,
        port: stored.port,
        database: stored.databaseName,
      },
    });

    return this.toConnectionSummary(stored);
  }

  public listConnections(projectId: string): ConnectionSummaryDto[] {
    this.getProject(projectId);
    return this.store.listConnectionsByProject(projectId).map((c) => this.toConnectionSummary(c));
  }

  public updateConnection(connectionId: string, input: UpdateConnectionInput): ConnectionSummaryDto {
    const existing = this.store.getConnection(connectionId);
    if (!existing) throw new NotFoundException(`Connection "${connectionId}" not found.`);

    const { config } = input;
    if (!config?.engine || !config.host || !config.database || !config.username) {
      throw new BadRequestException('Incomplete database connection configuration.');
    }

    const encryptedPassword =
      config.password !== undefined && config.password.length > 0
        ? this.crypto.encrypt(config.password)
        : existing.encryptedPassword;

    const optionsJson = JSON.stringify({
      ...(config.ssl !== undefined ? { ssl: config.ssl } : {}),
      ...(config.schema ? { schema: config.schema } : {}),
      ...(config.connectTimeoutMs ? { connectTimeoutMs: config.connectTimeoutMs } : {}),
      ...(config.queryTimeoutMs ? { queryTimeoutMs: config.queryTimeoutMs } : {}),
    });

    const updated = this.store.updateConnection(connectionId, {
      name: input.name?.trim() || existing.name,
      role: input.role ?? existing.role,
      engine: config.engine,
      host: config.host,
      port: Number(config.port),
      databaseName: config.database,
      username: config.username,
      encryptedPassword,
      optionsJson,
    });
    if (!updated) throw new NotFoundException(`Connection "${connectionId}" not found.`);

    this.store.appendAuditLog({
      projectId: existing.projectId,
      actor: 'operator',
      action: 'CONNECTION_UPDATED',
      resourceType: 'connection',
      resourceId: updated.id,
      metadata: {
        name: updated.name,
        engine: updated.engine,
        host: updated.host,
        port: updated.port,
        database: updated.databaseName,
      },
    });

    return this.toConnectionSummary(updated);
  }

  public async testDraftConnection(
    projectId: string,
    input: TestDraftConnectionInput,
  ): Promise<{ taskId: string | null; result: ConnectionTestResult }> {
    this.getProject(projectId);
    const { config } = input;
    if (!config?.engine || !config.host || !config.database || !config.username) {
      throw new BadRequestException(
        'Engine, host, port, database, and username are required to test a connection.',
      );
    }

    const onlineAgents = this.listAgents().filter((a) => a.status === 'online');
    if (onlineAgents.length === 0) {
      return {
        taskId: null,
        result: {
          ok: false,
          engine: config.engine,
          latencyMs: 0,
          error: {
            code: 'NO_AGENT_ONLINE',
            message:
              'No local DataBridge agent is currently online. Start your agent first so it can test localhost/private databases.',
          },
        },
      };
    }

    let resolvedPassword = config.password ?? '';
    if (!resolvedPassword && input.connectionId) {
      const existing = this.store.getConnection(input.connectionId);
      if (existing && existing.projectId === projectId) {
        resolvedPassword = this.crypto.decrypt(existing.encryptedPassword);
      }
    }

    const fullConfig: DatabaseConnectionConfig = {
      engine: config.engine,
      host: config.host,
      port: Number(config.port),
      database: config.database,
      username: config.username,
      password: resolvedPassword,
      ...(config.ssl !== undefined ? { ssl: config.ssl } : {}),
      ...(config.schema ? { schema: config.schema } : {}),
      ...(config.connectTimeoutMs ? { connectTimeoutMs: config.connectTimeoutMs } : {}),
      ...(config.queryTimeoutMs ? { queryTimeoutMs: config.queryTimeoutMs } : {}),
    };

    const payload: AgentTaskPayload = {
      type: 'TEST_CONNECTION',
      data: {
        connectionId: '__draft__',
        config: fullConfig,
      },
    };

    const task = this.store.enqueueTask({
      projectId,
      type: 'TEST_CONNECTION',
      payloadJson: JSON.stringify(payload),
    });

    const maxWaitMs = Math.min(30_000, Math.max(2_000, input.timeoutMs ?? 15_000));
    const startedAt = Date.now();

    while (Date.now() - startedAt < maxWaitMs) {
      const current = this.store.getTask(task.id);
      if (!current) break;

      if (current.status === 'completed' && current.resultJson) {
        const parsed = JSON.parse(current.resultJson) as {
          type?: string;
          result?: ConnectionTestResult;
        };
        if (parsed.result) {
          return { taskId: task.id, result: parsed.result };
        }
      }
      if (current.status === 'failed') {
        return {
          taskId: task.id,
          result: {
            ok: false,
            engine: config.engine,
            latencyMs: Date.now() - startedAt,
            error: {
              code: 'AGENT_TASK_FAILED',
              message: current.error ?? 'Connection test task failed on agent.',
            },
          },
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }

    this.store.redactTaskPayload(task.id);
    return {
      taskId: task.id,
      result: {
        ok: false,
        engine: config.engine,
        latencyMs: Date.now() - startedAt,
        error: {
          code: 'AGENT_TIMEOUT',
          message: `Timed out after ${Math.round(maxWaitMs / 1000)}s waiting for local agent to complete connection test.`,
        },
      },
    };
  }

  public deleteConnection(connectionId: string): { deleted: boolean } {
    const conn = this.store.getConnection(connectionId);
    if (!conn) throw new NotFoundException(`Connection "${connectionId}" not found.`);
    const deleted = this.store.deleteConnection(connectionId);
    this.store.appendAuditLog({
      projectId: conn.projectId,
      actor: 'operator',
      action: 'CONNECTION_DELETED',
      resourceType: 'connection',
      resourceId: connectionId,
      metadata: { name: conn.name },
    });
    return { deleted };
  }

  public getInspectedSchema(connectionId: string): NormalizedSchema {
    const conn = this.store.getConnection(connectionId);
    if (!conn) throw new NotFoundException(`Connection "${connectionId}" not found.`);
    if (!conn.lastSchemaJson) {
      throw new NotFoundException(
        `Connection "${conn.name}" has not been inspected yet. Trigger an inspect task first.`,
      );
    }
    return JSON.parse(conn.lastSchemaJson) as NormalizedSchema;
  }

  public enqueueTestConnection(projectId: string, connectionId: string): { taskId: string } {
    const conn = this.requireProjectConnection(projectId, connectionId);
    const payload: AgentTaskPayload = {
      type: 'TEST_CONNECTION',
      data: {
        connectionId: conn.id,
        config: this.decryptConnectionConfig(conn),
      },
    };
    const task = this.store.enqueueTask({
      projectId,
      type: 'TEST_CONNECTION',
      payloadJson: JSON.stringify(payload),
    });
    return { taskId: task.id };
  }

  public enqueueInspectSchema(
    projectId: string,
    connectionId: string,
    options?: SchemaInspectionOptions,
  ): { taskId: string } {
    const conn = this.requireProjectConnection(projectId, connectionId);
    const payload: AgentTaskPayload = {
      type: 'INSPECT_SCHEMA',
      data: {
        connectionId: conn.id,
        config: this.decryptConnectionConfig(conn),
        ...(options ? { options } : {}),
      },
    };
    const task = this.store.enqueueTask({
      projectId,
      type: 'INSPECT_SCHEMA',
      payloadJson: JSON.stringify(payload),
    });
    return { taskId: task.id };
  }

  // ---- Schema Mapping & Planning ----

  public autoMapSchemas(input: {
    sourceSchema: NormalizedSchema;
    targetSchema: NormalizedSchema;
    caseInsensitive?: boolean;
    ignoredSourceTables?: readonly string[];
  }): SchemaMappingConfig {
    return generateDefaultMapping(input.sourceSchema, input.targetSchema, {
      caseInsensitive: input.caseInsensitive,
      ignoredSourceTables: input.ignoredSourceTables,
    });
  }

  public previewAndPlan(input: {
    sourceSchema: NormalizedSchema;
    targetSchema: NormalizedSchema;
    mapping: SchemaMappingConfig;
    mode?: MigrationExecutionMode;
    batchSize?: number;
  }): { preview: MappingPreview; plan: MigrationPlan } {
    const preview = previewSchemaMapping(input.sourceSchema, input.targetSchema, input.mapping);
    const plan = buildMigrationPlan(input.sourceSchema, input.targetSchema, input.mapping, {
      mode: input.mode ?? 'dry-run',
      batchSize: input.batchSize ?? DEFAULT_MIGRATION_BATCH_SIZE,
    });
    return { preview, plan };
  }

  // ---- Migrations ----

  public createAndEnqueueMigration(
    projectId: string,
    input: CreateMigrationInput,
  ): MigrationRunDto {
    this.getProject(projectId);
    const mode: MigrationExecutionMode = input.mode ?? 'dry-run';

    // Security Requirement 12: explicit approval before destructive / write execution
    if (mode === 'execute' && input.confirmDestructiveExecution !== true) {
      throw new BadRequestException(
        'Explicit approval (confirmDestructiveExecution: true) is required before running in "execute" mode. Use "dry-run" first.',
      );
    }

    const srcConn = this.requireProjectConnection(projectId, input.sourceConnectionId);
    const tgtConn = this.requireProjectConnection(projectId, input.targetConnectionId);

    const sourceSchema = this.getInspectedSchema(srcConn.id);
    const targetSchema = this.getInspectedSchema(tgtConn.id);

    const batchSize = input.batchSize ?? DEFAULT_MIGRATION_BATCH_SIZE;
    const plan = buildMigrationPlan(sourceSchema, targetSchema, input.mapping, {
      mode,
      batchSize,
    });
    if (!plan.canExecute) {
      throw new BadRequestException({
        message: 'Migration plan has blocking validation errors and cannot be enqueued.',
        blockingErrors: plan.blockingErrors,
      });
    }

    const run = this.store.createMigrationRun({
      projectId,
      name: input.name.trim() || `${srcConn.name} -> ${tgtConn.name}`,
      sourceConnectionId: srcConn.id,
      targetConnectionId: tgtConn.id,
      mode,
      batchSize,
      mappingJson: JSON.stringify(input.mapping),
    });

    const payload: AgentTaskPayload = {
      type: 'RUN_MIGRATION',
      data: {
        migrationRunId: run.id,
        sourceConfig: this.decryptConnectionConfig(srcConn),
        targetConfig: this.decryptConnectionConfig(tgtConn),
        sourceSchema,
        targetSchema,
        mapping: input.mapping,
        mode,
        batchSize,
        resume: input.resume === true,
      },
    };

    const task = this.store.enqueueTask({
      projectId,
      type: 'RUN_MIGRATION',
      payloadJson: JSON.stringify(payload),
    });
    this.store.attachTaskToMigrationRun(run.id, task.id);

    this.store.appendAuditLog({
      projectId,
      actor: 'operator',
      action: mode === 'execute' ? 'MIGRATION_EXECUTE_APPROVED' : 'MIGRATION_DRY_RUN_QUEUED',
      resourceType: 'migration_run',
      resourceId: run.id,
      metadata: {
        mode,
        batchSize,
        sourceConnectionId: srcConn.id,
        targetConnectionId: tgtConn.id,
        taskId: task.id,
      },
    });

    return this.store.getMigrationRun(run.id)!;
  }

  public listMigrations(projectId?: string): MigrationRunDto[] {
    return this.store.listMigrationRuns(projectId);
  }

  public getMigration(id: string): MigrationRunDto {
    const run = this.store.getMigrationRun(id);
    if (!run) throw new NotFoundException(`Migration run "${id}" not found.`);
    return run;
  }

  // ---- Database Cloning (Schema Only or Schema + Existing Data) ----

  public previewClone(projectId: string, input: PreviewCloneInput): GeneratedDdlPlan {
    this.getProject(projectId);
    const srcConn = this.requireProjectConnection(projectId, input.sourceConnectionId);
    const tgtConn = this.requireProjectConnection(projectId, input.targetConnectionId);
    const sourceSchema = this.getInspectedSchema(srcConn.id);

    const targetSchemaName =
      input.options.targetSchema?.trim() ||
      (tgtConn.engine === 'postgres' ? 'public' : tgtConn.databaseName);

    return generateTargetDdl(sourceSchema, {
      targetEngine: tgtConn.engine,
      targetSchema: targetSchemaName,
      includeTables: input.options.includeTables,
      excludeTables: input.options.excludeTables,
      includeForeignKeys: input.options.includeForeignKeys,
      includeIndexes: input.options.includeIndexes,
    });
  }

  public createAndEnqueueClone(projectId: string, input: CreateCloneInput): MigrationRunDto {
    this.getProject(projectId);
    if (input.confirmCloneExecution !== true) {
      throw new BadRequestException(
        'Explicit approval (confirmCloneExecution: true) is required before cloning into a target database.',
      );
    }

    const srcConn = this.requireProjectConnection(projectId, input.sourceConnectionId);
    const tgtConn = this.requireProjectConnection(projectId, input.targetConnectionId);
    const sourceSchema = this.getInspectedSchema(srcConn.id);

    const ddlPreview = this.previewClone(projectId, input);
    if (ddlPreview.tablesIncluded.length === 0) {
      throw new BadRequestException('No source tables selected for cloning.');
    }

    const batchSize = input.options.batchSize ?? DEFAULT_MIGRATION_BATCH_SIZE;
    const runName =
      input.name?.trim() ||
      `Clone (${input.options.mode === 'schema_only' ? 'Schema Only' : 'Schema + Data'}): ${srcConn.name} -> ${tgtConn.name}`;

    const run = this.store.createMigrationRun({
      projectId,
      name: runName,
      sourceConnectionId: srcConn.id,
      targetConnectionId: tgtConn.id,
      mode: 'execute',
      batchSize,
      mappingJson: JSON.stringify({ cloneOptions: input.options }),
    });

    const payload: AgentTaskPayload = {
      type: 'CLONE_DATABASE',
      data: {
        cloneRunId: run.id,
        sourceConnectionId: srcConn.id,
        targetConnectionId: tgtConn.id,
        sourceConfig: this.decryptConnectionConfig(srcConn),
        targetConfig: this.decryptConnectionConfig(tgtConn),
        sourceSchema,
        options: {
          ...input.options,
          targetSchema: ddlPreview.targetSchema,
          batchSize,
        },
      },
    };

    const task = this.store.enqueueTask({
      projectId,
      type: 'CLONE_DATABASE',
      payloadJson: JSON.stringify(payload),
    });
    this.store.attachTaskToMigrationRun(run.id, task.id);

    this.store.appendAuditLog({
      projectId,
      actor: 'operator',
      action:
        input.options.mode === 'schema_only'
          ? 'CLONE_SCHEMA_ONLY_QUEUED'
          : 'CLONE_SCHEMA_AND_DATA_QUEUED',
      resourceType: 'migration_run',
      resourceId: run.id,
      metadata: {
        mode: input.options.mode,
        tablesCount: ddlPreview.tablesIncluded.length,
        sourceConnectionId: srcConn.id,
        targetConnectionId: tgtConn.id,
        taskId: task.id,
      },
    });

    return this.store.getMigrationRun(run.id)!;
  }

  // ---- Agents (Outbound Authenticated Protocol) ----

  public registerAgent(input: {
    name: string;
    version?: string;
    supportedEngines?: readonly DatabaseEngine[];
  }): { agent: AgentSummaryDto; agentToken: string } {
    if (!input.name?.trim()) {
      throw new BadRequestException('Agent name is required.');
    }
    const agentToken = this.crypto.generateAgentToken();
    const tokenHash = this.crypto.hashToken(agentToken);
    const stored = this.store.createAgent({
      name: input.name.trim(),
      tokenHash,
      version: input.version ?? '0.1.0',
      supportedEngines: input.supportedEngines ?? ['postgres', 'mysql', 'mariadb'],
    });

    this.store.appendAuditLog({
      actor: 'operator',
      action: 'AGENT_REGISTERED',
      resourceType: 'agent',
      resourceId: stored.id,
      metadata: { name: stored.name },
    });

    return { agent: this.toAgentSummary(stored), agentToken };
  }

  public listAgents(): AgentSummaryDto[] {
    return this.store.listAgents().map((a) => this.toAgentSummary(a));
  }

  public authenticateAgent(authHeader: string | undefined): StoredAgent {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing Bearer agent token.');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new UnauthorizedException('Empty agent token.');
    }
    const hash = this.crypto.hashToken(token);
    const agent = this.store.findAgentByTokenHash(hash);
    if (!agent || !this.crypto.verifyToken(token, agent.tokenHash)) {
      throw new UnauthorizedException('Invalid agent token.');
    }
    return agent;
  }

  public recordHeartbeat(
    agent: StoredAgent,
    body?: { version?: string; supportedEngines?: readonly DatabaseEngine[] },
  ): { ok: true; serverTime: string } {
    this.store.updateAgentHeartbeat(agent.id, body?.version, body?.supportedEngines);
    return { ok: true, serverTime: new Date().toISOString() };
  }

  public claimTask(agent: StoredAgent): ClaimedAgentTask | null {
    this.store.updateAgentHeartbeat(agent.id);
    const task = this.store.claimNextQueuedTask(agent.id);
    if (!task) return null;

    return {
      taskId: task.id,
      projectId: task.projectId,
      type: task.type,
      payload: JSON.parse(task.payloadJson) as AgentTaskPayload,
      createdAt: task.createdAt,
    };
  }

  public reportTaskProgress(
    agent: StoredAgent,
    taskId: string,
    progress: MigrationProgressEvent,
  ): { ok: true } {
    const task = this.store.getTask(taskId);
    if (!task || task.agentId !== agent.id) {
      throw new NotFoundException(`Active task "${taskId}" not assigned to agent "${agent.name}".`);
    }
    const run = this.store.findMigrationRunByTaskId(taskId);
    if (run) {
      this.store.updateMigrationRunProgress(run.id, progress);
    }
    return { ok: true };
  }

  public completeTask(
    agent: StoredAgent,
    taskId: string,
    body: AgentTaskCompleteRequest,
  ): { ok: true } {
    const task = this.store.getTask(taskId);
    if (!task || task.agentId !== agent.id) {
      throw new NotFoundException(`Active task "${taskId}" not assigned to agent "${agent.name}".`);
    }

    const payload = JSON.parse(task.payloadJson) as AgentTaskPayload;
    this.store.completeTask(
      taskId,
      body.ok ? 'completed' : 'failed',
      body.result ? JSON.stringify(body.result) : null,
      body.error ?? null,
    );

    if (body.ok && body.result) {
      if (body.result.type === 'TEST_CONNECTION' && payload.type === 'TEST_CONNECTION') {
        if (payload.data.connectionId !== '__draft__') {
          this.store.updateConnectionTestResult(payload.data.connectionId, body.result.result);
        } else {
          // Immediately scrub transient draft credentials from task queue storage
          this.store.redactTaskPayload(taskId);
        }
      } else if (body.result.type === 'INSPECT_SCHEMA' && payload.type === 'INSPECT_SCHEMA') {
        this.store.updateConnectionSchema(payload.data.connectionId, body.result.schema);
      } else if (body.result.type === 'RUN_MIGRATION' && payload.type === 'RUN_MIGRATION') {
        const finalStatus =
          body.result.report.verdict === 'SUCCESS' || body.result.report.verdict === 'DRY_RUN_PASSED'
            ? 'completed'
            : body.result.report.verdict === 'CANCELLED'
              ? 'cancelled'
              : 'failed';
        this.store.completeMigrationRun(
          payload.data.migrationRunId,
          finalStatus,
          body.result.report,
          null,
        );
      } else if (body.result.type === 'CLONE_DATABASE' && payload.type === 'CLONE_DATABASE') {
        // Automatically refresh target connection schema snapshot after cloning!
        this.store.updateConnectionSchema(
          payload.data.targetConnectionId,
          body.result.summary.targetSchema,
        );
        const report = body.result.summary.migrationReport ?? null;
        const finalStatus =
          report && report.verdict !== 'SUCCESS' && report.verdict !== 'DRY_RUN_PASSED'
            ? 'failed'
            : 'completed';
        this.store.completeMigrationRun(
          payload.data.cloneRunId,
          finalStatus,
          report,
          null,
        );
      }
    } else if (!body.ok && payload.type === 'TEST_CONNECTION' && payload.data.connectionId === '__draft__') {
      this.store.redactTaskPayload(taskId);
    } else if (!body.ok && payload.type === 'RUN_MIGRATION') {
      this.store.completeMigrationRun(
        payload.data.migrationRunId,
        'failed',
        null,
        body.error ?? 'Agent task failed.',
      );
    } else if (!body.ok && payload.type === 'CLONE_DATABASE') {
      this.store.completeMigrationRun(
        payload.data.cloneRunId,
        'failed',
        null,
        body.error ?? 'Clone task failed.',
      );
    }

    this.store.appendAuditLog({
      projectId: task.projectId,
      actor: `agent:${agent.name}`,
      action: body.ok ? `TASK_${task.type}_COMPLETED` : `TASK_${task.type}_FAILED`,
      resourceType: 'agent_task',
      resourceId: taskId,
      metadata: {
        ok: body.ok,
        ...(body.error ? { error: body.error } : {}),
      },
    });

    return { ok: true };
  }

  public getTaskStatus(taskId: string): {
    id: string;
    type: string;
    status: string;
    result: unknown;
    error: string | null;
  } {
    const task = this.store.getTask(taskId);
    if (!task) throw new NotFoundException(`Task "${taskId}" not found.`);
    return {
      id: task.id,
      type: task.type,
      status: task.status,
      result: task.resultJson ? JSON.parse(task.resultJson) : null,
      error: task.error,
    };
  }

  public listAuditLogs(limit: number = 100): AuditLogDto[] {
    return this.store.listAuditLogs(limit);
  }

  // ---- Helpers ----

  private requireProjectConnection(projectId: string, connectionId: string): StoredConnection {
    const conn = this.store.getConnection(connectionId);
    if (!conn || conn.projectId !== projectId) {
      throw new NotFoundException(
        `Connection "${connectionId}" not found in project "${projectId}".`,
      );
    }
    return conn;
  }

  private decryptConnectionConfig(conn: StoredConnection): DatabaseConnectionConfig {
    const extra = conn.optionsJson
      ? (JSON.parse(conn.optionsJson) as Partial<DatabaseConnectionConfig>)
      : {};
    return {
      engine: conn.engine,
      host: conn.host,
      port: conn.port,
      database: conn.databaseName,
      username: conn.username,
      password: this.crypto.decrypt(conn.encryptedPassword),
      ...(extra.ssl !== undefined ? { ssl: extra.ssl } : {}),
      ...(extra.schema ? { schema: extra.schema } : {}),
      ...(extra.connectTimeoutMs ? { connectTimeoutMs: extra.connectTimeoutMs } : {}),
      ...(extra.queryTimeoutMs ? { queryTimeoutMs: extra.queryTimeoutMs } : {}),
    };
  }

  private toConnectionSummary(conn: StoredConnection): ConnectionSummaryDto {
    const extra = conn.optionsJson
      ? (JSON.parse(conn.optionsJson) as Partial<DatabaseConnectionConfig>)
      : {};
    const redacted = redactConnectionConfig({
      engine: conn.engine,
      host: conn.host,
      port: conn.port,
      database: conn.databaseName,
      username: conn.username,
      password: '[ENCRYPTED]',
      ...(extra.ssl !== undefined ? { ssl: extra.ssl } : {}),
      ...(extra.schema ? { schema: extra.schema } : {}),
      ...(extra.connectTimeoutMs ? { connectTimeoutMs: extra.connectTimeoutMs } : {}),
      ...(extra.queryTimeoutMs ? { queryTimeoutMs: extra.queryTimeoutMs } : {}),
    });

    return {
      id: conn.id,
      projectId: conn.projectId,
      name: conn.name,
      role: conn.role,
      config: redacted,
      lastTestOk: conn.lastTestOk,
      lastTestedAt: conn.lastTestedAt,
      lastTestResult: conn.lastTestResultJson
        ? (JSON.parse(conn.lastTestResultJson) as ConnectionTestResult)
        : null,
      lastInspectedAt: conn.lastInspectedAt,
      createdAt: conn.createdAt,
      updatedAt: conn.updatedAt,
    };
  }

  private toAgentSummary(agent: StoredAgent): AgentSummaryDto {
    const online =
      agent.lastHeartbeatAt !== null &&
      Date.now() - Date.parse(agent.lastHeartbeatAt) < AGENT_ONLINE_THRESHOLD_MS;
    return {
      id: agent.id,
      name: agent.name,
      status: online ? 'online' : 'offline',
      supportedEngines: agent.supportedEngines,
      version: agent.version,
      lastHeartbeatAt: agent.lastHeartbeatAt,
      createdAt: agent.createdAt,
    };
  }
}
