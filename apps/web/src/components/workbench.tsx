'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Copy,
  Database,
  Eye,
  GitBranch,
  KeyRound,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import type {
  AgentSummaryDto,
  AuditLogDto,
  CloneMode,
  ConflictResolutionPolicy,
  ConnectionSummaryDto,
  DatabaseEngine,
  GeneratedDdlPlan,
  MappingPreview,
  MergeMatchingStrategy,
  MigrationExecutionMode,
  MigrationPlan,
  MigrationRunDto,
  NormalizedSchema,
  ProjectDto,
  SchemaMappingConfig,
  TransformationType,
} from '@databridge/contracts';
import { buildMigrationPlan } from '@databridge/migration-planner';
import { generateDefaultMapping, previewSchemaMapping } from '@databridge/schema-engine';
import { API_BASE_URL, apiClient } from '@/lib/api-client';
import {
  SAMPLE_MAPPING,
  SAMPLE_MYSQL_SOURCE,
  SAMPLE_POSTGRES_TARGET,
} from '@/lib/sample-schemas';
import { Badge, Button, Card } from './ui';

type TabKey = 'overview' | 'connections' | 'clone' | 'mapper' | 'runs';

const TRANSFORM_OPTIONS: readonly TransformationType[] = [
  'identity',
  'rename_column',
  'int_to_uuid',
  'generate_uuid',
  'generate_cuid',
  'string_to_uuid',
  'uuid_to_cuid',
  'null_to_default',
  'date_format',
  'mapping',
  'custom_expression',
];

const MERGE_STRATEGIES: readonly MergeMatchingStrategy[] = [
  'none',
  'unique_column',
  'primary_key',
  'composite_key',
  'custom_rule',
];

const CONFLICT_POLICIES: readonly ConflictResolutionPolicy[] = [
  'preserve_destination',
  'update_if_empty',
  'overwrite_with_source',
];

export function DataBridgeWorkbench() {
  const [activeTab, setActiveTab] = useState<TabKey>('connections');
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [connections, setConnections] = useState<ConnectionSummaryDto[]>([]);
  const [agents, setAgents] = useState<AgentSummaryDto[]>([]);
  const [runs, setRuns] = useState<MigrationRunDto[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDto[]>([]);
  const [statusMessage, setStatusMessage] = useState<string>('');

  // Inspected schema viewer & saved connection detail panel on Connections tab
  const [viewedConnName, setViewedConnName] = useState<string | null>(null);
  const [viewedSchema, setViewedSchema] = useState<NormalizedSchema | null>(null);
  const [selectedDetailConnId, setSelectedDetailConnId] = useState<string | null>(null);

  // Project / Agent / Connection forms
  const [newProjectName, setNewProjectName] = useState('');
  const [newAgentName, setNewAgentName] = useState('');
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [connForm, setConnForm] = useState({
    name: '',
    role: 'both' as 'source' | 'target' | 'both',
    engine: 'postgres' as DatabaseEngine,
    host: '127.0.0.1',
    port: 5432,
    database: '',
    schema: '',
    username: 'postgres',
    password: '',
    ssl: 'false' as 'false' | 'true' | 'insecure',
    connectTimeoutMs: 10000,
    queryTimeoutMs: 30000,
  });

  // Schema Mapper & Plan Preview state (supports BOTH Live Inspected DBs & Sample Demo)
  const [schemaMode, setSchemaMode] = useState<'live' | 'sample'>('sample');
  const [sourceConnId, setSourceConnId] = useState<string>('');
  const [targetConnId, setTargetConnId] = useState<string>('');
  const [sourceSchema, setSourceSchema] = useState<NormalizedSchema>(SAMPLE_MYSQL_SOURCE);
  const [targetSchema, setTargetSchema] = useState<NormalizedSchema>(SAMPLE_POSTGRES_TARGET);
  const [mapping, setMapping] = useState<SchemaMappingConfig>(SAMPLE_MAPPING);
  const [migrationName, setMigrationName] = useState<string>('My Migration');
  const [executionMode, setExecutionMode] = useState<MigrationExecutionMode>('dry-run');
  const [batchSize, setBatchSize] = useState<number>(500);
  const [confirmExecute, setConfirmExecute] = useState<boolean>(false);
  const [dispatching, setDispatching] = useState<boolean>(false);

  // Selected Migration Run detail viewer
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  // Database Cloning state (schema_only OR schema_and_data)
  const [cloneSourceConnId, setCloneSourceConnId] = useState<string>('');
  const [cloneTargetConnId, setCloneTargetConnId] = useState<string>('');
  const [cloneMode, setCloneMode] = useState<CloneMode>('schema_only');
  const [cloneTargetSchema, setCloneTargetSchema] = useState<string>('public');
  const [cloneIncludeFks, setCloneIncludeFks] = useState<boolean>(true);
  const [cloneIncludeIndexes, setCloneIncludeIndexes] = useState<boolean>(true);
  const [cloneBatchSize, setCloneBatchSize] = useState<number>(500);
  const [cloneSourceTables, setCloneSourceTables] = useState<string[]>([]);
  const [cloneSelectedTables, setCloneSelectedTables] = useState<string[]>([]);
  const [cloneDdlPreview, setCloneDdlPreview] = useState<GeneratedDdlPlan | null>(null);
  const [cloneConfirm, setCloneConfirm] = useState<boolean>(false);
  const [cloneRunning, setCloneRunning] = useState<boolean>(false);

  const evaluation = useMemo<{ preview: MappingPreview; plan: MigrationPlan }>(() => {
    const preview = previewSchemaMapping(sourceSchema, targetSchema, mapping);
    const plan = buildMigrationPlan(sourceSchema, targetSchema, mapping, {
      mode: executionMode,
      batchSize,
    });
    return { preview, plan };
  }, [sourceSchema, targetSchema, mapping, executionMode, batchSize]);

  const refreshControlPlane = useCallback(async () => {
    try {
      await apiClient.health();
      setApiOnline(true);
      const [projList, agentList, runList, logs] = await Promise.all([
        apiClient.listProjects(),
        apiClient.listAgents(),
        apiClient.listMigrations(),
        apiClient.listAuditLogs(),
      ]);
      setProjects(projList);
      setAgents(agentList);
      setRuns(runList);
      setAuditLogs(logs);

      const targetProjId = selectedProjectId || projList[0]?.id || '';
      if (targetProjId) {
        setSelectedProjectId(targetProjId);
        const connList = await apiClient.listConnections(targetProjId);
        setConnections(connList);
      }
    } catch {
      setApiOnline(false);
    }
  }, [selectedProjectId]);

  useEffect(() => {
    void refreshControlPlane();
  }, [refreshControlPlane]);

  async function pollTaskUntilDone(taskId: string, label: string): Promise<void> {
    setStatusMessage(`${label} queued (${taskId.slice(0, 8)}) — waiting for local agent...`);
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      try {
        const task = await apiClient.getTaskStatus(taskId);
        if (task.status === 'completed') {
          setStatusMessage(`${label} completed successfully!`);
          await refreshControlPlane();
          return;
        }
        if (task.status === 'failed') {
          setStatusMessage(`${label} failed: ${task.error ?? 'Unknown agent error'}`);
          await refreshControlPlane();
          return;
        }
      } catch {
        // Retry poll
      }
    }
    setStatusMessage(
      `${label} is still queued. Make sure your Local Agent worker is running and online.`,
    );
  }

  async function handleCreateProject() {
    if (!newProjectName.trim()) return;
    try {
      const created = await apiClient.createProject({ name: newProjectName.trim() });
      setNewProjectName('');
      setSelectedProjectId(created.id);
      setStatusMessage(`Project "${created.name}" created.`);
      await refreshControlPlane();
    } catch (error) {
      setStatusMessage(
        `Failed to create project: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function handleRegisterAgent() {
    if (!newAgentName.trim()) return;
    try {
      const res = await apiClient.registerAgent({ name: newAgentName.trim() });
      setNewAgentName('');
      setIssuedToken(res.agentToken);
      setStatusMessage(`Agent "${res.agent.name}" registered. Copy token now (shown once).`);
      await refreshControlPlane();
    } catch (error) {
      setStatusMessage(
        `Failed to register agent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function handleCreateConnection() {
    if (!selectedProjectId || !connForm.name.trim()) return;
    try {
      const sslConfig =
        connForm.ssl === 'true'
          ? true
          : connForm.ssl === 'insecure'
            ? { rejectUnauthorized: false }
            : false;

      const created = await apiClient.createConnection(selectedProjectId, {
        name: connForm.name.trim(),
        role: connForm.role,
        config: {
          engine: connForm.engine,
          host: connForm.host,
          port: Number(connForm.port),
          database: connForm.database,
          username: connForm.username,
          password: connForm.password,
          ssl: sslConfig,
          ...(connForm.schema.trim() ? { schema: connForm.schema.trim() } : {}),
          connectTimeoutMs: Number(connForm.connectTimeoutMs) || 10000,
          queryTimeoutMs: Number(connForm.queryTimeoutMs) || 30000,
        },
      });
      setConnForm((prev) => ({ ...prev, name: '', password: '' }));
      setSelectedDetailConnId(created.id);
      setStatusMessage('Encrypted connection saved. Click "Test" and "Inspect" next.');
      await refreshControlPlane();
    } catch (error) {
      setStatusMessage(
        `Connection error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function handleDeleteConnection(conn: ConnectionSummaryDto) {
    try {
      await apiClient.deleteConnection(conn.id);
      if (selectedDetailConnId === conn.id) setSelectedDetailConnId(null);
      if (viewedConnName === conn.name) {
        setViewedConnName(null);
        setViewedSchema(null);
      }
      setStatusMessage(`Connection "${conn.name}" deleted.`);
      await refreshControlPlane();
    } catch (error) {
      setStatusMessage(
        `Failed to delete connection: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function handleViewInspectedSchema(conn: ConnectionSummaryDto) {
    try {
      const schema = await apiClient.getConnectionSchema(conn.id);
      setViewedConnName(conn.name);
      setViewedSchema(schema);
      setStatusMessage(
        `Loaded schema for "${conn.name}": ${schema.tables.length} table(s) in ${schema.databaseName}.`,
      );
    } catch (error) {
      setStatusMessage(
        `Could not load schema for "${conn.name}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function handleLoadLiveSchemas() {
    if (!sourceConnId || !targetConnId) {
      setStatusMessage('Select both a Source Connection and a Target Connection first.');
      return;
    }
    try {
      const [src, tgt] = await Promise.all([
        apiClient.getConnectionSchema(sourceConnId),
        apiClient.getConnectionSchema(targetConnId),
      ]);
      const autoMapped = generateDefaultMapping(src, tgt, { caseInsensitive: true });
      setSourceSchema(src);
      setTargetSchema(tgt);
      setMapping(autoMapped);
      setSchemaMode('live');
      const srcName = connections.find((c) => c.id === sourceConnId)?.name ?? 'Source';
      const tgtName = connections.find((c) => c.id === targetConnId)?.name ?? 'Target';
      setMigrationName(`${srcName} -> ${tgtName}`);
      setStatusMessage(
        `Loaded live schemas (${src.tables.length} source tables -> ${tgt.tables.length} target tables) and auto-mapped ${autoMapped.tables.length} matching table(s).`,
      );
    } catch (error) {
      setStatusMessage(
        `Failed to load schemas — make sure BOTH connections have been inspected first! (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  function handleLoadSampleSchemas() {
    setSourceSchema(SAMPLE_MYSQL_SOURCE);
    setTargetSchema(SAMPLE_POSTGRES_TARGET);
    setMapping(SAMPLE_MAPPING);
    setSchemaMode('sample');
    setStatusMessage('Loaded built-in MySQL -> PostgreSQL 3-tier sample scenario.');
  }

  async function handleDispatchMigration() {
    if (schemaMode !== 'live') {
      setStatusMessage(
        'You are currently previewing the built-in Sample. Switch to "Load Live Inspected Schemas" with 2 inspected connections to dispatch a real migration to your Local Agent!',
      );
      return;
    }
    if (!selectedProjectId || !sourceConnId || !targetConnId) {
      setStatusMessage('Select project, source connection, and target connection first.');
      return;
    }
    setDispatching(true);
    try {
      const run = await apiClient.createMigration(selectedProjectId, {
        name: migrationName.trim() || 'Migration Run',
        sourceConnectionId: sourceConnId,
        targetConnectionId: targetConnId,
        mapping,
        mode: executionMode,
        batchSize,
        ...(executionMode === 'execute' ? { confirmDestructiveExecution: confirmExecute } : {}),
      });
      setSelectedRunId(run.id);
      setActiveTab('runs');
      if (run.taskId) {
        await pollTaskUntilDone(run.taskId, `Migration "${run.name}" (${run.mode})`);
      } else {
        await refreshControlPlane();
      }
    } catch (error) {
      setStatusMessage(
        `Failed to dispatch migration: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setDispatching(false);
    }
  }

  async function handleLoadCloneSourceTables(srcId: string) {
    setCloneSourceConnId(srcId);
    setCloneDdlPreview(null);
    setCloneConfirm(false);
    if (!srcId) {
      setCloneSourceTables([]);
      setCloneSelectedTables([]);
      return;
    }
    try {
      const schema = await apiClient.getConnectionSchema(srcId);
      const names = schema.tables.map((t) => t.name);
      setCloneSourceTables(names);
      // Exclude _prisma_migrations by default if present, user can toggle any table freely
      setCloneSelectedTables(names.filter((n) => n !== '_prisma_migrations'));
    } catch (error) {
      setStatusMessage(
        `Inspect source connection first before cloning: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function handlePreviewClone() {
    if (!selectedProjectId || !cloneSourceConnId || !cloneTargetConnId) {
      setStatusMessage('Select both Source and Target connections for cloning.');
      return;
    }
    try {
      const ddl = await apiClient.previewClone(selectedProjectId, {
        sourceConnectionId: cloneSourceConnId,
        targetConnectionId: cloneTargetConnId,
        options: {
          mode: cloneMode,
          targetSchema: cloneTargetSchema.trim() || undefined,
          includeTables: cloneSelectedTables,
          includeForeignKeys: cloneIncludeFks,
          includeIndexes: cloneIncludeIndexes,
          batchSize: cloneBatchSize,
        },
      });
      setCloneDdlPreview(ddl);
      setStatusMessage(
        `Generated ${ddl.allStatements.length} DDL statement(s) for ${ddl.tablesIncluded.length} table(s). Review SQL below before running.`,
      );
    } catch (error) {
      setStatusMessage(
        `Clone preview failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function handleRunClone() {
    if (!selectedProjectId || !cloneSourceConnId || !cloneTargetConnId || !cloneConfirm) {
      return;
    }
    setCloneRunning(true);
    try {
      const run = await apiClient.createClone(selectedProjectId, {
        sourceConnectionId: cloneSourceConnId,
        targetConnectionId: cloneTargetConnId,
        options: {
          mode: cloneMode,
          targetSchema: cloneTargetSchema.trim() || undefined,
          includeTables: cloneSelectedTables,
          includeForeignKeys: cloneIncludeFks,
          includeIndexes: cloneIncludeIndexes,
          batchSize: cloneBatchSize,
        },
        confirmCloneExecution: true,
      });
      setSelectedRunId(run.id);
      setCloneConfirm(false);
      if (run.taskId) {
        await pollTaskUntilDone(
          run.taskId,
          `Clone (${cloneMode === 'schema_only' ? 'Table Only' : 'Schema + Existing Data'})`,
        );
      } else {
        await refreshControlPlane();
      }
      setActiveTab('runs');
    } catch (error) {
      setStatusMessage(
        `Clone dispatch failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setCloneRunning(false);
    }
  }

  function toggleIgnoreTable(tableIdx: number) {
    setMapping((prev) => ({
      ...prev,
      tables: prev.tables.map((t, ti) => (ti === tableIdx ? { ...t, ignore: !t.ignore } : t)),
    }));
  }

  function updateColumnTransform(tableIdx: number, colIdx: number, type: TransformationType) {
    setMapping((prev) => ({
      ...prev,
      tables: prev.tables.map((t, ti) =>
        ti !== tableIdx
          ? t
          : {
              ...t,
              columnMappings: t.columnMappings.map((c, ci) =>
                ci !== colIdx
                  ? c
                  : {
                      ...c,
                      transformation:
                        type === 'custom_expression'
                          ? { type, params: { op: 'concat', separator: ' ' } }
                          : { type },
                    },
              ),
            },
      ),
    }));
  }

  function updateTableMerge(
    tableIdx: number,
    patch: { strategy?: MergeMatchingStrategy; conflictPolicy?: ConflictResolutionPolicy },
  ) {
    setMapping((prev) => ({
      ...prev,
      tables: prev.tables.map((t, ti) => {
        if (ti !== tableIdx) return t;
        const nextStrategy = patch.strategy ?? t.mergePolicy?.strategy ?? 'none';
        if (nextStrategy === 'none') {
          const { mergePolicy: _removed, ...rest } = t;
          return rest;
        }
        return {
          ...t,
          mergePolicy: {
            strategy: nextStrategy,
            matchColumns: t.mergePolicy?.matchColumns?.length
              ? t.mergePolicy.matchColumns
              : [t.columnMappings[1]?.targetColumn ?? 'id'],
            conflictPolicy:
              patch.conflictPolicy ?? t.mergePolicy?.conflictPolicy ?? 'preserve_destination',
          },
        };
      }),
    }));
  }

  const { preview, plan } = evaluation;
  const onlineAgents = agents.filter((a) => a.status === 'online').length;
  const inspectedConnections = connections.filter((c) => c.lastInspectedAt !== null);
  const selectedRun = runs.find((r) => r.id === selectedRunId) ?? runs[0] ?? null;
  const selectedDetailConn =
    connections.find((c) => c.id === selectedDetailConnId) ?? connections[0] ?? null;

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      {/* Top Bar */}
      <header className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
            <Database className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-white">
              DataBridge Control Plane
            </h1>
            <p className="text-xs text-slate-400">
              Hybrid Database Migration, ID Transformation &amp; Merge Engine
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Badge variant={onlineAgents > 0 ? 'success' : 'warning'}>
            <Server className="h-3 w-3" />
            {onlineAgents} Agent Online
          </Badge>
          <Badge variant={apiOnline ? 'success' : apiOnline === false ? 'warning' : 'neutral'}>
            <Activity className="h-3 w-3" />
            {apiOnline
              ? `API Connected (${API_BASE_URL})`
              : apiOnline === false
                ? 'API Offline'
                : 'Checking API...'}
          </Badge>
          <Button variant="secondary" onClick={() => void refreshControlPlane()}>
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        </div>
      </header>

      {/* Guided Workflow Stepper */}
      <div className="mb-5 grid gap-2 rounded-xl border border-slate-800 bg-slate-900/50 p-3 text-xs sm:grid-cols-4">
        {[
          {
            step: '1',
            label: 'Project & Agent',
            done: projects.length > 0 && onlineAgents > 0,
            tab: 'overview' as TabKey,
          },
          {
            step: '2',
            label: 'Add & Inspect 2 DBs',
            done: inspectedConnections.length >= 2,
            tab: 'connections' as TabKey,
          },
          {
            step: '3',
            label: 'Map, Preview & Dry-Run',
            done: schemaMode === 'live' && plan.canExecute,
            tab: 'mapper' as TabKey,
          },
          {
            step: '4',
            label: 'View Report & Validate',
            done: runs.some((r) => r.status === 'completed'),
            tab: 'runs' as TabKey,
          },
        ].map((item) => (
          <button
            key={item.step}
            onClick={() => setActiveTab(item.tab)}
            className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-800/70"
          >
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-semibold ${
                item.done
                  ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              {item.done ? '✓' : item.step}
            </span>
            <span className={item.done ? 'text-emerald-200' : 'text-slate-300'}>{item.label}</span>
          </button>
        ))}
      </div>

      {statusMessage && (
        <div className="mb-4 flex items-center justify-between rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-2.5 text-sm text-sky-200">
          <span>{statusMessage}</span>
          <button
            className="ml-4 shrink-0 text-xs text-sky-300 underline"
            onClick={() => setStatusMessage('')}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <nav className="mb-6 flex flex-wrap gap-2">
        {(
          [
            ['overview', '1. Projects & Local Agents', Server],
            ['connections', '2. Database Connections & Inspector', Database],
            ['clone', '3. Clone Database (Table / +Data)', Copy],
            ['mapper', '4. Schema Mapper & Plan Preview', GitBranch],
            ['runs', '5. Migration Runs & Reports', ShieldCheck],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            onClick={() => setActiveTab(key)}
            className={`inline-flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition ${
              activeTab === key
                ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40'
                : 'text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </nav>

      {/* TAB 1: PROJECTS & LOCAL AGENTS */}
      {activeTab === 'overview' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <h2 className="mb-3 text-base font-semibold text-white">Projects</h2>
            <div className="mb-4 flex gap-2">
              <input
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder="New project name (e.g. Commerce MySQL -> PG)"
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
              <Button variant="primary" disabled={!apiOnline} onClick={() => void handleCreateProject()}>
                <Plus className="h-4 w-4" />
                Create
              </Button>
            </div>
            <div className="space-y-2">
              {projects.length === 0 ? (
                <p className="text-xs text-slate-400">
                  Create a project first, then add Source &amp; Target connections in Tab 2.
                </p>
              ) : (
                projects.map((p) => (
                  <div
                    key={p.id}
                    onClick={() => setSelectedProjectId(p.id)}
                    className={`cursor-pointer rounded-lg border px-3 py-2.5 transition ${
                      selectedProjectId === p.id
                        ? 'border-sky-500/50 bg-sky-500/10'
                        : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-white">{p.name}</span>
                      {selectedProjectId === p.id && <Badge variant="info">Active</Badge>}
                    </div>
                    <div className="font-mono text-xs text-slate-400">{p.id}</div>
                  </div>
                ))
              )}
            </div>
          </Card>

          <Card>
            <h2 className="mb-3 text-base font-semibold text-white">
              Execution Agents (Outbound Authenticated)
            </h2>
            <div className="mb-4 flex gap-2">
              <input
                value={newAgentName}
                onChange={(e) => setNewAgentName(e.target.value)}
                placeholder="Agent name (e.g. laptop-agent)"
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
              <Button variant="primary" disabled={!apiOnline} onClick={() => void handleRegisterAgent()}>
                <Terminal className="h-4 w-4" />
                Register
              </Button>
            </div>

            {issuedToken && (
              <div className="mb-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 font-mono text-xs text-emerald-200">
                <div className="mb-1 font-semibold">One-time Agent Token (store in env var):</div>
                <div className="break-all text-emerald-300">{issuedToken}</div>
                <div className="mt-2 text-slate-300">
                  Git Bash:{' '}
                  <code>
                    DATABRIDGE_AGENT_TOKEN=&quot;{issuedToken}&quot; pnpm --filter @databridge/agent
                    start worker --api-url {API_BASE_URL}
                  </code>
                </div>
              </div>
            )}

            <div className="space-y-2">
              {agents.length === 0 ? (
                <p className="text-xs text-slate-400">No agents registered yet.</p>
              ) : (
                agents.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2.5"
                  >
                    <div>
                      <div className="font-medium text-white">{a.name}</div>
                      <div className="font-mono text-xs text-slate-400">
                        v{a.version} · {a.supportedEngines.join(', ')}
                      </div>
                    </div>
                    <Badge variant={a.status === 'online' ? 'success' : 'neutral'}>{a.status}</Badge>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      )}

      {/* TAB 2: CONNECTIONS & LIVE SCHEMA INSPECTOR */}
      {activeTab === 'connections' && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <h2 className="mb-3 text-base font-semibold text-white">
                Add Encrypted Database Connection
              </h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  value={connForm.name}
                  onChange={(e) => setConnForm({ ...connForm, name: e.target.value })}
                  placeholder="Label (e.g. Source MySQL / Target PG)"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <select
                  value={connForm.engine}
                  onChange={(e) => {
                    const eng = e.target.value as DatabaseEngine;
                    setConnForm({
                      ...connForm,
                      engine: eng,
                      port: eng === 'postgres' ? 5432 : 3306,
                    });
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="postgres">PostgreSQL</option>
                  <option value="mysql">MySQL</option>
                  <option value="mariadb">MariaDB</option>
                </select>
                <input
                  value={connForm.host}
                  onChange={(e) => setConnForm({ ...connForm, host: e.target.value })}
                  placeholder="Host (e.g. 127.0.0.1)"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <input
                  type="number"
                  value={connForm.port}
                  onChange={(e) => setConnForm({ ...connForm, port: Number(e.target.value) })}
                  placeholder="Port"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <input
                  value={connForm.database}
                  onChange={(e) => setConnForm({ ...connForm, database: e.target.value })}
                  placeholder="Database name"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <input
                  value={connForm.username}
                  onChange={(e) => setConnForm({ ...connForm, username: e.target.value })}
                  placeholder="Username"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <select
                  value={connForm.role}
                  onChange={(e) =>
                    setConnForm({
                      ...connForm,
                      role: e.target.value as 'source' | 'target' | 'both',
                    })
                  }
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="source">Role: Source</option>
                  <option value="target">Role: Target</option>
                  <option value="both">Role: Source / Target</option>
                </select>
                <select
                  value={connForm.ssl}
                  onChange={(e) =>
                    setConnForm({
                      ...connForm,
                      ssl: e.target.value as 'false' | 'true' | 'insecure',
                    })
                  }
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="false">SSL: Disabled</option>
                  <option value="true">SSL: Required (Verify CA)</option>
                  <option value="insecure">SSL: Encrypted (Skip CA Verify)</option>
                </select>
                <input
                  value={connForm.schema}
                  onChange={(e) => setConnForm({ ...connForm, schema: e.target.value })}
                  placeholder="Default schema (optional, e.g. public)"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <input
                  type="number"
                  value={connForm.connectTimeoutMs}
                  onChange={(e) =>
                    setConnForm({ ...connForm, connectTimeoutMs: Number(e.target.value) })
                  }
                  placeholder="Connect timeout (ms)"
                  title="Connect timeout (ms)"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <input
                  type="password"
                  value={connForm.password}
                  onChange={(e) => setConnForm({ ...connForm, password: e.target.value })}
                  placeholder="Password (encrypted AES-256-GCM)"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white sm:col-span-2"
                />
              </div>
              <div className="mt-4">
                <Button
                  variant="primary"
                  disabled={!apiOnline || !selectedProjectId}
                  onClick={() => void handleCreateConnection()}
                >
                  Save Encrypted Connection
                </Button>
              </div>
            </Card>

            <Card>
              <h2 className="mb-3 text-base font-semibold text-white">Configured Connections</h2>
              <div className="space-y-3">
                {connections.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    Add your Source DB and Target DB here, then click Test &amp; Inspect on each.
                  </p>
                ) : (
                  connections.map((c) => (
                    <div
                      key={c.id}
                      onClick={() => setSelectedDetailConnId(c.id)}
                      className={`cursor-pointer rounded-lg border p-3.5 transition ${
                        selectedDetailConn?.id === c.id
                          ? 'border-sky-500/50 bg-sky-500/10'
                          : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-white">{c.name}</span>
                          <Badge variant="info">{c.config.engine}</Badge>
                          <Badge variant="neutral">{c.role}</Badge>
                          {c.lastTestOk === true && <Badge variant="success">Connected</Badge>}
                          {c.lastTestOk === false && <Badge variant="danger">Test Failed</Badge>}
                          {c.lastInspectedAt && <Badge variant="success">Schema Ready</Badge>}
                        </div>
                        <div
                          className="flex flex-wrap gap-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Button
                            variant="secondary"
                            className="px-2.5 py-1 text-xs"
                            title="Ping DB, check credentials, measure latency & version"
                            onClick={async () => {
                              setSelectedDetailConnId(c.id);
                              const r = await apiClient.enqueueTestConnection(c.projectId, c.id);
                              await pollTaskUntilDone(r.taskId, `Test "${c.name}"`);
                            }}
                          >
                            Test
                          </Button>
                          <Button
                            variant="secondary"
                            className="px-2.5 py-1 text-xs"
                            title="Read tables, columns, PKs, FKs, unique constraints & indexes"
                            onClick={async () => {
                              setSelectedDetailConnId(c.id);
                              const r = await apiClient.enqueueInspectSchema(c.projectId, c.id);
                              await pollTaskUntilDone(r.taskId, `Inspect "${c.name}"`);
                            }}
                          >
                            Inspect
                          </Button>
                          {c.lastInspectedAt && (
                            <Button
                              variant="primary"
                              className="px-2.5 py-1 text-xs"
                              onClick={() => void handleViewInspectedSchema(c)}
                            >
                              <Eye className="h-3.5 w-3.5" />
                              View Schema
                            </Button>
                          )}
                        </div>
                      </div>
                      <div className="mt-1.5 font-mono text-xs text-slate-400">
                        {c.config.username}@{c.config.host}:{c.config.port}/{c.config.database}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </Card>
          </div>

          {/* Saved Connection Configuration & Diagnostics Detail Panel */}
          {selectedDetailConn && (
            <Card>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-white">
                      Saved Configuration: {selectedDetailConn.name}
                    </h2>
                    <Badge variant="info">{selectedDetailConn.config.engine}</Badge>
                    <Badge variant="neutral">role: {selectedDetailConn.role}</Badge>
                  </div>
                  <p className="mt-0.5 font-mono text-xs text-slate-500">
                    ID: {selectedDetailConn.id}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {selectedDetailConn.lastInspectedAt && (
                    <Button
                      variant="primary"
                      className="text-xs"
                      onClick={() => void handleViewInspectedSchema(selectedDetailConn)}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      View Inspected Schema
                    </Button>
                  )}
                  <Button
                    variant="danger"
                    className="text-xs"
                    onClick={() => void handleDeleteConnection(selectedDetailConn)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </Button>
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-3">
                {/* Connection Parameters */}
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5 text-xs">
                  <div className="mb-2 font-semibold uppercase tracking-wider text-slate-400">
                    Connection Parameters
                  </div>
                  <dl className="space-y-1.5 font-mono">
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Host</dt>
                      <dd className="text-slate-200">{selectedDetailConn.config.host}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Port</dt>
                      <dd className="text-slate-200">{selectedDetailConn.config.port}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Database</dt>
                      <dd className="text-emerald-300">{selectedDetailConn.config.database}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Schema Filter</dt>
                      <dd className="text-slate-200">
                        {selectedDetailConn.config.schema ?? '(all user schemas)'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Username</dt>
                      <dd className="text-slate-200">{selectedDetailConn.config.username}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Password</dt>
                      <dd className="text-amber-300">•••••••• (AES-256-GCM)</dd>
                    </div>
                  </dl>
                </div>

                {/* Security & Timeout Options */}
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5 text-xs">
                  <div className="mb-2 font-semibold uppercase tracking-wider text-slate-400">
                    Security &amp; Timeouts
                  </div>
                  <dl className="space-y-1.5 font-mono">
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">SSL / TLS</dt>
                      <dd className="text-slate-200">
                        {selectedDetailConn.config.ssl === true
                          ? 'Required (Verify CA)'
                          : typeof selectedDetailConn.config.ssl === 'object'
                            ? `Encrypted (rejectUnauthorized=${String(selectedDetailConn.config.ssl.rejectUnauthorized ?? true)})`
                            : 'Disabled'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Connect Timeout</dt>
                      <dd className="text-slate-200">
                        {selectedDetailConn.config.connectTimeoutMs ?? 10000} ms
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Query Timeout</dt>
                      <dd className="text-slate-200">
                        {selectedDetailConn.config.queryTimeoutMs ?? 30000} ms
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Created</dt>
                      <dd className="text-slate-300">
                        {new Date(selectedDetailConn.createdAt).toLocaleString()}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Last Inspected</dt>
                      <dd className="text-slate-300">
                        {selectedDetailConn.lastInspectedAt
                          ? new Date(selectedDetailConn.lastInspectedAt).toLocaleString()
                          : 'Never'}
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* Last Test Diagnostics */}
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5 text-xs">
                  <div className="mb-2 font-semibold uppercase tracking-wider text-slate-400">
                    Last Test Diagnostics
                  </div>
                  {selectedDetailConn.lastTestedAt ? (
                    <dl className="space-y-1.5 font-mono">
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">Status</dt>
                        <dd>
                          <Badge variant={selectedDetailConn.lastTestOk ? 'success' : 'danger'}>
                            {selectedDetailConn.lastTestOk ? 'OK' : 'FAILED'}
                          </Badge>
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">Tested At</dt>
                        <dd className="text-slate-300">
                          {new Date(selectedDetailConn.lastTestedAt).toLocaleString()}
                        </dd>
                      </div>
                      {selectedDetailConn.lastTestResult && (
                        <>
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-500">Latency</dt>
                            <dd className="text-sky-300">
                              {selectedDetailConn.lastTestResult.latencyMs} ms
                            </dd>
                          </div>
                          {selectedDetailConn.lastTestResult.serverVersion && (
                            <div className="pt-1">
                              <dt className="text-slate-500">Server Version</dt>
                              <dd className="mt-0.5 break-words text-[11px] text-slate-300">
                                {selectedDetailConn.lastTestResult.serverVersion}
                              </dd>
                            </div>
                          )}
                          {selectedDetailConn.lastTestResult.error && (
                            <div className="pt-1 text-rose-300">
                              [{selectedDetailConn.lastTestResult.error.code}]{' '}
                              {selectedDetailConn.lastTestResult.error.message}
                            </div>
                          )}
                        </>
                      )}
                    </dl>
                  ) : (
                    <p className="text-slate-400">
                      Belum pernah ditest. Klik <strong>Test</strong> untuk cek koneksi, latency,
                      dan versi server database.
                    </p>
                  )}
                </div>
              </div>
            </Card>
          )}

          {/* Inspected Schema Viewer */}
          {viewedSchema && (
            <Card>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <h2 className="text-base font-semibold text-white">
                    Inspected Schema: {viewedConnName} ({viewedSchema.databaseName})
                  </h2>
                  <p className="font-mono text-xs text-slate-400">
                    {viewedSchema.engine} · {viewedSchema.tables.length} tables · inspected{' '}
                    {new Date(viewedSchema.inspectedAt).toLocaleString()}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  className="text-xs"
                  onClick={() => {
                    setViewedSchema(null);
                    setViewedConnName(null);
                  }}
                >
                  Close Viewer
                </Button>
              </div>

              {viewedSchema.tables.length === 0 ? (
                <p className="text-xs text-amber-300">
                  No user tables found in this database.
                </p>
              ) : (
                <div className="grid gap-4 md:grid-cols-2">
                  {viewedSchema.tables.map((t) => (
                    <div
                      key={`${t.schema}.${t.name}`}
                      className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5"
                    >
                      <div className="mb-2 flex items-center justify-between">
                        <span className="font-mono text-sm font-semibold text-sky-300">
                          {t.schema}.{t.name}
                        </span>
                        <div className="flex gap-1.5">
                          <Badge variant="neutral">{t.columns.length} cols</Badge>
                          {t.foreignKeys.length > 0 && (
                            <Badge variant="warning">{t.foreignKeys.length} FK</Badge>
                          )}
                        </div>
                      </div>
                      <ul className="space-y-1 font-mono text-xs">
                        {t.columns.map((col) => {
                          const isPk = t.primaryKey?.columns.includes(col.name);
                          return (
                            <li
                              key={col.name}
                              className="flex items-center justify-between border-b border-slate-900 py-1 text-slate-300"
                            >
                              <span className="flex items-center gap-1.5">
                                {isPk && <KeyRound className="h-3 w-3 text-amber-400" />}
                                <span>{col.name}</span>
                                {!col.nullable && (
                                  <span className="text-[10px] text-rose-400">NOT NULL</span>
                                )}
                              </span>
                              <span className="text-slate-400">
                                {col.normalizedType}{' '}
                                <span className="text-slate-600">({col.rawType})</span>
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                      {t.foreignKeys.length > 0 && (
                        <div className="mt-2 border-t border-slate-800 pt-2 font-mono text-[11px] text-amber-300">
                          {t.foreignKeys.map((fk) => (
                            <div key={fk.name}>
                              FK {fk.columns.join(',')} → {fk.referencedTable}(
                              {fk.referencedColumns.join(',')})
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {/* TAB 3: CLONE DATABASE (SCHEMA ONLY OR SCHEMA + EXISTING DATA) */}
      {activeTab === 'clone' && (
        <div className="space-y-6">
          <Card>
            <div className="mb-4 border-b border-slate-800 pb-3">
              <h2 className="text-base font-semibold text-white">
                Clone Database — Table Only atau Schema + Existing Data
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Otomatis generate DDL target dari schema Source yang sudah di-inspect. Pilih{' '}
                <strong>Table / Schema Only</strong> untuk menyalin struktur tabel saja, atau{' '}
                <strong>Schema + Existing Data</strong> untuk membuat tabel sekaligus menyalin
                seluruh data per-batch dengan validasi pasca-clone.
              </p>
            </div>

            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  Source Connection (Inspected)
                </label>
                <select
                  value={cloneSourceConnId}
                  onChange={(e) => void handleLoadCloneSourceTables(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="">-- Select Source --</option>
                  {inspectedConnections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.config.engine}/{c.config.database})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-400">Target Connection</label>
                <select
                  value={cloneTargetConnId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setCloneTargetConnId(id);
                    setCloneDdlPreview(null);
                    const tgt = connections.find((c) => c.id === id);
                    if (tgt) {
                      setCloneTargetSchema(
                        tgt.config.engine === 'postgres' ? 'public' : tgt.config.database,
                      );
                    }
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="">-- Select Target --</option>
                  {connections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.config.engine}/{c.config.database})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-400">Clone Mode</label>
                <select
                  value={cloneMode}
                  onChange={(e) => setCloneMode(e.target.value as CloneMode)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="schema_only">Table / Schema Only (0 data)</option>
                  <option value="schema_and_data">Schema + Existing Data</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  Target Schema / Database
                </label>
                <input
                  value={cloneTargetSchema}
                  onChange={(e) => setCloneTargetSchema(e.target.value)}
                  placeholder="public"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white"
                />
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-5 text-xs text-slate-300">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={cloneIncludeFks}
                  onChange={(e) => setCloneIncludeFks(e.target.checked)}
                />
                Include Foreign Keys
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={cloneIncludeIndexes}
                  onChange={(e) => setCloneIncludeIndexes(e.target.checked)}
                />
                Include Indexes
              </label>
              {cloneMode === 'schema_and_data' && (
                <label className="flex items-center gap-2">
                  <span>Batch Size:</span>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={cloneBatchSize}
                    onChange={(e) => setCloneBatchSize(Math.max(1, Number(e.target.value) || 500))}
                    className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-white"
                  />
                </label>
              )}
            </div>

            {/* Table Selector */}
            {cloneSourceTables.length > 0 && (
              <div className="mt-5 border-t border-slate-800 pt-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-300">
                    Tables to Clone ({cloneSelectedTables.length} / {cloneSourceTables.length})
                  </span>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      className="px-2.5 py-1 text-xs"
                      onClick={() => setCloneSelectedTables([...cloneSourceTables])}
                    >
                      Select All
                    </Button>
                    <Button
                      variant="secondary"
                      className="px-2.5 py-1 text-xs"
                      onClick={() => setCloneSelectedTables([])}
                    >
                      Clear
                    </Button>
                  </div>
                </div>
                <div className="grid max-h-52 gap-2 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/70 p-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                  {cloneSourceTables.map((tableName) => {
                    const checked = cloneSelectedTables.includes(tableName);
                    return (
                      <label
                        key={tableName}
                        className="flex cursor-pointer items-center gap-2 truncate font-mono text-xs text-slate-200"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setCloneSelectedTables((prev) =>
                              checked ? prev.filter((t) => t !== tableName) : [...prev, tableName],
                            )
                          }
                        />
                        <span className="truncate">{tableName}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Button
                variant="primary"
                disabled={
                  !cloneSourceConnId || !cloneTargetConnId || cloneSelectedTables.length === 0
                }
                onClick={() => void handlePreviewClone()}
              >
                <Eye className="h-4 w-4" />
                Generate &amp; Preview Target DDL
              </Button>
            </div>
          </Card>

          {/* Generated DDL Preview + Execution Approval */}
          {cloneDdlPreview && (
            <Card>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Generated DDL Preview ({cloneDdlPreview.targetEngine} →{' '}
                    {cloneDdlPreview.targetSchema})
                  </h3>
                  <p className="font-mono text-xs text-slate-400">
                    {cloneDdlPreview.tablesIncluded.length} table(s) ·{' '}
                    {cloneDdlPreview.preDataStatements.length} pre-data DDL ·{' '}
                    {cloneDdlPreview.postDataForeignKeyStatements.length} FK constraints
                  </p>
                </div>
                <Badge variant={cloneMode === 'schema_only' ? 'info' : 'warning'}>
                  {cloneMode === 'schema_only' ? 'Table Only' : 'Schema + Existing Data'}
                </Badge>
              </div>

              {cloneDdlPreview.warnings.length > 0 && (
                <ul className="mb-3 space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                  {cloneDdlPreview.warnings.map((w, i) => (
                    <li key={i}>⚠ {w}</li>
                  ))}
                </ul>
              )}

              <pre className="mb-4 max-h-80 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-emerald-300">
                {cloneDdlPreview.allStatements.join('\n\n')}
              </pre>

              <label className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <input
                  type="checkbox"
                  checked={cloneConfirm}
                  onChange={(e) => setCloneConfirm(e.target.checked)}
                />
                Saya menyetujui eksekusi DDL
                {cloneMode === 'schema_and_data' ? ' dan penyalinan data eksisting' : ' saja'} ke
                database target yang dipilih.
              </label>

              <Button
                variant={cloneMode === 'schema_and_data' ? 'danger' : 'primary'}
                disabled={!cloneConfirm || cloneRunning}
                onClick={() => void handleRunClone()}
              >
                <Play className="h-4 w-4" />
                {cloneRunning
                  ? 'Running Clone on Local Agent...'
                  : cloneMode === 'schema_only'
                    ? 'Execute Clone (Table Only)'
                    : 'Execute Clone (Schema + Existing Data)'}
              </Button>
            </Card>
          )}
        </div>
      )}

      {/* TAB 4: INTERACTIVE SCHEMA MAPPER & PLAN PREVIEW */}
      {activeTab === 'mapper' && (
        <div className="space-y-6">
          {/* Source & Target Picker Bar */}
          <Card>
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="mb-1 block text-xs text-slate-400">Source Connection</label>
                  <select
                    value={sourceConnId}
                    onChange={(e) => setSourceConnId(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  >
                    <option value="">-- Select Inspected Source --</option>
                    {inspectedConnections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.config.engine}/{c.config.database})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs text-slate-400">Target Connection</label>
                  <select
                    value={targetConnId}
                    onChange={(e) => setTargetConnId(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  >
                    <option value="">-- Select Inspected Target --</option>
                    {inspectedConnections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.config.engine}/{c.config.database})
                      </option>
                    ))}
                  </select>
                </div>

                <Button
                  variant="primary"
                  disabled={!sourceConnId || !targetConnId}
                  onClick={() => void handleLoadLiveSchemas()}
                >
                  Load Live Schemas &amp; Auto-Map
                </Button>
              </div>

              <div className="flex items-center gap-2">
                <Badge variant={schemaMode === 'live' ? 'success' : 'info'}>
                  Mode: {schemaMode === 'live' ? 'Live Databases' : 'Built-in Sample'}
                </Badge>
                <Button variant="secondary" className="text-xs" onClick={handleLoadSampleSchemas}>
                  Load Sample Demo
                </Button>
              </div>
            </div>
          </Card>

          {/* Summary Strip */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <div className="text-xs uppercase tracking-wider text-slate-400">Plan Validity</div>
              <div className="mt-2 flex items-center gap-2">
                {plan.canExecute ? (
                  <>
                    <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                    <span className="text-lg font-semibold text-emerald-300">Ready</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="h-5 w-5 text-rose-400" />
                    <span className="text-lg font-semibold text-rose-300">
                      Blocked ({plan.blockingErrors.length})
                    </span>
                  </>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {preview.summary.mappedTables} mapped tables · {preview.summary.totalMappedColumns}{' '}
                columns · {plan.warnings.length} warning(s)
              </p>
            </Card>

            <Card>
              <div className="text-xs uppercase tracking-wider text-slate-400">
                Safe FK Execution Order
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-xs text-sky-300">
                {plan.steps.length === 0 ? (
                  <span className="text-slate-500">No active tables</span>
                ) : (
                  plan.steps.map((step, idx) => (
                    <span key={step.targetTable} className="inline-flex items-center gap-1">
                      {idx > 0 && <ArrowRight className="h-3 w-3 text-slate-500" />}
                      <span className="rounded bg-slate-800 px-2 py-0.5">{step.sourceTable}</span>
                    </span>
                  ))
                )}
              </div>
              <p className="mt-2 text-xs text-slate-400">
                Auto-sorted via Kahn&apos;s topological graph
              </p>
            </Card>

            <Card>
              <div className="text-xs uppercase tracking-wider text-slate-400">Execution Mode</div>
              <div className="mt-2 flex items-center gap-2">
                <select
                  value={executionMode}
                  onChange={(e) => {
                    setExecutionMode(e.target.value as MigrationExecutionMode);
                    setConfirmExecute(false);
                  }}
                  className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-white"
                >
                  <option value="dry-run">dry-run (Default Safe)</option>
                  <option value="execute">execute (Writes Target DB)</option>
                </select>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={batchSize}
                  onChange={(e) => setBatchSize(Math.max(1, Number(e.target.value) || 500))}
                  className="w-24 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-sm text-white"
                  title="Batch size"
                />
              </div>
              <p className="mt-1.5 text-xs text-slate-400">Keyset bounded pagination</p>
            </Card>

            <Card>
              <div className="text-xs uppercase tracking-wider text-slate-400">Schemas Loaded</div>
              <div className="mt-2 flex items-center gap-2 font-mono text-xs text-slate-200">
                <Badge variant="info">{sourceSchema.engine}</Badge>
                <ArrowRight className="h-3 w-3 text-slate-500" />
                <Badge variant="success">{targetSchema.engine}</Badge>
              </div>
              <p className="mt-2 truncate font-mono text-xs text-slate-400">
                {sourceSchema.databaseName} → {targetSchema.databaseName}
              </p>
            </Card>
          </div>

          {/* Interactive Table Mapping Cards */}
          <div className="space-y-4">
            {mapping.tables.length === 0 ? (
              <Card>
                <p className="text-sm text-amber-300">
                  No matching tables were auto-mapped between &quot;{sourceSchema.databaseName}&quot;
                  and &quot;{targetSchema.databaseName}&quot;. Make sure target tables exist first.
                </p>
              </Card>
            ) : (
              mapping.tables.map((tableRule, tableIdx) => {
                const tPreview = preview.tablePreviews.find(
                  (tp) =>
                    tp.sourceTable === `${tableRule.sourceSchema}.${tableRule.sourceTable}`,
                );
                const planStep = plan.steps.find(
                  (s) => s.sourceTable === tableRule.sourceTable,
                );

                return (
                  <Card
                    key={`${tableRule.sourceSchema}.${tableRule.sourceTable}`}
                    className={tableRule.ignore ? 'opacity-50' : ''}
                  >
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Layers className="h-4 w-4 text-sky-400" />
                        <span className="font-mono text-sm font-semibold text-white">
                          {tableRule.sourceSchema}.{tableRule.sourceTable}
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 text-slate-500" />
                        <span className="font-mono text-sm font-semibold text-emerald-300">
                          {tableRule.targetSchema}.{tableRule.targetTable}
                        </span>
                        {planStep && <Badge variant="info">Order #{planStep.order}</Badge>}
                        {tPreview?.primaryKeyTransformationRequired && (
                          <Badge variant="warning">ID Registry Required</Badge>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-slate-400">Merge:</span>
                        <select
                          value={tableRule.mergePolicy?.strategy ?? 'none'}
                          onChange={(e) =>
                            updateTableMerge(tableIdx, {
                              strategy: e.target.value as MergeMatchingStrategy,
                            })
                          }
                          className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-200"
                        >
                          {MERGE_STRATEGIES.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>

                        {tableRule.mergePolicy && tableRule.mergePolicy.strategy !== 'none' && (
                          <select
                            value={tableRule.mergePolicy.conflictPolicy ?? 'preserve_destination'}
                            onChange={(e) =>
                              updateTableMerge(tableIdx, {
                                conflictPolicy: e.target.value as ConflictResolutionPolicy,
                              })
                            }
                            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-emerald-300"
                          >
                            {CONFLICT_POLICIES.map((p) => (
                              <option key={p} value={p}>
                                {p}
                              </option>
                            ))}
                          </select>
                        )}

                        <Button
                          variant="ghost"
                          className="px-2 py-1 text-xs"
                          onClick={() => toggleIgnoreTable(tableIdx)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {tableRule.ignore ? 'Include' : 'Ignore'}
                        </Button>
                      </div>
                    </div>

                    {!tableRule.ignore && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="border-b border-slate-800 text-slate-400">
                              <th className="pb-2 pr-4">Source Column(s)</th>
                              <th className="pb-2 pr-4">Target Column</th>
                              <th className="pb-2 pr-4">Kind</th>
                              <th className="pb-2 pr-4">Transformation</th>
                              <th className="pb-2">Compatibility</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/70">
                            {tableRule.columnMappings.map((colRule, colIdx) => {
                              const cPrev = tPreview?.columns.find(
                                (cp) => cp.targetColumn === colRule.targetColumn,
                              );
                              const status = cPrev?.compatibility.status ?? 'compatible';
                              const variant =
                                status === 'compatible' || status === 'widening'
                                  ? 'success'
                                  : status === 'lossy'
                                    ? 'warning'
                                    : 'danger';

                              return (
                                <tr key={colRule.targetColumn}>
                                  <td className="py-2.5 pr-4 font-mono text-slate-200">
                                    {colRule.sourceColumns.join(' + ') || '(generated)'}
                                  </td>
                                  <td className="py-2.5 pr-4 font-mono text-emerald-300">
                                    {colRule.targetColumn}
                                  </td>
                                  <td className="py-2.5 pr-4">
                                    <Badge variant="neutral">{cPrev?.kind ?? 'one_to_one'}</Badge>
                                  </td>
                                  <td className="py-2.5 pr-4">
                                    <select
                                      value={colRule.transformation?.type ?? 'identity'}
                                      onChange={(e) =>
                                        updateColumnTransform(
                                          tableIdx,
                                          colIdx,
                                          e.target.value as TransformationType,
                                        )
                                      }
                                      className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-sky-300"
                                    >
                                      {TRANSFORM_OPTIONS.map((opt) => (
                                        <option key={opt} value={opt}>
                                          {opt}
                                        </option>
                                      ))}
                                    </select>
                                  </td>
                                  <td className="py-2.5">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <Badge variant={variant}>{status}</Badge>
                                      <span className="text-slate-400">
                                        {cPrev?.compatibility.reason}
                                      </span>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </Card>
                );
              })
            )}
          </div>

          {/* Issues & Live Dispatch Gate */}
          <Card>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">
                Validation &amp; Execution Guardrails
              </h2>
              <Badge variant={plan.canExecute ? 'success' : 'danger'}>
                {plan.canExecute
                  ? '0 Blocking Errors'
                  : `${plan.blockingErrors.length} Blocking Error(s)`}
              </Badge>
            </div>

            {preview.issues.length === 0 ? (
              <p className="mb-4 text-xs text-emerald-300">
                All schema mappings, types, and foreign key dependencies validated cleanly.
              </p>
            ) : (
              <ul className="mb-4 space-y-2 text-xs">
                {preview.issues.map((issue, idx) => (
                  <li
                    key={`${issue.code}-${idx}`}
                    className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2"
                  >
                    <Badge
                      variant={
                        issue.severity === 'error'
                          ? 'danger'
                          : issue.severity === 'warning'
                            ? 'warning'
                            : 'info'
                      }
                    >
                      {issue.code}
                    </Badge>
                    <span className="text-slate-300">{issue.message}</span>
                  </li>
                ))}
              </ul>
            )}

            <div className="mb-3">
              <label className="mb-1 block text-xs text-slate-400">Migration Run Name</label>
              <input
                value={migrationName}
                onChange={(e) => setMigrationName(e.target.value)}
                className="w-full max-w-md rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>

            {executionMode === 'execute' && (
              <label className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <input
                  type="checkbox"
                  checked={confirmExecute}
                  onChange={(e) => setConfirmExecute(e.target.checked)}
                />
                I confirm this execution writes to the target database and I have reviewed the
                dry-run preview.
              </label>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant={executionMode === 'execute' ? 'danger' : 'primary'}
                disabled={
                  dispatching ||
                  !plan.canExecute ||
                  (executionMode === 'execute' && !confirmExecute)
                }
                onClick={() => void handleDispatchMigration()}
              >
                <Play className="h-4 w-4" />
                {dispatching
                  ? 'Dispatching to Agent...'
                  : executionMode === 'dry-run'
                    ? 'Dispatch Dry-Run to Agent'
                    : 'Approve & Dispatch Execute'}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* TAB 4: MIGRATION RUNS, REPORTS & AUDIT LOGS */}
      {activeTab === 'runs' && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <h2 className="mb-3 text-base font-semibold text-white">Migration Runs</h2>
              {runs.length === 0 ? (
                <p className="text-xs text-slate-400">
                  No migration runs yet. Go to Tab 3, load 2 inspected connections, and click
                  &quot;Dispatch Dry-Run to Agent&quot;.
                </p>
              ) : (
                <div className="space-y-2">
                  {runs.map((r) => (
                    <div
                      key={r.id}
                      onClick={() => setSelectedRunId(r.id)}
                      className={`cursor-pointer rounded-lg border p-3 text-xs transition ${
                        selectedRun?.id === r.id
                          ? 'border-sky-500/50 bg-sky-500/10'
                          : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-white">{r.name}</span>
                        <Badge
                          variant={
                            r.report?.verdict === 'SUCCESS' ||
                            r.report?.verdict === 'DRY_RUN_PASSED'
                              ? 'success'
                              : r.status === 'failed' || r.report?.verdict === 'VALIDATION_FAILED'
                                ? 'danger'
                                : 'info'
                          }
                        >
                          {r.report?.verdict ?? r.status}
                        </Badge>
                      </div>
                      <div className="mt-1 font-mono text-slate-400">
                        mode={r.mode} · batch={r.batchSize}
                        {r.report &&
                          ` · read=${r.report.execution.totals.rowsRead} · written=${r.report.execution.totals.rowsWritten} · failed=${r.report.execution.totals.rowsFailed}`}
                      </div>
                      {r.error && <div className="mt-1 text-rose-300">{r.error}</div>}
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card>
              <h2 className="mb-3 text-base font-semibold text-white">Security &amp; Audit Logs</h2>
              {auditLogs.length === 0 ? (
                <p className="text-xs text-slate-400">No audit events recorded yet.</p>
              ) : (
                <div className="max-h-96 space-y-2 overflow-y-auto">
                  {auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <Badge variant="neutral">{log.action}</Badge>
                        <span className="font-mono text-slate-500">
                          {new Date(log.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <div className="mt-1 font-mono text-slate-400">
                        actor={log.actor} · {log.resourceType}:{log.resourceId ?? '-'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>

          {/* Detailed Migration Report Panel */}
          {selectedRun?.report && (
            <Card>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <h2 className="text-base font-semibold text-white">
                    Migration Report: {selectedRun.name}
                  </h2>
                  <p className="font-mono text-xs text-slate-400">
                    mode={selectedRun.report.mode} · duration=
                    {selectedRun.report.execution.durationMs}ms · verdict=
                    {selectedRun.report.verdict}
                  </p>
                </div>
                <Badge
                  variant={
                    selectedRun.report.verdict === 'SUCCESS' ||
                    selectedRun.report.verdict === 'DRY_RUN_PASSED'
                      ? 'success'
                      : 'danger'
                  }
                >
                  {selectedRun.report.verdict}
                </Badge>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left font-mono text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="pb-2 pr-4">Source → Target</th>
                      <th className="pb-2 pr-3">Status</th>
                      <th className="pb-2 pr-3">Read</th>
                      <th className="pb-2 pr-3">Inserted</th>
                      <th className="pb-2 pr-3">Matched</th>
                      <th className="pb-2 pr-3">Updated</th>
                      <th className="pb-2 pr-3">Skipped</th>
                      <th className="pb-2">Failed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-slate-200">
                    {selectedRun.report.execution.tables.map((t) => (
                      <tr key={t.targetTable}>
                        <td className="py-2 pr-4">
                          {t.sourceTable} → {t.targetTable}
                        </td>
                        <td className="py-2 pr-3">{t.status}</td>
                        <td className="py-2 pr-3">{t.rowsRead}</td>
                        <td className="py-2 pr-3">{t.rowsInserted ?? t.rowsWritten}</td>
                        <td className="py-2 pr-3">{t.rowsMatched ?? 0}</td>
                        <td className="py-2 pr-3">{t.rowsUpdated ?? 0}</td>
                        <td className="py-2 pr-3">{t.rowsSkipped ?? 0}</td>
                        <td className="py-2 text-rose-300">{t.rowsFailed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Dry-Run Sample Rows */}
              {selectedRun.report.execution.tables.some((t) => t.sampleRows?.length) && (
                <div className="mt-4 border-t border-slate-800 pt-4">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Dry-Run Sample Transformed Rows
                  </h3>
                  <pre className="max-h-64 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-xs text-emerald-300">
                    {JSON.stringify(
                      selectedRun.report.execution.tables.map((t) => ({
                        table: t.targetTable,
                        samples: t.sampleRows,
                      })),
                      null,
                      2,
                    )}
                  </pre>
                </div>
              )}

              {/* Post-Migration Validation Results */}
              {selectedRun.report.validation && (
                <div className="mt-4 border-t border-slate-800 pt-4">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Post-Migration Validation ({selectedRun.report.validation.passed ? 'PASSED' : 'FAILED'})
                  </h3>
                  {selectedRun.report.validation.issues.length === 0 ? (
                    <p className="text-xs text-emerald-300">
                      0 orphan FKs, 0 duplicate groups, 0 NULL violations, row counts reconciled.
                    </p>
                  ) : (
                    <ul className="space-y-1.5 text-xs text-rose-300">
                      {selectedRun.report.validation.issues.map((i, idx) => (
                        <li key={idx}>
                          [{i.code}] {i.table}: {i.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
