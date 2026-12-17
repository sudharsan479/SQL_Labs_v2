import type {
  MySqlConnectionConfig,
  QueryExecutionResult,
  SharedDatabaseMeta,
  TableSummary,
} from '../engine/types';
import type { CloudUser } from './supabaseClient';

const ONPREM_TOKEN_KEY = 'sqllabs_onprem_token';

export function getStoredOnPremToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(ONPREM_TOKEN_KEY);
}

export function setStoredOnPremToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  if (token) {
    window.localStorage.setItem(ONPREM_TOKEN_KEY, token);
  } else {
    window.localStorage.removeItem(ONPREM_TOKEN_KEY);
  }
}

function authHeaders(): HeadersInit {
  const token = getStoredOnPremToken();
  return token
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
    : { 'Content-Type': 'application/json' };
}

export async function onPremSignUp(
  email: string,
  password: string,
  displayName?: string,
): Promise<CloudUser> {
  const res = await fetch('/api/onprem/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, displayName }),
  });
  const data = (await res.json()) as { token?: string; user?: CloudUser; error?: string };
  if (!res.ok || !data.token || !data.user) {
    throw new Error(data.error || 'On-premise sign up failed.');
  }
  setStoredOnPremToken(data.token);
  return data.user;
}

export async function onPremSignIn(email: string, password: string): Promise<CloudUser> {
  const res = await fetch('/api/onprem/auth/signin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = (await res.json()) as { token?: string; user?: CloudUser; error?: string };
  if (!res.ok || !data.token || !data.user) {
    throw new Error(data.error || 'On-premise sign in failed.');
  }
  setStoredOnPremToken(data.token);
  return data.user;
}

export async function onPremRestoreSession(): Promise<CloudUser | null> {
  const token = getStoredOnPremToken();
  if (!token) return null;
  try {
    const res = await fetch('/api/onprem/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      setStoredOnPremToken(null);
      return null;
    }
    const data = (await res.json()) as { user?: CloudUser };
    return data.user ?? null;
  } catch {
    return null;
  }
}

export async function onPremSignOut(): Promise<void> {
  const token = getStoredOnPremToken();
  setStoredOnPremToken(null);
  if (!token) return;
  try {
    await fetch('/api/onprem/auth/signout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // ignore
  }
}

export async function onPremRequestPasswordReset(email: string): Promise<{
  message: string;
  resetCodePreview?: string;
}> {
  const res = await fetch('/api/onprem/auth/forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const data = (await res.json()) as {
    message?: string;
    resetCodePreview?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Could not generate reset code.');
  }
  return {
    message: data.message ?? 'Reset code generated.',
    resetCodePreview: data.resetCodePreview,
  };
}

export async function onPremConfirmPasswordReset(
  email: string,
  code: string,
  newPassword: string,
): Promise<void> {
  const res = await fetch('/api/onprem/auth/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code, newPassword }),
  });
  const data = (await res.json()) as { error?: string };
  if (!res.ok) {
    throw new Error(data.error || 'Password reset failed.');
  }
}

export async function onPremSyncWorkspace(payload: {
  workspace: {
    activeDatabaseId: string;
    activeTabId: string;
    theme: 'dark' | 'light';
    dialect: string;
    databases: Array<{
      id: string;
      name: string;
      createdAt: number;
      updatedAt: number;
      tableCount: number;
    }>;
    tabs: Array<{
      id: string;
      databaseId: string;
      title: string;
      sql: string;
      dialect?: string;
      order: number;
      updatedAt: number;
    }>;
  };
  binaries: Record<string, string>;
}): Promise<void> {
  const res = await fetch('/api/onprem/workspace/sync', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || 'On-premise sync failed.');
  }
}

export async function onPremFetchWorkspace(): Promise<{
  workspace: {
    activeDatabaseId: string;
    activeTabId: string;
    theme: 'dark' | 'light';
    dialect: string;
    databases: Array<{
      id: string;
      name: string;
      createdAt: number;
      updatedAt: number;
      tableCount: number;
    }>;
    tabs: Array<{
      id: string;
      databaseId: string;
      title: string;
      sql: string;
      dialect?: string;
      order: number;
      updatedAt: number;
    }>;
  } | null;
  binaries: Record<string, string>;
}> {
  const res = await fetch('/api/onprem/workspace', { headers: authHeaders() });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || 'Could not load on-premise workspace.');
  }
  return (await res.json()) as Awaited<ReturnType<typeof onPremFetchWorkspace>>;
}

// --- Shared Databases ---
export async function listSharedDatabases(): Promise<SharedDatabaseMeta[]> {
  const res = await fetch('/api/onprem/shared/list', { headers: authHeaders() });
  const data = (await res.json()) as { databases?: SharedDatabaseMeta[]; error?: string };
  if (!res.ok) throw new Error(data.error || 'Failed to load shared databases.');
  return data.databases ?? [];
}

export async function createSharedDatabase(params: {
  name: string;
  binaryBase64: string;
  tableCount: number;
  memberEmails?: string[];
}): Promise<SharedDatabaseMeta> {
  const res = await fetch('/api/onprem/shared/create', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as { database?: SharedDatabaseMeta; error?: string };
  if (!res.ok || !data.database) throw new Error(data.error || 'Could not share database.');
  return data.database;
}

export async function joinSharedDatabaseByCode(shareCode: string): Promise<SharedDatabaseMeta> {
  const res = await fetch('/api/onprem/shared/join', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ shareCode }),
  });
  const data = (await res.json()) as { database?: SharedDatabaseMeta; error?: string };
  if (!res.ok || !data.database) throw new Error(data.error || 'Could not join shared database.');
  return data.database;
}

export async function inviteSharedDatabaseMember(
  sharedId: string,
  email: string,
  role: 'editor' | 'viewer' = 'editor',
): Promise<SharedDatabaseMeta> {
  const res = await fetch(`/api/onprem/shared/${encodeURIComponent(sharedId)}/members`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email, role }),
  });
  const data = (await res.json()) as { database?: SharedDatabaseMeta; error?: string };
  if (!res.ok || !data.database) throw new Error(data.error || 'Could not invite collaborator.');
  return data.database;
}

export async function fetchSharedDatabaseSnapshot(sharedId: string): Promise<{
  record: SharedDatabaseMeta;
  binaryBase64: string;
}> {
  const res = await fetch(`/api/onprem/shared/${encodeURIComponent(sharedId)}`, {
    headers: authHeaders(),
  });
  const data = (await res.json()) as {
    record?: SharedDatabaseMeta;
    binaryBase64?: string;
    error?: string;
  };
  if (!res.ok || !data.record) throw new Error(data.error || 'Failed to load shared DB snapshot.');
  return { record: data.record, binaryBase64: data.binaryBase64 ?? '' };
}

export async function pushSharedDatabaseSnapshot(
  sharedId: string,
  binaryBase64: string,
  tableCount: number,
): Promise<SharedDatabaseMeta> {
  const res = await fetch(`/api/onprem/shared/${encodeURIComponent(sharedId)}/push`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ binaryBase64, tableCount }),
  });
  const data = (await res.json()) as { database?: SharedDatabaseMeta; error?: string };
  if (!res.ok || !data.database) throw new Error(data.error || 'Could not sync shared DB.');
  return data.database;
}

// --- Local MySQL Server Bridge ---
export async function testMySqlServer(cfg: MySqlConnectionConfig): Promise<{
  ok: boolean;
  version: string;
  databases: string[];
}> {
  const res = await fetch('/api/connections/mysql/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cfg),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    version?: string;
    databases?: string[];
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'MySQL connection test failed.');
  }
  return {
    ok: true,
    version: data.version ?? 'MySQL',
    databases: data.databases ?? [],
  };
}

export async function fetchMySqlSchema(cfg: MySqlConnectionConfig): Promise<TableSummary[]> {
  const res = await fetch('/api/connections/mysql/schema', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cfg),
  });
  const data = (await res.json()) as { tables?: TableSummary[]; error?: string };
  if (!res.ok) {
    throw new Error(data.error || 'Failed to inspect MySQL schema.');
  }
  return data.tables ?? [];
}

export async function runMySqlQuery(
  cfg: MySqlConnectionConfig,
  sql: string,
  maxRows = 5000,
): Promise<QueryExecutionResult> {
  const res = await fetch('/api/connections/mysql/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: cfg, sql, maxRows }),
  });
  const data = (await res.json()) as QueryExecutionResult & { error?: string };
  if (!res.ok && !data.status) {
    throw new Error(
      typeof data.error === 'string' ? data.error : 'MySQL query execution failed.',
    );
  }
  return data;
}
