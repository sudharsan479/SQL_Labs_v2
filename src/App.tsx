import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { format as formatSql } from 'sql-formatter';
import {
  createSharedDatabase,
  fetchMySqlSchema,
  fetchSharedDatabaseSnapshot,
  inviteSharedDatabaseMember,
  joinSharedDatabaseByCode,
  listSharedDatabases,
  onPremFetchWorkspace,
  onPremRestoreSession,
  onPremSignOut,
  onPremSyncWorkspace,
  pushSharedDatabaseSnapshot,
  runMySqlQuery,
  testMySqlServer,
} from './cloud/onpremClient';
import {
  extractOAuthUrlError,
  getSupabaseClient,
  initSupabaseClient,
  signOutCloud,
  type CloudUser,
} from './cloud/supabaseClient';
import {
  deleteCloudDatabase,
  deleteCloudTab,
  fetchCloudWorkspace,
  pushDatabaseToCloud,
  pushTabToCloud,
  saveCloudProfile,
  type CloudWorkspaceBundle,
} from './cloud/supabaseSyncService';
import { AiAssistantDrawer } from './components/AiAssistantDrawer';
import { AuthModal } from './components/AuthModal';
import {
  ConnectionsAndLimitsModal,
  type ConnectionsTab,
} from './components/ConnectionsAndLimitsModal';
import { DeletedTabRecoveryPopup } from './components/DeletedTabRecoveryPopup';
import { ErDiagramModal } from './components/ErDiagram';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ResultsPanel } from './components/ResultsPanel';
import { SchemaExplorer } from './components/SchemaExplorer';
import { SqlEditorPanel } from './components/SqlEditorPanel';
import { TopBar, type SyncStatus } from './components/TopBar';
import {
  CloudConflictModal,
  CreateDatabaseModal,
  CreateTableModal,
  DeleteConfirmModal,
  RenameDatabaseModal,
} from './components/WorkspaceModals';
import { createBrowserSqliteAdapter } from './engine/createBrowserAdapter';
import {
  DEFAULT_ROW_RATE_LIMITS,
  estimateInsertRowCount,
  UserRowRateLimiter,
} from './engine/rowRateLimiter';
import { getSqlDialectMeta, transpileDialectToSqlite } from './engine/sqlDialectEngine';
import { DEFAULT_STARTER_SQL } from './engine/starterDataset';
import type {
  AiBugDiagnosis,
  AiChatMessage,
  DatabaseWorkspaceMeta,
  DeletedTabRecord,
  EditorTab,
  MySqlConnectionConfig,
  QueryExecutionResult,
  RowRateLimitConfig,
  SharedDatabaseMeta,
  SqlDialect,
  SqlEngineAdapter,
  StorageProvider,
  TableSummary,
  ThemeMode,
} from './engine/types';
import {
  runSqlWithWorkspaceCommands,
  splitTopLevelSqlChunks,
} from './engine/workspaceCommandRunner';
import {
  buildCreateAndInsertSql,
  parseCsvForSqlite,
  parseJsonForSqlite,
} from './utils/dataImport';
import {
  buildTabWiseExportPayload,
  isWorkspaceExportPayload,
} from './utils/workspaceExport';

const DEFAULT_DB_ID = 'default-sqlite-workspace';
const TAB_ROLLBACK_TTL_MS = 5 * 60 * 1000;
const RATE_LIMIT_STORAGE_KEY = 'sqllabs_rate_limits_v1';

function makeSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

function base64ToUint8(base64: string): Uint8Array {
  const binaryStr = atob(base64);
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  return bytes;
}

function toCloudUser(sbUser: {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
}): CloudUser {
  const metaName = sbUser.user_metadata?.full_name || sbUser.user_metadata?.name;
  const email = sbUser.email ?? '';
  return {
    id: sbUser.id,
    email,
    displayName:
      typeof metaName === 'string' && metaName.trim()
        ? metaName.trim()
        : email.split('@')[0] || 'Account',
  };
}

function loadSavedRateLimits(): RowRateLimitConfig {
  if (typeof window === 'undefined') return DEFAULT_ROW_RATE_LIMITS;
  try {
    const raw = window.localStorage.getItem(RATE_LIMIT_STORAGE_KEY);
    if (!raw) return DEFAULT_ROW_RATE_LIMITS;
    const parsed = JSON.parse(raw) as Partial<RowRateLimitConfig>;
    return {
      enabled: parsed.enabled ?? DEFAULT_ROW_RATE_LIMITS.enabled,
      maxRowsPerInsert: Number(parsed.maxRowsPerInsert ?? DEFAULT_ROW_RATE_LIMITS.maxRowsPerInsert),
      maxRowsPerMinute: Number(parsed.maxRowsPerMinute ?? DEFAULT_ROW_RATE_LIMITS.maxRowsPerMinute),
      maxResultRows: Number(parsed.maxResultRows ?? DEFAULT_ROW_RATE_LIMITS.maxResultRows),
    };
  } catch {
    return DEFAULT_ROW_RATE_LIMITS;
  }
}

function QueryLabWorkspace() {
  const adapterRef = useRef<SqlEngineAdapter | null>(null);
  const storageRef = useRef<StorageProvider | null>(null);
  const rateLimiterRef = useRef<UserRowRateLimiter>(new UserRowRateLimiter(loadSavedRateLimits()));

  const [isReady, setIsReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [dialect, setDialect] = useState<SqlDialect>('sqlite');

  const [databases, setDatabases] = useState<DatabaseWorkspaceMeta[]>([]);
  const [activeDatabaseId, setActiveDatabaseId] = useState<string>(DEFAULT_DB_ID);
  const databasesRef = useRef<DatabaseWorkspaceMeta[]>([]);
  const activeDatabaseIdRef = useRef<string>(DEFAULT_DB_ID);

  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>('tab-1');
  const [tabResults, setTabResults] = useState<Record<string, QueryExecutionResult | null>>({});
  const [deletedTabs, setDeletedTabs] = useState<DeletedTabRecord[]>([]);

  const [tables, setTables] = useState<TableSummary[]>([]);
  const [selectedTableKey, setSelectedTableKey] = useState<string | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const handleViewportChange = (e: MediaQueryListEvent | MediaQueryList) => {
      if (e.matches) {
        setSidebarOpen(false);
      }
    };
    handleViewportChange(mq);
    mq.addEventListener('change', handleViewportChange);
    return () => mq.removeEventListener('change', handleViewportChange);
  }, []);
  const [editorHeightPct, setEditorHeightPct] = useState(46);
  const [resultsCollapsed, setResultsCollapsed] = useState(false);

  // Modals & Drawers
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [createDbOpen, setCreateDbOpen] = useState(false);
  const [renamingDb, setRenamingDb] = useState<DatabaseWorkspaceMeta | null>(null);
  const [deletingDb, setDeletingDb] = useState<DatabaseWorkspaceMeta | null>(null);
  const [createTableOpen, setCreateTableOpen] = useState(false);
  const [droppingTable, setDroppingTable] = useState<TableSummary | null>(null);
  const [erModalOpen, setErModalOpen] = useState(false);
  const [connectionsModalOpen, setConnectionsModalOpen] = useState(false);
  const [connectionsInitialTab, setConnectionsInitialTab] = useState<ConnectionsTab>('mysql');

  // Local MySQL Server Connection
  const [mysqlConfig, setMysqlConfig] = useState<MySqlConnectionConfig>({
    id: 'local-mysql',
    name: 'Local MySQL',
    host: '127.0.0.1',
    port: 3306,
    user: 'root',
    password: '',
    database: '',
  });
  const [isMySqlConnected, setIsMySqlConnected] = useState(false);
  const [mysqlStatusMessage, setMysqlStatusMessage] = useState<string | null>(null);

  // Shared Databases
  const [sharedDatabases, setSharedDatabases] = useState<SharedDatabaseMeta[]>([]);

  // Row Rate Limiting
  const [rateLimitConfig, setRateLimitConfig] = useState<RowRateLimitConfig>(() =>
    loadSavedRateLimits(),
  );
  const [rowsUsedLastMinute, setRowsUsedLastMinute] = useState(0);

  // Import & Editor token insertion
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [insertTokenRequest, setInsertTokenRequest] = useState<{
    text: string;
    seq: number;
  } | null>(null);

  // Auth & Sync (On-Premise or Supabase)
  const [user, setUser] = useState<CloudUser | null>(null);
  const [authSource, setAuthSource] = useState<'none' | 'onprem' | 'supabase'>('none');
  const [supabaseReady, setSupabaseReady] = useState(() => getSupabaseClient() !== null);
  const [authReady, setAuthReady] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('local');
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [pendingCloudConflict, setPendingCloudConflict] =
    useState<CloudWorkspaceBundle | null>(null);

  // AI Bug Finder + Conversational AI Assistant
  const [aiDiagnosis, setAiDiagnosis] = useState<AiBugDiagnosis | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [aiChatMessages, setAiChatMessages] = useState<AiChatMessage[]>([]);
  const [aiChatLoading, setAiChatLoading] = useState(false);
  const [aiChatError, setAiChatError] = useState<string | null>(null);

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const isDraggingSplit = useRef(false);

  useEffect(() => {
    databasesRef.current = databases;
  }, [databases]);

  useEffect(() => {
    activeDatabaseIdRef.current = activeDatabaseId;
  }, [activeDatabaseId]);

  // Prune expired deleted tab records (> 5 min)
  useEffect(() => {
    if (deletedTabs.length === 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setDeletedTabs((prev) => prev.filter((item) => item.expiresAt > now));
    }, 5000);
    return () => window.clearInterval(timer);
  }, [deletedTabs.length]);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null,
    [tabs, activeTabId],
  );
  const activeSql = activeTab?.sql ?? '';
  const activeDialect: SqlDialect = activeTab?.dialect ?? dialect;
  const result = tabResults[activeTabId] ?? null;

  const setActiveTabResult = useCallback(
    (nextResult: QueryExecutionResult | null) => {
      setTabResults((prev) => ({ ...prev, [activeTabId]: nextResult }));
    },
    [activeTabId],
  );

  const activeDbMeta = useMemo(
    () => databases.find((d) => d.id === activeDatabaseId) ?? databases[0] ?? null,
    [databases, activeDatabaseId],
  );

  const applyThemeClass = useCallback((mode: ThemeMode) => {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle('dark', mode === 'dark');
  }, []);

  const refreshSchema = useCallback(async () => {
    if (isMySqlConnected) {
      const mysqlTables = await fetchMySqlSchema(mysqlConfig);
      setTables(mysqlTables);
      return mysqlTables;
    }
    if (!adapterRef.current) return [];
    const list = await adapterRef.current.listTables();
    setTables(list);
    return list;
  }, [isMySqlConnected, mysqlConfig]);

  // Boot SQLite WASM & hydrate local IndexedDB workspace (no login gate!)
  useEffect(() => {
    let cancelled = false;
    const { adapter, storage } = createBrowserSqliteAdapter();
    adapterRef.current = adapter;
    storageRef.current = storage;

    (async () => {
      try {
        const [savedPrefs, savedDbs, savedTabs] = await Promise.all([
          storage.loadPreferences(),
          storage.loadDatabasesMeta(),
          storage.loadTabs(),
        ]);

        const initialTheme: ThemeMode = savedPrefs?.theme ?? 'dark';
        const initialDialect: SqlDialect = savedPrefs?.dialect ?? 'sqlite';
        const initialDbs: DatabaseWorkspaceMeta[] =
          savedDbs.length > 0
            ? savedDbs
            : [
                {
                  id: DEFAULT_DB_ID,
                  name: 'main_db',
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                },
              ];

        const initialDbId = initialDbs.some((d) => d.id === savedPrefs?.activeDatabaseId)
          ? savedPrefs!.activeDatabaseId
          : initialDbs[0].id;

        const initialTabs: EditorTab[] =
          savedTabs.length > 0
            ? savedTabs
            : [
                {
                  id: 'tab-1',
                  databaseId: initialDbId,
                  title: 'Query 1',
                  sql: DEFAULT_STARTER_SQL,
                  dialect: initialDialect,
                  order: 0,
                  updatedAt: Date.now(),
                },
              ];

        const initialTabId = initialTabs.some((t) => t.id === savedPrefs?.activeTabId)
          ? savedPrefs!.activeTabId
          : initialTabs[0].id;

        if (!cancelled) {
          setTheme(initialTheme);
          setDialect(initialDialect);
          applyThemeClass(initialTheme);
          databasesRef.current = initialDbs;
          activeDatabaseIdRef.current = initialDbId;
          setDatabases(initialDbs);
          setActiveDatabaseId(initialDbId);
          setTabs(initialTabs);
          setActiveTabId(initialTabId);
        }

        if (savedDbs.length === 0) {
          await storage.saveDatabasesMeta(initialDbs);
        }
        if (savedTabs.length === 0) {
          await storage.saveTabs(initialTabs);
        }

        await adapter.switchDatabase(initialDbId, {
          seedStarter: initialDbId === DEFAULT_DB_ID,
        });
        const schemaList = await adapter.listTables();
        const activeTabSql =
          initialTabs.find((t) => t.id === initialTabId)?.sql ?? DEFAULT_STARTER_SQL;
        const initialRun = activeTabSql.trim() ? await adapter.execute(activeTabSql) : null;

        if (!cancelled) {
          setTables(schemaList);
          setTabResults({ [initialTabId]: initialRun });
          setIsReady(true);
        }
      } catch (err) {
        if (!cancelled) {
          setInitError(err instanceof Error ? err.message : 'Failed to initialize SQL engine.');
        }
      }
    })();

    return () => {
      cancelled = true;
      adapter.dispose();
    };
  }, [applyThemeClass]);

  // Persist tabs, databases meta & preferences to IndexedDB
  useEffect(() => {
    if (!isReady || !storageRef.current) return;
    const timer = window.setTimeout(() => {
      const storage = storageRef.current;
      if (!storage) return;
      void storage.saveTabs(tabs);
      void storage.saveDatabasesMeta(databases);
      void storage.savePreferences({
        theme,
        activeDatabaseId,
        activeTabId,
        dialect,
        updatedAt: Date.now(),
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [tabs, databases, theme, activeDatabaseId, activeTabId, dialect, isReady]);

  // Load shared databases list when signed in via On-Premise
  const refreshSharedDatabases = useCallback(async () => {
    if (authSource !== 'onprem' || !user) {
      setSharedDatabases([]);
      return;
    }
    try {
      const list = await listSharedDatabases();
      setSharedDatabases(list);
    } catch {
      // ignore background error
    }
  }, [authSource, user]);

  useEffect(() => {
    void refreshSharedDatabases();
  }, [refreshSharedDatabases]);

  // Push full local workspace (Supabase or On-Premise)
  const pushAllLocalToCloud = useCallback(
    async (currentUser: CloudUser, sourceOverride?: 'onprem' | 'supabase') => {
      const storage = storageRef.current;
      const adapter = adapterRef.current;
      const effectiveSource = sourceOverride ?? authSource;
      if (!storage || !adapter) return;

      if (effectiveSource === 'onprem') {
        setSyncStatus('syncing');
        try {
          const binaries: Record<string, string> = {};
          const dbSummaries: Array<{
            id: string;
            name: string;
            createdAt: number;
            updatedAt: number;
            tableCount: number;
          }> = [];

          for (const dbMeta of databasesRef.current) {
            let binary: Uint8Array | null = null;
            let tblCount = 0;
            if (dbMeta.id === activeDatabaseIdRef.current && !isMySqlConnected) {
              binary = await adapter.exportBinary();
              const tbls = await adapter.listTables();
              tblCount = tbls.filter((t) => t.schema === 'main').length;
            } else {
              binary = await storage.loadDatabaseBinary(dbMeta.id);
            }
            if (binary) {
              binaries[dbMeta.id] = uint8ToBase64(binary);
            }
            dbSummaries.push({
              id: dbMeta.id,
              name: dbMeta.name,
              createdAt: dbMeta.createdAt,
              updatedAt: dbMeta.updatedAt,
              tableCount: tblCount,
            });
          }

          await onPremSyncWorkspace({
            workspace: {
              activeDatabaseId: activeDatabaseIdRef.current,
              activeTabId,
              theme,
              dialect,
              databases: dbSummaries,
              tabs,
            },
            binaries,
          });
          setSyncStatus('synced');
          setLastSyncedAt(Date.now());
          setSyncNotice(null);
        } catch (err) {
          setSyncStatus('error');
          setSyncNotice(err instanceof Error ? err.message : 'On-premise sync failed.');
        }
        return;
      }

      if (!getSupabaseClient()) return;

      setSyncStatus('syncing');
      try {
        await saveCloudProfile(currentUser.id, {
          activeDatabaseId: activeDatabaseIdRef.current,
          activeTabId,
          theme,
        });

        for (const dbMeta of databasesRef.current) {
          let binary: Uint8Array | null = null;
          let tblCount = 0;
          if (dbMeta.id === activeDatabaseIdRef.current) {
            binary = await adapter.exportBinary();
            const tbls = await adapter.listTables();
            tblCount = tbls.filter((t) => t.schema === 'main').length;
          } else {
            binary = await storage.loadDatabaseBinary(dbMeta.id);
          }
          if (binary) {
            await pushDatabaseToCloud(currentUser.id, dbMeta, binary, tblCount);
          }
        }

        for (const tab of tabs) {
          await pushTabToCloud(currentUser.id, tab);
        }

        setSyncStatus('synced');
        setLastSyncedAt(Date.now());
        setSyncNotice(null);
      } catch (err) {
        setSyncStatus('error');
        setSyncNotice(err instanceof Error ? err.message : 'Cloud sync failed.');
      }
    },
    [activeTabId, authSource, dialect, isMySqlConnected, tabs, theme],
  );

  // Restore On-Premise & Supabase Auth sessions
  const checkedUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    const oauthErr = extractOAuthUrlError();
    if (oauthErr) {
      setSyncNotice(`Sign-in error: ${oauthErr}`);
    }

    let mounted = true;
    let unsubscribe: (() => void) | null = null;

    void (async () => {
      const onPremUser = await onPremRestoreSession();
      if (!mounted) return;
      if (onPremUser) {
        setUser(onPremUser);
        setAuthSource('onprem');
        setSyncStatus('synced');
      }

      const client = await initSupabaseClient();
      if (!mounted) return;

      if (!client) {
        setSupabaseReady(false);
        setAuthReady(true);
        return;
      }

      setSupabaseReady(true);

      const { data } = await client.auth.getSession();
      if (!mounted) return;
      if (data.session?.user && !onPremUser) {
        setUser(toCloudUser(data.session.user));
        setAuthSource('supabase');
      }
      setAuthReady(true);

      const {
        data: { subscription },
      } = client.auth.onAuthStateChange((_event, session) => {
        if (!mounted) return;
        if (session?.user) {
          setUser(toCloudUser(session.user));
          setAuthSource('supabase');
          setAuthModalOpen(false);
          setSyncNotice(null);
        } else if (authSource === 'supabase') {
          setUser(null);
          setAuthSource('none');
          checkedUserIdRef.current = null;
          setSyncStatus('local');
          setLastSyncedAt(null);
          setPendingCloudConflict(null);
        }
        setAuthReady(true);
      });

      unsubscribe = () => subscription.unsubscribe();
    })();

    return () => {
      mounted = false;
      if (unsubscribe) unsubscribe();
    };
  }, [authSource]);

  // Check Supabase cloud workspace whenever Supabase user signs in
  useEffect(() => {
    if (authSource !== 'supabase' || !authReady || !user || !isReady || !getSupabaseClient()) return;
    if (checkedUserIdRef.current === user.id) return;
    checkedUserIdRef.current = user.id;

    (async () => {
      setSyncStatus('syncing');
      try {
        const cloud = await fetchCloudWorkspace(user.id);
        if (!cloud || (cloud.databases.length === 0 && cloud.tabs.length === 0)) {
          await pushAllLocalToCloud(user, 'supabase');
          return;
        }
        setPendingCloudConflict(cloud);
        setSyncStatus('synced');
      } catch (err) {
        setSyncStatus('error');
        setSyncNotice(err instanceof Error ? err.message : 'Could not load cloud workspace.');
      }
    })();
  }, [authReady, authSource, isReady, pushAllLocalToCloud, user]);

  // Debounced auto-sync for active tab & preferences when signed in
  useEffect(() => {
    if (!user || !isReady || !activeTab || pendingCloudConflict) return;
    if (authSource === 'supabase' && !getSupabaseClient()) return;
    const timer = window.setTimeout(async () => {
      if (authSource === 'onprem') {
        await pushAllLocalToCloud(user, 'onprem');
        return;
      }
      try {
        setSyncStatus('syncing');
        await saveCloudProfile(user.id, { activeDatabaseId, activeTabId, theme });
        await pushTabToCloud(user.id, activeTab);
        setSyncStatus('synced');
        setLastSyncedAt(Date.now());
      } catch (err) {
        setSyncStatus('error');
        setSyncNotice(err instanceof Error ? err.message : 'Tab cloud sync failed.');
      }
    }, 1800);

    return () => window.clearTimeout(timer);
  }, [
    activeTab,
    activeDatabaseId,
    activeTabId,
    authSource,
    isReady,
    pendingCloudConflict,
    pushAllLocalToCloud,
    theme,
    user,
  ]);

  // Draggable vertical divider
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDraggingSplit.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      if (rect.height <= 0) return;
      const pct = ((e.clientY - rect.top) / rect.height) * 100;
      setEditorHeightPct(Math.min(82, Math.max(20, pct)));
    };

    const handleMouseUp = () => {
      isDraggingSplit.current = false;
      document.body.style.cursor = '';
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const syncActiveDatabaseSnapshot = useCallback(
    async (dbMeta: DatabaseWorkspaceMeta, updatedTables: TableSummary[]) => {
      if (!adapterRef.current) return;
      const binary = await adapterRef.current.exportBinary();
      const mainCount = updatedTables.filter((t) => t.schema === 'main').length;

      // Also push to shared database if active DB is shared
      if (dbMeta.source === 'shared' && authSource === 'onprem' && user) {
        try {
          await pushSharedDatabaseSnapshot(dbMeta.id, uint8ToBase64(binary), mainCount);
          await refreshSharedDatabases();
        } catch {
          // ignore if viewer
        }
      }

      if (!user) return;
      if (authSource === 'onprem') {
        await pushAllLocalToCloud(user, 'onprem');
        return;
      }
      if (!getSupabaseClient()) return;

      try {
        setSyncStatus('syncing');
        await saveCloudProfile(user.id, {
          activeDatabaseId: dbMeta.id,
          activeTabId,
          theme,
        });
        await pushDatabaseToCloud(user.id, dbMeta, binary, mainCount);
        setSyncStatus('synced');
        setLastSyncedAt(Date.now());
      } catch (err) {
        setSyncStatus('error');
        setSyncNotice(err instanceof Error ? err.message : 'Database sync failed.');
      }
    },
    [activeTabId, authSource, pushAllLocalToCloud, refreshSharedDatabases, theme, user],
  );

  const handleToggleTheme = () => {
    setTheme((prev) => {
      const next: ThemeMode = prev === 'dark' ? 'light' : 'dark';
      applyThemeClass(next);
      return next;
    });
  };

  const handleChangeDialect = (nextDialect: SqlDialect) => {
    setDialect(nextDialect);
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTabId ? { ...t, dialect: nextDialect, updatedAt: Date.now() } : t,
      ),
    );
  };

  const updateActiveTabSql = useCallback(
    (nextSql: string) => {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTabId ? { ...t, sql: nextSql, updatedAt: Date.now() } : t,
        ),
      );
    },
    [activeTabId],
  );

  const schemaSummaryString = useMemo(
    () =>
      tables
        .map(
          (t) =>
            `${t.schema === 'temp' ? 'TEMP ' : ''}${t.name}(${t.columns
              .map((c) => `${c.name} ${c.type}${c.primaryKey ? ' PK' : ''}`)
              .join(', ')})`,
        )
        .join('\n'),
    [tables],
  );

  // Executes SQLite / Dialect-transpiled SQL or live Local MySQL queries, enforcing Row Rate Limits
  const executeSql = useCallback(
    async (sqlInput?: string) => {
      const adapter = adapterRef.current;
      const storage = storageRef.current;
      if (!adapter || !storage || !isReady) return;

      const queryText = sqlInput ?? activeSql;
      const prevDbId = activeDatabaseIdRef.current;

      setIsExecuting(true);
      setAiDiagnosis(null);
      setAiError(null);
      if (resultsCollapsed) setResultsCollapsed(false);

      const workspaceCmdCallbacks = {
        getDatabases: () => databasesRef.current,
        getActiveDatabaseId: () => activeDatabaseIdRef.current,
        createDatabaseByName: async (name: string, ifNotExists: boolean) => {
          const existing = databasesRef.current.find(
            (d) => d.name.toLowerCase() === name.toLowerCase(),
          );
          if (existing) {
            if (ifNotExists) return existing;
            throw new Error(`Database "${name}" already exists.`);
          }
          const newMeta: DatabaseWorkspaceMeta = {
            id: makeSafeId('db'),
            name,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          const nextList = [...databasesRef.current, newMeta];
          databasesRef.current = nextList;
          setDatabases(nextList);
          await storage.saveDatabasesMeta(nextList);
          return newMeta;
        },
        switchDatabaseByNameOrId: async (nameOrId: string) => {
          const target = databasesRef.current.find(
            (d) => d.name.toLowerCase() === nameOrId.toLowerCase() || d.id === nameOrId,
          );
          if (!target) {
            throw new Error(`Database "${nameOrId}" does not exist.`);
          }
          if (activeDatabaseIdRef.current !== target.id) {
            await adapter.switchDatabase(target.id, { seedStarter: false });
            activeDatabaseIdRef.current = target.id;
            setActiveDatabaseId(target.id);
            setSelectedTableKey(null);
          }
          return target;
        },
        dropDatabaseByName: async (name: string, ifExists: boolean) => {
          const target = databasesRef.current.find(
            (d) => d.name.toLowerCase() === name.toLowerCase() || d.id === name,
          );
          if (!target) {
            if (ifExists) return;
            throw new Error(`Database "${name}" does not exist.`);
          }
          if (databasesRef.current.length <= 1) {
            throw new Error('Cannot drop the only remaining database.');
          }
          const remaining = databasesRef.current.filter((d) => d.id !== target.id);
          databasesRef.current = remaining;
          setDatabases(remaining);
          await storage.saveDatabasesMeta(remaining);
          await storage.deleteDatabaseBinary(target.id);
          if (user && authSource === 'supabase') {
            void deleteCloudDatabase(user.id, target.id);
          }
          if (activeDatabaseIdRef.current === target.id) {
            const fallback = remaining[0];
            await adapter.switchDatabase(fallback.id, { seedStarter: false });
            activeDatabaseIdRef.current = fallback.id;
            setActiveDatabaseId(fallback.id);
            setSelectedTableKey(null);
          }
        },
      };

      try {
        // 1. Check per-user row rate limit on INSERT/REPLACE chunks
        const chunks = splitTopLevelSqlChunks(queryText);
        let estimatedWriteRows = 0;
        for (const chunk of chunks) {
          estimatedWriteRows += estimateInsertRowCount(chunk);
        }

        const rateCheck = rateLimiterRef.current.checkBeforeWrite(estimatedWriteRows);
        setRowsUsedLastMinute(rateCheck.usedInWindow);
        if (!rateCheck.allowed) {
          setActiveTabResult({
            status: 'error',
            statements: [],
            durationMs: 0,
            totalRowsReturned: 0,
            totalRowsAffected: 0,
            mutatedDatabase: false,
            error: {
              category: 'Rate Limit Exceeded',
              message: rateCheck.reason ?? 'Per-user row rate limit exceeded.',
              rawMessage: rateCheck.reason ?? 'Rate Limit Exceeded',
              query: queryText,
              line: 1,
              column: 1,
              hint: 'Open Connections → Row Limits & Storage to adjust per-user limits or batch inserts.',
            },
          });
          return;
        }

        // 2. If connected to a Local MySQL Server, route directly to MySQL bridge
        if (isMySqlConnected) {
          const mysqlRes = await runMySqlQuery(
            mysqlConfig,
            queryText,
            rateLimitConfig.maxResultRows,
          );
          if (mysqlRes.status === 'success' && mysqlRes.totalRowsAffected > 0) {
            rateLimiterRef.current.recordWrite(mysqlRes.totalRowsAffected);
            setRowsUsedLastMinute(rateLimiterRef.current.getRowsUsedInWindow());
          }
          setActiveTabResult(mysqlRes);
          if (mysqlRes.mutatedDatabase) {
            await refreshSchema();
          }
          return;
        }

        // 3. Otherwise transpile active SQL flavor (MySQL / Postgres / T-SQL / Oracle / DuckDB / MS Access) -> SQLite 3
        const { sql: runnableSql, translated } = transpileDialectToSqlite(
          queryText,
          activeDialect,
        );

        const execResult = await runSqlWithWorkspaceCommands(
          runnableSql,
          adapter,
          workspaceCmdCallbacks,
        );

        // Enforce maxResultRows cap cleanly
        const maxRows = rateLimitConfig.maxResultRows;
        const cappedStatements = execResult.statements.map((stmt) =>
          stmt.isResultSet && stmt.rows.length > maxRows
            ? { ...stmt, rows: stmt.rows.slice(0, maxRows) }
            : stmt,
        );

        const dialectLabel = getSqlDialectMeta(activeDialect).shortLabel;
        const finalResult: QueryExecutionResult = {
          ...execResult,
          statements: cappedStatements,
          dialectNote: translated
            ? `${dialectLabel} built-in compiler`
            : activeDialect !== 'sqlite'
              ? `${dialectLabel} mode`
              : undefined,
        };

        if (execResult.status === 'success' && execResult.totalRowsAffected > 0) {
          rateLimiterRef.current.recordWrite(execResult.totalRowsAffected);
          setRowsUsedLastMinute(rateLimiterRef.current.getRowsUsedInWindow());
        }

        setActiveTabResult(finalResult);

        if (activeDatabaseIdRef.current !== prevDbId) {
          setSelectedTableKey(null);
        }

        const updatedTables = await refreshSchema();

        const currentActiveMeta =
          databasesRef.current.find((d) => d.id === activeDatabaseIdRef.current) ?? null;
        if (execResult.mutatedDatabase && currentActiveMeta) {
          void syncActiveDatabaseSnapshot(currentActiveMeta, updatedTables);
        }
      } finally {
        setIsExecuting(false);
      }
    },
    [
      activeDialect,
      activeSql,
      authSource,
      isMySqlConnected,
      isReady,
      mysqlConfig,
      rateLimitConfig.maxResultRows,
      refreshSchema,
      resultsCollapsed,
      setActiveTabResult,
      syncActiveDatabaseSnapshot,
      user,
    ],
  );

  const handleFormatSql = () => {
    if (!activeSql.trim()) return;
    try {
      const lang = getSqlDialectMeta(activeDialect).formatterLanguage;
      const formatted = formatSql(activeSql, {
        language: lang,
        keywordCase: 'upper',
        tabWidth: 2,
      });
      updateActiveTabSql(formatted);
    } catch {
      // Keep original SQL if formatter rejects incomplete syntax
    }
  };

  const handleClearSql = () => {
    updateActiveTabSql('');
    setAiDiagnosis(null);
    setAiError(null);
    if (result?.status === 'error') {
      setActiveTabResult(null);
    }
  };

  // Multi-Tab Handlers (with 5-min rollback on close)
  const handleAddTab = (): string => {
    const newId = makeSafeId('tab');
    const nextNumber = tabs.length + 1;
    const newTab: EditorTab = {
      id: newId,
      databaseId: activeDatabaseId,
      title: `Query ${nextNumber}`,
      sql: '-- Write SQL here\n',
      dialect: activeDialect,
      order: tabs.length,
      updatedAt: Date.now(),
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newId);
    setAiDiagnosis(null);
    setAiError(null);
    return newId;
  };

  const handleCloseTab = (tabId: string) => {
    if (tabs.length <= 1) return;
    const target = tabs.find((t) => t.id === tabId);
    if (target) {
      const now = Date.now();
      setDeletedTabs((prev) => [
        {
          tab: target,
          lastResult: tabResults[tabId] ?? null,
          deletedAt: now,
          expiresAt: now + TAB_ROLLBACK_TTL_MS,
        },
        ...prev.filter((d) => d.tab.id !== tabId && d.expiresAt > now),
      ]);
    }

    setTabs((prev) => {
      const remaining = prev.filter((t) => t.id !== tabId);
      if (tabId === activeTabId && remaining.length > 0) {
        setActiveTabId(remaining[0].id);
      }
      return remaining.map((t, idx) => ({ ...t, order: idx }));
    });
    if (user && authSource === 'supabase') {
      void deleteCloudTab(user.id, tabId);
    }
  };

  const handleApproveTabRollback = (tabId: string) => {
    const record = deletedTabs.find((d) => d.tab.id === tabId);
    if (!record || record.expiresAt <= Date.now()) {
      setDeletedTabs((prev) => prev.filter((d) => d.tab.id !== tabId));
      return;
    }

    setTabs((prev) => {
      const exists = prev.some((t) => t.id === record.tab.id);
      if (exists) return prev;
      const inserted = [...prev];
      const idx = Math.min(record.tab.order, inserted.length);
      inserted.splice(idx, 0, { ...record.tab, updatedAt: Date.now() });
      return inserted.map((t, i) => ({ ...t, order: i }));
    });

    if (record.lastResult !== undefined) {
      setTabResults((prev) => ({ ...prev, [record.tab.id]: record.lastResult }));
    }
    setActiveTabId(record.tab.id);
    setDeletedTabs((prev) => prev.filter((d) => d.tab.id !== tabId));
  };

  const handleRenameTab = (tabId: string, newTitle: string) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId ? { ...t, title: newTitle.slice(0, 80), updatedAt: Date.now() } : t,
      ),
    );
  };

  // Multi-Database Handlers
  const handleSelectDatabase = async (dbId: string) => {
    const adapter = adapterRef.current;
    if (!adapter || dbId === activeDatabaseIdRef.current) return;
    setIsExecuting(true);
    setAiDiagnosis(null);
    setAiError(null);
    try {
      await adapter.switchDatabase(dbId, { seedStarter: false });
      activeDatabaseIdRef.current = dbId;
      setActiveDatabaseId(dbId);
      setSelectedTableKey(null);
      await refreshSchema();
    } finally {
      setIsExecuting(false);
    }
  };

  const handleCreateDatabase = async (name: string, seedStarter: boolean) => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    const newId = makeSafeId('db');
    const newMeta: DatabaseWorkspaceMeta = {
      id: newId,
      name,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    setCreateDbOpen(false);
    setIsExecuting(true);
    try {
      await adapter.switchDatabase(newId, { seedStarter });
      const nextList = [...databasesRef.current, newMeta];
      databasesRef.current = nextList;
      activeDatabaseIdRef.current = newId;
      setDatabases(nextList);
      setActiveDatabaseId(newId);
      setSelectedTableKey(null);
      const updatedTables = await refreshSchema();
      setActiveTabResult(null);
      void syncActiveDatabaseSnapshot(newMeta, updatedTables);
    } finally {
      setIsExecuting(false);
    }
  };

  const handleRenameDatabase = (nextName: string) => {
    if (!renamingDb) return;
    const updatedMeta: DatabaseWorkspaceMeta = {
      ...renamingDb,
      name: nextName,
      updatedAt: Date.now(),
    };
    const nextList = databasesRef.current.map((d) =>
      d.id === renamingDb.id ? updatedMeta : d,
    );
    databasesRef.current = nextList;
    setDatabases(nextList);
    setRenamingDb(null);
    if (updatedMeta.id === activeDatabaseIdRef.current) {
      void syncActiveDatabaseSnapshot(updatedMeta, tables);
    }
  };

  const handleDeleteDatabase = async () => {
    if (!deletingDb || databasesRef.current.length <= 1) return;
    const targetId = deletingDb.id;
    const remaining = databasesRef.current.filter((d) => d.id !== targetId);
    setDeletingDb(null);
    databasesRef.current = remaining;
    setDatabases(remaining);

    await storageRef.current?.deleteDatabaseBinary(targetId);
    if (user && authSource === 'supabase') {
      void deleteCloudDatabase(user.id, targetId);
    }

    if (activeDatabaseIdRef.current === targetId && remaining.length > 0) {
      await handleSelectDatabase(remaining[0].id);
    }
  };

  // Eye/Select button in Explorer: ONLY pastes/displays SELECT query without auto-executing!
  const handlePasteTableSelectQuery = (table: TableSummary) => {
    const key = `${table.schema}.${table.name}`;
    setSelectedTableKey(key);
    const qualified =
      isMySqlConnected
        ? `\`${table.name}\``
        : table.schema === 'temp'
          ? `temp."${table.name}"`
          : `"${table.name}"`;
    const previewQuery = `SELECT * FROM ${qualified} LIMIT 100;`;
    updateActiveTabSql(previewQuery);
  };

  const handleDropTableConfirm = async () => {
    const adapter = adapterRef.current;
    if (!adapter || !droppingTable) return;
    const target = droppingTable;
    setDroppingTable(null);
    setIsExecuting(true);
    try {
      const res = await adapter.dropTable(target.name, target.schema);
      setActiveTabResult(res);
      const updatedTables = await refreshSchema();
      if (activeDbMeta) {
        void syncActiveDatabaseSnapshot(activeDbMeta, updatedTables);
      }
    } finally {
      setIsExecuting(false);
    }
  };

  // Tab-Wise Export / Import
  const buildFullExportJson = async (): Promise<string | null> => {
    const adapter = adapterRef.current;
    const storage = storageRef.current;
    if (!adapter || !storage) return null;

    const exportedDbs: Array<DatabaseWorkspaceMeta & { binaryBase64: string | null }> = [];
    for (const dbMeta of databasesRef.current) {
      let binary: Uint8Array | null = null;
      if (dbMeta.id === activeDatabaseIdRef.current && !isMySqlConnected) {
        binary = await adapter.exportBinary();
      } else {
        binary = await storage.loadDatabaseBinary(dbMeta.id);
      }
      exportedDbs.push({
        ...dbMeta,
        binaryBase64: binary ? uint8ToBase64(binary) : null,
      });
    }

    const payload = buildTabWiseExportPayload({
      activeDatabaseId: activeDatabaseIdRef.current,
      activeTabId,
      theme,
      dialect: activeDialect,
      databases: exportedDbs,
      tabs,
      tabResults,
    });

    return JSON.stringify(payload, null, 2);
  };

  const handleExportWorkspaceBackup = async () => {
    const jsonStr = await buildFullExportJson();
    if (!jsonStr) return;

    const blob = new Blob([jsonStr], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `sqllabs-tabs-export-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setImportStatus(`Exported ${tabs.length} tabs`);
  };

  const handleSaveToGoogleDriveOrLocalFolder = async () => {
    const jsonStr = await buildFullExportJson();
    if (!jsonStr) return;

    const filename = `sqllabs-drive-sync-${new Date().toISOString().slice(0, 10)}.json`;
    const win = window as unknown as {
      showSaveFilePicker?: (opts: {
        suggestedName: string;
        types: Array<{ description: string; accept: Record<string, string[]> }>;
      }) => Promise<{
        createWritable: () => Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void> }>;
      }>;
    };

    if (typeof win.showSaveFilePicker === 'function') {
      try {
        const handle = await win.showSaveFilePicker({
          suggestedName: filename,
          types: [{ description: 'SQL Labs Workspace', accept: { 'application/json': ['.json'] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(jsonStr);
        await writable.close();
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
      }
    }
    await handleExportWorkspaceBackup();
  };

  const restoreTabWiseBackupObject = async (parsed: ReturnType<typeof Object>) => {
    const adapter = adapterRef.current;
    const storage = storageRef.current;
    if (!adapter || !storage) return;

    const data = parsed as Partial<ReturnType<typeof buildTabWiseExportPayload>>;
    if (!Array.isArray(data.databases) || data.databases.length === 0) {
      throw new Error('Invalid workspace export file: no databases found.');
    }

    const nextDbs: DatabaseWorkspaceMeta[] = [];
    for (const item of data.databases) {
      if (!item.id || !item.name) continue;
      nextDbs.push({
        id: String(item.id),
        name: String(item.name),
        createdAt: Number(item.createdAt ?? Date.now()),
        updatedAt: Number(item.updatedAt ?? Date.now()),
      });
      if (item.binaryBase64) {
        await storage.saveDatabaseBinary(String(item.id), base64ToUint8(item.binaryBase64));
      }
    }

    if (nextDbs.length === 0) {
      throw new Error('Invalid workspace export file.');
    }

    const restoredTabs: EditorTab[] =
      Array.isArray(data.tabs) && data.tabs.length > 0
        ? data.tabs.map((t, idx) => ({
            id: String(t.id),
            databaseId: String(t.databaseId || nextDbs[0].id),
            title: String(t.title || `Query ${idx + 1}`),
            sql: String(t.sql ?? ''),
            dialect: t.dialect ?? data.dialect ?? 'sqlite',
            order: Number(t.order ?? idx),
            updatedAt: Number(t.updatedAt ?? Date.now()),
          }))
        : tabs;

    const restoredResults: Record<string, QueryExecutionResult | null> = {};
    if (Array.isArray(data.tabs)) {
      for (const t of data.tabs) {
        if (t && typeof t === 'object' && 'lastResult' in t && t.lastResult) {
          restoredResults[String(t.id)] = t.lastResult as QueryExecutionResult;
        }
      }
    }

    const nextActiveDb = nextDbs.some((d) => d.id === data.activeDatabaseId)
      ? String(data.activeDatabaseId)
      : nextDbs[0].id;
    const nextActiveTab = restoredTabs.some((t) => t.id === data.activeTabId)
      ? String(data.activeTabId)
      : restoredTabs[0].id;
    const nextTheme: ThemeMode = data.theme === 'light' ? 'light' : 'dark';
    const nextDialect: SqlDialect = data.dialect ?? 'sqlite';

    databasesRef.current = nextDbs;
    activeDatabaseIdRef.current = nextActiveDb;
    setDatabases(nextDbs);
    setTabs(restoredTabs);
    setTabResults(restoredResults);
    setActiveDatabaseId(nextActiveDb);
    setActiveTabId(nextActiveTab);
    setTheme(nextTheme);
    setDialect(nextDialect);
    applyThemeClass(nextTheme);

    await storage.saveDatabasesMeta(nextDbs);
    await storage.saveTabs(restoredTabs);
    await storage.savePreferences({
      theme: nextTheme,
      activeDatabaseId: nextActiveDb,
      activeTabId: nextActiveTab,
      dialect: nextDialect,
      updatedAt: Date.now(),
    });

    await adapter.switchDatabase(nextActiveDb, { seedStarter: false });
    await refreshSchema();

    if (!restoredResults[nextActiveTab]) {
      const targetSql = restoredTabs.find((t) => t.id === nextActiveTab)?.sql ?? '';
      if (targetSql.trim()) {
        const res = await adapter.execute(targetSql);
        setTabResults((prev) => ({ ...prev, [nextActiveTab]: res }));
      }
    }

    setImportStatus(`Restored ${restoredTabs.length} tabs & ${nextDbs.length} DBs`);
  };

  const handleImportWorkspaceBackup = async (file: File) => {
    try {
      const parsed: unknown = JSON.parse(await file.text());
      await restoreTabWiseBackupObject(parsed as object);
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : 'Failed to import workspace backup.');
    }
  };

  const handleImportFiles = async (fileList: FileList) => {
    const adapter = adapterRef.current;
    if (!adapter || !isReady) return;

    for (const file of Array.from(fileList)) {
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      const text = await file.text();
      try {
        if (ext === 'json') {
          const parsedJson: unknown = JSON.parse(text);
          if (isWorkspaceExportPayload(parsedJson)) {
            await restoreTabWiseBackupObject(parsedJson);
            continue;
          }
          const parsed = parseJsonForSqlite(file.name, text);
          const rateCheck = rateLimiterRef.current.checkBeforeWrite(parsed.rows.length);
          if (!rateCheck.allowed) {
            throw new Error(rateCheck.reason);
          }
          const batchSql = buildCreateAndInsertSql(parsed.suggestedTableName, parsed);
          const res = await adapter.execute(batchSql);
          if (res.status === 'success') {
            rateLimiterRef.current.recordWrite(parsed.rows.length);
            setRowsUsedLastMinute(rateLimiterRef.current.getRowsUsedInWindow());
            const updatedTables = await refreshSchema();
            const preview = await adapter.getTablePreview(parsed.suggestedTableName, 'main', 100);
            setActiveTabResult(preview);
            setImportStatus(
              `Imported ${parsed.suggestedTableName} (${parsed.rows.length} rows)`,
            );
            if (activeDbMeta) void syncActiveDatabaseSnapshot(activeDbMeta, updatedTables);
          } else {
            setActiveTabResult(res);
            setImportStatus(`Failed to import ${file.name}`);
          }
        } else if (ext === 'sql') {
          const newId = makeSafeId('tab');
          const tabTitle = file.name.replace(/\.sql$/i, '').slice(0, 60) || 'Imported SQL';
          setTabs((prev) => [
            ...prev,
            {
              id: newId,
              databaseId: activeDatabaseIdRef.current,
              title: tabTitle,
              sql: text,
              dialect: activeDialect,
              order: prev.length,
              updatedAt: Date.now(),
            },
          ]);
          setActiveTabId(newId);
          setImportStatus(`Loaded ${file.name} into tab`);
        } else if (ext === 'csv') {
          const parsed = parseCsvForSqlite(file.name, text);
          const rateCheck = rateLimiterRef.current.checkBeforeWrite(parsed.rows.length);
          if (!rateCheck.allowed) {
            throw new Error(rateCheck.reason);
          }
          const batchSql = buildCreateAndInsertSql(parsed.suggestedTableName, parsed);
          const res = await adapter.execute(batchSql);
          if (res.status === 'success') {
            rateLimiterRef.current.recordWrite(parsed.rows.length);
            setRowsUsedLastMinute(rateLimiterRef.current.getRowsUsedInWindow());
            const updatedTables = await refreshSchema();
            const preview = await adapter.getTablePreview(parsed.suggestedTableName, 'main', 100);
            setActiveTabResult(preview);
            setImportStatus(
              `Imported ${parsed.suggestedTableName} (${parsed.rows.length} rows)`,
            );
            if (activeDbMeta) void syncActiveDatabaseSnapshot(activeDbMeta, updatedTables);
          } else {
            setActiveTabResult(res);
            setImportStatus(`Failed to import ${file.name}`);
          }
        } else {
          setImportStatus(`Unsupported file type: .${ext}`);
        }
      } catch (err) {
        setImportStatus(err instanceof Error ? err.message : `Import failed for ${file.name}`);
      }
    }
  };

  // Cloud Conflict Resolution (Supabase)
  const handleConflictMerge = async () => {
    const cloud = pendingCloudConflict;
    const storage = storageRef.current;
    const adapter = adapterRef.current;
    if (!cloud || !storage || !adapter || !user) return;
    setPendingCloudConflict(null);

    const mergedDbs = [...databasesRef.current];
    for (const cDb of cloud.databases) {
      if (!mergedDbs.some((d) => d.id === cDb.id)) {
        await storage.saveDatabaseBinary(cDb.id, cDb.binary);
        mergedDbs.push({
          id: cDb.id,
          name: cDb.name,
          createdAt: cDb.updatedAtMs,
          updatedAt: cDb.updatedAtMs,
        });
      }
    }

    const mergedTabs = [...tabs];
    for (const cTab of cloud.tabs) {
      if (!mergedTabs.some((t) => t.id === cTab.id)) {
        mergedTabs.push(cTab);
      }
    }

    databasesRef.current = mergedDbs;
    setDatabases(mergedDbs);
    setTabs(mergedTabs);
    await storage.saveDatabasesMeta(mergedDbs);
    await storage.saveTabs(mergedTabs);
    await pushAllLocalToCloud(user, 'supabase');
  };

  const handleConflictUseCloud = async () => {
    const cloud = pendingCloudConflict;
    const storage = storageRef.current;
    const adapter = adapterRef.current;
    if (!cloud || !storage || !adapter) return;
    setPendingCloudConflict(null);

    const cloudMeta: DatabaseWorkspaceMeta[] = cloud.databases.map((d) => ({
      id: d.id,
      name: d.name,
      createdAt: d.updatedAtMs,
      updatedAt: d.updatedAtMs,
    }));

    for (const cDb of cloud.databases) {
      await storage.saveDatabaseBinary(cDb.id, cDb.binary);
    }

    const nextDbs = cloudMeta.length > 0 ? cloudMeta : databasesRef.current;
    const nextTabs = cloud.tabs.length > 0 ? cloud.tabs : tabs;
    const nextActiveDb = nextDbs.some((d) => d.id === cloud.activeDatabaseId)
      ? cloud.activeDatabaseId
      : nextDbs[0].id;
    const nextActiveTab = nextTabs.some((t) => t.id === cloud.activeTabId)
      ? cloud.activeTabId
      : nextTabs[0].id;

    databasesRef.current = nextDbs;
    activeDatabaseIdRef.current = nextActiveDb;
    setDatabases(nextDbs);
    setTabs(nextTabs);
    setActiveDatabaseId(nextActiveDb);
    setActiveTabId(nextActiveTab);
    setTheme(cloud.theme);
    applyThemeClass(cloud.theme);

    await adapter.switchDatabase(nextActiveDb, { seedStarter: false });
    await refreshSchema();
    const targetSql = nextTabs.find((t) => t.id === nextActiveTab)?.sql ?? '';
    if (targetSql.trim()) {
      const res = await adapter.execute(targetSql);
      setTabResults((prev) => ({ ...prev, [nextActiveTab]: res }));
    }
  };

  const handleConflictKeepLocal = async () => {
    setPendingCloudConflict(null);
    if (user) {
      await pushAllLocalToCloud(user, 'supabase');
    }
  };

  // On-Premise Login & Hydration
  const handleOnPremAuthenticated = async (loggedUser: CloudUser) => {
    setUser(loggedUser);
    setAuthSource('onprem');
    setSyncStatus('syncing');
    try {
      const remote = await onPremFetchWorkspace();
      const storage = storageRef.current;
      const adapter = adapterRef.current;
      if (remote.workspace && remote.workspace.databases.length > 0 && storage && adapter) {
        const mergedDbs = [...databasesRef.current];
        for (const rDb of remote.workspace.databases) {
          const b64 = remote.binaries[rDb.id];
          if (b64 && !mergedDbs.some((d) => d.id === rDb.id)) {
            await storage.saveDatabaseBinary(rDb.id, base64ToUint8(b64));
            mergedDbs.push({
              id: rDb.id,
              name: rDb.name,
              createdAt: rDb.createdAt,
              updatedAt: rDb.updatedAt,
            });
          }
        }
        databasesRef.current = mergedDbs;
        setDatabases(mergedDbs);
        await storage.saveDatabasesMeta(mergedDbs);
      } else {
        await pushAllLocalToCloud(loggedUser, 'onprem');
      }
      await refreshSharedDatabases();
      setSyncStatus('synced');
      setLastSyncedAt(Date.now());
    } catch (err) {
      setSyncStatus('error');
      setSyncNotice(err instanceof Error ? err.message : 'On-premise sync error.');
    }
  };

  const handleSignOut = async () => {
    if (authSource === 'onprem') {
      await onPremSignOut();
    } else if (authSource === 'supabase') {
      await signOutCloud();
    }
    setUser(null);
    setAuthSource('none');
    setSyncStatus('local');
    setLastSyncedAt(null);
    setSharedDatabases([]);
  };

  // Shared Database Actions
  const handleShareActiveDatabase = async (memberEmails: string[]) => {
    const adapter = adapterRef.current;
    if (!adapter || !activeDbMeta) {
      throw new Error('Workspace not ready.');
    }
    const binary = await adapter.exportBinary();
    const mainCount = tables.filter((t) => t.schema === 'main').length;
    const created = await createSharedDatabase({
      name: activeDbMeta.name,
      binaryBase64: uint8ToBase64(binary),
      tableCount: mainCount,
      memberEmails,
    });
    await refreshSharedDatabases();
    return created;
  };

  const handleJoinSharedByCode = async (shareCode: string) => {
    const joined = await joinSharedDatabaseByCode(shareCode);
    await refreshSharedDatabases();
    await handleLoadSharedIntoWorkspace(joined);
  };

  const handleLoadSharedIntoWorkspace = async (shared: SharedDatabaseMeta) => {
    const storage = storageRef.current;
    const adapter = adapterRef.current;
    if (!storage || !adapter) return;

    const { record, binaryBase64 } = await fetchSharedDatabaseSnapshot(shared.id);
    if (binaryBase64) {
      await storage.saveDatabaseBinary(record.id, base64ToUint8(binaryBase64));
    }

    const meta: DatabaseWorkspaceMeta = {
      id: record.id,
      name: record.name,
      createdAt: record.updatedAt,
      updatedAt: record.updatedAt,
      source: 'shared',
      shareCode: record.shareCode,
      ownerEmail: record.ownerEmail,
      sharedWith: record.members.map((m) => m.email),
    };

    const nextList = databasesRef.current.some((d) => d.id === record.id)
      ? databasesRef.current.map((d) => (d.id === record.id ? meta : d))
      : [...databasesRef.current, meta];

    databasesRef.current = nextList;
    setDatabases(nextList);
    await storage.saveDatabasesMeta(nextList);
    setIsMySqlConnected(false);
    await handleSelectDatabase(record.id);
    setConnectionsModalOpen(false);
  };

  // Local MySQL Actions
  const handleTestMySql = async (cfg: MySqlConnectionConfig) => {
    const res = await testMySqlServer(cfg);
    return res.databases;
  };

  const handleConnectMySql = async (cfg: MySqlConnectionConfig) => {
    const schema = await fetchMySqlSchema(cfg);
    setMysqlConfig(cfg);
    setIsMySqlConnected(true);
    setMysqlStatusMessage(`Connected to MySQL ${cfg.host}:${cfg.port}/${cfg.database}`);
    setTables(schema);
    handleChangeDialect('mysql');
  };

  const handleDisconnectMySql = async () => {
    setIsMySqlConnected(false);
    setMysqlStatusMessage(null);
    await refreshSchema();
  };

  // AI Bug Finder + AI Conversational Assistant
  const handleAskAiBugFinder = async (sqlOverride?: string) => {
    const targetSql = (sqlOverride ?? activeSql).trim();
    if (!targetSql) return;

    setAiLoading(true);
    setAiError(null);
    setAiDiagnosis(null);
    if (resultsCollapsed) setResultsCollapsed(false);

    try {
      const response = await fetch('/api/ai/debug-sql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sql: targetSql,
          errorMessage: result?.status === 'error' ? result.error?.rawMessage : '',
          schemaSummary: schemaSummaryString,
          dialect: activeDialect,
        }),
      });
      const data = (await response.json()) as AiBugDiagnosis & { error?: string };
      if (!response.ok) {
        setAiError(data.error || 'AI Bug Finder could not analyze this query.');
        return;
      }
      setAiDiagnosis(data);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Network error calling AI Bug Finder.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleSendAiChatMessage = async (text: string) => {
    const userMsg: AiChatMessage = {
      id: makeSafeId('msg'),
      role: 'user',
      content: text,
      createdAt: Date.now(),
    };
    const nextHistory = [...aiChatMessages, userMsg];
    setAiChatMessages(nextHistory);
    setAiChatLoading(true);
    setAiChatError(null);

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          activeSql,
          schemaSummary: schemaSummaryString,
          dialect: activeDialect,
          lastError: result?.status === 'error' ? result.error?.message : '',
        }),
      });
      const data = (await res.json()) as {
        reply?: string;
        suggestedSql?: string;
        error?: string;
      };
      if (!res.ok) {
        setAiChatError(data.error || 'AI Assistant could not respond.');
        return;
      }
      setAiChatMessages((prev) => [
        ...prev,
        {
          id: makeSafeId('msg'),
          role: 'assistant',
          content: data.reply || 'No response.',
          sql: data.suggestedSql,
          createdAt: Date.now(),
        },
      ]);
    } catch (err) {
      setAiChatError(err instanceof Error ? err.message : 'Network error calling AI Assistant.');
    } finally {
      setAiChatLoading(false);
    }
  };

  const handleApplyAiFix = (fixedSql: string, runImmediately: boolean) => {
    updateActiveTabSql(fixedSql);
    if (runImmediately) {
      void executeSql(fixedSql);
    }
  };

  const mainTableCount = tables.filter((t) => t.schema === 'main').length;
  const tempTableCount = tables.filter((t) => t.schema === 'temp').length;

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#E9EEF5] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      <TopBar
        theme={theme}
        onToggleTheme={handleToggleTheme}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((o) => !o)}
        activeDbName={
          isMySqlConnected
            ? `${mysqlConfig.host}/${mysqlConfig.database || 'MySQL'}`
            : activeDbMeta?.name ?? 'main_db'
        }
        tableCount={mainTableCount}
        tempTableCount={tempTableCount}
        isReady={isReady}
        isMySqlConnected={isMySqlConnected}
        user={user}
        authModeLabel={authSource === 'onprem' ? 'On-Prem' : authSource === 'supabase' ? 'Cloud' : undefined}
        syncStatus={syncStatus}
        lastSyncedAt={lastSyncedAt}
        onOpenConnectionsModal={() => {
          setConnectionsInitialTab('mysql');
          setConnectionsModalOpen(true);
        }}
        onOpenAuthModal={() => setAuthModalOpen(true)}
        onSignOut={() => void handleSignOut()}
        onManualSync={() => {
          if (user) void pushAllLocalToCloud(user);
        }}
      />

      {syncNotice && (
        <div className="px-4 py-1.5 text-xs bg-amber-100 dark:bg-amber-950/50 border-b border-amber-300 dark:border-amber-900/60 text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2 shrink-0">
          <span>{syncNotice}</span>
          <button
            type="button"
            onClick={() => setSyncNotice(null)}
            className="text-xs font-semibold hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {initError ? (
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md rounded-lg border border-red-300 dark:border-red-900/60 bg-white dark:bg-[#111827] p-6">
            <h1 className="text-base font-semibold text-red-600 dark:text-red-400">
              Could not initialize SQL engine
            </h1>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{initError}</p>
          </div>
        </main>
      ) : (
        <div className="flex-1 min-h-0 flex relative overflow-hidden">
          {sidebarOpen && (
            <div
              className="fixed inset-0 top-12 z-20 bg-slate-950/40 md:hidden"
              onClick={() => setSidebarOpen(false)}
              aria-hidden="true"
            />
          )}

          {sidebarOpen && (
            <div className="fixed inset-y-0 top-12 left-0 z-30 w-72 md:static md:z-auto md:w-68 lg:w-74 shrink-0 h-[calc(100vh-3rem)] md:h-full">
              <SchemaExplorer
                databases={databases}
                activeDatabaseId={activeDatabaseId}
                onSelectDatabase={(dbId) => void handleSelectDatabase(dbId)}
                onCreateDatabase={() => setCreateDbOpen(true)}
                onRenameDatabase={(dbMeta) => setRenamingDb(dbMeta)}
                onDeleteDatabase={(dbMeta) => setDeletingDb(dbMeta)}
                onShareDatabase={() => {
                  setConnectionsInitialTab('shared');
                  setConnectionsModalOpen(true);
                }}
                tables={tables}
                isReady={isReady}
                onRefreshSchema={() => void refreshSchema()}
                onCreateTable={() => setCreateTableOpen(true)}
                onPreviewTable={(tbl) => {
                  handlePasteTableSelectQuery(tbl);
                  if (window.innerWidth < 768) setSidebarOpen(false);
                }}
                onDropTable={(tbl) => setDroppingTable(tbl)}
                onInsertTableName={(name) =>
                  setInsertTokenRequest({ text: `"${name}"`, seq: Date.now() })
                }
                onImportFiles={(files) => void handleImportFiles(files)}
                onExportWorkspaceTabWise={() => void handleExportWorkspaceBackup()}
                onOpenErDiagram={() => setErModalOpen(true)}
                importStatus={importStatus}
                selectedTableKey={selectedTableKey}
                isMySqlConnected={isMySqlConnected}
                mySqlLabel={`${mysqlConfig.host}/${mysqlConfig.database || 'MySQL'}`}
              />
            </div>
          )}

          <main
            ref={splitContainerRef}
            className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden"
          >
            <div
              style={resultsCollapsed ? undefined : { height: `${editorHeightPct}%` }}
              className={resultsCollapsed ? 'flex-1 min-h-0' : 'min-h-0 shrink-0'}
            >
              <SqlEditorPanel
                tabs={tabs}
                activeTabId={activeTabId}
                onSelectTab={(id) => {
                  setActiveTabId(id);
                  setAiDiagnosis(null);
                  setAiError(null);
                }}
                onAddTab={handleAddTab}
                onCloseTab={handleCloseTab}
                onRenameTab={handleRenameTab}
                value={activeSql}
                onChange={updateActiveTabSql}
                dialect={activeDialect}
                onChangeDialect={handleChangeDialect}
                isMySqlConnected={isMySqlConnected}
                onRun={executeSql}
                onFormat={handleFormatSql}
                onClear={handleClearSql}
                onAiBugCheck={(sqlToCheck) => void handleAskAiBugFinder(sqlToCheck)}
                onOpenAiAssistant={() => setAiDrawerOpen(true)}
                aiChecking={aiLoading}
                isReady={isReady}
                isExecuting={isExecuting}
                theme={theme}
                error={result?.status === 'error' ? (result.error ?? null) : null}
                insertTokenRequest={insertTokenRequest}
              />
            </div>

            {!resultsCollapsed && (
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize editor and results panels"
                onMouseDown={() => {
                  isDraggingSplit.current = true;
                  document.body.style.cursor = 'row-resize';
                }}
                className="h-1.5 shrink-0 cursor-row-resize bg-slate-300 dark:bg-slate-800/80 hover:bg-blue-600/80 dark:hover:bg-blue-500/70 transition-colors"
              />
            )}

            <div className={resultsCollapsed ? 'shrink-0' : 'flex-1 min-h-0'}>
              <ResultsPanel
                result={result}
                isExecuting={isExecuting}
                isCollapsed={resultsCollapsed}
                onToggleCollapse={() => setResultsCollapsed((c) => !c)}
                aiDiagnosis={aiDiagnosis}
                aiError={aiError}
                aiLoading={aiLoading}
                onAskAiBugFinder={() => void handleAskAiBugFinder()}
                onApplyAiFix={handleApplyAiFix}
              />
            </div>
          </main>
        </div>
      )}

      {/* 5-Minute Tab Rollback Floating Popup */}
      <DeletedTabRecoveryPopup
        deletedTabs={deletedTabs}
        onApproveRollback={handleApproveTabRollback}
        onDismiss={(tabId) =>
          setDeletedTabs((prev) => prev.filter((item) => item.tab.id !== tabId))
        }
      />

      {/* AI SQL Assistant Drawer */}
      <AiAssistantDrawer
        isOpen={aiDrawerOpen}
        onClose={() => setAiDrawerOpen(false)}
        dialect={activeDialect}
        messages={aiChatMessages}
        isLoading={aiChatLoading}
        error={aiChatError}
        onSendMessage={(text) => void handleSendAiChatMessage(text)}
        onInsertSql={(sql) => updateActiveTabSql(sql)}
        onRunSql={(sql) => {
          updateActiveTabSql(sql);
          void executeSql(sql);
        }}
      />

      {/* Interactive ER Diagram Modal */}
      <ErDiagramModal
        isOpen={erModalOpen}
        dbName={
          isMySqlConnected
            ? mysqlConfig.database || 'MySQL'
            : activeDbMeta?.name ?? 'main_db'
        }
        tables={tables}
        onClose={() => setErModalOpen(false)}
        onPasteSelectQuery={handlePasteTableSelectQuery}
      />

      {/* Connections, Shared DBs & Row Limits Modal */}
      <ConnectionsAndLimitsModal
        isOpen={connectionsModalOpen}
        initialTab={connectionsInitialTab}
        onClose={() => setConnectionsModalOpen(false)}
        mysqlConfig={mysqlConfig}
        isMySqlConnected={isMySqlConnected}
        mysqlStatusMessage={mysqlStatusMessage}
        onTestMySql={handleTestMySql}
        onConnectMySql={handleConnectMySql}
        onDisconnectMySql={() => void handleDisconnectMySql()}
        user={user}
        activeDbName={activeDbMeta?.name ?? 'main_db'}
        sharedDatabases={sharedDatabases}
        onOpenAuthModal={() => setAuthModalOpen(true)}
        onShareActiveDatabase={handleShareActiveDatabase}
        onJoinSharedByCode={handleJoinSharedByCode}
        onLoadSharedIntoWorkspace={handleLoadSharedIntoWorkspace}
        onInviteToSharedDb={async (sharedId, email, role) => {
          await inviteSharedDatabaseMember(sharedId, email, role);
          await refreshSharedDatabases();
        }}
        rateLimitConfig={rateLimitConfig}
        rowsUsedLastMinute={rowsUsedLastMinute}
        onUpdateRateLimitConfig={(next) => {
          setRateLimitConfig(next);
          rateLimiterRef.current.updateConfig(next);
          window.localStorage.setItem(RATE_LIMIT_STORAGE_KEY, JSON.stringify(next));
        }}
        onSaveToGoogleDriveOrLocalFolder={handleSaveToGoogleDriveOrLocalFolder}
        storageUsageSummary={`Active workspace has ${databases.length} database(s) and ${tabs.length} tab(s). Browser IndexedDB & On-Premise mode store binary SQLite without Supabase's 500 MB / 50,000 MAU free-tier limits.`}
      />

      <AuthModal
        isOpen={authModalOpen}
        supabaseReady={supabaseReady}
        onClose={() => setAuthModalOpen(false)}
        onOnPremAuthenticated={(u) => void handleOnPremAuthenticated(u)}
        onExportWorkspaceBackup={() => void handleExportWorkspaceBackup()}
        onImportWorkspaceBackup={(file) => void handleImportWorkspaceBackup(file)}
      />

      <CreateDatabaseModal
        isOpen={createDbOpen}
        onCancel={() => setCreateDbOpen(false)}
        onCreate={(name, seed) => void handleCreateDatabase(name, seed)}
      />

      <RenameDatabaseModal
        key={renamingDb?.id ?? 'none'}
        isOpen={Boolean(renamingDb)}
        initialName={renamingDb?.name ?? ''}
        onCancel={() => setRenamingDb(null)}
        onSave={handleRenameDatabase}
      />

      <DeleteConfirmModal
        isOpen={Boolean(deletingDb)}
        title={`Delete database "${deletingDb?.name ?? ''}"?`}
        description="This permanently deletes this database and all of its tables from local browser storage (and cloud backup if signed in)."
        confirmLabel="Delete Database"
        onCancel={() => setDeletingDb(null)}
        onConfirm={() => void handleDeleteDatabase()}
      />

      <CreateTableModal
        isOpen={createTableOpen}
        onCancel={() => setCreateTableOpen(false)}
        onCreateSql={(ddl) => {
          setCreateTableOpen(false);
          updateActiveTabSql(ddl);
          void executeSql(ddl);
        }}
      />

      <DeleteConfirmModal
        isOpen={Boolean(droppingTable)}
        title={`Drop table "${droppingTable?.name ?? ''}"?`}
        description="This removes the table and all of its rows from the active database."
        confirmLabel="Drop Table"
        onCancel={() => setDroppingTable(null)}
        onConfirm={() => void handleDropTableConfirm()}
      />

      <CloudConflictModal
        isOpen={Boolean(pendingCloudConflict)}
        localDbCount={databases.length}
        cloudDbCount={pendingCloudConflict?.databases.length ?? 0}
        cloudTabCount={pendingCloudConflict?.tabs.length ?? 0}
        onMergeBoth={() => void handleConflictMerge()}
        onUseCloudReplaceLocal={() => void handleConflictUseCloud()}
        onKeepLocalPushToCloud={() => void handleConflictKeepLocal()}
      />
    </div>
  );
}

export default function App() {
  if (
    typeof window !== 'undefined' &&
    window.location.pathname.replace(/\/+$/, '') === '/privacy'
  ) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 px-6 py-12">
        <div className="max-w-2xl mx-auto space-y-5">
          <h1 className="text-2xl font-bold">SQL Labs — Privacy Policy</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            All SQL databases, tables, and editor tabs you create in SQL Labs are stored locally in
            your browser by default.
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            If you choose to sign in with Google, Email, or On-Premise Mode, your credentials are
            used solely to authenticate you and sync your databases, query tabs, and explicitly
            shared team databases.
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Contact: sudharsan4787@gmail.com
          </p>
          <a
            href="/"
            className="inline-block text-sm font-semibold text-blue-700 dark:text-blue-400 hover:underline"
          >
            ← Back to SQL Labs
          </a>
        </div>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      <QueryLabWorkspace />
    </ErrorBoundary>
  );
}
