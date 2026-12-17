import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Database,
  FolderSync,
  Gauge,
  HardDrive,
  Server,
  Share2,
  Users,
  X,
} from 'lucide-react';
import type {
  MySqlConnectionConfig,
  RowRateLimitConfig,
  SharedDatabaseMeta,
} from '../engine/types';
import type { CloudUser } from '../cloud/supabaseClient';

export type ConnectionsTab = 'mysql' | 'shared' | 'architecture';

interface ConnectionsAndLimitsModalProps {
  isOpen: boolean;
  initialTab: ConnectionsTab;
  onClose: () => void;

  // Local MySQL
  mysqlConfig: MySqlConnectionConfig;
  isMySqlConnected: boolean;
  mysqlStatusMessage: string | null;
  onTestMySql: (cfg: MySqlConnectionConfig) => Promise<string[]>;
  onConnectMySql: (cfg: MySqlConnectionConfig) => Promise<void>;
  onDisconnectMySql: () => void;

  // Shared Databases
  user: CloudUser | null;
  activeDbName: string;
  sharedDatabases: SharedDatabaseMeta[];
  onOpenAuthModal: () => void;
  onShareActiveDatabase: (memberEmails: string[]) => Promise<SharedDatabaseMeta>;
  onJoinSharedByCode: (shareCode: string) => Promise<void>;
  onLoadSharedIntoWorkspace: (shared: SharedDatabaseMeta) => Promise<void>;
  onInviteToSharedDb: (sharedId: string, email: string, role: 'editor' | 'viewer') => Promise<void>;

  // Row Rate Limits & Web Architecture
  rateLimitConfig: RowRateLimitConfig;
  rowsUsedLastMinute: number;
  onUpdateRateLimitConfig: (next: RowRateLimitConfig) => void;
  onSaveToGoogleDriveOrLocalFolder: () => Promise<void>;
  storageUsageSummary: string;
}

export function ConnectionsAndLimitsModal({
  isOpen,
  initialTab,
  onClose,
  mysqlConfig,
  isMySqlConnected,
  mysqlStatusMessage,
  onTestMySql,
  onConnectMySql,
  onDisconnectMySql,
  user,
  activeDbName,
  sharedDatabases,
  onOpenAuthModal,
  onShareActiveDatabase,
  onJoinSharedByCode,
  onLoadSharedIntoWorkspace,
  onInviteToSharedDb,
  rateLimitConfig,
  rowsUsedLastMinute,
  onUpdateRateLimitConfig,
  onSaveToGoogleDriveOrLocalFolder,
  storageUsageSummary,
}: ConnectionsAndLimitsModalProps) {
  const [tab, setTab] = useState<ConnectionsTab>(initialTab);

  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
    }
  }, [isOpen, initialTab]);

  // MySQL local form state
  const [mysqlDraft, setMysqlDraft] = useState<MySqlConnectionConfig>(mysqlConfig);
  const [mysqlDbs, setMysqlDbs] = useState<string[]>([]);
  const [mysqlBusy, setMysqlBusy] = useState(false);
  const [mysqlError, setMysqlError] = useState<string | null>(null);
  const [mysqlSuccess, setMysqlSuccess] = useState<string | null>(null);

  // Shared DB form state
  const [inviteEmailsDraft, setInviteEmailsDraft] = useState('');
  const [joinCodeDraft, setJoinCodeDraft] = useState('');
  const [sharedBusy, setSharedBusy] = useState(false);
  const [sharedFeedback, setSharedFeedback] = useState<string | null>(null);
  const [sharedError, setSharedError] = useState<string | null>(null);
  const [copiedCodeId, setCopiedCodeId] = useState<string | null>(null);
  const [perDbInviteEmail, setPerDbInviteEmail] = useState<Record<string, string>>({});

  // Rate limit form
  const [limitDraft, setLimitDraft] = useState<RowRateLimitConfig>(rateLimitConfig);
  const [driveSyncMsg, setDriveSyncMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleTestMySql = async () => {
    setMysqlBusy(true);
    setMysqlError(null);
    setMysqlSuccess(null);
    try {
      const dbs = await onTestMySql(mysqlDraft);
      setMysqlDbs(dbs);
      setMysqlSuccess(`Connected! Found ${dbs.length} MySQL schemas.`);
      if (!mysqlDraft.database && dbs.length > 0) {
        const firstUserDb = dbs.find((d) => !['information_schema', 'mysql', 'performance_schema', 'sys'].includes(d)) ?? dbs[0];
        setMysqlDraft((p) => ({ ...p, database: firstUserDb }));
      }
    } catch (err) {
      setMysqlError(err instanceof Error ? err.message : 'MySQL connection failed.');
    } finally {
      setMysqlBusy(false);
    }
  };

  const handleConnectMySql = async (e: React.FormEvent) => {
    e.preventDefault();
    setMysqlBusy(true);
    setMysqlError(null);
    try {
      await onConnectMySql(mysqlDraft);
      onClose();
    } catch (err) {
      setMysqlError(err instanceof Error ? err.message : 'Could not connect to MySQL.');
    } finally {
      setMysqlBusy(false);
    }
  };

  const handleShareActive = async (e: React.FormEvent) => {
    e.preventDefault();
    setSharedBusy(true);
    setSharedError(null);
    setSharedFeedback(null);
    try {
      const emails = inviteEmailsDraft
        .split(/[,;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await onShareActiveDatabase(emails);
      setInviteEmailsDraft('');
      setSharedFeedback(`Shared "${created.name}" — Code: ${created.shareCode}`);
    } catch (err) {
      setSharedError(err instanceof Error ? err.message : 'Could not share database.');
    } finally {
      setSharedBusy(false);
    }
  };

  const handleJoinCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCodeDraft.trim()) return;
    setSharedBusy(true);
    setSharedError(null);
    setSharedFeedback(null);
    try {
      await onJoinSharedByCode(joinCodeDraft.trim());
      setJoinCodeDraft('');
      setSharedFeedback('Joined shared database!');
    } catch (err) {
      setSharedError(err instanceof Error ? err.message : 'Failed to join shared DB.');
    } finally {
      setSharedBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Connections, Collaboration, and Architecture Limits"
    >
      <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-lg border border-slate-300 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="h-12 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-[#F4F7FB] dark:bg-[#0E131D] shrink-0">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <h2
              className="text-sm font-semibold text-slate-900 dark:text-slate-100"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Connections, Shared DBs &amp; Architecture Limits
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 pt-3 flex items-center gap-1 border-b border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#0E131D] shrink-0">
          <button
            type="button"
            onClick={() => setTab('mysql')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              tab === 'mysql'
                ? 'border-blue-600 text-blue-700 dark:text-blue-400'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            <span>Local MySQL Server</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('shared')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              tab === 'shared'
                ? 'border-blue-600 text-blue-700 dark:text-blue-400'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Shared Databases ({sharedDatabases.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('architecture')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              tab === 'architecture'
                ? 'border-blue-600 text-blue-700 dark:text-blue-400'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Gauge className="w-3.5 h-3.5" />
            <span>Row Limits &amp; Storage</span>
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {tab === 'mysql' && (
            <form onSubmit={handleConnectMySql} className="space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
                <span>
                  Connect directly to a running local MySQL server (e.g. <code className="font-mono">127.0.0.1:3306</code>).
                </span>
                {isMySqlConnected && (
                  <button
                    type="button"
                    onClick={() => {
                      onDisconnectMySql();
                      onClose();
                    }}
                    className="h-7 px-2.5 rounded text-xs font-semibold text-red-700 dark:text-red-400 border border-red-300 dark:border-red-800 hover:bg-red-50 dark:hover:bg-red-950/30"
                  >
                    Disconnect MySQL
                  </button>
                )}
              </div>

              {mysqlStatusMessage && (
                <div className="p-2.5 rounded border border-emerald-300 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/20 text-xs text-emerald-800 dark:text-emerald-300">
                  {mysqlStatusMessage}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2 space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Host
                  </label>
                  <input
                    type="text"
                    value={mysqlDraft.host}
                    onChange={(e) => setMysqlDraft((p) => ({ ...p, host: e.target.value }))}
                    placeholder="127.0.0.1"
                    className="w-full h-9 px-3 rounded text-xs font-mono border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Port
                  </label>
                  <input
                    type="number"
                    value={mysqlDraft.port}
                    onChange={(e) =>
                      setMysqlDraft((p) => ({ ...p, port: Number(e.target.value) || 3306 }))
                    }
                    className="w-full h-9 px-3 rounded text-xs font-mono border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Username
                  </label>
                  <input
                    type="text"
                    value={mysqlDraft.user}
                    onChange={(e) => setMysqlDraft((p) => ({ ...p, user: e.target.value }))}
                    placeholder="root"
                    className="w-full h-9 px-3 rounded text-xs font-mono border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Password
                  </label>
                  <input
                    type="password"
                    value={mysqlDraft.password}
                    onChange={(e) => setMysqlDraft((p) => ({ ...p, password: e.target.value }))}
                    placeholder="MySQL password"
                    className="w-full h-9 px-3 rounded text-xs font-mono border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17]"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Database / Schema Name
                </label>
                {mysqlDbs.length > 0 ? (
                  <select
                    value={mysqlDraft.database}
                    onChange={(e) => setMysqlDraft((p) => ({ ...p, database: e.target.value }))}
                    className="w-full h-9 px-3 rounded text-xs font-mono border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17]"
                  >
                    {mysqlDbs.map((dbName) => (
                      <option key={dbName} value={dbName}>
                        {dbName}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={mysqlDraft.database}
                    onChange={(e) => setMysqlDraft((p) => ({ ...p, database: e.target.value }))}
                    placeholder="e.g. company_db"
                    className="w-full h-9 px-3 rounded text-xs font-mono border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17]"
                  />
                )}
              </div>

              {mysqlError && <p className="text-xs text-red-600 dark:text-red-400">{mysqlError}</p>}
              {mysqlSuccess && (
                <p className="text-xs text-emerald-700 dark:text-emerald-400">{mysqlSuccess}</p>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => void handleTestMySql()}
                  disabled={mysqlBusy}
                  className="h-9 px-4 rounded-md text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  {mysqlBusy ? 'Testing...' : 'Test Connection'}
                </button>
                <button
                  type="submit"
                  disabled={mysqlBusy}
                  className="h-9 px-4 rounded-md text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-700 disabled:opacity-50"
                >
                  Connect &amp; Load Schema
                </button>
              </div>
            </form>
          )}

          {tab === 'shared' && (
            <div className="space-y-4">
              {!user ? (
                <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] space-y-2.5">
                  <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                    Sign in with your email (On-Premise or Cloud) to share databases with
                    teammates using different email logins (e.g., Person A &amp; Person B) via email
                    invites or a Share Code.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenAuthModal();
                    }}
                    className="h-8 px-3 rounded text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800"
                  >
                    Sign In / Create On-Premise Account
                  </button>
                </div>
              ) : (
                <>
                  <form
                    onSubmit={handleShareActive}
                    className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] space-y-2.5"
                  >
                    <div className="flex items-center justify-between text-xs font-semibold text-slate-900 dark:text-slate-100">
                      <span className="inline-flex items-center gap-1.5">
                        <Share2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                        Share Active Database: {activeDbName}
                      </span>
                      <span className="font-normal text-slate-500">Owner: {user.email}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={inviteEmailsDraft}
                        onChange={(e) => setInviteEmailsDraft(e.target.value)}
                        placeholder="Collaborator emails (e.g. bob@team.com, sara@team.com)"
                        className="flex-1 h-8 px-3 rounded text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]"
                      />
                      <button
                        type="submit"
                        disabled={sharedBusy}
                        className="h-8 px-3 rounded text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        Create Shared DB
                      </button>
                    </div>
                  </form>

                  <form
                    onSubmit={handleJoinCode}
                    className="flex items-center gap-2 p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17]"
                  >
                    <input
                      type="text"
                      value={joinCodeDraft}
                      onChange={(e) => setJoinCodeDraft(e.target.value)}
                      placeholder="Enter Share Code (e.g. SLAB-A1B2-C3D4)"
                      className="flex-1 h-8 px-3 rounded text-xs font-mono uppercase border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]"
                    />
                    <button
                      type="submit"
                      disabled={sharedBusy || !joinCodeDraft.trim()}
                      className="h-8 px-3 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#141B29] hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      Join Shared DB
                    </button>
                  </form>

                  {sharedError && <p className="text-xs text-red-600 dark:text-red-400">{sharedError}</p>}
                  {sharedFeedback && (
                    <p className="text-xs text-emerald-700 dark:text-emerald-400">{sharedFeedback}</p>
                  )}

                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Shared Databases Accessible to {user.email}
                    </div>
                    {sharedDatabases.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        No shared databases yet. Share your active DB or join one using a Share Code.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {sharedDatabases.map((sdb) => (
                          <div
                            key={sdb.id}
                            className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                                  {sdb.name}
                                </div>
                                <div className="text-[11px] text-slate-500 font-mono">
                                  Code: {sdb.shareCode} · Owner: {sdb.ownerEmail} · {sdb.tableCount} tables
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(sdb.shareCode);
                                    setCopiedCodeId(sdb.id);
                                    setTimeout(() => setCopiedCodeId(null), 1200);
                                  }}
                                  className="h-7 px-2 rounded text-[11px] border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                                >
                                  {copiedCodeId === sdb.id ? (
                                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                  <span>{copiedCodeId === sdb.id ? 'Copied' : 'Code'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void onLoadSharedIntoWorkspace(sdb)}
                                  className="h-7 px-2.5 rounded text-[11px] font-semibold text-white bg-blue-700 hover:bg-blue-800"
                                >
                                  Open in Workspace
                                </button>
                              </div>
                            </div>

                            {sdb.ownerEmail.toLowerCase() === user.email.toLowerCase() && (
                              <div className="flex items-center gap-1.5 pt-1 border-t border-slate-200 dark:border-slate-800">
                                <input
                                  type="email"
                                  value={perDbInviteEmail[sdb.id] ?? ''}
                                  onChange={(e) =>
                                    setPerDbInviteEmail((p) => ({ ...p, [sdb.id]: e.target.value }))
                                  }
                                  placeholder="Add collaborator email..."
                                  className="flex-1 h-7 px-2 rounded text-[11px] border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#111827]"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    const targetEmail = (perDbInviteEmail[sdb.id] ?? '').trim();
                                    if (!targetEmail) return;
                                    void onInviteToSharedDb(sdb.id, targetEmail, 'editor').then(() => {
                                      setPerDbInviteEmail((p) => ({ ...p, [sdb.id]: '' }));
                                    });
                                  }}
                                  className="h-7 px-2.5 rounded text-[11px] font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  Invite
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'architecture' && (
            <div className="space-y-4 text-xs">
              {/* Per-User Row Rate Limiter */}
              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5">
                    <Gauge className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    Per-User Row Rate Limiter
                  </span>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={limitDraft.enabled}
                      onChange={(e) => {
                        const next = { ...limitDraft, enabled: e.target.checked };
                        setLimitDraft(next);
                        onUpdateRateLimitConfig(next);
                      }}
                    />
                    <span>Enforce Limits</span>
                  </label>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-slate-500">Max rows / INSERT</label>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      value={limitDraft.maxRowsPerInsert}
                      onChange={(e) => {
                        const next = {
                          ...limitDraft,
                          maxRowsPerInsert: Math.max(1, Number(e.target.value) || 500),
                        };
                        setLimitDraft(next);
                        onUpdateRateLimitConfig(next);
                      }}
                      className="w-full h-8 px-2 rounded font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-slate-500">Max rows / minute</label>
                    <input
                      type="number"
                      min={1}
                      max={500000}
                      value={limitDraft.maxRowsPerMinute}
                      onChange={(e) => {
                        const next = {
                          ...limitDraft,
                          maxRowsPerMinute: Math.max(1, Number(e.target.value) || 2000),
                        };
                        setLimitDraft(next);
                        onUpdateRateLimitConfig(next);
                      }}
                      className="w-full h-8 px-2 rounded font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-slate-500">Max query result rows</label>
                    <input
                      type="number"
                      min={10}
                      max={100000}
                      value={limitDraft.maxResultRows}
                      onChange={(e) => {
                        const next = {
                          ...limitDraft,
                          maxResultRows: Math.max(10, Number(e.target.value) || 5000),
                        };
                        setLimitDraft(next);
                        onUpdateRateLimitConfig(next);
                      }}
                      className="w-full h-8 px-2 rounded font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]"
                    />
                  </div>
                </div>

                <div className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                  Current 60s window usage: <strong>{rowsUsedLastMinute}</strong> /{' '}
                  {limitDraft.maxRowsPerMinute} rows
                </div>
              </div>

              {/* Storage, Row Limits & On-Premise Architecture Comparison */}
              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] space-y-2.5">
                <div className="font-semibold text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  Storage, Max Users &amp; On-Premise Alternatives
                </div>
                <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                  {storageUsageSummary}
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-300 dark:border-slate-700 text-slate-500">
                        <th className="py-1.5 pr-3">Backend / Option</th>
                        <th className="py-1.5 pr-3">Max Users</th>
                        <th className="py-1.5 pr-3">Storage / Row Cap</th>
                        <th className="py-1.5">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                      <tr>
                        <td className="py-1.5 pr-3 font-medium">Supabase Free Tier</td>
                        <td className="py-1.5 pr-3">50,000 MAU</td>
                        <td className="py-1.5 pr-3">500 MB DB / 1 GB Files</td>
                        <td className="py-1.5">Base64 DB snapshots add +33% size</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 pr-3 font-medium text-emerald-700 dark:text-emerald-400">
                          On-Premise Mode (Built-in)
                        </td>
                        <td className="py-1.5 pr-3 font-semibold">Unlimited</td>
                        <td className="py-1.5 pr-3">Disk-bound (.sqlite)</td>
                        <td className="py-1.5">Zero cloud cap; supports Shared DBs</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 pr-3 font-medium">Google Drive / Local Folder</td>
                        <td className="py-1.5 pr-3">Per Drive Account</td>
                        <td className="py-1.5 pr-3">15 GB+ (Drive)</td>
                        <td className="py-1.5">Sync tab-wise export directly to Drive folder</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 pr-3 font-medium">MS Access (.accdb / SQL)</td>
                        <td className="py-1.5 pr-3">Desktop / LAN</td>
                        <td className="py-1.5 pr-3">2 GB per .accdb file</td>
                        <td className="py-1.5">Desktop DB; MS Access SQL flavor supported</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="pt-1 flex items-center justify-between gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      void onSaveToGoogleDriveOrLocalFolder().then(() => {
                        setDriveSyncMsg('Workspace saved to chosen local / Google Drive folder!');
                      });
                    }}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800"
                  >
                    <FolderSync className="w-3.5 h-3.5" />
                    <span>Save Workspace to Google Drive / Local Folder</span>
                  </button>
                  {driveSyncMsg && (
                    <span className="text-[11px] text-emerald-700 dark:text-emerald-400">
                      {driveSyncMsg}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
