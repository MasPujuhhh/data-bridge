'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  History,
  Loader2,
  Play,
  Plus,
  Sparkles,
  Table2,
  Trash2,
  Wand2,
} from 'lucide-react';
import type {
  ColumnMappingRule,
  ConflictResolutionPolicy,
  ConnectionSummaryDto,
  MergeMatchingStrategy,
  MigrationExecutionMode,
  MigrationRunDto,
  NormalizedSchema,
  SchemaMappingConfig,
  TableMappingRule,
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

const CUSTOM_EXPRESSION_OPS = [
  { id: 'json_to_array', label: 'json_to_array (JSON/CSV text -> text[])' },
  { id: 'split', label: 'split (comma-separated -> text[])' },
  { id: 'json_parse', label: 'json_parse (text -> json/jsonb)' },
  { id: 'trim', label: 'trim (strip whitespace)' },
  { id: 'lower', label: 'lower (lowercase string)' },
  { id: 'upper', label: 'upper (uppercase string)' },
  { id: 'coalesce', label: 'coalesce (first non-null)' },
] as const;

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
  restoredRun?: { run: MigrationRunDto; version: number } | null;
  onLoadSchema: (connId: string) => Promise<NormalizedSchema | null>;
  onMigrationDispatched: (message: string) => Promise<void>;
}

export function MapperView({
  projectId,
  connections,
  restoredRun,
  onLoadSchema,
  onMigrationDispatched,
}: MapperViewProps) {
  const [modeSource, setModeSource] = useState<'live' | 'sample'>('live');
  const [sourceConnId, setSourceConnId] = useState('');
  const [targetConnId, setTargetConnId] = useState('');
  const [restoredBanner, setRestoredBanner] = useState<string | null>(null);

  const [sourceSchema, setSourceSchema] = useState<NormalizedSchema | null>(null);
  const [targetSchema, setTargetSchema] = useState<NormalizedSchema | null>(null);
  const [mapping, setMapping] = useState<SchemaMappingConfig>({ tables: [] });
  const [selectedTableIndex, setSelectedTableIndex] = useState(0);
  const [addTargetColChoice, setAddTargetColChoice] = useState('');

  const [executionMode, setExecutionMode] = useState<MigrationExecutionMode>('dry-run');
  const [batchSize, setBatchSize] = useState(500);
  const [runName, setRunName] = useState('');
  const [confirmExecute, setConfirmExecute] = useState(false);

  const [loading, setLoading] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Restore saved mapping config when user clicks "Edit Mapping & Re-run" from Runs & Logs
  useEffect(() => {
    if (!restoredRun?.run.mapping) return;
    const { run } = restoredRun;
    let cancelled = false;

    const loadRestored = async () => {
      setLoading(true);
      setError(null);
      try {
        const [src, tgt] = await Promise.all([
          onLoadSchema(run.sourceConnectionId),
          onLoadSchema(run.targetConnectionId),
        ]);
        if (cancelled) return;
        if (!src || !tgt) {
          setError(
            'Could not load inspected schemas for this run. Make sure both connections are still inspected.',
          );
          return;
        }
        setModeSource('live');
        setSourceConnId(run.sourceConnectionId);
        setTargetConnId(run.targetConnectionId);
        setSourceSchema(src);
        setTargetSchema(tgt);
        setMapping(run.mapping!);
        setExecutionMode(run.mode);
        setBatchSize(run.batchSize);
        setRunName(run.name);
        setConfirmExecute(false);
        setAddTargetColChoice('');

        // Auto-select the first table that had a failed row so the user lands right on the problem!
        const failedTable = run.report?.execution.tables.find((t) => t.rowsFailed > 0);
        if (failedTable) {
          const idx = run.mapping!.tables.findIndex(
            (t) =>
              `${t.targetSchema}.${t.targetTable}` === failedTable.targetTable ||
              t.targetTable === failedTable.targetTable,
          );
          setSelectedTableIndex(idx >= 0 ? idx : 0);
        } else {
          setSelectedTableIndex(0);
        }

        setRestoredBanner(
          `Restored saved mapping from "${run.name}" (${new Date(run.createdAt).toLocaleTimeString()}). Edit and re-run without starting over.`,
        );
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadRestored();
    return () => {
      cancelled = true;
    };
  }, [restoredRun, onLoadSchema]);

  const handleLoadLive = async () => {
    if (!sourceConnId || !targetConnId) return;
    setLoading(true);
    setError(null);
    setRestoredBanner(null);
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
      setAddTargetColChoice('');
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
    setAddTargetColChoice('');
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

  const updateTable = (idx: number, updater: (t: TableMappingRule) => TableMappingRule) => {
    setMapping((prev) => ({
      ...prev,
      tables: prev.tables.map((t, i) => (i === idx ? updater(t) : t)),
    }));
  };

  const updateColumn = (
    tableIdx: number,
    colIdx: number,
    updater: (c: ColumnMappingRule) => ColumnMappingRule,
  ) => {
    updateTable(tableIdx, (t) => ({
      ...t,
      columnMappings: t.columnMappings.map((c, ci) => (ci === colIdx ? updater(c) : c)),
    }));
  };

  const addTargetColumnMapping = (targetColName: string) => {
    if (!activeTable || !targetColName) return;
    const tgtCol = activeTargetTable?.columns.find((c) => c.name === targetColName);
    const matchingSrc = activeSourceTable?.columns.find(
      (c) => c.name.toLowerCase() === targetColName.toLowerCase(),
    );

    const newRule: ColumnMappingRule = matchingSrc
      ? {
          sourceColumns: [matchingSrc.name],
          targetColumn: targetColName,
          transformation: {
            type: matchingSrc.name === targetColName ? 'identity' : 'rename_column',
          },
        }
      : {
          sourceColumns: [],
          targetColumn: targetColName,
          defaultValue: tgtCol?.normalizedType === 'uuid' ? undefined : '',
          transformation:
            tgtCol?.normalizedType === 'uuid'
              ? { type: 'generate_uuid' }
              : { type: 'null_to_default' },
        };

    updateTable(selectedTableIndex, (t) => ({
      ...t,
      columnMappings: [...t.columnMappings, newRule],
    }));
    setAddTargetColChoice('');
  };

  const removeColumnMapping = (tableIdx: number, colIdx: number) => {
    updateTable(tableIdx, (t) => ({
      ...t,
      columnMappings: t.columnMappings.filter((_, ci) => ci !== colIdx),
    }));
  };

  const toggleMatchColumn = (colName: string) => {
    if (!activeTable) return;
    const current = activeTable.mergePolicy?.matchColumns ?? [];
    const next = current.includes(colName)
      ? current.filter((c) => c !== colName)
      : [...current, colName];
    updateTable(selectedTableIndex, (t) => ({
      ...t,
      mergePolicy: {
        strategy: t.mergePolicy?.strategy ?? 'unique_column',
        matchColumns: next,
        conflictPolicy: t.mergePolicy?.conflictPolicy ?? 'preserve_destination',
        missingRecordPolicy: t.mergePolicy?.missingRecordPolicy ?? 'insert',
      },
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

  const activeSourceTable = useMemo(() => {
    if (!sourceSchema || !activeTable) return null;
    return (
      sourceSchema.tables.find(
        (t) => t.schema === activeTable.sourceSchema && t.name === activeTable.sourceTable,
      ) ?? null
    );
  }, [sourceSchema, activeTable]);

  const activeTargetTable = useMemo(() => {
    if (!targetSchema || !activeTable) return null;
    return (
      targetSchema.tables.find(
        (t) => t.schema === activeTable.targetSchema && t.name === activeTable.targetTable,
      ) ?? null
    );
  }, [targetSchema, activeTable]);

  // Index ColumnMappingPreview by targetColumn name so ignored rows don't misalign indices!
  const previewByTargetCol = useMemo(() => {
    const map = new Map<string, (NonNullable<typeof activeTablePreview>['columns'])[number]>();
    if (activeTablePreview) {
      for (const cp of activeTablePreview.columns) {
        map.set(cp.targetColumn, cp);
      }
    }
    return map;
  }, [activeTablePreview]);

  // Compute unmapped target columns (required vs optional) for the currently selected table
  const unmappedTargetCols = useMemo(() => {
    if (!activeTable || !activeTargetTable) return { required: [], optional: [] };
    const mappedActive = new Set(
      activeTable.columnMappings.filter((c) => !c.ignore).map((c) => c.targetColumn),
    );
    const required = [];
    const optional = [];
    for (const col of activeTargetTable.columns) {
      if (mappedActive.has(col.name)) continue;
      if (!col.nullable && col.defaultValue === null && !col.isAutoIncrement) {
        required.push(col);
      } else {
        optional.push(col);
      }
    }
    return { required, optional };
  }, [activeTable, activeTargetTable]);

  // Count blocking errors per table so user immediately sees which tables need attention
  const errorsByTableKey = useMemo(() => {
    const counts = new Map<string, number>();
    if (!plan) return counts;
    for (const err of plan.blockingErrors) {
      if (err.table) {
        counts.set(err.table, (counts.get(err.table) ?? 0) + 1);
      }
    }
    return counts;
  }, [plan]);

  const jumpToTableByName = (tableKey?: string) => {
    if (!tableKey) return;
    const idx = mapping.tables.findIndex(
      (t) =>
        `${t.targetSchema}.${t.targetTable}` === tableKey ||
        `${t.sourceSchema}.${t.sourceTable}` === tableKey ||
        t.targetTable === tableKey ||
        t.sourceTable === tableKey,
    );
    if (idx >= 0) {
      setSelectedTableIndex(idx);
    }
  };

  const applyMergeByPkToAll = () => {
    if (!targetSchema) return;
    setMapping((prev) => ({
      ...prev,
      tables: prev.tables.map((t) => {
        const tgt = targetSchema.tables.find(
          (tbl) => tbl.schema === t.targetSchema && tbl.name === t.targetTable,
        );
        const pkCols = tgt?.primaryKey?.columns ?? [];
        if (pkCols.length === 0) return t;
        return {
          ...t,
          mergePolicy: {
            strategy: 'primary_key',
            matchColumns: [...pkCols],
            conflictPolicy: 'preserve_destination',
            missingRecordPolicy: 'insert',
          },
        };
      }),
    }));
  };

  const resetMergeAllToInsert = () => {
    setMapping((prev) => ({
      ...prev,
      tables: prev.tables.map((t) => ({
        ...t,
        mergePolicy: {
          strategy: 'none',
          matchColumns: [],
          conflictPolicy: 'preserve_destination',
          missingRecordPolicy: 'insert',
        },
      })),
    }));
  };

  const setAllTablesEnabled = (enabled: boolean) => {
    setMapping((prev) => ({
      ...prev,
      tables: prev.tables.map((t) => ({ ...t, ignore: !enabled })),
    }));
  };

  const mergeStrategy = activeTable?.mergePolicy?.strategy ?? 'none';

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

      {restoredBanner && (
        <div className="flex items-center justify-between border-b border-blue-500/30 bg-blue-500/10 px-5 py-2 text-xs text-blue-200">
          <span className="flex items-center gap-2">
            <History className="h-3.5 w-3.5 text-blue-400" />
            {restoredBanner}
          </span>
          <button
            type="button"
            onClick={() => setRestoredBanner(null)}
            className="cursor-pointer text-[11px] text-blue-300 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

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
            <div className="flex items-center justify-between border-b border-[#2a323d] px-3 py-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8b949e]">
                Mapped Tables ({mapping.tables.filter((t) => !t.ignore).length}/
                {mapping.tables.length})
              </span>
              <div className="flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setAllTablesEnabled(true)}
                  className="cursor-pointer text-blue-400 hover:underline"
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setAllTablesEnabled(false)}
                  className="cursor-pointer text-[#8b949e] hover:underline"
                >
                  None
                </button>
              </div>
            </div>

            {/* Bulk Merge Policy Quick Bar (prevents duplicate key errors on re-runs!) */}
            <div className="flex items-center gap-1.5 border-b border-[#2a323d] bg-[#0d1117]/70 px-2.5 py-2">
              <Button
                variant="secondary"
                size="xs"
                className="flex-1 text-[11px]"
                onClick={applyMergeByPkToAll}
                title="Set ALL tables with a Primary Key to match existing rows by PK and skip duplicates (preserve_destination)"
              >
                Merge All by PK (Skip Existing)
              </Button>
              <Button
                variant="ghost"
                size="xs"
                className="text-[11px]"
                onClick={resetMergeAllToInsert}
                title="Reset all tables to insert-only (strategy = none)"
              >
                Reset
              </Button>
            </div>

            <div className="flex-1 overflow-y-auto p-1.5">
              {mapping.tables.map((tbl, idx) => {
                const active = idx === selectedTableIndex;
                const tgtKey = `${tbl.targetSchema}.${tbl.targetTable}`;
                const srcKey = `${tbl.sourceSchema}.${tbl.sourceTable}`;
                const errCount =
                  (errorsByTableKey.get(tgtKey) ?? 0) +
                  (srcKey !== tgtKey ? errorsByTableKey.get(srcKey) ?? 0 : 0);
                const hasMerge = Boolean(tbl.mergePolicy && tbl.mergePolicy.strategy !== 'none');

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
                    <div className="flex shrink-0 items-center gap-1.5">
                      {!tbl.ignore && hasMerge && (
                        <span
                          className="rounded border border-blue-500/35 bg-blue-500/10 px-1 py-0.5 font-mono text-[9px] text-blue-300"
                          title={`Merge: ${tbl.mergePolicy?.strategy}`}
                        >
                          MERGE
                        </span>
                      )}
                      {!tbl.ignore && errCount > 0 ? (
                        <Badge variant="danger">{errCount}</Badge>
                      ) : !tbl.ignore ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      ) : null}
                      <span className="font-mono text-[10px] text-[#6e7681]">
                        {tbl.columnMappings.filter((c) => !c.ignore).length}c
                      </span>
                    </div>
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
                <div className="rounded-lg border border-[#2a323d] bg-[#161b22] p-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-[11px] text-[#8b949e]">
                        Duplicate Matching Strategy
                      </label>
                      <Select
                        value={mergeStrategy}
                        onChange={(e) => {
                          const strategy = e.target.value as MergeMatchingStrategy;
                          updateTable(selectedTableIndex, (t) => ({
                            ...t,
                            mergePolicy:
                              strategy === 'none'
                                ? {
                                    strategy: 'none',
                                    matchColumns: [],
                                    conflictPolicy: 'preserve_destination',
                                    missingRecordPolicy: 'insert',
                                  }
                                : {
                                    strategy,
                                    matchColumns:
                                      strategy === 'primary_key' &&
                                      (!t.mergePolicy?.matchColumns ||
                                        t.mergePolicy.matchColumns.length === 0)
                                        ? [...(activeTargetTable?.primaryKey?.columns ?? [])]
                                        : (t.mergePolicy?.matchColumns ?? []),
                                    conflictPolicy:
                                      t.mergePolicy?.conflictPolicy ?? 'preserve_destination',
                                    missingRecordPolicy:
                                      t.mergePolicy?.missingRecordPolicy ?? 'insert',
                                  },
                          }));
                        }}
                      >
                        {MERGE_STRATEGIES.map((s) => (
                          <option key={s} value={s}>
                            {s === 'none' ? 'none (always insert)' : s}
                          </option>
                        ))}
                      </Select>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] text-[#8b949e]">
                        Conflict Resolution Policy
                      </label>
                      <Select
                        disabled={mergeStrategy === 'none'}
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
                        Match Columns {mergeStrategy === 'none' && '(disabled)'}
                      </label>
                      <Input
                        disabled={mergeStrategy === 'none'}
                        placeholder={
                          mergeStrategy === 'none'
                            ? 'Not used when strategy = none'
                            : 'Click columns below or type...'
                        }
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

                  {/* Anti-Typo Target Column Quick-Pick Chips for Match Columns */}
                  {mergeStrategy !== 'none' && activeTargetTable && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[#2a323d] pt-2.5">
                      <span className="text-[11px] text-[#8b949e]">Pick target column:</span>
                      {activeTargetTable.columns.map((tc) => {
                        const selected = (activeTable.mergePolicy?.matchColumns ?? []).includes(
                          tc.name,
                        );
                        return (
                          <button
                            key={tc.name}
                            type="button"
                            onClick={() => toggleMatchColumn(tc.name)}
                            className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[11px] transition ${
                              selected
                                ? 'border-blue-500 bg-blue-500/20 text-blue-200'
                                : 'border-[#303845] bg-[#0d1117] text-[#8b949e] hover:border-[#485366] hover:text-[#e6edf3]'
                            }`}
                          >
                            {tc.name}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Unmapped Required Target Columns Callout (1-Click Map!) */}
                {unmappedTargetCols.required.length > 0 && !activeTable.ignore && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs">
                    <div className="mb-2 flex items-center gap-1.5 font-semibold text-amber-300">
                      <AlertTriangle className="h-4 w-4" />
                      Required Target Columns Not Mapped ({unmappedTargetCols.required.length})
                    </div>
                    <p className="mb-2.5 text-[11px] text-amber-200/80">
                      These columns on{' '}
                      <code className="font-mono text-amber-100">{activeTable.targetTable}</code>{' '}
                      are <code>NOT NULL</code> without a default. Map them from a source column
                      (even with a different name) or assign a default/generated value:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {unmappedTargetCols.required.map((col) => (
                        <Button
                          key={col.name}
                          variant="secondary"
                          size="xs"
                          onClick={() => addTargetColumnMapping(col.name)}
                        >
                          <Plus className="h-3 w-3 text-amber-400" />
                          <span className="font-mono">{col.name}</span>
                          <span className="text-[#8b949e]">({col.normalizedType})</span>
                        </Button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Column Mapping Table */}
                <div className="overflow-hidden rounded-lg border border-[#2a323d] bg-[#161b22]">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#2a323d] bg-[#0d1117] text-[11px] uppercase tracking-wider text-[#8b949e]">
                      <tr>
                        <th className="w-8 px-3 py-2.5 text-center" title="Include column">
                          On
                        </th>
                        <th className="px-3 py-2.5">Source Column</th>
                        <th className="px-3 py-2.5">Target Column</th>
                        <th className="px-3 py-2.5">Transformation &amp; Params</th>
                        <th className="px-3 py-2.5">Status / Quick Fix</th>
                        <th className="w-8 px-2 py-2.5" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#2a323d]">
                      {activeTable.columnMappings.map((col, colIdx) => {
                        const colPrev = !col.ignore
                          ? previewByTargetCol.get(col.targetColumn)
                          : undefined;
                        const compat = colPrev?.compatibility.status;
                        const tgtSchemaCol = activeTargetTable?.columns.find(
                          (c) => c.name === col.targetColumn,
                        );
                        const transformType = col.transformation?.type ?? 'identity';
                        const isGenerator =
                          transformType === 'generate_uuid' || transformType === 'generate_cuid';
                        const needsDefaultInput =
                          !col.ignore &&
                          (transformType === 'null_to_default' ||
                            (col.sourceColumns.length === 0 &&
                              !isGenerator &&
                              transformType !== 'custom_expression'));
                        const currentOp =
                          typeof col.transformation?.params?.op === 'string'
                            ? col.transformation.params.op
                            : '';

                        return (
                          <tr
                            key={`${col.targetColumn}-${colIdx}`}
                            className={`transition hover:bg-[#1c222b] ${
                              col.ignore ? 'opacity-50' : ''
                            }`}
                          >
                            {/* Enable/Ignore Toggle */}
                            <td className="px-3 py-2 text-center">
                              <input
                                type="checkbox"
                                checked={!col.ignore}
                                title={col.ignore ? 'Click to include column' : 'Click to skip/ignore column'}
                                onChange={(e) =>
                                  updateColumn(selectedTableIndex, colIdx, (c) => ({
                                    ...c,
                                    ignore: !e.target.checked,
                                  }))
                                }
                              />
                            </td>

                            {/* Editable Source Column Picker */}
                            <td className="px-3 py-2">
                              <Select
                                disabled={Boolean(col.ignore)}
                                className="max-w-[200px] py-1 font-mono text-xs"
                                value={col.sourceColumns[0] ?? '__none__'}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  updateColumn(selectedTableIndex, colIdx, (c) => {
                                    if (val === '__none__') {
                                      return {
                                        ...c,
                                        sourceColumns: [],
                                        defaultValue: c.defaultValue ?? '',
                                        transformation:
                                          tgtSchemaCol?.normalizedType === 'uuid'
                                            ? { type: 'generate_uuid' }
                                            : { type: 'null_to_default' },
                                      };
                                    }
                                    return {
                                      ...c,
                                      sourceColumns: [val],
                                      transformation:
                                        c.transformation?.type === 'identity' &&
                                        val !== c.targetColumn
                                          ? { type: 'rename_column' }
                                          : c.transformation ?? {
                                              type:
                                                val === c.targetColumn
                                                  ? 'identity'
                                                  : 'rename_column',
                                            },
                                    };
                                  });
                                }}
                              >
                                <option value="__none__">(Default / Generated)</option>
                                {(activeSourceTable?.columns ?? []).map((sc) => (
                                  <option key={sc.name} value={sc.name}>
                                    {sc.name} ({sc.normalizedType})
                                  </option>
                                ))}
                              </Select>
                            </td>

                            {/* Target Column */}
                            <td className="px-3 py-2 font-mono text-blue-300">
                              <div className="flex items-center gap-1.5">
                                <span className={col.ignore ? 'line-through' : ''}>
                                  {col.targetColumn}
                                </span>
                                {tgtSchemaCol && (
                                  <span className="text-[10px] text-[#6e7681]">
                                    ({tgtSchemaCol.normalizedType})
                                  </span>
                                )}
                              </div>
                            </td>

                            {/* Transformation + Inline Params */}
                            <td className="px-3 py-2">
                              <div className="flex flex-col gap-1.5">
                                <Select
                                  disabled={Boolean(col.ignore)}
                                  className="max-w-[190px] py-1 text-xs"
                                  value={transformType}
                                  onChange={(e) => {
                                    const nextType = e.target.value as TransformationType;
                                    updateColumn(selectedTableIndex, colIdx, (c) => {
                                      if (nextType === 'custom_expression') {
                                        const defaultOp =
                                          tgtSchemaCol?.normalizedType === 'array'
                                            ? 'json_to_array'
                                            : tgtSchemaCol?.normalizedType === 'json'
                                              ? 'json_parse'
                                              : 'trim';
                                        return {
                                          ...c,
                                          transformation: {
                                            type: nextType,
                                            params: { op: defaultOp },
                                          },
                                        };
                                      }
                                      if (nextType === 'null_to_default') {
                                        return {
                                          ...c,
                                          defaultValue: c.defaultValue ?? '',
                                          transformation: { type: nextType },
                                        };
                                      }
                                      return {
                                        ...c,
                                        transformation: { type: nextType },
                                      };
                                    });
                                  }}
                                >
                                  {TRANSFORM_OPTIONS.map((tr) => (
                                    <option key={tr} value={tr}>
                                      {tr}
                                    </option>
                                  ))}
                                </Select>

                                {/* Inline Default Value Editor */}
                                {needsDefaultInput && (
                                  <Input
                                    className="max-w-[190px] py-1 font-mono text-[11px]"
                                    placeholder="Default value (e.g. N/A)"
                                    value={
                                      col.defaultValue === undefined || col.defaultValue === null
                                        ? ''
                                        : String(col.defaultValue)
                                    }
                                    onChange={(e) =>
                                      updateColumn(selectedTableIndex, colIdx, (c) => ({
                                        ...c,
                                        defaultValue: e.target.value,
                                      }))
                                    }
                                  />
                                )}

                                {/* Inline Declarative Op Picker for custom_expression */}
                                {!col.ignore && transformType === 'custom_expression' && (
                                  <Select
                                    className="max-w-[230px] py-1 font-mono text-[11px]"
                                    value={currentOp || 'json_to_array'}
                                    onChange={(e) =>
                                      updateColumn(selectedTableIndex, colIdx, (c) => ({
                                        ...c,
                                        transformation: {
                                          type: 'custom_expression',
                                          params: { op: e.target.value },
                                        },
                                      }))
                                    }
                                  >
                                    {CUSTOM_EXPRESSION_OPS.map((op) => (
                                      <option key={op.id} value={op.id}>
                                        {op.label}
                                      </option>
                                    ))}
                                  </Select>
                                )}
                              </div>
                            </td>

                            {/* Compatibility Badge + 1-Click Quick Fix */}
                            <td className="px-3 py-2">
                              {col.ignore ? (
                                <Badge variant="neutral">skipped</Badge>
                              ) : (
                                <div className="flex flex-wrap items-center gap-1.5">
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

                                  {/* Quick Fix for String -> UUID */}
                                  {compat === 'requires_transform' &&
                                    colPrev?.compatibility.recommendedTransforms?.includes(
                                      'string_to_uuid',
                                    ) && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateColumn(selectedTableIndex, colIdx, (c) => ({
                                            ...c,
                                            transformation: { type: 'string_to_uuid' },
                                          }))
                                        }
                                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-blue-500/40 bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-300 hover:bg-blue-500/25"
                                      >
                                        <Wand2 className="h-2.5 w-2.5" />
                                        string_to_uuid
                                      </button>
                                    )}

                                  {/* Quick Fix for text/json -> array */}
                                  {compat === 'incompatible' &&
                                    tgtSchemaCol?.normalizedType === 'array' && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateColumn(selectedTableIndex, colIdx, (c) => ({
                                            ...c,
                                            transformation: {
                                              type: 'custom_expression',
                                              params: { op: 'json_to_array' },
                                            },
                                          }))
                                        }
                                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-blue-500/40 bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-300 hover:bg-blue-500/25"
                                      >
                                        <Wand2 className="h-2.5 w-2.5" />
                                        json_to_array
                                      </button>
                                    )}

                                  {/* Quick Fix for text -> json */}
                                  {compat === 'requires_transform' &&
                                    tgtSchemaCol?.normalizedType === 'json' && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateColumn(selectedTableIndex, colIdx, (c) => ({
                                            ...c,
                                            transformation: {
                                              type: 'custom_expression',
                                              params: { op: 'json_parse' },
                                            },
                                          }))
                                        }
                                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-blue-500/40 bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-300 hover:bg-blue-500/25"
                                      >
                                        <Wand2 className="h-2.5 w-2.5" />
                                        json_parse
                                      </button>
                                    )}
                                </div>
                              )}
                            </td>

                            {/* Delete Mapping Row */}
                            <td className="px-2 py-2 text-center">
                              <button
                                type="button"
                                onClick={() => removeColumnMapping(selectedTableIndex, colIdx)}
                                className="cursor-pointer rounded p-1 text-[#6e7681] hover:bg-rose-500/10 hover:text-rose-400"
                                title="Remove column mapping"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>

                  {/* Add Any Unmapped Target Column Footer */}
                  {(unmappedTargetCols.required.length > 0 ||
                    unmappedTargetCols.optional.length > 0) && (
                    <div className="flex items-center gap-2 border-t border-[#2a323d] bg-[#0d1117]/60 px-3.5 py-2.5">
                      <Select
                        className="max-w-xs py-1 text-xs"
                        value={addTargetColChoice}
                        onChange={(e) => setAddTargetColChoice(e.target.value)}
                      >
                        <option value="">Add unmapped target column...</option>
                        {unmappedTargetCols.required.map((c) => (
                          <option key={c.name} value={c.name}>
                            [REQUIRED] {c.name} ({c.normalizedType})
                          </option>
                        ))}
                        {unmappedTargetCols.optional.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name} ({c.normalizedType})
                          </option>
                        ))}
                      </Select>
                      <Button
                        variant="secondary"
                        size="xs"
                        disabled={!addTargetColChoice}
                        onClick={() => addTargetColumnMapping(addTargetColChoice)}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add Mapping
                      </Button>
                    </div>
                  )}
                </div>

                {/* Clickable Blocking Errors Panel */}
                {plan && plan.blockingErrors.length > 0 && (
                  <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs text-rose-200">
                    <div className="mb-1.5 font-semibold">
                      Blocking Validation Errors ({plan.blockingErrors.length}) — click any error to
                      jump to that table
                    </div>
                    <ul className="space-y-1">
                      {plan.blockingErrors.map((err, i) => (
                        <li key={i}>
                          <button
                            type="button"
                            onClick={() => jumpToTableByName(err.table)}
                            className="cursor-pointer text-left hover:underline"
                          >
                            •{' '}
                            {err.table && (
                              <span className="font-mono font-semibold text-rose-100">
                                {err.table}:{' '}
                              </span>
                            )}
                            {err.message}
                          </button>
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
