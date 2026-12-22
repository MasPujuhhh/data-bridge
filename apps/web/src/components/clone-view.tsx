'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  FileCode2,
  Loader2,
  Play,
} from 'lucide-react';
import type {
  CloneMode,
  ConnectionSummaryDto,
  GeneratedDdlPlan,
  NormalizedSchema,
} from '@databridge/contracts';
import { apiClient } from '@/lib/api-client';
import { Badge, Button, FieldLabel, Input, Panel, Select } from './ui';

interface CloneViewProps {
  projectId: string;
  connections: ConnectionSummaryDto[];
  schemasByConnId: Record<string, NormalizedSchema>;
  initialSourceConnId?: string;
  restoredCloneRun?: { run: import('@databridge/contracts').MigrationRunDto; version: number } | null;
  onLoadSchema: (connId: string) => Promise<NormalizedSchema | null>;
  onCloneDispatched: (message: string) => Promise<void>;
}

export function CloneView({
  projectId,
  connections,
  schemasByConnId,
  initialSourceConnId,
  restoredCloneRun,
  onLoadSchema,
  onCloneDispatched,
}: CloneViewProps) {
  const [sourceConnId, setSourceConnId] = useState(initialSourceConnId ?? '');
  const [targetConnId, setTargetConnId] = useState('');
  const [mode, setMode] = useState<CloneMode>('schema_only');
  const [targetSchema, setTargetSchema] = useState('');
  const [includeForeignKeys, setIncludeForeignKeys] = useState(true);
  const [includeIndexes, setIncludeIndexes] = useState(true);
  const [batchSize, setBatchSize] = useState(500);

  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [tableFilter, setTableFilter] = useState('');

  const [ddlPreview, setDdlPreview] = useState<GeneratedDdlPlan | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [confirmExecute, setConfirmExecute] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialSourceConnId) {
      setSourceConnId(initialSourceConnId);
    }
  }, [initialSourceConnId]);

  useEffect(() => {
    if (!restoredCloneRun?.run.cloneOptions) return;
    const { run } = restoredCloneRun;
    const opts = run.cloneOptions!;
    setSourceConnId(run.sourceConnectionId);
    setTargetConnId(run.targetConnectionId);
    setMode(opts.mode);
    setTargetSchema(opts.targetSchema ?? '');
    setIncludeForeignKeys(opts.includeForeignKeys !== false);
    setIncludeIndexes(opts.includeIndexes !== false);
    setBatchSize(opts.batchSize ?? run.batchSize ?? 500);
    if (opts.includeTables && opts.includeTables.length > 0) {
      setSelectedTables([...opts.includeTables]);
    }
    setDdlPreview(null);
    setConfirmExecute(false);
  }, [restoredCloneRun]);

  const sourceSchema = sourceConnId ? schemasByConnId[sourceConnId] ?? null : null;

  useEffect(() => {
    if (!sourceConnId) {
      setSelectedTables([]);
      return;
    }
    const existing = schemasByConnId[sourceConnId];
    if (existing) {
      setSelectedTables(existing.tables.map((t) => t.name));
    } else {
      void onLoadSchema(sourceConnId).then((loaded) => {
        if (loaded) setSelectedTables(loaded.tables.map((t) => t.name));
      });
    }
    setDdlPreview(null);
    setConfirmExecute(false);
  }, [sourceConnId, schemasByConnId, onLoadSchema]);

  const toggleTable = (name: string) => {
    setSelectedTables((prev) =>
      prev.includes(name) ? prev.filter((t) => t !== name) : [...prev, name],
    );
    setDdlPreview(null);
  };

  const handlePreview = async () => {
    if (!projectId || !sourceConnId || !targetConnId) return;
    setLoadingPreview(true);
    setError(null);
    setConfirmExecute(false);
    try {
      const plan = await apiClient.previewClone(projectId, {
        sourceConnectionId: sourceConnId,
        targetConnectionId: targetConnId,
        options: {
          mode,
          ...(targetSchema.trim() ? { targetSchema: targetSchema.trim() } : {}),
          ...(selectedTables.length > 0 ? { includeTables: selectedTables } : {}),
          includeForeignKeys,
          includeIndexes,
          batchSize,
        },
      });
      setDdlPreview(plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleExecute = async () => {
    if (!projectId || !sourceConnId || !targetConnId || !confirmExecute) return;
    setExecuting(true);
    setError(null);
    try {
      const run = await apiClient.createClone(projectId, {
        sourceConnectionId: sourceConnId,
        targetConnectionId: targetConnId,
        options: {
          mode,
          ...(targetSchema.trim() ? { targetSchema: targetSchema.trim() } : {}),
          ...(selectedTables.length > 0 ? { includeTables: selectedTables } : {}),
          includeForeignKeys,
          includeIndexes,
          batchSize,
        },
        confirmCloneExecution: true,
      });
      setConfirmExecute(false);
      await onCloneDispatched(`Clone queued (${run.name}). Switched to Runs to monitor progress.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExecuting(false);
    }
  };

  const copySql = async () => {
    if (!ddlPreview) return;
    await navigator.clipboard.writeText(ddlPreview.allStatements.join('\n\n'));
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 1800);
  };

  const allSourceTables = sourceSchema?.tables ?? [];
  const filteredTables = tableFilter.trim()
    ? allSourceTables.filter((t) => t.name.toLowerCase().includes(tableFilter.trim().toLowerCase()))
    : allSourceTables;

  return (
    <div className="grid h-full grid-cols-1 overflow-hidden lg:grid-cols-12">
      {/* Left Config Pane */}
      <div className="flex flex-col gap-4 overflow-y-auto border-b border-[#2a323d] bg-[#161b22] p-5 lg:col-span-5 lg:border-b-0 lg:border-r">
        <div>
          <h2 className="text-sm font-semibold text-[#e6edf3]">Clone Database</h2>
          <p className="mt-0.5 text-xs text-[#8b949e]">
            Create tables in an empty or existing target database (same-engine or cross-engine
            PostgreSQL ↔ MySQL), optionally copying all existing rows in FK-safe order.
          </p>
        </div>

        {/* Source -> Target */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <FieldLabel>Source Database</FieldLabel>
            <Select
              value={sourceConnId}
              onChange={(e) => {
                setSourceConnId(e.target.value);
                setDdlPreview(null);
              }}
            >
              <option value="">Select source...</option>
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.config.engine}/{c.config.database})
                </option>
              ))}
            </Select>
          </div>
          <div>
            <FieldLabel>Target Database</FieldLabel>
            <Select
              value={targetConnId}
              onChange={(e) => {
                setTargetConnId(e.target.value);
                setDdlPreview(null);
              }}
            >
              <option value="">Select target...</option>
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.config.engine}/{c.config.database})
                </option>
              ))}
            </Select>
          </div>
        </div>

        {/* Clone Mode */}
        <div>
          <FieldLabel>Clone Mode</FieldLabel>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                {
                  id: 'schema_only',
                  title: 'Schema Only',
                  desc: 'Tables, PKs, indexes & FKs (0 rows)',
                },
                {
                  id: 'schema_and_data',
                  title: 'Schema + Existing Data',
                  desc: 'Create tables, copy rows, then FKs',
                },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMode(opt.id)}
                className={`cursor-pointer rounded-md border p-2.5 text-left transition ${
                  mode === opt.id
                    ? 'border-blue-500 bg-blue-500/10 text-[#e6edf3]'
                    : 'border-[#303845] bg-[#0d1117] text-[#8b949e] hover:border-[#485366]'
                }`}
              >
                <div className="text-xs font-semibold">{opt.title}</div>
                <div className="mt-0.5 text-[11px] text-[#8b949e]">{opt.desc}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Options Row */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <FieldLabel hint="optional">Target Schema</FieldLabel>
            <Input
              placeholder="auto (public / db name)"
              value={targetSchema}
              onChange={(e) => setTargetSchema(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel>Batch Size</FieldLabel>
            <Input
              type="number"
              min={50}
              max={5000}
              disabled={mode === 'schema_only'}
              value={batchSize}
              onChange={(e) => setBatchSize(Number(e.target.value) || 500)}
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-4 text-xs text-[#c9d1d9]">
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={includeForeignKeys}
              onChange={(e) => {
                setIncludeForeignKeys(e.target.checked);
                setDdlPreview(null);
              }}
            />
            Include Foreign Keys
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={includeIndexes}
              onChange={(e) => {
                setIncludeIndexes(e.target.checked);
                setDdlPreview(null);
              }}
            />
            Include Indexes
          </label>
        </div>

        {/* Table Checklist */}
        <div className="flex min-h-[180px] flex-1 flex-col overflow-hidden rounded-md border border-[#2a323d] bg-[#0d1117]">
          <div className="flex items-center justify-between border-b border-[#2a323d] px-3 py-2">
            <span className="text-xs font-medium text-[#c9d1d9]">
              Tables ({selectedTables.length}/{allSourceTables.length})
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedTables(allSourceTables.map((t) => t.name))}
                className="cursor-pointer text-[11px] text-blue-400 hover:underline"
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setSelectedTables([])}
                className="cursor-pointer text-[11px] text-[#8b949e] hover:underline"
              >
                None
              </button>
            </div>
          </div>

          {allSourceTables.length > 6 && (
            <div className="border-b border-[#2a323d] px-2 py-1.5">
              <input
                type="text"
                value={tableFilter}
                onChange={(e) => setTableFilter(e.target.value)}
                placeholder="Filter tables..."
                className="w-full bg-transparent px-1 text-xs text-[#e6edf3] placeholder-[#6e7681] outline-none"
              />
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-1.5">
            {!sourceConnId ? (
              <div className="py-8 text-center text-xs text-[#6e7681]">
                Select a source database to choose tables.
              </div>
            ) : !sourceSchema ? (
              <div className="py-8 text-center text-xs text-amber-300">
                Source connection has not been inspected yet. Inspect it from the Explorer sidebar
                first.
              </div>
            ) : (
              <div className="space-y-0.5">
                {filteredTables.map((t) => {
                  const checked = selectedTables.includes(t.name);
                  return (
                    <label
                      key={t.name}
                      className="flex cursor-pointer items-center justify-between rounded px-2 py-1 text-xs hover:bg-[#161b22]"
                    >
                      <span className="flex items-center gap-2 truncate">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleTable(t.name)}
                        />
                        <span className="truncate font-mono text-[#e6edf3]">{t.name}</span>
                      </span>
                      <span className="font-mono text-[10px] text-[#6e7681]">
                        {t.columns.length} cols
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {error && (
          <div className="rounded-md border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        <Button
          variant="primary"
          size="md"
          disabled={!sourceConnId || !targetConnId || selectedTables.length === 0 || loadingPreview}
          onClick={handlePreview}
        >
          {loadingPreview ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <FileCode2 className="h-4 w-4" />
          )}
          Generate &amp; Preview Target DDL
        </Button>
      </div>

      {/* Right SQL DDL Preview & Execute Pane */}
      <div className="flex flex-col overflow-hidden bg-[#0d1117] lg:col-span-7">
        <div className="flex items-center justify-between border-b border-[#2a323d] bg-[#161b22] px-5 py-3">
          <div className="flex items-center gap-2">
            <FileCode2 className="h-4 w-4 text-blue-400" />
            <span className="text-xs font-semibold text-[#e6edf3]">Generated Target SQL DDL</span>
            {ddlPreview && (
              <>
                <Badge variant={ddlPreview.targetEngine === 'postgres' ? 'postgres' : 'mysql'}>
                  {ddlPreview.targetEngine}
                </Badge>
                <Badge variant="neutral">{ddlPreview.tablesIncluded.length} tables</Badge>
                <Badge variant="neutral">{ddlPreview.allStatements.length} statements</Badge>
              </>
            )}
          </div>
          {ddlPreview && (
            <Button variant="secondary" size="xs" onClick={copySql}>
              {copiedSql ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedSql ? 'Copied' : 'Copy SQL'}
            </Button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {!ddlPreview ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <ArrowRight className="mb-2 h-6 w-6 text-[#303845]" />
              <p className="text-sm text-[#8b949e]">
                Configure source, target, and tables on the left, then click{' '}
                <strong>Generate &amp; Preview Target DDL</strong>.
              </p>
              <p className="mt-1 text-xs text-[#6e7681]">
                Nothing is executed until you review the SQL and confirm below.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {ddlPreview.warnings.length > 0 && (
                <Panel className="border-amber-500/35 bg-amber-500/5 p-3.5">
                  <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Cross-Engine Adjustments ({ddlPreview.warnings.length})
                  </div>
                  <ul className="max-h-36 list-disc space-y-1 overflow-y-auto pl-4 text-[11px] text-amber-200/90">
                    {ddlPreview.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </Panel>
              )}

              <pre className="overflow-x-auto rounded-lg border border-[#2a323d] bg-[#161b22] p-4 font-mono text-xs leading-relaxed text-[#e6edf3]">
                {ddlPreview.allStatements.join('\n\n')}
              </pre>
            </div>
          )}
        </div>

        {/* Sticky Execute Confirmation Footer */}
        {ddlPreview && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#2a323d] bg-[#161b22] px-5 py-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-[#c9d1d9]">
              <input
                type="checkbox"
                checked={confirmExecute}
                onChange={(e) => setConfirmExecute(e.target.checked)}
              />
              I reviewed the DDL and approve executing this{' '}
              <strong>{mode === 'schema_only' ? 'Schema Only' : 'Schema + Data'}</strong> clone on
              the target DB.
            </label>
            <Button
              variant="success"
              size="md"
              disabled={!confirmExecute || executing}
              onClick={handleExecute}
            >
              {executing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              Execute Clone
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
