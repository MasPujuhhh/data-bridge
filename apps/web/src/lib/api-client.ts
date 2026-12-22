import type {
  AgentSummaryDto,
  AuditLogDto,
  CloneOptions,
  ConnectionSummaryDto,
  ConnectionTestResult,
  DatabaseConnectionConfig,
  GeneratedDdlPlan,
  MappingPreview,
  MigrationExecutionMode,
  MigrationPlan,
  MigrationRunDto,
  NormalizedSchema,
  ProjectDto,
  SchemaMappingConfig,
} from '@databridge/contracts';

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/+$/, '') ?? 'http://localhost:4000';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(body || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const apiClient = {
  health: () => request<{ ok: boolean; version: string; timestamp: string }>('/health'),

  listProjects: () => request<ProjectDto[]>('/projects'),
  createProject: (body: { name: string; description?: string }) =>
    request<ProjectDto>('/projects', { method: 'POST', body: JSON.stringify(body) }),

  listConnections: (projectId: string) =>
    request<ConnectionSummaryDto[]>(`/projects/${projectId}/connections`),
  testDraftConnection: (
    projectId: string,
    body: {
      connectionId?: string;
      config: Omit<DatabaseConnectionConfig, 'password'> & { password?: string };
      timeoutMs?: number;
    },
  ) =>
    request<{
      taskId: string | null;
      result: ConnectionTestResult;
    }>(`/projects/${projectId}/connections/test-draft`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createConnection: (
    projectId: string,
    body: { name: string; role: 'source' | 'target' | 'both'; config: DatabaseConnectionConfig },
  ) =>
    request<ConnectionSummaryDto>(`/projects/${projectId}/connections`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateConnection: (
    connectionId: string,
    body: {
      name?: string;
      role?: 'source' | 'target' | 'both';
      config: Omit<DatabaseConnectionConfig, 'password'> & { password?: string };
    },
  ) =>
    request<ConnectionSummaryDto>(`/connections/${connectionId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteConnection: (connectionId: string) =>
    request<{ deleted: boolean }>(`/connections/${connectionId}`, { method: 'DELETE' }),
  enqueueTestConnection: (projectId: string, connectionId: string) =>
    request<{ taskId: string }>(`/projects/${projectId}/connections/${connectionId}/test`, {
      method: 'POST',
      body: '{}',
    }),
  enqueueInspectSchema: (projectId: string, connectionId: string) =>
    request<{ taskId: string }>(`/projects/${projectId}/connections/${connectionId}/inspect`, {
      method: 'POST',
      body: '{}',
    }),
  getConnectionSchema: (connectionId: string) =>
    request<NormalizedSchema>(`/connections/${connectionId}/schema`),
  getTaskStatus: (taskId: string) =>
    request<{ id: string; type: string; status: string; result: unknown; error: string | null }>(
      `/tasks/${taskId}`,
    ),

  listAgents: () => request<AgentSummaryDto[]>('/agents'),
  registerAgent: (body: { name: string }) =>
    request<{ agent: AgentSummaryDto; agentToken: string }>('/agents/register', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  previewAndPlan: (
    projectId: string,
    body: {
      sourceSchema: NormalizedSchema;
      targetSchema: NormalizedSchema;
      mapping: SchemaMappingConfig;
      mode?: MigrationExecutionMode;
      batchSize?: number;
    },
  ) =>
    request<{ preview: MappingPreview; plan: MigrationPlan }>(
      `/projects/${projectId}/migrations/preview`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  createMigration: (
    projectId: string,
    body: {
      name: string;
      sourceConnectionId: string;
      targetConnectionId: string;
      mapping: SchemaMappingConfig;
      mode: MigrationExecutionMode;
      batchSize: number;
      confirmDestructiveExecution?: boolean;
    },
  ) =>
    request<MigrationRunDto>(`/projects/${projectId}/migrations`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listMigrations: () => request<MigrationRunDto[]>('/migrations'),
  listAuditLogs: () => request<AuditLogDto[]>('/audit-logs'),

  previewClone: (
    projectId: string,
    body: {
      sourceConnectionId: string;
      targetConnectionId: string;
      options: CloneOptions;
    },
  ) =>
    request<GeneratedDdlPlan>(`/projects/${projectId}/clone/preview`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  createClone: (
    projectId: string,
    body: {
      name?: string;
      sourceConnectionId: string;
      targetConnectionId: string;
      options: CloneOptions;
      confirmCloneExecution: boolean;
    },
  ) =>
    request<MigrationRunDto>(`/projects/${projectId}/clone`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
