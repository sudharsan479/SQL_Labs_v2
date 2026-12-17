export type SqlDialect =
  | 'sqlite'
  | 'mysql'
  | 'postgresql'
  | 'tsql'
  | 'oracle'
  | 'duckdb'
  | 'msaccess';

export type ThemeMode = 'dark' | 'light';

export type ConnectionMode = 'browser' | 'mysql_local' | 'onprem';

export interface MySqlConnectionConfig {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl?: boolean;
}

export interface RowRateLimitConfig {
  enabled: boolean;
  maxRowsPerInsert: number;
  maxRowsPerMinute: number;
  maxResultRows: number;
}

export interface ForeignKeyInfo {
  column: string;
  targetTable: string;
  targetColumn: string;
}

export interface ColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: boolean;
  defaultValue: string | null;
  primaryKey: boolean;
  foreignKey?: ForeignKeyInfo;
}

export interface TableSummary {
  name: string;
  type: 'table' | 'view' | 'temp';
  schema: 'main' | 'temp';
  rowCount: number;
  columns: ColumnInfo[];
}

export type SqlCellValue = string | number | boolean | null | Uint8Array;

export interface QueryStatementResult {
  statement: string;
  columns: string[];
  rows: SqlCellValue[][];
  rowsAffected: number;
  isResultSet: boolean;
}

export type SqlErrorCategory =
  | 'Syntax Error'
  | 'Missing Table or View'
  | 'Missing Column'
  | 'Constraint Violation'
  | 'Type or Function Error'
  | 'Rate Limit Exceeded'
  | 'Execution Error';

export interface SqlDiagnosticError {
  category: SqlErrorCategory;
  message: string;
  rawMessage: string;
  query: string;
  line: number;
  column: number;
  hint: string;
}

export interface QueryExecutionResult {
  status: 'success' | 'error';
  statements: QueryStatementResult[];
  durationMs: number;
  totalRowsReturned: number;
  totalRowsAffected: number;
  error?: SqlDiagnosticError;
  mutatedDatabase: boolean;
  dialectNote?: string;
}

export interface DatabaseWorkspaceMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  source?: 'local' | 'mysql' | 'shared';
  shareCode?: string;
  ownerEmail?: string;
  sharedWith?: string[];
}

export interface EditorTab {
  id: string;
  databaseId: string;
  title: string;
  sql: string;
  dialect?: SqlDialect;
  order: number;
  updatedAt: number;
}

export interface DeletedTabRecord {
  tab: EditorTab;
  lastResult: QueryExecutionResult | null;
  deletedAt: number;
  expiresAt: number;
}

export interface QueryHistoryEntry {
  id: string;
  databaseId: string;
  sql: string;
  status: 'success' | 'error';
  durationMs: number;
  rowsCount: number;
  executedAt: number;
}

export interface WorkspacePreferences {
  theme: ThemeMode;
  activeDatabaseId: string;
  activeTabId: string;
  dialect?: SqlDialect;
  updatedAt: number;
}

export interface WorkspaceSnapshot {
  sql: string;
  theme: ThemeMode;
  updatedAt: number;
}

export interface AiBugDiagnosis {
  explanation: string;
  bugLocation: string;
  fixedSql: string;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sql?: string;
  createdAt: number;
}

export interface SharedDatabaseMember {
  email: string;
  role: 'editor' | 'viewer';
  addedAt: number;
}

export interface SharedDatabaseMeta {
  id: string;
  shareCode: string;
  name: string;
  ownerEmail: string;
  members: SharedDatabaseMember[];
  tableCount: number;
  updatedAt: number;
}

export interface StorageProvider {
  loadDatabaseBinary(key: string): Promise<Uint8Array | null>;
  saveDatabaseBinary(key: string, data: Uint8Array): Promise<void>;
  deleteDatabaseBinary(key: string): Promise<void>;
  loadDatabasesMeta(): Promise<DatabaseWorkspaceMeta[]>;
  saveDatabasesMeta(list: DatabaseWorkspaceMeta[]): Promise<void>;
  loadTabs(): Promise<EditorTab[]>;
  saveTabs(tabs: EditorTab[]): Promise<void>;
  loadHistory(): Promise<QueryHistoryEntry[]>;
  saveHistory(entries: QueryHistoryEntry[]): Promise<void>;
  loadPreferences(): Promise<WorkspacePreferences | null>;
  savePreferences(prefs: WorkspacePreferences): Promise<void>;
}

export interface SqlEngineAdapter {
  readonly dialect: SqlDialect;
  readonly engineLabel: string;
  init(options?: { seedStarter?: boolean }): Promise<void>;
  switchDatabase(databaseKey: string, options?: { seedStarter?: boolean }): Promise<void>;
  execute(sql: string): Promise<QueryExecutionResult>;
  listTables(): Promise<TableSummary[]>;
  describeTable(tableName: string, schema?: 'main' | 'temp'): Promise<ColumnInfo[]>;
  getTablePreview(tableName: string, schema?: 'main' | 'temp', limit?: number): Promise<QueryExecutionResult>;
  dropTable(tableName: string, schema?: 'main' | 'temp'): Promise<QueryExecutionResult>;
  exportBinary(): Promise<Uint8Array>;
  importBinary(binary: Uint8Array): Promise<void>;
  resetWorkspace(options?: { seedStarter?: boolean }): Promise<void>;
  dispose(): void;
}
