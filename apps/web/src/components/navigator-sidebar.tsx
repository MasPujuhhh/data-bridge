'use client';

import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Database,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Table2,
} from 'lucide-react';
import type { ConnectionSummaryDto, NormalizedSchema } from '@databridge/contracts';
import { Button, cn } from './ui';

interface NavigatorSidebarProps {
  connections: ConnectionSummaryDto[];
  schemasByConnId: Record<string, NormalizedSchema>;
  loadingSchemaConnId: string | null;
  selectedConnId: string | null;
  selectedTableName: string | null;
  onSelectConnection: (connId: string) => void;
  onSelectTable: (connId: string, tableName: string) => void;
  onOpenNewConnection: () => void;
  onEditConnection: (conn: ConnectionSummaryDto) => void;
  onInspectConnection: (connId: string) => void;
  onLoadCachedSchema: (connId: string) => Promise<void>;
}

export function NavigatorSidebar({
  connections,
  schemasByConnId,
  loadingSchemaConnId,
  selectedConnId,
  selectedTableName,
  onSelectConnection,
  onSelectTable,
  onOpenNewConnection,
  onEditConnection,
  onInspectConnection,
  onLoadCachedSchema,
}: NavigatorSidebarProps) {
  const [search, setSearch] = useState('');
  const [expandedConnIds, setExpandedConnIds] = useState<Record<string, boolean>>({});

  const toggleExpand = async (conn: ConnectionSummaryDto) => {
    const nextOpen = !expandedConnIds[conn.id];
    setExpandedConnIds((prev) => ({ ...prev, [conn.id]: nextOpen }));
    if (nextOpen && !schemasByConnId[conn.id] && conn.lastInspectedAt) {
      await onLoadCachedSchema(conn.id);
    }
  };

  const query = search.trim().toLowerCase();

  const filteredConnections = useMemo(() => {
    if (!query) return connections;
    return connections.filter((conn) => {
      if (
        conn.name.toLowerCase().includes(query) ||
        conn.config.database.toLowerCase().includes(query) ||
        conn.config.host.toLowerCase().includes(query)
      ) {
        return true;
      }
      const schema = schemasByConnId[conn.id];
      return schema?.tables.some((t) => t.name.toLowerCase().includes(query)) ?? false;
    });
  }, [connections, schemasByConnId, query]);

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-[#2a323d] bg-[#161b22]">
      {/* Navigator Header */}
      <div className="flex items-center justify-between border-b border-[#2a323d] px-3 py-2.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8b949e]">
          Database Navigator
        </span>
        <Button
          variant="ghost"
          size="xs"
          onClick={onOpenNewConnection}
          title="New Database Connection"
        >
          <Plus className="h-3.5 w-3.5" />
          New
        </Button>
      </div>

      {/* Quick Tree Search */}
      <div className="border-b border-[#2a323d] p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6e7681]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter connections or tables..."
            className="w-full rounded border border-[#2a323d] bg-[#0d1117] py-1 pl-8 pr-2.5 text-xs text-[#e6edf3] placeholder-[#6e7681] outline-none focus:border-blue-500"
          />
        </div>
      </div>

      {/* Tree Content */}
      <div className="flex-1 overflow-y-auto p-1.5">
        {filteredConnections.length === 0 ? (
          <div className="px-3 py-8 text-center">
            <Database className="mx-auto mb-2 h-6 w-6 text-[#485366]" />
            <p className="text-xs text-[#8b949e]">
              {connections.length === 0
                ? 'No database connections yet.'
                : 'No matching connections or tables.'}
            </p>
            {connections.length === 0 && (
              <Button
                variant="primary"
                size="xs"
                className="mt-3"
                onClick={onOpenNewConnection}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Connection
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-0.5">
            {filteredConnections.map((conn) => {
              const isExpanded = Boolean(expandedConnIds[conn.id]) || Boolean(query);
              const isConnSelected = selectedConnId === conn.id && !selectedTableName;
              const schema = schemasByConnId[conn.id];
              const isLoading = loadingSchemaConnId === conn.id;
              const tables = schema
                ? query
                  ? schema.tables.filter(
                      (t) =>
                        t.name.toLowerCase().includes(query) ||
                        conn.name.toLowerCase().includes(query),
                    )
                  : schema.tables
                : [];

              const statusColor =
                conn.lastTestOk === true
                  ? 'bg-emerald-400'
                  : conn.lastTestOk === false
                    ? 'bg-rose-400'
                    : 'bg-[#485366]';

              const engineColor =
                conn.config.engine === 'postgres' ? 'text-sky-400' : 'text-amber-400';

              return (
                <div key={conn.id} className="select-none">
                  {/* Connection Row */}
                  <div
                    className={cn(
                      'group flex items-center gap-1 rounded px-1.5 py-1.5 text-xs transition',
                      isConnSelected
                        ? 'bg-blue-500/15 text-[#e6edf3]'
                        : 'text-[#c9d1d9] hover:bg-[#1f2630]',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => toggleExpand(conn)}
                      className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[#8b949e] hover:bg-[#2a323d] hover:text-[#e6edf3]"
                      title={isExpanded ? 'Collapse tables' : 'Expand tables'}
                    >
                      {isLoading ? (
                        <Loader2 className="h-3 w-3 animate-spin text-blue-400" />
                      ) : isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onSelectConnection(conn.id);
                        if (conn.lastInspectedAt && !schema) {
                          void onLoadCachedSchema(conn.id);
                        }
                      }}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                    >
                      <span className="relative shrink-0">
                        <Database className={cn('h-3.5 w-3.5', engineColor)} />
                        <span
                          className={cn(
                            'absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-[#161b22]',
                            statusColor,
                          )}
                        />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium leading-tight">{conn.name}</div>
                        <div className="truncate font-mono text-[10px] text-[#6e7681]">
                          {conn.config.engine === 'postgres' ? 'PG' : 'MY'} · {conn.config.database}
                        </div>
                      </div>
                    </button>

                    {/* Hover quick actions (Edit / Inspect) */}
                    <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onInspectConnection(conn.id);
                        }}
                        className="rounded p-1 text-[#8b949e] hover:bg-[#2a323d] hover:text-[#e6edf3]"
                        title="Inspect / Refresh Schema"
                      >
                        <RefreshCw className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditConnection(conn);
                        }}
                        className="rounded p-1 text-[#8b949e] hover:bg-[#2a323d] hover:text-[#e6edf3]"
                        title="Edit Connection"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {/* Expanded Tables Tree */}
                  {isExpanded && (
                    <div className="ml-4 border-l border-[#2a323d] pl-2 py-0.5">
                      {!conn.lastInspectedAt && !schema ? (
                        <button
                          type="button"
                          onClick={() => onInspectConnection(conn.id)}
                          className="flex w-full cursor-pointer items-center gap-1.5 rounded px-2 py-1 text-[11px] text-blue-400 hover:bg-[#1f2630]"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Inspect schema to load tables
                        </button>
                      ) : isLoading ? (
                        <div className="px-2 py-1 text-[11px] text-[#8b949e]">
                          Loading tables...
                        </div>
                      ) : tables.length === 0 ? (
                        <div className="px-2 py-1 text-[11px] text-[#6e7681]">
                          {schema ? '0 tables in database' : 'Click Inspect to load tables'}
                        </div>
                      ) : (
                        <>
                          <div className="px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[#6e7681]">
                            Tables ({tables.length})
                          </div>
                          {tables.map((t) => {
                            const active =
                              selectedConnId === conn.id && selectedTableName === t.name;
                            return (
                              <button
                                key={`${t.schema}.${t.name}`}
                                type="button"
                                onClick={() => onSelectTable(conn.id, t.name)}
                                className={cn(
                                  'flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 text-left text-xs transition',
                                  active
                                    ? 'bg-blue-500/15 font-medium text-blue-200'
                                    : 'text-[#c9d1d9] hover:bg-[#1f2630]',
                                )}
                              >
                                <span className="flex min-w-0 items-center gap-1.5">
                                  <Table2 className="h-3 w-3 shrink-0 text-[#8b949e]" />
                                  <span className="truncate font-mono text-[11px]">{t.name}</span>
                                </span>
                                <span className="shrink-0 font-mono text-[10px] text-[#6e7681]">
                                  {t.columns.length}
                                </span>
                              </button>
                            );
                          })}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Quick Add */}
      <div className="border-t border-[#2a323d] p-2">
        <Button
          variant="secondary"
          size="sm"
          className="w-full"
          onClick={onOpenNewConnection}
        >
          <Plus className="h-3.5 w-3.5" />
          New Connection
        </Button>
      </div>
    </aside>
  );
}
