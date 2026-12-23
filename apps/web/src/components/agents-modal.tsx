'use client';

import { useState } from 'react';
import { Check, Copy, FolderPlus, Plus, Server, Terminal } from 'lucide-react';
import type { AgentSummaryDto, ProjectDto } from '@databridge/contracts';
import { API_BASE_URL, apiClient } from '@/lib/api-client';
import { Badge, Button, FieldLabel, Input, Modal } from './ui';

interface AgentsProjectsModalProps {
  open: boolean;
  onClose: () => void;
  projects: ProjectDto[];
  selectedProjectId: string;
  onSelectProject: (id: string) => void;
  agents: AgentSummaryDto[];
  onRefresh: () => Promise<void>;
}

export function AgentsProjectsModal({
  open,
  onClose,
  projects,
  selectedProjectId,
  onSelectProject,
  agents,
  onRefresh,
}: AgentsProjectsModalProps) {
  const [section, setSection] = useState<'agents' | 'projects'>('agents');
  const [newAgentName, setNewAgentName] = useState('');
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [shellMode, setShellMode] = useState<'powershell' | 'bash'>('powershell');
  const [copied, setCopied] = useState(false);

  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectDesc, setNewProjectDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const agentCommand = issuedToken
    ? shellMode === 'powershell'
      ? `$env:DATABRIDGE_AGENT_TOKEN="${issuedToken}"; pnpm --filter @databridge/agent start -- worker --api-url ${API_BASE_URL}`
      : `DATABRIDGE_AGENT_TOKEN="${issuedToken}" pnpm --filter @databridge/agent start -- worker --api-url ${API_BASE_URL}`
    : '';

  const handleRegisterAgent = async () => {
    if (!newAgentName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.registerAgent({ name: newAgentName.trim() });
      setIssuedToken(res.agentToken);
      setNewAgentName('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateProject = async () => {
    if (!newProjectName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await apiClient.createProject({
        name: newProjectName.trim(),
        ...(newProjectDesc.trim() ? { description: newProjectDesc.trim() } : {}),
      });
      setNewProjectName('');
      setNewProjectDesc('');
      onSelectProject(created.id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const copyCommand = async () => {
    if (!agentCommand) return;
    await navigator.clipboard.writeText(agentCommand);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Workspace Settings — Local Agents & Projects"
      subtitle="Local agents connect outbound to this Control Plane so private/localhost databases never need exposed ports."
      maxWidth="max-w-2xl"
    >
      <div className="space-y-4">
        {/* Clean Pill Switcher */}
        <div className="flex gap-1 rounded-md border border-[#2a323d] bg-[#0d1117] p-1">
          <button
            type="button"
            onClick={() => setSection('agents')}
            className={`flex flex-1 cursor-pointer items-center justify-center gap-2 rounded py-1.5 text-xs font-medium transition ${
              section === 'agents'
                ? 'bg-[#21262d] text-[#e6edf3]'
                : 'text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            <Server className="h-3.5 w-3.5" />
            Local Execution Agents ({agents.length})
          </button>
          <button
            type="button"
            onClick={() => setSection('projects')}
            className={`flex flex-1 cursor-pointer items-center justify-center gap-2 rounded py-1.5 text-xs font-medium transition ${
              section === 'projects'
                ? 'bg-[#21262d] text-[#e6edf3]'
                : 'text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            <FolderPlus className="h-3.5 w-3.5" />
            Projects ({projects.length})
          </button>
        </div>

        {error && (
          <div className="rounded-md border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        {section === 'agents' ? (
          <div className="space-y-4">
            <div className="flex gap-2">
              <Input
                placeholder="New agent name (e.g. dev-laptop, vpn-runner)"
                value={newAgentName}
                onChange={(e) => setNewAgentName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleRegisterAgent()}
              />
              <Button variant="primary" size="md" onClick={handleRegisterAgent} disabled={busy}>
                <Plus className="h-4 w-4" />
                Register Agent
              </Button>
            </div>

            {issuedToken && (
              <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold text-emerald-300">
                    <Terminal className="h-3.5 w-3.5" />
                    Agent Token Issued (shown once — run in terminal)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <div className="flex rounded border border-[#303845] bg-[#0d1117] p-0.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setShellMode('powershell')}
                        className={`cursor-pointer rounded px-1.5 py-0.5 ${
                          shellMode === 'powershell'
                            ? 'bg-[#21262d] text-[#e6edf3]'
                            : 'text-[#8b949e]'
                        }`}
                      >
                        PowerShell
                      </button>
                      <button
                        type="button"
                        onClick={() => setShellMode('bash')}
                        className={`cursor-pointer rounded px-1.5 py-0.5 ${
                          shellMode === 'bash' ? 'bg-[#21262d] text-[#e6edf3]' : 'text-[#8b949e]'
                        }`}
                      >
                        Bash
                      </button>
                    </div>
                    <Button variant="secondary" size="xs" onClick={copyCommand}>
                      {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      {copied ? 'Copied' : 'Copy Command'}
                    </Button>
                  </div>
                </div>
                <pre className="overflow-x-auto rounded bg-[#0d1117] p-2.5 font-mono text-[11px] text-emerald-200">
                  {agentCommand}
                </pre>
              </div>
            )}

            <div className="overflow-hidden rounded-md border border-[#2a323d]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#2a323d] bg-[#0d1117] text-[11px] uppercase tracking-wider text-[#8b949e]">
                  <tr>
                    <th className="px-3 py-2">Agent</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Engines</th>
                    <th className="px-3 py-2">Last Heartbeat</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2a323d]">
                  {agents.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-3 py-6 text-center text-[#8b949e]">
                        No agents registered yet.
                      </td>
                    </tr>
                  ) : (
                    agents.map((a) => (
                      <tr key={a.id} className="bg-[#161b22]">
                        <td className="px-3 py-2.5 font-medium text-[#e6edf3]">{a.name}</td>
                        <td className="px-3 py-2.5">
                          <Badge variant={a.status === 'online' ? 'success' : 'neutral'}>
                            {a.status}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-[#8b949e]">
                          {a.supportedEngines.join(', ')}
                        </td>
                        <td className="px-3 py-2.5 text-[#8b949e]">
                          {a.lastHeartbeatAt
                            ? new Date(a.lastHeartbeatAt).toLocaleTimeString()
                            : 'never'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <div className="sm:col-span-5">
                <FieldLabel>Project Name</FieldLabel>
                <Input
                  placeholder="e.g. Core Billing Migration"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                />
              </div>
              <div className="sm:col-span-5">
                <FieldLabel>Description (optional)</FieldLabel>
                <Input
                  placeholder="Optional notes"
                  value={newProjectDesc}
                  onChange={(e) => setNewProjectDesc(e.target.value)}
                />
              </div>
              <div className="flex items-end sm:col-span-2">
                <Button
                  variant="primary"
                  size="md"
                  className="w-full"
                  onClick={handleCreateProject}
                  disabled={busy}
                >
                  Create
                </Button>
              </div>
            </div>

            <div className="divide-y divide-[#2a323d] overflow-hidden rounded-md border border-[#2a323d]">
              {projects.map((p) => {
                const active = p.id === selectedProjectId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      onSelectProject(p.id);
                      onClose();
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-left transition ${
                      active ? 'bg-blue-500/10' : 'bg-[#161b22] hover:bg-[#1c222b]'
                    }`}
                  >
                    <div>
                      <div className="text-sm font-medium text-[#e6edf3]">{p.name}</div>
                      {p.description && (
                        <div className="text-xs text-[#8b949e]">{p.description}</div>
                      )}
                    </div>
                    {active && <Badge variant="info">Active</Badge>}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
