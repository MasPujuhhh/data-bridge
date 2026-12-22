import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_MIGRATION_BATCH_SIZE,
  sanitizeErrorMessage,
  type AgentTaskCompleteRequest,
  type ClaimedAgentTask,
  type MigrationProgressEvent,
  type NormalizedSchema,
} from '@databridge/contracts';
import {
  MigrationExecutor,
  SqliteCheckpointStore,
  SqliteIdMappingRegistry,
} from '@databridge/core';
import { buildMigrationPlan } from '@databridge/migration-planner';
import { generateDefaultMapping, generateTargetDdl } from '@databridge/schema-engine';
import { generateMigrationReport, validateMigration } from '@databridge/validators';
import { AgentRuntime } from './agent-runtime.js';

export interface AgentWorkerConfig {
  readonly apiUrl: string;
  readonly token: string;
  readonly dataDir: string;
  readonly pollIntervalMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Outbound Execution Agent Worker.
 * Communicates strictly outbound to the Control Plane over HTTP(S) using a Bearer token,
 * executing database inspections, connection tests, migrations, and post-migration
 * validations locally without exposing any inbound database ports.
 */
export class AgentWorker {
  private readonly apiUrl: string;
  private readonly pollIntervalMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly executor: MigrationExecutor;

  constructor(
    private readonly config: AgentWorkerConfig,
    private readonly runtime: AgentRuntime = new AgentRuntime(),
  ) {
    this.apiUrl = config.apiUrl.replace(/\/+$/, '');
    this.pollIntervalMs = config.pollIntervalMs ?? 2_000;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.executor = new MigrationExecutor();
  }

  public async sendHeartbeat(): Promise<void> {
    const info = this.runtime.getInfo();
    await this.postJson('/agents/heartbeat', {
      version: info.version,
      supportedEngines: info.supportedEngines,
    });
  }

  /**
   * Claims and executes at most one queued task from the Control Plane.
   * Returns `true` if a task was claimed and handled, `false` if queue was empty.
   */
  public async pollOnce(): Promise<boolean> {
    const response = (await this.postJson('/agents/tasks/claim', {})) as {
      task: ClaimedAgentTask | null;
    };
    if (!response.task) {
      return false;
    }

    await this.handleTask(response.task);
    return true;
  }

  public async start(signal?: AbortSignal): Promise<void> {
    mkdirSync(this.config.dataDir, { recursive: true });
    await this.sendHeartbeat();

    let lastHeartbeat = Date.now();
    while (!signal?.aborted) {
      try {
        const worked = await this.pollOnce();
        if (Date.now() - lastHeartbeat >= 20_000) {
          await this.sendHeartbeat();
          lastHeartbeat = Date.now();
        }
        if (!worked) {
          await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
        }
      } catch {
        await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
      }
    }
  }

  public async handleTask(task: ClaimedAgentTask): Promise<void> {
    const secrets: string[] = [];
    if (task.payload.type === 'TEST_CONNECTION' || task.payload.type === 'INSPECT_SCHEMA') {
      secrets.push(task.payload.data.config.password);
    } else if (
      task.payload.type === 'RUN_MIGRATION' ||
      task.payload.type === 'CLONE_DATABASE'
    ) {
      secrets.push(task.payload.data.sourceConfig.password);
      secrets.push(task.payload.data.targetConfig.password);
    }

    try {
      if (task.payload.type === 'TEST_CONNECTION') {
        const result = await this.runtime.testConnection(task.payload.data.config);
        await this.completeTask(task.taskId, {
          ok: true,
          result: { type: 'TEST_CONNECTION', result },
        });
        return;
      }

      if (task.payload.type === 'INSPECT_SCHEMA') {
        const schema = await this.runtime.inspectSchema(
          task.payload.data.config,
          task.payload.data.options,
        );
        await this.completeTask(task.taskId, {
          ok: true,
          result: { type: 'INSPECT_SCHEMA', schema },
        });
        return;
      }

      if (task.payload.type === 'RUN_MIGRATION') {
        const data = task.payload.data;
        mkdirSync(this.config.dataDir, { recursive: true });

        const plan = buildMigrationPlan(data.sourceSchema, data.targetSchema, data.mapping, {
          planId: data.migrationRunId,
          mode: data.mode,
          batchSize: data.batchSize,
        });

        const idRegistry = new SqliteIdMappingRegistry(
          join(this.config.dataDir, `${data.migrationRunId}.ids.sqlite`),
        );
        const checkpointStore = new SqliteCheckpointStore(
          join(this.config.dataDir, `${data.migrationRunId}.checkpoints.sqlite`),
        );
        await idRegistry.init();
        await checkpointStore.init();

        try {
          const { execution, validation } = await this.runtime.withConnection(
            data.sourceConfig,
            async (sourceAdapter) =>
              this.runtime.withConnection(data.targetConfig, async (targetAdapter) => {
                const execResult = await this.executor.execute(
                  plan,
                  sourceAdapter,
                  targetAdapter,
                  {
                    idMappingRegistry: idRegistry,
                    checkpointStore,
                    resume: data.resume === true,
                    batchRetry: { maxAttempts: 3, baseDelayMs: 250 },
                    onProgress: (ev) => {
                      void this.reportProgress(task.taskId, ev).catch(() => undefined);
                    },
                  },
                );

                const valResult =
                  data.mode === 'execute' && execResult.status === 'completed'
                    ? await validateMigration({
                        plan,
                        execution: execResult,
                        sourceAdapter,
                        targetAdapter,
                        targetSchema: data.targetSchema,
                      })
                    : undefined;

                return { execution: execResult, validation: valResult };
              }),
          );

          const report = generateMigrationReport(plan, execution, validation);
          await this.completeTask(task.taskId, {
            ok: true,
            result: { type: 'RUN_MIGRATION', report, plan },
          });
        } finally {
          await idRegistry.close();
          await checkpointStore.close();
        }
        return;
      }

      if (task.payload.type === 'CLONE_DATABASE') {
        const data = task.payload.data;
        mkdirSync(this.config.dataDir, { recursive: true });

        const targetSchemaName =
          data.options.targetSchema?.trim() ||
          (data.targetConfig.engine === 'postgres'
            ? 'public'
            : data.targetConfig.database);

        const ddlPlan = generateTargetDdl(data.sourceSchema, {
          targetEngine: data.targetConfig.engine,
          targetSchema: targetSchemaName,
          includeTables: data.options.includeTables,
          excludeTables: data.options.excludeTables,
          includeForeignKeys: data.options.includeForeignKeys,
          includeIndexes: data.options.includeIndexes,
        });

        const includedSet = new Set(ddlPlan.tablesIncluded);
        const filteredSourceSchema: NormalizedSchema = {
          ...data.sourceSchema,
          tables: data.sourceSchema.tables.filter((t) => includedSet.has(t.name)),
        };

        if (data.options.mode === 'schema_only') {
          const summary = await this.runtime.withConnection(
            data.targetConfig,
            async (targetAdapter) => {
              const ddlRes = await targetAdapter.executeDdlStatements(ddlPlan.allStatements);
              const refreshedTargetSchema = await targetAdapter.inspectSchema();
              return {
                mode: 'schema_only' as const,
                tablesCreated: ddlPlan.tablesIncluded.length,
                ddlStatementsExecuted: ddlRes.executedCount,
                targetSchema: refreshedTargetSchema,
              };
            },
          );

          await this.completeTask(task.taskId, {
            ok: true,
            result: { type: 'CLONE_DATABASE', summary },
          });
          return;
        }

        // mode === 'schema_and_data':
        // 1) Create tables/enums/indexes first (deferring FKs until after data copy)
        // 2) Copy existing rows in bounded batches with FK topological ordering
        // 3) Apply deferred FK constraints & run post-migration validation
        const idRegistry = new SqliteIdMappingRegistry(
          join(this.config.dataDir, `${data.cloneRunId}.ids.sqlite`),
        );
        const checkpointStore = new SqliteCheckpointStore(
          join(this.config.dataDir, `${data.cloneRunId}.checkpoints.sqlite`),
        );
        await idRegistry.init();
        await checkpointStore.init();

        try {
          const summary = await this.runtime.withConnection(
            data.sourceConfig,
            async (sourceAdapter) =>
              this.runtime.withConnection(data.targetConfig, async (targetAdapter) => {
                const preRes = await targetAdapter.executeDdlStatements(
                  ddlPlan.preDataStatements,
                );
                let totalDdlExecuted = preRes.executedCount;

                const targetSchemaPreFk = await targetAdapter.inspectSchema();
                // Since FK constraints are deferred until after data copy, strip FKs from the
                // copy-phase source view so even self-referencing or cyclic SaaS tables clone cleanly.
                const copySourceSchema: NormalizedSchema = {
                  ...filteredSourceSchema,
                  tables: filteredSourceSchema.tables.map((t) => ({ ...t, foreignKeys: [] })),
                };
                const mapping = generateDefaultMapping(copySourceSchema, targetSchemaPreFk);
                const plan = buildMigrationPlan(copySourceSchema, targetSchemaPreFk, mapping, {
                  planId: data.cloneRunId,
                  mode: 'execute',
                  batchSize: data.options.batchSize ?? DEFAULT_MIGRATION_BATCH_SIZE,
                });

                const execution = await this.executor.execute(plan, sourceAdapter, targetAdapter, {
                  idMappingRegistry: idRegistry,
                  checkpointStore,
                  batchRetry: { maxAttempts: 3, baseDelayMs: 250 },
                  onProgress: (ev) => {
                    void this.reportProgress(task.taskId, ev).catch(() => undefined);
                  },
                });

                if (
                  execution.status === 'completed' &&
                  ddlPlan.postDataForeignKeyStatements.length > 0
                ) {
                  const postRes = await targetAdapter.executeDdlStatements(
                    ddlPlan.postDataForeignKeyStatements,
                  );
                  totalDdlExecuted += postRes.executedCount;
                }

                const finalTargetSchema = await targetAdapter.inspectSchema();
                const validation =
                  execution.status === 'completed'
                    ? await validateMigration({
                        plan,
                        execution,
                        sourceAdapter,
                        targetAdapter,
                        targetSchema: finalTargetSchema,
                      })
                    : undefined;

                const migrationReport = generateMigrationReport(plan, execution, validation);
                return {
                  mode: 'schema_and_data' as const,
                  tablesCreated: ddlPlan.tablesIncluded.length,
                  ddlStatementsExecuted: totalDdlExecuted,
                  targetSchema: finalTargetSchema,
                  migrationReport,
                };
              }),
          );

          await this.completeTask(task.taskId, {
            ok: true,
            result: { type: 'CLONE_DATABASE', summary },
          });
        } finally {
          await idRegistry.close();
          await checkpointStore.close();
        }
      }
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      await this.completeTask(task.taskId, {
        ok: false,
        error: sanitizeErrorMessage(raw, secrets),
      });
    }
  }

  private async reportProgress(taskId: string, progress: MigrationProgressEvent): Promise<void> {
    await this.postJson(`/agents/tasks/${taskId}/progress`, progress);
  }

  private async completeTask(taskId: string, body: AgentTaskCompleteRequest): Promise<void> {
    await this.postJson(`/agents/tasks/${taskId}/complete`, body);
  }

  private async postJson(path: string, body: unknown): Promise<unknown> {
    const res = await this.fetchImpl(`${this.apiUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.token}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Control Plane request ${path} failed (${res.status}): ${text}`);
    }

    return res.json();
  }
}
