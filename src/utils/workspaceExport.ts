import type {
  DatabaseWorkspaceMeta,
  EditorTab,
  QueryExecutionResult,
  SqlDialect,
  ThemeMode,
} from '../engine/types';

export interface ExportedTabEntry extends EditorTab {
  databaseName: string;
  dialect: SqlDialect;
  lastResult: QueryExecutionResult | null;
}

export interface TabWiseWorkspaceExport {
  format: 'sqllabs-tab-export';
  version: 2;
  exportedAt: string;
  activeDatabaseId: string;
  activeTabId: string;
  theme: ThemeMode;
  dialect: SqlDialect;
  databases: Array<{
    id: string;
    name: string;
    createdAt: number;
    updatedAt: number;
    binaryBase64: string | null;
  }>;
  tabs: ExportedTabEntry[];
}

export function isWorkspaceExportPayload(parsed: unknown): parsed is Partial<TabWiseWorkspaceExport> {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false;
  }
  const obj = parsed as Record<string, unknown>;
  return (
    obj.format === 'sqllabs-tab-export' ||
    (Array.isArray(obj.databases) && Array.isArray(obj.tabs))
  );
}

export function buildTabWiseExportPayload(params: {
  activeDatabaseId: string;
  activeTabId: string;
  theme: ThemeMode;
  dialect: SqlDialect;
  databases: Array<DatabaseWorkspaceMeta & { binaryBase64: string | null }>;
  tabs: EditorTab[];
  tabResults: Record<string, QueryExecutionResult | null>;
}): TabWiseWorkspaceExport {
  const dbNameMap = new Map(params.databases.map((d) => [d.id, d.name]));

  const segregatedTabs: ExportedTabEntry[] = [...params.tabs]
    .sort((a, b) => a.order - b.order)
    .map((tab, idx) => ({
      ...tab,
      order: idx,
      dialect: tab.dialect ?? params.dialect,
      databaseName: dbNameMap.get(tab.databaseId) ?? 'main_db',
      lastResult: params.tabResults[tab.id] ?? null,
    }));

  return {
    format: 'sqllabs-tab-export',
    version: 2,
    exportedAt: new Date().toISOString(),
    activeDatabaseId: params.activeDatabaseId,
    activeTabId: params.activeTabId,
    theme: params.theme,
    dialect: params.dialect,
    databases: params.databases.map((db) => ({
      id: db.id,
      name: db.name,
      createdAt: db.createdAt,
      updatedAt: db.updatedAt,
      binaryBase64: db.binaryBase64,
    })),
    tabs: segregatedTabs,
  };
}
