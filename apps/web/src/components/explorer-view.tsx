'use client';

import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Database,
  GitBranch,
  KeyRound,
  Link2,
  ListTree,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Table2,
  Trash2,
} from 'lucide-react';
import type { ConnectionSummaryDto, NormalizedSchema } from '@databridge/contracts';
import { Badge, Button, Panel } from './ui';

interface ExplorerViewProps {
  connection: ConnectionSummaryDto | null;
  schema: NormalizedSchema | null;
  selectedTableName: string | null;
  onSelectTable: (connId: string, tableName: string | null) => void;
  onOpenNewConnection: () => void;
  onEditConnection: (conn: ConnectionSummaryDto) => void;
  onTestConnection: (connId: string) => void;
  onInspectConnection: (connId: string) => void;
  onDeleteConnection: (conn: ConnectionSummaryDto) => void;
  onQuickCloneFrom: (connId: string) => void;
  onOpenMapper: () => void;
}

export function ExplorerView({
  connection,
  schema,
  selectedTableName,
  onSelectTable,
  onOpenNewConnection,
  onEditConnection,
  onTestConnection,
  onInspectConnection,
  onDeleteConnection,
  onQuickCloneFrom,
  onOpenMapper,
}: ExplorerViewProps) {
  const [tableTab, setTableTab] = useState<'columns' | 'fks' | 'indexes'>('columns');
  const [tableFilter, setTableFilter] = useState('');

  if (!connection) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-lg text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-[#2a323d] bg-[#161b22]">
            <Database className="h-6 w-6 text-blue-400" />
          </div>
          <h2 className="text-lg font-semibold text-[#e6edf3]">DataBridge Workbench</h2>
          <p className="mt-1.5 text-sm text-[#8b949e]">
            Select a database or table from the left navigator to inspect its structure, or pick a
            workflow below.
          </p>
          <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <button
              type="button"
              onClick={onOpenNewConnection}
              className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-[#2a323d] bg-[#161b22] p-4 text-center transition hover:border-blue-500/50 hover:bg-[#1c222b]"
            >
              <Plus className="h-5 w-5 text-blue-400" />
              <span className="text-xs font-semibold text-[#e6edf3]">New Connection</span>
              <span className="text-[11px] text-[#8b949e]">Test before saving</span>
            </button>
            <button
              type="button"
              onClick={() => onQuickCloneFrom('')}
              className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-[#2a323d] bg-[#161b22] p-4 text-center transition hover:border-blue-500/50 hover:bg-[#1c222b]"
            >
              <Copy className="h-5 w-5 text-emerald-400" />
              <span className="text-xs font-semibold text-[#e6edf3]">Clone Database</span>
              <span className="text-[11px] text-[#8b949e]">Schema only or + data</span>
            </button>
            <button
              type="button"
              onClick={onOpenMapper}
              className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-[#2a323d] bg-[#161b22] p-4 text-center transition hover:border-blue-500/50 hover:bg-[#1c222b]"
            >
              <GitBranch className="h-5 w-5 text-amber-400" />
              <span className="text-xs font-semibold text-[#e6edf3]">Migrate &amp; Merge</span>
              <span className="text-[11px] text-[#8b949e]">ID transform &amp; dedup</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const selectedTable =
    selectedTableName && schema
      ? schema.tables.find((t) => t.name === selectedTableName) ?? null
      : null;

  // ---- TABLE INSPECTOR VIEW (DBeaver Table Properties) ----
  if (selectedTable) {
    const pkCols = new Set(selectedTable.primaryKey?.columns ?? []);
    const fkCols = new Set(selectedTable.foreignKeys.flatMap((fk) => fk.columns));

    return (
      <div className="flex h-full flex-col overflow-hidden">
        {/* Breadcrumb & Table Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2a323d] bg-[#161b22] px-5 py-3">
          <div className="flex items-center gap-2 text-sm">
            <button
              type="button"
              onClick={() => onSelectTable(connection.id, null)}
              className="cursor-pointer text-[#8b949e] hover:text-[#e6edf3]"
            >
              {connection.name}
            </button>
            <span className="text-[#485366]">/</span>
            <span className="flex items-center gap-1.5 font-mono font-semibold text-[#e6edf3]">
              <Table2 className="h-4 w-4 text-blue-400" />
              {selectedTable.schema}.{selectedTable.name}
            </span>
            <Badge variant={connection.config.engine === 'postgres' ? 'postgres' : 'mysql'}>
              {connection.config.engine}
            </Badge>
          </div>

          <div className="flex items-center gap-1.5">
            {(
              [
                { id: 'columns', label: `Columns (${selectedTable.columns.length})` },
                { id: 'fks', label: `Foreign Keys (${selectedTable.foreignKeys.length})` },
                {
                  id: 'indexes',
                  label: `Indexes & Unique (${selectedTable.indexes.length + selectedTable.uniqueConstraints.length})`,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTableTab(tab.id)}
                className={`cursor-pointer rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  tableTab === tab.id
                    ? 'bg-blue-600/20 text-blue-300 ring-1 ring-blue-500/40'
                    : 'text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Tabular Inspector Content */}
        <div className="flex-1 overflow-auto p-5">
          {tableTab === 'columns' && (
            <div className="overflow-hidden rounded-lg border border-[#2a323d] bg-[#161b22]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#2a323d] bg-[#0d1117] text-[11px] uppercase tracking-wider text-[#8b949e]">
                  <tr>
                    <th className="w-10 px-3 py-2.5 text-center">#</th>
                    <th className="px-3 py-2.5">Column Name</th>
                    <th className="px-3 py-2.5">Native Type</th>
                    <th className="px-3 py-2.5">Normalized</th>
                    <th className="px-3 py-2.5">Nullable</th>
                    <th className="px-3 py-2.5">Default</th>
                    <th className="px-3 py-2.5">Keys / Extra</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2a323d]">
                  {selectedTable.columns.map((col) => (
                    <tr key={col.name} className="hover:bg-[#1c222b]">
                      <td className="px-3 py-2 text-center font-mono text-[#6e7681]">
                        {col.ordinalPosition}
                      </td>
                      <td className="px-3 py-2 font-mono font-medium text-[#e6edf3]">{col.name}</td>
                      <td className="px-3 py-2 font-mono text-[#c9d1d9]">{col.rawType}</td>
                      <td className="px-3 py-2">
                        <Badge variant="neutral">{col.normalizedType}</Badge>
                      </td>
                      <td className="px-3 py-2 font-mono text-[#8b949e]">
                        {col.nullable ? 'YES' : 'NOT NULL'}
                      </td>
                      <td className="max-w-xs truncate px-3 py-2 font-mono text-[11px] text-[#8b949e]">
                        {col.defaultValue ?? '—'}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          {pkCols.has(col.name) && (
                            <Badge variant="warning">
                              <KeyRound className="h-2.5 w-2.5" />
                              PK
                            </Badge>
                          )}
                          {fkCols.has(col.name) && (
                            <Badge variant="info">
                              <Link2 className="h-2.5 w-2.5" />
                              FK
                            </Badge>
                          )}
                          {col.isAutoIncrement && <Badge variant="success">AUTO</Badge>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tableTab === 'fks' && (
            <div className="overflow-hidden rounded-lg border border-[#2a323d] bg-[#161b22]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#2a323d] bg-[#0d1117] text-[11px] uppercase tracking-wider text-[#8b949e]">
                  <tr>
                    <th className="px-3 py-2.5">Constraint Name</th>
                    <th className="px-3 py-2.5">Columns</th>
                    <th className="px-3 py-2.5">References</th>
                    <th className="px-3 py-2.5">ON DELETE</th>
                    <th className="px-3 py-2.5">ON UPDATE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2a323d]">
                  {selectedTable.foreignKeys.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-8 text-center text-[#8b949e]">
                        No foreign keys defined on this table.
                      </td>
                    </tr>
                  ) : (
                    selectedTable.foreignKeys.map((fk) => (
                      <tr key={fk.name} className="hover:bg-[#1c222b]">
                        <td className="px-3 py-2.5 font-mono text-[#e6edf3]">{fk.name}</td>
                        <td className="px-3 py-2.5 font-mono text-blue-300">
                          {fk.columns.join(', ')}
                        </td>
                        <td className="px-3 py-2.5 font-mono">
                          <button
                            type="button"
                            onClick={() => onSelectTable(connection.id, fk.referencedTable)}
                            className="cursor-pointer text-emerald-300 hover:underline"
                          >
                            {fk.referencedTable}({fk.referencedColumns.join(', ')})
                          </button>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[#8b949e]">{fk.onDelete}</td>
                        <td className="px-3 py-2.5 font-mono text-[#8b949e]">{fk.onUpdate}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {tableTab === 'indexes' && (
            <div className="space-y-4">
              <div className="overflow-hidden rounded-lg border border-[#2a323d] bg-[#161b22]">
                <div className="border-b border-[#2a323d] bg-[#0d1117] px-3.5 py-2 text-xs font-semibold text-[#c9d1d9]">
                  Unique Constraints ({selectedTable.uniqueConstraints.length})
                </div>
                <table className="w-full text-left text-xs">
                  <tbody className="divide-y divide-[#2a323d]">
                    {selectedTable.uniqueConstraints.length === 0 ? (
                      <tr>
                        <td className="px-3.5 py-4 text-[#8b949e]">None</td>
                      </tr>
                    ) : (
                      selectedTable.uniqueConstraints.map((u) => (
                        <tr key={u.name} className="hover:bg-[#1c222b]">
                          <td className="px-3.5 py-2 font-mono text-[#e6edf3]">{u.name}</td>
                          <td className="px-3.5 py-2 font-mono text-blue-300">
                            ({u.columns.join(', ')})
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="overflow-hidden rounded-lg border border-[#2a323d] bg-[#161b22]">
                <div className="border-b border-[#2a323d] bg-[#0d1117] px-3.5 py-2 text-xs font-semibold text-[#c9d1d9]">
                  Indexes ({selectedTable.indexes.length})
                </div>
                <table className="w-full text-left text-xs">
                  <tbody className="divide-y divide-[#2a323d]">
                    {selectedTable.indexes.length === 0 ? (
                      <tr>
                        <td className="px-3.5 py-4 text-[#8b949e]">None</td>
                      </tr>
                    ) : (
                      selectedTable.indexes.map((idx) => (
                        <tr key={idx.name} className="hover:bg-[#1c222b]">
                          <td className="px-3.5 py-2 font-mono text-[#e6edf3]">{idx.name}</td>
                          <td className="px-3.5 py-2 font-mono text-[#c9d1d9]">
                            ({idx.columns.join(', ')})
                          </td>
                          <td className="px-3.5 py-2">
                            <div className="flex gap-1">
                              {idx.isPrimary && <Badge variant="warning">PRIMARY</Badge>}
                              {idx.isUnique && <Badge variant="info">UNIQUE</Badge>}
                              {idx.method && <Badge variant="neutral">{idx.method}</Badge>}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ---- CONNECTION OVERVIEW VIEW ----
  const tables = schema?.tables ?? [];
  const filteredTables = tableFilter.trim()
    ? tables.filter((t) => t.name.toLowerCase().includes(tableFilter.trim().toLowerCase()))
    : tables;

  const sslLabel =
    connection.config.ssl === true
      ? 'Required (strict)'
      : typeof connection.config.ssl === 'object' && connection.config.ssl !== null
        ? 'Required (allow self-signed)'
        : 'Disabled';

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Connection Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2a323d] bg-[#161b22] px-5 py-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#303845] bg-[#0d1117]">
            <Database
              className={`h-4 w-4 ${
                connection.config.engine === 'postgres' ? 'text-sky-400' : 'text-amber-400'
              }`}
            />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold text-[#e6edf3]">{connection.name}</h1>
              <Badge variant={connection.config.engine === 'postgres' ? 'postgres' : 'mysql'}>
                {connection.config.engine}
              </Badge>
              <Badge variant="neutral">{connection.role}</Badge>
              {connection.lastTestOk === true && <Badge variant="success">Connected</Badge>}
              {connection.lastTestOk === false && <Badge variant="danger">Failed</Badge>}
            </div>
            <p className="mt-0.5 font-mono text-xs text-[#8b949e]">
              {connection.config.username}@{connection.config.host}:{connection.config.port}/
              {connection.config.database}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => onEditConnection(connection)}>
            <Pencil className="h-3.5 w-3.5" />
            Edit
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onTestConnection(connection.id)}>
            <PlugZap className="h-3.5 w-3.5 text-blue-400" />
            Test
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onInspectConnection(connection.id)}>
            <RefreshCw className="h-3.5 w-3.5 text-emerald-400" />
            Inspect Schema
          </Button>
          <Button variant="primary" size="sm" onClick={() => onQuickCloneFrom(connection.id)}>
            <Copy className="h-3.5 w-3.5" />
            Clone From Here
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-rose-400 hover:bg-rose-500/10 hover:text-rose-300"
            onClick={() => onDeleteConnection(connection)}
            title="Delete Connection"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Main Connection Details & Tables List */}
      <div className="flex-1 space-y-5 overflow-y-auto p-5">
        {/* Saved Configuration & Diagnostics */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Panel className="p-4 lg:col-span-2">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[#8b949e]">
              Connection Configuration
            </h3>
            <div className="grid grid-cols-2 gap-x-6 gap-y-2.5 text-xs sm:grid-cols-3">
              <div>
                <div className="text-[11px] text-[#6e7681]">Host</div>
                <div className="mt-0.5 font-mono text-[#e6edf3]">{connection.config.host}</div>
              </div>
              <div>
                <div className="text-[11px] text-[#6e7681]">Port</div>
                <div className="mt-0.5 font-mono text-[#e6edf3]">{connection.config.port}</div>
              </div>
              <div>
                <div className="text-[11px] text-[#6e7681]">Database</div>
                <div className="mt-0.5 font-mono text-[#e6edf3]">{connection.config.database}</div>
              </div>
              <div>
                <div className="text-[11px] text-[#6e7681]">Username</div>
                <div className="mt-0.5 font-mono text-[#e6edf3]">{connection.config.username}</div>
              </div>
              <div>
                <div className="text-[11px] text-[#6e7681]">SSL Mode</div>
                <div className="mt-0.5 text-[#c9d1d9]">{sslLabel}</div>
              </div>
              <div>
                <div className="text-[11px] text-[#6e7681]">Password</div>
                <div className="mt-0.5 font-mono text-[#8b949e]">AES-256-GCM Encrypted</div>
              </div>
            </div>
          </Panel>

          <Panel className="p-4">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[#8b949e]">
              Last Diagnostics
            </h3>
            {connection.lastTestResult ? (
              <div className="space-y-2 text-xs">
                <div className="flex items-center gap-1.5 font-medium">
                  {connection.lastTestResult.ok ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      <span className="text-emerald-300">
                        Healthy ({connection.lastTestResult.latencyMs} ms)
                      </span>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="h-4 w-4 text-rose-400" />
                      <span className="text-rose-300">Connection Failed</span>
                    </>
                  )}
                </div>
                {connection.lastTestResult.serverVersion && (
                  <div className="font-mono text-[11px] text-[#c9d1d9]">
                    {connection.lastTestResult.serverVersion}
                  </div>
                )}
                {connection.lastTestResult.error && (
                  <div className="rounded bg-rose-500/10 p-2 font-mono text-[11px] text-rose-300">
                    {connection.lastTestResult.error.message}
                  </div>
                )}
                {connection.lastTestedAt && (
                  <div className="text-[11px] text-[#6e7681]">
                    Tested {new Date(connection.lastTestedAt).toLocaleString()}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-[#8b949e]">
                Not tested yet. Click <strong>Test</strong> above to verify reachability via your
                local agent.
              </p>
            )}
          </Panel>
        </div>

        {/* Tables Directory */}
        <Panel className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2a323d] px-4 py-3">
            <div className="flex items-center gap-2">
              <ListTree className="h-4 w-4 text-[#8b949e]" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#c9d1d9]">
                Inspected Tables ({tables.length})
              </h3>
              {schema && (
                <span className="text-[11px] text-[#6e7681]">
                  · {schema.serverVersion} · inspected{' '}
                  {new Date(schema.inspectedAt).toLocaleTimeString()}
                </span>
              )}
            </div>
            {tables.length > 0 && (
              <input
                type="text"
                value={tableFilter}
                onChange={(e) => setTableFilter(e.target.value)}
                placeholder="Filter tables..."
                className="w-56 rounded border border-[#303845] bg-[#0d1117] px-2.5 py-1 text-xs text-[#e6edf3] placeholder-[#6e7681] outline-none focus:border-blue-500"
              />
            )}
          </div>

          {!schema ? (
            <div className="px-4 py-10 text-center">
              <p className="text-xs text-[#8b949e]">
                Schema has not been inspected yet for this connection.
              </p>
              <Button
                variant="primary"
                size="sm"
                className="mt-3"
                onClick={() => onInspectConnection(connection.id)}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Inspect Schema Now
              </Button>
            </div>
          ) : filteredTables.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-[#8b949e]">
              {tables.length === 0
                ? 'This database currently has 0 tables (empty database — ready as a clone target!).'
                : 'No tables match your filter.'}
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#2a323d] bg-[#0d1117] text-[11px] uppercase tracking-wider text-[#8b949e]">
                <tr>
                  <th className="px-4 py-2">Table</th>
                  <th className="px-4 py-2">Schema</th>
                  <th className="px-4 py-2">Columns</th>
                  <th className="px-4 py-2">Primary Key</th>
                  <th className="px-4 py-2">Foreign Keys</th>
                  <th className="px-4 py-2">Indexes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2a323d]">
                {filteredTables.map((t) => (
                  <tr
                    key={`${t.schema}.${t.name}`}
                    onClick={() => onSelectTable(connection.id, t.name)}
                    className="cursor-pointer transition hover:bg-[#1c222b]"
                  >
                    <td className="px-4 py-2 font-mono font-medium text-blue-300">
                      <span className="flex items-center gap-2">
                        <Table2 className="h-3.5 w-3.5 text-[#6e7681]" />
                        {t.name}
                      </span>
                    </td>
                    <td className="px-4 py-2 font-mono text-[#8b949e]">{t.schema}</td>
                    <td className="px-4 py-2 font-mono text-[#c9d1d9]">{t.columns.length}</td>
                    <td className="px-4 py-2 font-mono text-[#8b949e]">
                      {t.primaryKey?.columns.join(', ') || '—'}
                    </td>
                    <td className="px-4 py-2 font-mono text-[#8b949e]">{t.foreignKeys.length}</td>
                    <td className="px-4 py-2 font-mono text-[#8b949e]">{t.indexes.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>
    </div>
  );
}
