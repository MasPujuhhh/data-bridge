'use client';

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  Loader2,
  Play,
  Sparkles,
  Table2,
} from 'lucide-react';
import type {
  ConflictResolutionPolicy,
  ConnectionSummaryDto,
  MergeMatchingStrategy,
  MigrationExecutionMode,
  NormalizedSchema,
  SchemaMappingConfig,
  TransformationType,
} from '@databridge/contracts';
import { buildMigrationPlan } from '@databridge/migration-planner';
import { generateDefaultMapping, previewSchemaMapping } from '@databridge/schema-engine';
import { apiClient } from '@/lib/api-client';
import {
  SAMPLE_MAPPING,
  SAMPLE_MYSQL_SOURCE,
  SAMPLE_POSTGRES_TARGET,
} from '@/lib/sample-schemas';
import { Badge, Button, Input, Select } from './ui';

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

interface MapperViewProps {
  projectId: string;
  connections: ConnectionSummaryDto[];
  onLoadSchema: (connId: string) => Promise<NormalizedSchema | null>;
  onMigrationDispatched: (message: string) => Promise<void>;
}

export function MapperView({
  projectId,
  connections,
  onLoadSchema,
  onMigrationDispatched,
}: MapperViewProps) {
  const [modeSource, setModeSource] = useState<'live' | 'sample'>('live');
  const [sourceConnId, setSourceConnId] = useState('');
  const [targetConnId, setTargetConnId] = useState('');

  const [sourceSchema, setSourceSchema] = useState<NormalizedSchema | null>(null);
  const [targetSchema, setTargetSchema] = useState<NormalizedSchema | null>(null);
  const [mapping, setMapping] = useState<SchemaMappingConfig>({ tables: [] });
  const [selectedTableIndex, setSelectedTableIndex] = useState(0);

  const [executionMode, setExecutionMode] = useState<MigrationExecutionMode>('dry-run');
  const [batchSize, setBatchSize] = useState(500);
  const [runName, setRunName] = useState('');
  const [confirmExecute, setConfirmExecute] = useState(false);

  const [loading, setLoading] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLoadLive = async () => {
    if (!sourceConnId || !targetConnId) return;
    setLoading(true);
    setError(null);
    try {
      const [src, tgt] = await Promise.all([
        onLoadSchema(sourceConnId),
        onLoadSchema(targetConnId),
      ]);
      if (!src || !tgt) {
        setError(
          'Both source and target connections must be inspected first. Use the left navigator to inspect each DB.',
        );
        return;
      }
      const generated = generateDefaultMapping(src, tgt, { caseInsensitive: true });
      setModeSource('live');
      setSourceSchema(src);
      setTargetSchema(tgt);
      setMapping(generated);
      setSelectedTableIndex(0);
      const srcName = connections.find((c) => c.id === sourceConnId)?.name ?? src.databaseName;
      const tgtName = connections.find((c) => c.id === targetConnId)?.name ?? tgt.databaseName;
      setRunName(`${srcName} -> ${tgtName}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleLoadSample = () => {
    setError(null);
    setModeSource('sample');
    setSourceSchema(SAMPLE_MYSQL_SOURCE);
    setTargetSchema(SAMPLE_POSTGRES_TARGET);
    setMapping(SAMPLE_MAPPING);
    setSelectedTableIndex(0);
    setRunName('Sample MySQL -> PostgreSQL UUID Merge');
  };

  const { preview, plan } = useMemo(() => {
    if (!sourceSchema || !targetSchema || mapping.tables.length === 0) {
      return { preview: null, plan: null };
    }
    return {
      preview: previewSchemaMapping(sourceSchema, targetSchema, mapping),
      plan: buildMigrationPlan(sourceSchema, targetSchema, mapping, {
        mode: executionMode,
        batchSize,
      }),
    };
  }, [sourceSchema, targetSchema, mapping, executionMode, batchSize]);

  const updateTable = (
    idx: number,
    updater: (t: SchemaMappingConfig['tables'][number]) => SchemaMappingConfig['tables'][number],
  ) => {
    setMapping((prev) => ({
      ...prev,
      tables: prev.tables.map((t, i) => (i === idx ? updater(t) : t)),
    }));
  };

  const handleDispatch = async () => {
    if (!projectId || !sourceConnId || !targetConnId || modeSource !== 'live') return;
    if (executionMode === 'execute' && !confirmExecute) return;
    setDispatching(true);
    setError(null);
    try {
      const run = await apiClient.createMigration(projectId, {
        name: runName.trim() || 'Schema Migration',
        sourceConnectionId: sourceConnId,
        targetConnectionId: targetConnId,
        mapping,
        mode: executionMode,
        batchSize,
        confirmDestructiveExecution: executionMode === 'execute' ? true : undefined,
      });
      setConfirmExecute(false);
      await onMigrationDispatched(
        `Migration "${run.name}" (${run.mode}) queued for local agent execution.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDispatching(false);
    }
  };

  const activeTable = mapping.tables[selectedTableIndex] ?? null;
  const activeTablePreview = preview?.tablePreviews[selectedTableIndex] ?? null;
  const executionOrder = plan?.steps.map((s) => s.targetTable) ?? [];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#2a323d] bg-[#161b22] px-5 py-3">
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="w-52">
            <label className="mb-1 block text-[11px] text-[#8b949e]">Source Database</label>
            <Select value={sourceConnId} onChange={(e) => setSourceConnId(e.target.value)}>
              <option value="">Select source...</option>
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.config.engine})
                </option>
              ))}
            </Select>
          </div>
          <div className="w-52">
            <label className="mb-1 block text-[11px] text-[#8b949e]">Target Database</label>
            <Select value={targetConnId} onChange={(e) => setTargetConnId(e.target.value)}>
              <option value="">Select target...</option>
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.config.engine})
                </option>
              ))}
            </Select>
          </div>
          <Button
            variant="primary"
            size="md"
            disabled={!sourceConnId || !targetConnId || loading}
            onClick={handleLoadLive}
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            Load &amp; Auto-Map
          </Button>
          <Button variant="ghost" size="md" onClick={handleLoadSample}>
            Try Sample Demo
          </Button>
        </div>

        {plan && (
          <div className="flex items-center gap-2">
            {plan.canExecute ? (
              <Badge variant="success">
                <CheckCircle2 className="h-3 w-3" />
                Plan Valid ({executionOrder.length} tables)
              </Badge>
            ) : (
              <Badge variant="danger">
                <AlertTriangle className="h-3 w-3" />
                {plan.blockingErrors.length} Blocking Error(s)
              </Badge>
            )}
            {modeSource === 'sample' && <Badge variant="warning">Sample Preview</Badge>}
          </div>
        )}
      </div>

      {error && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-5 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Main Split Workspace */}
      {!sourceSchema || !targetSchema ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <GitBranch className="mb-3 h-7 w-7 text-[#485366]" />
          <h3 className="text-sm font-semibold text-[#e6edf3]">
            Schema Mapping, ID Transformation &amp; Merge
          </h3>
          <p className="mt-1 max-w-md text-xs text-[#8b949e]">
            Pick an inspected Source and Target database above and click{' '}
            <strong>Load &amp; Auto-Map</strong> to map columns, convert INT → UUID/CUID keys,
            configure duplicate merge rules, and preview FK execution order.
          </p>
        </div>
      ) : mapping.tables.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <AlertTriangle className="mb-2 h-6 w-6 text-amber-400" />
          <p className="text-sm font-medium text-[#e6edf3]">No matching tables found</p>
          <p className="mt-1 max-w-md text-xs text-[#8b949e]">
            If the target database is empty, use the <strong>Clone DB</strong> tab first to create
            target tables, then come back here for custom transformations or merges.
          </p>
        </div>
      ) : (
        <div className="grid flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
          {/* Left Table Mapping List */}
          <div className="flex flex-col overflow-hidden border-b border-[#2a323d] bg-[#161b22] lg:col-span-3 lg:border-b-0 lg:border-r">
            <div className="border-b border-[#2a323d] px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-[#8b949e]">
              Mapped Tables ({mapping.tables.length})
            </div>
            <div className="flex-1 overflow-y-auto p-1.5">
              {mapping.tables.map((tbl, idx) => {
                const active = idx === selectedTableIndex;
                return (
                  <div
                    key={`${tbl.sourceTable}-${tbl.targetTable}-${idx}`}
                    onClick={() => setSelectedTableIndex(idx)}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded px-2.5 py-2 text-xs transition ${
                      active
                        ? 'bg-blue-500/15 text-[#e6edf3]'
                        : 'text-[#c9d1d9] hover:bg-[#1f2630]'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={!tbl.ignore}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          updateTable(idx, (t) => ({ ...t, ignore: !e.target.checked }))
                        }
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1 font-mono text-[11px]">
                          <Table2 className="h-3 w-3 shrink-0 text-[#6e7681]" />
                          <span className={tbl.ignore ? 'line-through opacity-50' : 'truncate'}>
                            {tbl.sourceTable}
                          </span>
                        </div>
                        {tbl.sourceTable !== tbl.targetTable && (
                          <div className="truncate font-mono text-[10px] text-blue-300">
                            → {tbl.targetTable}
                          </div>
                        )}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-[#6e7681]">
                      {tbl.columnMappings.length}c
                    </span>
                  </div>
                );
              })}
            </div>

            {executionOrder.length > 0 && (
              <div className="border-t border-[#2a323d] bg-[#0d1117]/70 p-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8b949e]">
                  Safe FK Execution Order
                </div>
                <div className="mt-1 font-mono text-[11px] text-emerald-300">
                  {executionOrder.join(' → ')}
                </div>
              </div>
            )}
          </div>

          {/* Right Table Columns & Merge Policy Detail */}
          <div className="flex flex-col overflow-hidden bg-[#0d1117] lg:col-span-9">
            {activeTable && (
              <div className="flex-1 space-y-4 overflow-y-auto p-5">
                {/* Table Merge Configuration Bar */}
                <div className="grid grid-cols-1 gap-3 rounded-lg border border-[#2a323d] bg-[#161b22] p-4 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[11px] text-[#8b949e]">
                      Duplicate Matching Strategy
                    </label>
                    <Select
                      value={activeTable.mergePolicy?.strategy ?? 'none'}
                      onChange={(e) => {
                        const strategy = e.target.value as MergeMatchingStrategy;
                        updateTable(selectedTableIndex, (t) => ({
                          ...t,
                          mergePolicy: {
                            strategy,
                            matchColumns: t.mergePolicy?.matchColumns ?? [],
                            conflictPolicy:
                              t.mergePolicy?.conflictPolicy ?? 'preserve_destination',
                            missingRecordPolicy: t.mergePolicy?.missingRecordPolicy ?? 'insert',
                          },
                        }));
                      }}
                    >
                      {MERGE_STRATEGIES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </Select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] text-[#8b949e]">
                      Conflict Resolution Policy
                    </label>
                    <Select
                      value={activeTable.mergePolicy?.conflictPolicy ?? 'preserve_destination'}
                      onChange={(e) => {
                        const conflictPolicy = e.target.value as ConflictResolutionPolicy;
                        updateTable(selectedTableIndex, (t) => ({
                          ...t,
                          mergePolicy: {
                            strategy: t.mergePolicy?.strategy ?? 'none',
                            matchColumns: t.mergePolicy?.matchColumns ?? [],
                            conflictPolicy,
                            missingRecordPolicy: t.mergePolicy?.missingRecordPolicy ?? 'insert',
                          },
                        }));
                      }}
                    >
                      {CONFLICT_POLICIES.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </Select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] text-[#8b949e]">
                      Match Columns (comma-separated)
                    </label>
                    <Input
                      placeholder="e.g. email"
                      value={(activeTable.mergePolicy?.matchColumns ?? []).join(', ')}
                      onChange={(e) => {
                        const cols = e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean);
                        updateTable(selectedTableIndex, (t) => ({
                          ...t,
                          mergePolicy: {
                            strategy: t.mergePolicy?.strategy ?? 'unique_column',
                            matchColumns: cols,
                            conflictPolicy:
                              t.mergePolicy?.conflictPolicy ?? 'preserve_destination',
                            missingRecordPolicy: t.mergePolicy?.missingRecordPolicy ?? 'insert',
                          },
                        }));
                      }}
                    />
                  </div>
                </div>

                {/* Column Mapping Table */}
                <div className="overflow-hidden rounded-lg border border-[#2a323d] bg-[#161b22]">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#2a323d] bg-[#0d1117] text-[11px] uppercase tracking-wider text-[#8b949e]">
                      <tr>
                        <th className="px-3.5 py-2.5">Source Column</th>
                        <th className="px-3.5 py-2.5">Target Column</th>
                        <th className="px-3.5 py-2.5">Transformation</th>
                        <th className="px-3.5 py-2.5">Compatibility</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#2a323d]">
                      {activeTable.columnMappings.map((col, colIdx) => {
                        const colPrev = activeTablePreview?.columns[colIdx];
                        const compat = colPrev?.compatibility.status;
                        return (
                          <tr key={`${col.targetColumn}-${colIdx}`} className="hover:bg-[#1c222b]">
                            <td className="px-3.5 py-2 font-mono text-[#e6edf3]">
                              {col.sourceColumns.join(' + ') || '—'}
                              {colPrev?.compatibility.sourceType && (
                                <span className="ml-1.5 text-[10px] text-[#6e7681]">
                                  ({colPrev.compatibility.sourceType})
                                </span>
                              )}
                            </td>
                            <td className="px-3.5 py-2 font-mono text-blue-300">
                              {col.targetColumn}
                              {colPrev?.compatibility.targetType && (
                                <span className="ml-1.5 text-[10px] text-[#6e7681]">
                                  ({colPrev.compatibility.targetType})
                                </span>
                              )}
                            </td>
                            <td className="px-3.5 py-2">
                              <Select
                                className="max-w-[190px] py-1 text-xs"
                                value={col.transformation?.type ?? 'identity'}
                                onChange={(e) => {
                                  const nextType = e.target.value as TransformationType;
                                  updateTable(selectedTableIndex, (t) => ({
                                    ...t,
                                    columnMappings: t.columnMappings.map((c, ci) =>
                                      ci === colIdx
                                        ? {
                                            ...c,
                                            transformation: { ...c.transformation, type: nextType },
                                          }
                                        : c,
                                    ),
                                  }));
                                }}
                              >
                                {TRANSFORM_OPTIONS.map((tr) => (
                                  <option key={tr} value={tr}>
                                    {tr}
                                  </option>
                                ))}
                              </Select>
                            </td>
                            <td className="px-3.5 py-2">
                              <Badge
                                variant={
                                  compat === 'compatible' || compat === 'widening'
                                    ? 'success'
                                    : compat === 'lossy' || compat === 'requires_transform'
                                      ? 'warning'
                                      : compat === 'incompatible'
                                        ? 'danger'
                                        : 'neutral'
                                }
                              >
                                {compat ?? 'ok'}
                              </Badge>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Blocking Errors if any */}
                {plan && plan.blockingErrors.length > 0 && (
                  <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs text-rose-200">
                    <div className="mb-1 font-semibold">Blocking Validation Errors</div>
                    <ul className="list-disc space-y-0.5 pl-4">
                      {plan.blockingErrors.map((err, i) => (
                        <li key={i}>
                          {err.table ? `${err.table}: ` : ''}
                          {err.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* Sticky Bottom Dispatch Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#2a323d] bg-[#161b22] px-5 py-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <Input
                  className="w-56 text-xs"
                  placeholder="Migration run name..."
                  value={runName}
                  onChange={(e) => setRunName(e.target.value)}
                />
                <Select
                  className="w-40 text-xs"
                  value={executionMode}
                  onChange={(e) => {
                    setExecutionMode(e.target.value as MigrationExecutionMode);
                    setConfirmExecute(false);
                  }}
                >
                  <option value="dry-run">dry-run (Safe Default)</option>
                  <option value="execute">execute (Write Target)</option>
                </Select>
                <Input
                  type="number"
                  className="w-24 text-xs"
                  value={batchSize}
                  onChange={(e) => setBatchSize(Number(e.target.value) || 500)}
                  title="Batch size"
                />
              </div>

              <div className="flex items-center gap-3">
                {executionMode === 'execute' && (
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs text-amber-300">
                    <input
                      type="checkbox"
                      checked={confirmExecute}
                      onChange={(e) => setConfirmExecute(e.target.checked)}
                    />
                    Confirm target write
                  </label>
                )}
                <Button
                  variant={executionMode === 'execute' ? 'danger' : 'primary'}
                  size="md"
                  disabled={
                    modeSource !== 'live' ||
                    !plan?.canExecute ||
                    dispatching ||
                    (executionMode === 'execute' && !confirmExecute)
                  }
                  onClick={handleDispatch}
                >
                  {dispatching ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  {executionMode === 'execute' ? 'Execute Migration' : 'Run Dry-Run'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
