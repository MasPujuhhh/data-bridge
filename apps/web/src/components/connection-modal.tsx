'use client';

import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  Eye,
  EyeOff,
  Loader2,
  PlugZap,
  Save,
} from 'lucide-react';
import type {
  ConnectionSummaryDto,
  ConnectionTestResult,
  DatabaseConnectionConfig,
  DatabaseEngine,
} from '@databridge/contracts';
import { apiClient } from '@/lib/api-client';
import { Button, FieldLabel, Input, Modal, Select } from './ui';

interface ConnectionModalProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  editingConnection?: ConnectionSummaryDto | null;
  hasOnlineAgent: boolean;
  onSaved: (conn: ConnectionSummaryDto, autoInspect: boolean) => Promise<void>;
}

interface FormState {
  name: string;
  role: 'source' | 'target' | 'both';
  engine: DatabaseEngine;
  host: string;
  port: number;
  database: string;
  schema: string;
  username: string;
  password: string;
  ssl: 'false' | 'true' | 'insecure';
  connectTimeoutMs: number;
  queryTimeoutMs: number;
}

function defaultForm(): FormState {
  return {
    name: '',
    role: 'both',
    engine: 'postgres',
    host: '127.0.0.1',
    port: 5432,
    database: '',
    schema: '',
    username: 'postgres',
    password: '',
    ssl: 'false',
    connectTimeoutMs: 10000,
    queryTimeoutMs: 30000,
  };
}

function sslValueFromSummary(ssl: ConnectionSummaryDto['config']['ssl']): 'false' | 'true' | 'insecure' {
  if (ssl === true) return 'true';
  if (typeof ssl === 'object' && ssl !== null) {
    return ssl.rejectUnauthorized === false ? 'insecure' : 'true';
  }
  return 'false';
}

export function ConnectionModal({
  open,
  onClose,
  projectId,
  editingConnection,
  hasOnlineAgent,
  onSaved,
}: ConnectionModalProps) {
  const isEditing = Boolean(editingConnection);
  const [form, setForm] = useState<FormState>(defaultForm);
  const [showPassword, setShowPassword] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [autoInspect, setAutoInspect] = useState(true);

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTestResult(null);
    setSaveError(null);
    setShowPassword(false);
    setShowAdvanced(false);

    if (editingConnection) {
      setForm({
        name: editingConnection.name,
        role: editingConnection.role,
        engine: editingConnection.config.engine,
        host: editingConnection.config.host,
        port: editingConnection.config.port,
        database: editingConnection.config.database,
        schema: editingConnection.config.schema ?? '',
        username: editingConnection.config.username,
        password: '',
        ssl: sslValueFromSummary(editingConnection.config.ssl),
        connectTimeoutMs: editingConnection.config.connectTimeoutMs ?? 10000,
        queryTimeoutMs: editingConnection.config.queryTimeoutMs ?? 30000,
      });
      setAutoInspect(false);
    } else {
      setForm(defaultForm());
      setAutoInspect(true);
    }
  }, [open, editingConnection]);

  const selectEngine = (engine: DatabaseEngine) => {
    setTestResult(null);
    setForm((prev) => {
      const nextPort =
        engine === 'postgres'
          ? prev.port === 3306
            ? 5432
            : prev.port
          : prev.port === 5432
            ? 3306
            : prev.port;
      const nextUser =
        engine === 'postgres'
          ? prev.username === 'root'
            ? 'postgres'
            : prev.username
          : prev.username === 'postgres'
            ? 'root'
            : prev.username;
      return { ...prev, engine, port: nextPort, username: nextUser };
    });
  };

  const buildConfigPayload = (): Omit<DatabaseConnectionConfig, 'password'> & {
    password?: string;
  } => {
    const ssl =
      form.ssl === 'true'
        ? true
        : form.ssl === 'insecure'
          ? { rejectUnauthorized: false }
          : false;

    return {
      engine: form.engine,
      host: form.host.trim(),
      port: Number(form.port),
      database: form.database.trim(),
      username: form.username.trim(),
      ...(form.password.length > 0 ? { password: form.password } : isEditing ? {} : { password: '' }),
      ssl,
      ...(form.schema.trim() ? { schema: form.schema.trim() } : {}),
      connectTimeoutMs: Number(form.connectTimeoutMs) || 10000,
      queryTimeoutMs: Number(form.queryTimeoutMs) || 30000,
    };
  };

  const canTest = Boolean(
    projectId && form.host.trim() && form.port && form.database.trim() && form.username.trim(),
  );

  const canSave = Boolean(canTest && form.name.trim());

  const handleTestBeforeSave = async () => {
    if (!canTest) return;
    setTesting(true);
    setTestResult(null);
    setSaveError(null);
    try {
      const { result } = await apiClient.testDraftConnection(projectId, {
        ...(editingConnection ? { connectionId: editingConnection.id } : {}),
        config: buildConfigPayload(),
      });
      setTestResult(result);
    } catch (error) {
      setTestResult({
        ok: false,
        engine: form.engine,
        latencyMs: 0,
        error: {
          code: 'REQUEST_FAILED',
          message: error instanceof Error ? error.message : String(error),
        },
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      const config = buildConfigPayload();
      let saved: ConnectionSummaryDto;
      if (editingConnection) {
        saved = await apiClient.updateConnection(editingConnection.id, {
          name: form.name.trim(),
          role: form.role,
          config,
        });
      } else {
        saved = await apiClient.createConnection(projectId, {
          name: form.name.trim(),
          role: form.role,
          config: { ...config, password: config.password ?? '' },
        });
      }
      await onSaved(saved, autoInspect);
      onClose();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEditing ? `Edit Connection — ${editingConnection?.name}` : 'New Database Connection'}
      subtitle="Test your connection via local agent before saving. Credentials are encrypted with AES-256-GCM."
      maxWidth="max-w-xl"
      footer={
        <>
          <Button
            variant="secondary"
            size="md"
            disabled={!canTest || testing || saving}
            onClick={handleTestBeforeSave}
          >
            {testing ? (
              <Loader2 className="h-4 w-4 animate-spin text-blue-400" />
            ) : (
              <PlugZap className="h-4 w-4 text-blue-400" />
            )}
            {testing ? 'Testing...' : 'Test Connection'}
          </Button>

          <div className="flex items-center gap-2">
            <Button variant="ghost" size="md" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="md"
              disabled={!canSave || saving || testing}
              onClick={handleSave}
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {isEditing ? 'Save Changes' : 'Save Connection'}
            </Button>
          </div>
        </>
      }
    >
      <div className="space-y-4">
        {/* Engine Selector (DBeaver style) */}
        <div>
          <FieldLabel>Database Engine</FieldLabel>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'postgres', label: 'PostgreSQL', port: '5432', accent: 'sky' },
                { id: 'mysql', label: 'MySQL', port: '3306', accent: 'amber' },
                { id: 'mariadb', label: 'MariaDB', port: '3306', accent: 'amber' },
              ] as const
            ).map((item) => {
              const active = form.engine === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectEngine(item.id)}
                  className={`flex cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 text-left transition ${
                    active
                      ? 'border-blue-500 bg-blue-500/10 text-[#e6edf3]'
                      : 'border-[#303845] bg-[#0d1117] text-[#8b949e] hover:border-[#485366] hover:text-[#e6edf3]'
                  }`}
                >
                  <Database
                    className={`h-4 w-4 shrink-0 ${
                      item.accent === 'sky' ? 'text-sky-400' : 'text-amber-400'
                    }`}
                  />
                  <div>
                    <div className="text-xs font-semibold">{item.label}</div>
                    <div className="font-mono text-[10px] text-[#6e7681]">port {item.port}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Name & Role */}
        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2">
            <FieldLabel hint="Display name in sidebar">Connection Name</FieldLabel>
            <Input
              placeholder="e.g. Production PG or Local MySQL"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div>
            <FieldLabel>Role</FieldLabel>
            <Select
              value={form.role}
              onChange={(e) => setForm({ ...form, role: e.target.value as FormState['role'] })}
            >
              <option value="both">Source &amp; Target</option>
              <option value="source">Source Only</option>
              <option value="target">Target Only</option>
            </Select>
          </div>
        </div>

        {/* Host, Port, Database */}
        <div className="grid grid-cols-12 gap-3">
          <div className="col-span-5">
            <FieldLabel>Host</FieldLabel>
            <Input
              placeholder="127.0.0.1"
              value={form.host}
              onChange={(e) => {
                setTestResult(null);
                setForm({ ...form, host: e.target.value });
              }}
            />
          </div>
          <div className="col-span-3">
            <FieldLabel>Port</FieldLabel>
            <Input
              type="number"
              value={form.port}
              onChange={(e) => {
                setTestResult(null);
                setForm({ ...form, port: Number(e.target.value) });
              }}
            />
          </div>
          <div className="col-span-4">
            <FieldLabel>Database</FieldLabel>
            <Input
              placeholder="whatsapp_gateway"
              value={form.database}
              onChange={(e) => {
                setTestResult(null);
                setForm({ ...form, database: e.target.value });
              }}
            />
          </div>
        </div>

        {/* Username & Password */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <FieldLabel>Username</FieldLabel>
            <Input
              placeholder="postgres"
              value={form.username}
              onChange={(e) => {
                setTestResult(null);
                setForm({ ...form, username: e.target.value });
              }}
            />
          </div>
          <div>
            <FieldLabel hint={isEditing ? 'Leave blank to keep saved password' : undefined}>
              Password
            </FieldLabel>
            <div className="relative">
              <Input
                type={showPassword ? 'text' : 'password'}
                placeholder={isEditing ? '•••••••• (unchanged)' : 'Database password'}
                className="pr-9"
                value={form.password}
                onChange={(e) => {
                  setTestResult(null);
                  setForm({ ...form, password: e.target.value });
                }}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#6e7681] hover:text-[#c9d1d9]"
                tabIndex={-1}
              >
                {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        </div>

        {/* Collapsible Advanced Options */}
        <div className="rounded-md border border-[#2a323d] bg-[#0d1117]/50">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-xs font-medium text-[#8b949e] hover:text-[#e6edf3]"
          >
            <span className="flex items-center gap-1.5">
              {showAdvanced ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              Advanced Options (SSL, Default Schema, Timeouts)
            </span>
          </button>

          {showAdvanced && (
            <div className="grid grid-cols-2 gap-3 border-t border-[#2a323d] p-3">
              <div>
                <FieldLabel>SSL Mode</FieldLabel>
                <Select
                  value={form.ssl}
                  onChange={(e) =>
                    setForm({ ...form, ssl: e.target.value as FormState['ssl'] })
                  }
                >
                  <option value="false">Disabled (localhost / private)</option>
                  <option value="true">SSL Required (strict verify)</option>
                  <option value="insecure">SSL Allow Self-Signed</option>
                </Select>
              </div>
              <div>
                <FieldLabel hint="optional">Default Schema</FieldLabel>
                <Input
                  placeholder={form.engine === 'postgres' ? 'public' : form.database || 'schema'}
                  value={form.schema}
                  onChange={(e) => setForm({ ...form, schema: e.target.value })}
                />
              </div>
              <div>
                <FieldLabel>Connect Timeout (ms)</FieldLabel>
                <Input
                  type="number"
                  value={form.connectTimeoutMs}
                  onChange={(e) =>
                    setForm({ ...form, connectTimeoutMs: Number(e.target.value) })
                  }
                />
              </div>
              <div>
                <FieldLabel>Query Timeout (ms)</FieldLabel>
                <Input
                  type="number"
                  value={form.queryTimeoutMs}
                  onChange={(e) => setForm({ ...form, queryTimeoutMs: Number(e.target.value) })}
                />
              </div>
            </div>
          )}
        </div>

        {/* Auto-inspect toggle on create */}
        {!isEditing && (
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[#c9d1d9]">
            <input
              type="checkbox"
              checked={autoInspect}
              onChange={(e) => setAutoInspect(e.target.checked)}
              className="rounded border-[#303845] bg-[#0d1117]"
            />
            Automatically inspect tables &amp; schema right after saving
          </label>
        )}

        {/* Agent Offline Hint */}
        {!hasOnlineAgent && (
          <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>
              No local agent is online. Start your agent to run <strong>Test Connection</strong> and
              inspect local/private databases.
            </span>
          </div>
        )}

        {/* Inline Pre-Save Test Result */}
        {testResult && (
          <div
            className={`flex items-start gap-2.5 rounded-md border px-3.5 py-2.5 text-xs ${
              testResult.ok
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-semibold">
                {testResult.ok
                  ? `Connection Successful (${testResult.latencyMs} ms)`
                  : `Connection Failed${testResult.error?.code ? ` [${testResult.error.code}]` : ''}`}
              </div>
              {testResult.ok && testResult.serverVersion && (
                <div className="mt-0.5 font-mono text-[11px] text-emerald-300/90">
                  {testResult.serverVersion}
                </div>
              )}
              {!testResult.ok && testResult.error?.message && (
                <div className="mt-0.5 break-words font-mono text-[11px] text-rose-300">
                  {testResult.error.message}
                </div>
              )}
            </div>
          </div>
        )}

        {saveError && (
          <div className="rounded-md border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {saveError}
          </div>
        )}
      </div>
    </Modal>
  );
}
