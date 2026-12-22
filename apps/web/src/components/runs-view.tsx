'use client';

import { useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  ShieldCheck,
} from 'lucide-react';
import type { AuditLogDto, MigrationRunDto } from '@databridge/contracts';
import { Badge, Panel } from './ui';

interface RunsViewProps {
  runs: MigrationRunDto[];
  auditLogs: AuditLogDto[];
}

export function RunsView({ runs, auditLogs }: RunsViewProps) {
  const [subTab, setSubTab] = useState<'runs' | 'audit'>('runs');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const activeRun =
    runs.find((r) => r.id === selectedRunId) ?? runs[0] ?? null;

  const statusVariant = (status: MigrationRunDto['status']) => {
    if (status === 'completed') return 'success';
    if (status === 'failed') return 'danger';
    if (status === 'running') return 'info';
    return 'neutral';
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Top Sub-Tab Bar */}
      <div className="flex items-center justify-between border-b border-[#2a323d] bg-[#161b22] px-5 py-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubTab('runs')}
            className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              subTab === 'runs'
                ? 'bg-blue-600/20 text-blue-300 ring-1 ring-blue-500/40'
                : 'text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            Migration &amp; Clone Runs ({runs.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('audit')}
            className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              subTab === 'audit'
                ? 'bg-blue-600/20 text-blue-300 ring-1 ring-blue-500/40'
                : 'text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Security Audit Logs ({auditLogs.length})
          </button>
        </div>
      </div>

      {subTab === 'audit' ? (
        <div className="flex-1 overflow-auto p-5">
          <div className="overflow-hidden rounded-lg border border-[#2a323d] bg-[#161b22]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#2a323d] bg-[#0d1117] text-[11px] uppercase tracking-wider text-[#8b949e]">
                <tr>
                  <th className="px-4 py-2.5">Time</th>
                  <th className="px-4 py-2.5">Action</th>
                  <th className="px-4 py-2.5">Actor</th>
                  <th className="px-4 py-2.5">Resource</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2a323d]">
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#1c222b]">
                    <td className="whitespace-nowrap px-4 py-2 font-mono text-[11px] text-[#8b949e]">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-2">
                      <Badge
                        variant={
                          log.action.includes('FAILED')
                            ? 'danger'
                            : log.action.includes('COMPLETED') || log.action.includes('CREATED')
                              ? 'success'
                              : 'neutral'
                        }
                      >
                        {log.action}
                      </Badge>
                    </td>
                    <td className="px-4 py-2 font-mono text-[#c9d1d9]">{log.actor}</td>
                    <td className="px-4 py-2 font-mono text-[11px] text-[#8b949e]">
                      {log.resourceType}:{log.resourceId ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
          {/* Left Runs List */}
          <div className="overflow-y-auto border-b border-[#2a323d] bg-[#161b22] lg:col-span-4 lg:border-b-0 lg:border-r">
            {runs.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#8b949e]">
                No migration or clone runs yet.
              </div>
            ) : (
              <div className="divide-y divide-[#2a323d]">
                {runs.map((run) => {
                  const selected = activeRun?.id === run.id;
                  return (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => setSelectedRunId(run.id)}
                      className={`w-full cursor-pointer px-4 py-3 text-left transition ${
                        selected ? 'bg-blue-500/10' : 'hover:bg-[#1c222b]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-[#e6edf3]">
                          {run.name}
                        </span>
                        <Badge variant={statusVariant(run.status)}>{run.status}</Badge>
                      </div>
                      <div className="mt-1 flex items-center justify-between font-mono text-[11px] text-[#8b949e]">
                        <span>
                          {run.mode} · batch {run.batchSize}
                        </span>
                        <span>{new Date(run.createdAt).toLocaleTimeString()}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Run Detail & Validation Report */}
          <div className="overflow-y-auto bg-[#0d1117] p-5 lg:col-span-8">
            {!activeRun ? (
              <div className="flex h-full items-center justify-center text-xs text-[#8b949e]">
                Select a run on the left to inspect its details and validation report.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-[#e6edf3]">{activeRun.name}</h2>
                    <p className="mt-0.5 font-mono text-xs text-[#8b949e]">
                      Run ID: {activeRun.id} · Mode: {activeRun.mode} · Started{' '}
                      {new Date(activeRun.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <Badge variant={statusVariant(activeRun.status)}>{activeRun.status}</Badge>
                </div>

                {activeRun.error && (
                  <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-200">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold">Execution Error</div>
                      <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] text-rose-300">
                        {activeRun.error}
                      </pre>
                    </div>
                  </div>
                )}

                {activeRun.status === 'running' && activeRun.latestProgress && (
                  <Panel className="p-4 text-xs">
                    <div className="flex items-center gap-2 font-semibold text-blue-300">
                      <Clock className="h-4 w-4" />
                      In Progress — {activeRun.latestProgress.table} (Batch #
                      {activeRun.latestProgress.batchIndex + 1})
                    </div>
                    <div className="mt-2 font-mono text-[#c9d1d9]">
                      Read: {activeRun.latestProgress.rowsReadSoFar} · Written:{' '}
                      {activeRun.latestProgress.rowsWrittenSoFar} · Failed:{' '}
                      {activeRun.latestProgress.rowsFailedSoFar}
                    </div>
                  </Panel>
                )}

                {activeRun.report ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                      {[
                        { label: 'Verdict', value: activeRun.report.verdict },
                        {
                          label: 'Inserted',
                          value:
                            activeRun.report.execution.totals.rowsInserted ??
                            activeRun.report.execution.totals.rowsWritten,
                        },
                        {
                          label: 'Matched',
                          value: activeRun.report.execution.totals.rowsMatched ?? 0,
                        },
                        {
                          label: 'Updated',
                          value: activeRun.report.execution.totals.rowsUpdated ?? 0,
                        },
                        { label: 'Failed', value: activeRun.report.execution.totals.rowsFailed },
                      ].map((kpi) => (
                        <Panel key={kpi.label} className="p-3">
                          <div className="text-[11px] text-[#8b949e]">{kpi.label}</div>
                          <div className="mt-1 font-mono text-sm font-semibold text-[#e6edf3]">
                            {String(kpi.value)}
                          </div>
                        </Panel>
                      ))}
                    </div>

                    <Panel className="overflow-hidden">
                      <div className="flex items-center justify-between border-b border-[#2a323d] bg-[#0d1117] px-4 py-2.5 text-xs font-semibold text-[#c9d1d9]">
                        <span>Per-Table Validation Summary</span>
                        {activeRun.report.validation && (
                          <span className="flex items-center gap-1 text-emerald-300">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            FK Integrity:{' '}
                            {(() => {
                              const orphans = activeRun.report.validation.tables.reduce(
                                (sum, t) => sum + t.orphanForeignKeyCount,
                                0,
                              );
                              return orphans === 0 ? '0 Violations' : `${orphans} Orphan(s)`;
                            })()}
                          </span>
                        )}
                      </div>
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-[#2a323d] text-[11px] uppercase text-[#8b949e]">
                          <tr>
                            <th className="px-4 py-2">Table</th>
                            <th className="px-4 py-2">Read</th>
                            <th className="px-4 py-2">Inserted</th>
                            <th className="px-4 py-2">Matched</th>
                            <th className="px-4 py-2">Updated</th>
                            <th className="px-4 py-2">Failed</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#2a323d] font-mono">
                          {activeRun.report.execution.tables.map((tbl) => (
                            <tr key={tbl.targetTable} className="hover:bg-[#1c222b]">
                              <td className="px-4 py-2 text-[#e6edf3]">{tbl.targetTable}</td>
                              <td className="px-4 py-2 text-[#c9d1d9]">{tbl.rowsRead}</td>
                              <td className="px-4 py-2 text-emerald-300">
                                {tbl.rowsInserted ?? tbl.rowsWritten}
                              </td>
                              <td className="px-4 py-2 text-blue-300">{tbl.rowsMatched ?? 0}</td>
                              <td className="px-4 py-2 text-amber-300">{tbl.rowsUpdated ?? 0}</td>
                              <td className="px-4 py-2 text-rose-300">{tbl.rowsFailed}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </Panel>
                  </div>
                ) : activeRun.status === 'completed' ? (
                  <Panel className="flex items-center gap-2.5 p-4 text-xs text-emerald-300">
                    <CheckCircle2 className="h-4 w-4" />
                    Schema clone completed cleanly and target database schema snapshot was
                    automatically refreshed.
                  </Panel>
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
