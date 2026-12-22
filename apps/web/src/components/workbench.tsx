'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Database,
  GitBranch,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type {
  AgentSummaryDto,
  AuditLogDto,
  ConflictResolutionPolicy,
  ConnectionSummaryDto,
  DatabaseEngine,
  MappingPreview,
  MergeMatchingStrategy,
  MigrationExecutionMode,
  MigrationPlan,
  MigrationRunDto,
  ProjectDto,
  SchemaMappingConfig,
  TransformationType,
} from '@databridge/contracts';
import { buildMigrationPlan } from '@databridge/migration-planner';
import { previewSchemaMapping } from '@databridge/schema-engine';
import { API_BASE_URL, apiClient } from '@/lib/api-client';
import {
  SAMPLE_MAPPING,
  SAMPLE_MYSQL_SOURCE,
  SAMPLE_POSTGRES_TARGET,
} from '@/lib/sample-schemas';
import { Badge, Button, Card } from './ui';

type TabKey = 'overview' | 'connections' | 'mapper' | 'runs';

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
  const [activeTab, setActiveTab] = useState<TabKey>('mapper');
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [connections, setConnections] = useState<ConnectionSummaryDto[]>([]);
  const [agents, setAgents] = useState<AgentSummaryDto[]>([]);
  const [runs, setRuns] = useState<MigrationRunDto[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDto[]>([]);
  const [statusMessage, setStatusMessage] = useState<string>('');

  // Project / Agent / Connection forms
  const [newProjectName, setNewProjectName] = useState('');
  const [newAgentName, setNewAgentName] = useState('');
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [connForm, setConnForm] = useState({
    name: '',
    role: 'source' as 'source' | 'target' | 'both',
    engine: 'postgres' as DatabaseEngine,
    host: '127.0.0.1',
    port: 5433,
    database: 'databridge_source',
    username: 'databridge',
    password: '',
  });

  // Schema Mapper & Plan Preview state (loaded with realistic MySQL -> Postgres 3-tier sample)
  const [mapping, setMapping] = useState<SchemaMappingConfig>(SAMPLE_MAPPING);
  const [executionMode, setExecutionMode] = useState<MigrationExecutionMode>('dry-run');
  const [batchSize, setBatchSize] = useState<number>(500);
  const [confirmExecute, setConfirmExecute] = useState<boolean>(false);

  const localEvaluation = useMemo<{ preview: MappingPreview; plan: MigrationPlan }>(() => {
    const preview = previewSchemaMapping(SAMPLE_MYSQL_SOURCE, SAMPLE_POSTGRES_TARGET, mapping);
    const plan = buildMigrationPlan(SAMPLE_MYSQL_SOURCE, SAMPLE_POSTGRES_TARGET, mapping, {
      mode: executionMode,
      batchSize,
    });
    return { preview, plan };
  }, [mapping, executionMode, batchSize]);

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

  async function handleCreateProject() {
    if (!newProjectName.trim()) return;
    try {
      const created = await apiClient.createProject({ name: newProjectName.trim() });
      setNewProjectName('');
      setSelectedProjectId(created.id);
      setStatusMessage(`Project "${created.name}" created.`);
      await refreshControlPlane();
    } catch (error) {
      setStatusMessage(`Failed to create project: ${error instanceof Error ? error.message : String(error)}`);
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
      setStatusMessage(`Failed to register agent: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function handleCreateConnection() {
    if (!selectedProjectId || !connForm.name.trim()) return;
    try {
      await apiClient.createConnection(selectedProjectId, {
        name: connForm.name.trim(),
        role: connForm.role,
        config: {
          engine: connForm.engine,
          host: connForm.host,
          port: Number(connForm.port),
          database: connForm.database,
          username: connForm.username,
          password: connForm.password,
        },
      });
      setConnForm((prev) => ({ ...prev, name: '', password: '' }));
      setStatusMessage('Encrypted connection saved.');
      await refreshControlPlane();
    } catch (error) {
      setStatusMessage(`Connection error: ${error instanceof Error ? error.message : String(error)}`);
    }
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

  const { preview, plan } = localEvaluation;

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      {/* Top Bar */}
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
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

        <div className="flex flex-wrap items-center gap-3">
          <Badge variant={apiOnline ? 'success' : apiOnline === false ? 'warning' : 'neutral'}>
            <Activity className="h-3 w-3" />
            {apiOnline
              ? `API Connected (${API_BASE_URL})`
              : apiOnline === false
                ? 'API Offline — Local Engine Preview Active'
                : 'Checking API...'}
          </Badge>
          <Button variant="secondary" onClick={() => void refreshControlPlane()}>
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        </div>
      </header>

      {statusMessage && (
        <div className="mb-4 flex items-center justify-between rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-2.5 text-sm text-sky-200">
          <span>{statusMessage}</span>
          <button
            className="text-xs text-sky-300 underline"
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
            ['mapper', 'Schema Mapper & Plan Preview', GitBranch],
            ['overview', 'Projects & Local Agents', Server],
            ['connections', 'Database Connections', Database],
            ['runs', 'Migration Runs & Audit Logs', ShieldCheck],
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

      {/* TAB 1: INTERACTIVE SCHEMA MAPPER & PLAN PREVIEW */}
      {activeTab === 'mapper' && (
        <div className="space-y-6">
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
                {plan.steps.map((step, idx) => (
                  <span key={step.targetTable} className="inline-flex items-center gap-1">
                    {idx > 0 && <ArrowRight className="h-3 w-3 text-slate-500" />}
                    <span className="rounded bg-slate-800 px-2 py-0.5">{step.sourceTable}</span>
                  </span>
                ))}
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
              <div className="text-xs uppercase tracking-wider text-slate-400">Scenario</div>
              <div className="mt-2 flex items-center gap-2 font-mono text-xs text-slate-200">
                <Badge variant="info">MySQL 8.4</Badge>
                <ArrowRight className="h-3 w-3 text-slate-500" />
                <Badge variant="success">PostgreSQL 16</Badge>
              </div>
              <p className="mt-2 text-xs text-slate-400">
                INT SERIAL → UUID + Email Merge + 3-Tier FK
              </p>
            </Card>
          </div>

          {/* Interactive Table Mapping Cards */}
          <div className="space-y-4">
            {mapping.tables.map((tableRule, tableIdx) => {
              const tPreview = preview.tablePreviews.find(
                (tp) =>
                  tp.sourceTable === `${tableRule.sourceSchema}.${tableRule.sourceTable}`,
              );
              const planStep = plan.steps.find(
                (s) => s.sourceTable === tableRule.sourceTable,
              );

              return (
                <Card key={`${tableRule.sourceSchema}.${tableRule.sourceTable}`}>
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
                      {planStep && (
                        <Badge variant="info">Order #{planStep.order}</Badge>
                      )}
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
                    </div>
                  </div>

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
                </Card>
              );
            })}
          </div>

          {/* Issues & Safety Gate */}
          <Card>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">
                Validation &amp; Execution Guardrails
              </h2>
              <Badge variant={plan.canExecute ? 'success' : 'danger'}>
                {plan.canExecute ? '0 Blocking Errors' : `${plan.blockingErrors.length} Blocking Error(s)`}
              </Badge>
            </div>

            {preview.issues.length === 0 ? (
              <p className="text-xs text-emerald-300">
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

            {executionMode === 'execute' && (
              <label className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <input
                  type="checkbox"
                  checked={confirmExecute}
                  onChange={(e) => setConfirmExecute(e.target.checked)}
                />
                I confirm this execution writes to the target database and I have reviewed the dry-run
                preview.
              </label>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant={executionMode === 'execute' ? 'danger' : 'primary'}
                disabled={!plan.canExecute || (executionMode === 'execute' && !confirmExecute)}
                onClick={() =>
                  setStatusMessage(
                    `Plan ${plan.planId.slice(0, 8)} (${executionMode}, batch=${plan.batchSize}, order=${plan.steps.map((s) => s.sourceTable).join(' -> ')}) validated cleanly. Connect source & target in the Connections tab with a running Local Agent to dispatch execution.`,
                  )
                }
              >
                <Play className="h-4 w-4" />
                {executionMode === 'dry-run' ? 'Validate & Queue Dry-Run' : 'Approve & Queue Execute'}
              </Button>
              <Button variant="secondary" onClick={() => setMapping(SAMPLE_MAPPING)}>
                Reset Sample Mapping
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* TAB 2: PROJECTS & LOCAL AGENTS */}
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
                  No projects yet. Start <code>apps/api</code> on port 4000 and create a project.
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
                    <div className="font-medium text-white">{p.name}</div>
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
                placeholder="Agent name (e.g. prod-vpc-agent-01)"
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
                  Run locally: <code>DATABRIDGE_AGENT_TOKEN=&lt;token&gt; pnpm --filter @databridge/agent start worker --api-url {API_BASE_URL}</code>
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
                    <Badge variant={a.status === 'online' ? 'success' : 'neutral'}>
                      {a.status}
                    </Badge>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      )}

      {/* TAB 3: CONNECTIONS */}
      {activeTab === 'connections' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <h2 className="mb-3 text-base font-semibold text-white">
              Add Encrypted Database Connection
            </h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                value={connForm.name}
                onChange={(e) => setConnForm({ ...connForm, name: e.target.value })}
                placeholder="Connection label"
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
                placeholder="Host"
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
            <div className="space-y-2.5">
              {connections.length === 0 ? (
                <p className="text-xs text-slate-400">
                  No connections in selected project yet.
                </p>
              ) : (
                connections.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="font-medium text-white">{c.name}</span>{' '}
                        <Badge variant="info">{c.config.engine}</Badge>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          variant="secondary"
                          className="px-2.5 py-1 text-xs"
                          onClick={async () => {
                            const r = await apiClient.enqueueTestConnection(c.projectId, c.id);
                            setStatusMessage(`Queued TEST_CONNECTION task ${r.taskId}`);
                          }}
                        >
                          Test
                        </Button>
                        <Button
                          variant="secondary"
                          className="px-2.5 py-1 text-xs"
                          onClick={async () => {
                            const r = await apiClient.enqueueInspectSchema(c.projectId, c.id);
                            setStatusMessage(`Queued INSPECT_SCHEMA task ${r.taskId}`);
                          }}
                        >
                          Inspect
                        </Button>
                      </div>
                    </div>
                    <div className="mt-1 font-mono text-xs text-slate-400">
                      {c.config.username}@{c.config.host}:{c.config.port}/{c.config.database}
                    </div>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      )}

      {/* TAB 4: MIGRATION RUNS & AUDIT LOGS */}
      {activeTab === 'runs' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <h2 className="mb-3 text-base font-semibold text-white">Migration Runs</h2>
            {runs.length === 0 ? (
              <p className="text-xs text-slate-400">No migration runs recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {runs.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-white">{r.name}</span>
                      <Badge
                        variant={
                          r.status === 'completed'
                            ? 'success'
                            : r.status === 'failed'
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
      )}
    </div>
  );
}
