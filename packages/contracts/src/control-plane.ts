import type {
  ConnectionTestResult,
  DatabaseConnectionConfig,
  DatabaseEngine,
  RedactedConnectionConfig,
} from './database.js';
import type { SchemaMappingConfig } from './mapping.js';
import type {
  MigrationExecutionMode,
  MigrationPlan,
  MigrationProgressEvent,
} from './migration.js';
import type { MigrationReport } from './production.js';
import type { NormalizedSchema, SchemaInspectionOptions } from './schema.js';

export type AgentTaskType = 'TEST_CONNECTION' | 'INSPECT_SCHEMA' | 'RUN_MIGRATION';

export type AgentTaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface ProjectDto {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ConnectionSummaryDto {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly role: 'source' | 'target' | 'both';
  readonly config: RedactedConnectionConfig;
  readonly lastTestOk: boolean | null;
  readonly lastTestedAt: string | null;
  readonly lastTestResult?: ConnectionTestResult | null;
  readonly lastInspectedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt?: string;
}

export interface AgentSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly status: 'online' | 'offline';
  readonly supportedEngines: readonly DatabaseEngine[];
  readonly version: string;
  readonly lastHeartbeatAt: string | null;
  readonly createdAt: string;
}

export interface TestConnectionTaskPayload {
  readonly connectionId: string;
  readonly config: DatabaseConnectionConfig;
}

export interface InspectSchemaTaskPayload {
  readonly connectionId: string;
  readonly config: DatabaseConnectionConfig;
  readonly options?: SchemaInspectionOptions;
}

export interface RunMigrationTaskPayload {
  readonly migrationRunId: string;
  readonly sourceConfig: DatabaseConnectionConfig;
  readonly targetConfig: DatabaseConnectionConfig;
  readonly sourceSchema: NormalizedSchema;
  readonly targetSchema: NormalizedSchema;
  readonly mapping: SchemaMappingConfig;
  readonly mode: MigrationExecutionMode;
  readonly batchSize: number;
  readonly resume?: boolean;
}

export type AgentTaskPayload =
  | { readonly type: 'TEST_CONNECTION'; readonly data: TestConnectionTaskPayload }
  | { readonly type: 'INSPECT_SCHEMA'; readonly data: InspectSchemaTaskPayload }
  | { readonly type: 'RUN_MIGRATION'; readonly data: RunMigrationTaskPayload };

export interface ClaimedAgentTask {
  readonly taskId: string;
  readonly projectId: string;
  readonly type: AgentTaskType;
  readonly payload: AgentTaskPayload;
  readonly createdAt: string;
}

export type AgentTaskResultPayload =
  | { readonly type: 'TEST_CONNECTION'; readonly result: ConnectionTestResult }
  | { readonly type: 'INSPECT_SCHEMA'; readonly schema: NormalizedSchema }
  | { readonly type: 'RUN_MIGRATION'; readonly report: MigrationReport; readonly plan: MigrationPlan };

export interface AgentTaskCompleteRequest {
  readonly ok: boolean;
  readonly result?: AgentTaskResultPayload;
  readonly error?: string;
}

export interface MigrationRunDto {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly sourceConnectionId: string;
  readonly targetConnectionId: string;
  readonly mode: MigrationExecutionMode;
  readonly batchSize: number;
  readonly status: AgentTaskStatus;
  readonly taskId: string | null;
  readonly latestProgress: MigrationProgressEvent | null;
  readonly report: MigrationReport | null;
  readonly error: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AuditLogDto {
  readonly id: string;
  readonly projectId: string | null;
  readonly actor: string;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}
