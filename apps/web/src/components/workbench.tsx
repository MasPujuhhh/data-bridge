'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Copy,
  Database,
  GitBranch,
  Layers,
  Plus,
  RefreshCw,
  Server,
  X,
} from 'lucide-react';
import type {
  AgentSummaryDto,
  AuditLogDto,
  ConnectionSummaryDto,
  MigrationRunDto,
  NormalizedSchema,
  ProjectDto,
} from '@databridge/contracts';
import { API_BASE_URL, apiClient } from '@/lib/api-client';
import { AgentsProjectsModal } from './agents-modal';
import { CloneView } from './clone-view';
import { ConnectionModal } from './connection-modal';
import { ExplorerView } from './explorer-view';
import { MapperView } from './mapper-view';
import { NavigatorSidebar } from './navigator-sidebar';
import { RunsView } from './runs-view';
import { Button } from './ui';

type WorkspaceTab = 'explorer' | 'clone' | 'mapper' | 'runs';

export function DataBridgeWorkbench() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('explorer');
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [connections, setConnections] = useState<ConnectionSummaryDto[]>([]);
  const [agents, setAgents] = useState<AgentSummaryDto[]>([]);
  const [runs, setRuns] = useState<MigrationRunDto[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDto[]>([]);

  // Cached inspected schemas for the Database Navigator tree & views
  const [schemasByConnId, setSchemasByConnId] = useState<Record<string, NormalizedSchema>>({});
  const [loadingSchemaConnId, setLoadingSchemaConnId] = useState<string | null>(null);

  // Selected object in Left Navigator
  const [selectedConnId, setSelectedConnId] = useState<string | null>(null);
  const [selectedTableName, setSelectedTableName] = useState<string | null>(null);
  const [cloneSeedSourceId, setCloneSeedSourceId] = useState<string | undefined>(undefined);
  const [restoredMapperRun, setRestoredMapperRun] = useState<{
    run: MigrationRunDto;
    version: number;
  } | null>(null);
  const [restoredCloneRun, setRestoredCloneRun] = useState<{
    run: MigrationRunDto;
    version: number;
  } | null>(null);

  // Modals
  const [connModalOpen, setConnModalOpen] = useState(false);
  const [editingConn, setEditingConn] = useState<ConnectionSummaryDto | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);

  // Non-intrusive toast banner
  const [toast, setToast] = useState<{ kind: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  );
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((text: string, kind: 'info' | 'success' | 'error' = 'info') => {
    setToast({ kind, text });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 6000);
  }, []);

  const refreshData = useCallback(async () => {
    try {
      await apiClient.health();
      setApiOnline(true);

      let projectList = await apiClient.listProjects();
      // Auto-bootstrap a default workspace project on a brand-new installation
      if (projectList.length === 0) {
        const created = await apiClient.createProject({
          name: 'Default Workspace',
          description: 'Primary DataBridge workspace',
        });
        projectList = [created];
      }

      const [agentList, runList, logs] = await Promise.all([
        apiClient.listAgents(),
        apiClient.listMigrations(),
        apiClient.listAuditLogs(),
      ]);

      setProjects(projectList);
      setAgents(agentList);
      setRuns(runList);
      setAuditLogs(logs);

      const activeProjId =
        selectedProjectId && projectList.some((p) => p.id === selectedProjectId)
          ? selectedProjectId
          : projectList[0]!.id;

      if (activeProjId !== selectedProjectId) {
        setSelectedProjectId(activeProjId);
      }

      const connList = await apiClient.listConnections(activeProjId);
      setConnections(connList);

      setSelectedConnId((prev) => {
        if (prev && connList.some((c) => c.id === prev)) return prev;
        return connList[0]?.id ?? null;
      });
    } catch {
      setApiOnline(false);
    }
  }, [selectedProjectId]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  // Auto-poll every 3.5s while any run is queued/running
  const hasActiveRun = runs.some((r) => r.status === 'queued' || r.status === 'running');
  useEffect(() => {
    if (!hasActiveRun) return;
    const id = setInterval(() => {
      void refreshData();
    }, 3500);
    return () => clearInterval(id);
  }, [hasActiveRun, refreshData]);

  const loadCachedSchema = useCallback(async (connId: string): Promise<NormalizedSchema | null> => {
    setLoadingSchemaConnId(connId);
    try {
      const schema = await apiClient.getConnectionSchema(connId);
      setSchemasByConnId((prev) => ({ ...prev, [connId]: schema }));
      return schema;
    } catch {
      return null;
    } finally {
      setLoadingSchemaConnId((prev) => (prev === connId ? null : prev));
    }
  }, []);

  // Wait for an async agent task (test / inspect) and refresh UI when complete
  const pollTaskUntilDone = useCallback(
    async (taskId: string, onDone: () => Promise<void>, label: string) => {
      const started = Date.now();
      while (Date.now() - started < 30_000) {
        await new Promise((r) => setTimeout(r, 450));
        try {
          const t = await apiClient.getTaskStatus(taskId);
          if (t.status === 'completed') {
            await onDone();
            showToast(`${label} completed.`, 'success');
            return;
          }
          if (t.status === 'failed') {
            await refreshData();
            showToast(`${label} failed: ${t.error ?? 'Unknown error'}`, 'error');
            return;
          }
        } catch {
          return;
        }
      }
      showToast(`${label} is still running in the background.`, 'info');
    },
    [refreshData, showToast],
  );

  const handleTestSavedConnection = async (connId: string) => {
    if (!selectedProjectId) return;
    try {
      const { taskId } = await apiClient.enqueueTestConnection(selectedProjectId, connId);
      showToast('Testing connection via local agent...', 'info');
      void pollTaskUntilDone(taskId, refreshData, 'Connection test');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleInspectConnection = async (connId: string) => {
    if (!selectedProjectId) return;
    try {
      const { taskId } = await apiClient.enqueueInspectSchema(selectedProjectId, connId);
      showToast('Inspecting schema via local agent...', 'info');
      void pollTaskUntilDone(
        taskId,
        async () => {
          await refreshData();
          await loadCachedSchema(connId);
        },
        'Schema inspection',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDeleteConnection = async (conn: ConnectionSummaryDto) => {
    if (!window.confirm(`Delete connection "${conn.name}"? This cannot be undone.`)) return;
    try {
      await apiClient.deleteConnection(conn.id);
      if (selectedConnId === conn.id) {
        setSelectedConnId(null);
        setSelectedTableName(null);
      }
      setSchemasByConnId((prev) => {
        const next = { ...prev };
        delete next[conn.id];
        return next;
      });
      await refreshData();
      showToast(`Deleted connection "${conn.name}".`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleConnectionSaved = async (conn: ConnectionSummaryDto, autoInspect: boolean) => {
    await refreshData();
    setSelectedConnId(conn.id);
    setSelectedTableName(null);
    setActiveTab('explorer');
    if (autoInspect) {
      showToast(`Saved "${conn.name}". Inspecting tables automatically...`, 'success');
      await handleInspectConnection(conn.id);
    } else {
      showToast(`Saved "${conn.name}".`, 'success');
    }
  };

  const onlineAgentsCount = agents.filter((a) => a.status === 'online').length;
  const selectedConnection = connections.find((c) => c.id === selectedConnId) ?? null;
  const selectedSchema = selectedConnId ? schemasByConnId[selectedConnId] ?? null : null;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0d1117] text-[#e6edf3]">
      {/* Slim IDE Top Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[#2a323d] bg-[#161b22] px-3.5">
        {/* Left: Brand, Project Dropdown & Workspace Tabs */}
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex items-center gap-2 pr-1">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-blue-600 text-white">
              <Database className="h-4 w-4" />
            </div>
            <span className="text-sm font-semibold tracking-tight text-[#e6edf3]">DataBridge</span>
          </div>

          <span className="h-4 w-px bg-[#2a323d]" />

          {/* Project Picker */}
          <select
            value={selectedProjectId}
            onChange={(e) => {
              setSelectedProjectId(e.target.value);
              setSelectedConnId(null);
              setSelectedTableName(null);
            }}
            className="max-w-[170px] rounded border border-[#303845] bg-[#0d1117] px-2 py-1 text-xs font-medium text-[#e6edf3] outline-none focus:border-blue-500"
            title="Active Project"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <span className="h-4 w-px bg-[#2a323d]" />

          {/* Clean IDE Workspace Tabs */}
          <nav className="flex items-center gap-1">
            {(
              [
                { id: 'explorer', label: 'Explorer', icon: Layers },
                { id: 'clone', label: 'Clone DB', icon: Copy },
                { id: 'mapper', label: 'Migrate & Merge', icon: GitBranch },
                { id: 'runs', label: 'Runs & Logs', icon: Activity },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'bg-[#21262d] text-[#e6edf3] shadow-inner ring-1 ring-[#303845]'
                      : 'text-[#8b949e] hover:bg-[#1f2630] hover:text-[#e6edf3]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                  {tab.id === 'runs' && hasActiveRun && (
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-400" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Right: Quick Actions & Status Pills */}
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setEditingConn(null);
              setConnModalOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            New Connection
          </Button>

          <button
            type="button"
            onClick={() => setSettingsModalOpen(true)}
            className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition ${
              onlineAgentsCount > 0
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/15'
            }`}
            title="Manage Local Agents & Projects"
          >
            <Server className="h-3.5 w-3.5" />
            <span>
              {onlineAgentsCount > 0 ? `${onlineAgentsCount} Agent Online` : 'No Agent Online'}
            </span>
          </button>

          <span
            className="flex items-center gap-1.5 rounded border border-[#2a323d] bg-[#0d1117] px-2 py-1 font-mono text-[11px] text-[#8b949e]"
            title={`Control Plane API: ${API_BASE_URL}`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                apiOnline === true
                  ? 'bg-emerald-400'
                  : apiOnline === false
                    ? 'bg-rose-400'
                    : 'bg-slate-500'
              }`}
            />
            API
          </span>

          <Button
            variant="ghost"
            size="xs"
            onClick={() => void refreshData()}
            title="Refresh workspace"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </div>
      </header>

      {/* Slim Dismissible Status Toast */}
      {toast && (
        <div
          className={`flex shrink-0 items-center justify-between border-b px-4 py-1.5 text-xs ${
            toast.kind === 'error'
              ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              : toast.kind === 'success'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-blue-500/30 bg-blue-500/10 text-blue-200'
          }`}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="cursor-pointer opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Desktop IDE Split: Left Database Navigator + Right Workspace */}
      <div className="flex flex-1 overflow-hidden">
        <NavigatorSidebar
          connections={connections}
          schemasByConnId={schemasByConnId}
          loadingSchemaConnId={loadingSchemaConnId}
          selectedConnId={selectedConnId}
          selectedTableName={selectedTableName}
          onSelectConnection={(connId) => {
            setSelectedConnId(connId);
            setSelectedTableName(null);
            setActiveTab('explorer');
          }}
          onSelectTable={(connId, tableName) => {
            setSelectedConnId(connId);
            setSelectedTableName(tableName);
            setActiveTab('explorer');
          }}
          onOpenNewConnection={() => {
            setEditingConn(null);
            setConnModalOpen(true);
          }}
          onEditConnection={(conn) => {
            setEditingConn(conn);
            setConnModalOpen(true);
          }}
          onInspectConnection={(connId) => void handleInspectConnection(connId)}
          onLoadCachedSchema={async (connId) => {
            await loadCachedSchema(connId);
          }}
        />

        <main className="flex-1 overflow-hidden bg-[#0d1117]">
          <div className={activeTab === 'explorer' ? 'h-full' : 'hidden'}>
            <ExplorerView
              connection={selectedConnection}
              schema={selectedSchema}
              selectedTableName={selectedTableName}
              onSelectTable={(connId, tableName) => {
                setSelectedConnId(connId);
                setSelectedTableName(tableName);
              }}
              onOpenNewConnection={() => {
                setEditingConn(null);
                setConnModalOpen(true);
              }}
              onEditConnection={(conn) => {
                setEditingConn(conn);
                setConnModalOpen(true);
              }}
              onTestConnection={(connId) => void handleTestSavedConnection(connId)}
              onInspectConnection={(connId) => void handleInspectConnection(connId)}
              onDeleteConnection={(conn) => void handleDeleteConnection(conn)}
              onQuickCloneFrom={(connId) => {
                setCloneSeedSourceId(connId || undefined);
                setActiveTab('clone');
              }}
              onOpenMapper={() => setActiveTab('mapper')}
            />
          </div>

          <div className={activeTab === 'clone' ? 'h-full' : 'hidden'}>
            <CloneView
              projectId={selectedProjectId}
              connections={connections}
              schemasByConnId={schemasByConnId}
              initialSourceConnId={cloneSeedSourceId}
              restoredCloneRun={restoredCloneRun}
              onLoadSchema={loadCachedSchema}
              onCloneDispatched={async (msg) => {
                await refreshData();
                setActiveTab('runs');
                showToast(msg, 'success');
              }}
            />
          </div>

          <div className={activeTab === 'mapper' ? 'h-full' : 'hidden'}>
            <MapperView
              projectId={selectedProjectId}
              connections={connections}
              restoredRun={restoredMapperRun}
              onLoadSchema={loadCachedSchema}
              onMigrationDispatched={async (msg) => {
                await refreshData();
                setActiveTab('runs');
                showToast(msg, 'success');
              }}
            />
          </div>

          <div className={activeTab === 'runs' ? 'h-full' : 'hidden'}>
            <RunsView
              runs={runs}
              auditLogs={auditLogs}
              onRestoreMigrationRun={(run) => {
                setRestoredMapperRun({ run, version: Date.now() });
                setActiveTab('mapper');
              }}
              onRestoreCloneRun={(run) => {
                setRestoredCloneRun({ run, version: Date.now() });
                setActiveTab('clone');
              }}
            />
          </div>
        </main>
      </div>

      {/* Modals */}
      <ConnectionModal
        open={connModalOpen}
        onClose={() => setConnModalOpen(false)}
        projectId={selectedProjectId}
        editingConnection={editingConn}
        hasOnlineAgent={onlineAgentsCount > 0}
        onSaved={handleConnectionSaved}
      />

      <AgentsProjectsModal
        open={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProject={(id) => {
          setSelectedProjectId(id);
          setSelectedConnId(null);
          setSelectedTableName(null);
        }}
        agents={agents}
        onRefresh={refreshData}
      />
    </div>
  );
}
