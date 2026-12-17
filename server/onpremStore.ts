import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface OnPremUserRecord {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  salt: string;
  createdAt: number;
}

export interface OnPremSessionRecord {
  token: string;
  userId: string;
  email: string;
  createdAt: number;
}

export interface OnPremSharedMember {
  email: string;
  role: 'editor' | 'viewer';
  addedAt: number;
}

export interface OnPremSharedDbRecord {
  id: string;
  shareCode: string;
  name: string;
  ownerId: string;
  ownerEmail: string;
  members: OnPremSharedMember[];
  tableCount: number;
  updatedAt: number;
}

export interface OnPremWorkspaceRecord {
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
  updatedAt: number;
}

interface StoreFile {
  users: OnPremUserRecord[];
  sessions: OnPremSessionRecord[];
  resetTokens: Array<{ email: string; code: string; expiresAt: number }>;
  workspaces: Record<string, OnPremWorkspaceRecord>;
  sharedDatabases: OnPremSharedDbRecord[];
}

const DATA_DIR = path.resolve(process.cwd(), '.sqllabs-data');
const DBS_DIR = path.join(DATA_DIR, 'dbs');
const SHARED_DBS_DIR = path.join(DATA_DIR, 'shared-dbs');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

function ensureDirs(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DBS_DIR)) fs.mkdirSync(DBS_DIR, { recursive: true });
  if (!fs.existsSync(SHARED_DBS_DIR)) fs.mkdirSync(SHARED_DBS_DIR, { recursive: true });
}

function readStore(): StoreFile {
  ensureDirs();
  if (!fs.existsSync(STORE_PATH)) {
    return {
      users: [],
      sessions: [],
      resetTokens: [],
      workspaces: {},
      sharedDatabases: [],
    };
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoreFile>;
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      resetTokens: Array.isArray(parsed.resetTokens) ? parsed.resetTokens : [],
      workspaces: parsed.workspaces && typeof parsed.workspaces === 'object' ? parsed.workspaces : {},
      sharedDatabases: Array.isArray(parsed.sharedDatabases) ? parsed.sharedDatabases : [],
    };
  } catch {
    return {
      users: [],
      sessions: [],
      resetTokens: [],
      workspaces: {},
      sharedDatabases: [],
    };
  }
}

function writeStore(store: StoreFile): void {
  ensureDirs();
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf8');
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function safeIdSlug(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function onPremSignup(
  emailRaw: string,
  password: string,
  displayName?: string,
): { token: string; user: { id: string; email: string; displayName: string } } {
  const email = normalizeEmail(emailRaw);
  if (!email || !email.includes('@')) {
    throw new Error('Valid email address is required.');
  }
  if (!password || password.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }

  const store = readStore();
  if (store.users.some((u) => u.email === email)) {
    throw new Error('An on-premise account with this email already exists.');
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const user: OnPremUserRecord = {
    id: `onprem-${crypto.randomUUID()}`,
    email,
    displayName: displayName?.trim() || email.split('@')[0] || 'User',
    passwordHash: hashPassword(password, salt),
    salt,
    createdAt: Date.now(),
  };

  const token = crypto.randomBytes(32).toString('hex');
  store.users.push(user);
  store.sessions.push({
    token,
    userId: user.id,
    email: user.email,
    createdAt: Date.now(),
  });
  writeStore(store);

  return {
    token,
    user: { id: user.id, email: user.email, displayName: user.displayName },
  };
}

export function onPremSignin(
  emailRaw: string,
  password: string,
): { token: string; user: { id: string; email: string; displayName: string } } {
  const email = normalizeEmail(emailRaw);
  const store = readStore();
  const user = store.users.find((u) => u.email === email);
  if (!user) {
    throw new Error('Invalid email or password.');
  }
  const candidate = hashPassword(password, user.salt);
  if (!crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(user.passwordHash, 'hex'))) {
    throw new Error('Invalid email or password.');
  }

  const token = crypto.randomBytes(32).toString('hex');
  store.sessions.push({
    token,
    userId: user.id,
    email: user.email,
    createdAt: Date.now(),
  });
  writeStore(store);

  return {
    token,
    user: { id: user.id, email: user.email, displayName: user.displayName },
  };
}

export function onPremGetUserFromToken(
  token: string | undefined,
): { id: string; email: string; displayName: string } | null {
  if (!token) return null;
  const store = readStore();
  const session = store.sessions.find((s) => s.token === token);
  if (!session) return null;
  const user = store.users.find((u) => u.id === session.userId);
  if (!user) return null;
  return { id: user.id, email: user.email, displayName: user.displayName };
}

export function onPremSignout(token: string | undefined): void {
  if (!token) return;
  const store = readStore();
  store.sessions = store.sessions.filter((s) => s.token !== token);
  writeStore(store);
}

export function onPremCreateResetCode(emailRaw: string): { code: string } {
  const email = normalizeEmail(emailRaw);
  const store = readStore();
  const user = store.users.find((u) => u.email === email);
  if (!user) {
    throw new Error('No on-premise account found with that email.');
  }
  const code = String(crypto.randomInt(100000, 999999));
  store.resetTokens = store.resetTokens.filter((t) => t.email !== email);
  store.resetTokens.push({
    email,
    code,
    expiresAt: Date.now() + 15 * 60 * 1000,
  });
  writeStore(store);
  return { code };
}

export function onPremResetPassword(
  emailRaw: string,
  code: string,
  newPassword: string,
): void {
  const email = normalizeEmail(emailRaw);
  if (!newPassword || newPassword.length < 6) {
    throw new Error('New password must be at least 6 characters.');
  }
  const store = readStore();
  const tokenEntry = store.resetTokens.find(
    (t) => t.email === email && t.code === code.trim() && t.expiresAt > Date.now(),
  );
  if (!tokenEntry) {
    throw new Error('Invalid or expired password reset code.');
  }
  const user = store.users.find((u) => u.email === email);
  if (!user) {
    throw new Error('User account not found.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  user.salt = salt;
  user.passwordHash = hashPassword(newPassword, salt);
  store.resetTokens = store.resetTokens.filter((t) => t.email !== email);
  writeStore(store);
}

export function onPremGetStats(): { userCount: number; sharedDbCount: number } {
  const store = readStore();
  return {
    userCount: store.users.length,
    sharedDbCount: store.sharedDatabases.length,
  };
}

export function onPremSaveWorkspace(
  userId: string,
  workspace: OnPremWorkspaceRecord,
  binaries: Record<string, string>,
): void {
  const store = readStore();
  store.workspaces[userId] = { ...workspace, updatedAt: Date.now() };
  writeStore(store);

  ensureDirs();
  const userDbDir = path.join(DBS_DIR, safeIdSlug(userId));
  if (!fs.existsSync(userDbDir)) fs.mkdirSync(userDbDir, { recursive: true });

  for (const [dbId, b64] of Object.entries(binaries)) {
    if (!b64) continue;
    const buf = Buffer.from(b64, 'base64');
    fs.writeFileSync(path.join(userDbDir, `${safeIdSlug(dbId)}.sqlite`), buf);
  }
}

export function onPremLoadWorkspace(userId: string): {
  workspace: OnPremWorkspaceRecord | null;
  binaries: Record<string, string>;
} {
  const store = readStore();
  const workspace = store.workspaces[userId] ?? null;
  const binaries: Record<string, string> = {};

  if (workspace) {
    const userDbDir = path.join(DBS_DIR, safeIdSlug(userId));
    for (const db of workspace.databases) {
      const filePath = path.join(userDbDir, `${safeIdSlug(db.id)}.sqlite`);
      if (fs.existsSync(filePath)) {
        binaries[db.id] = fs.readFileSync(filePath).toString('base64');
      }
    }
  }

  return { workspace, binaries };
}

function generateShareCode(): string {
  const part1 = crypto.randomBytes(2).toString('hex').toUpperCase();
  const part2 = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `SLAB-${part1}-${part2}`;
}

export function onPremCreateSharedDatabase(params: {
  ownerId: string;
  ownerEmail: string;
  name: string;
  binaryBase64: string;
  tableCount: number;
  memberEmails?: string[];
}): OnPremSharedDbRecord {
  const store = readStore();
  const id = `shared-${crypto.randomUUID()}`;
  const shareCode = generateShareCode();
  const ownerEmail = normalizeEmail(params.ownerEmail);

  const members: OnPremSharedMember[] = (params.memberEmails ?? [])
    .map((m) => normalizeEmail(m))
    .filter((m) => m && m !== ownerEmail && m.includes('@'))
    .map((email) => ({
      email,
      role: 'editor' as const,
      addedAt: Date.now(),
    }));

  const record: OnPremSharedDbRecord = {
    id,
    shareCode,
    name: params.name.trim() || 'shared_db',
    ownerId: params.ownerId,
    ownerEmail,
    members,
    tableCount: params.tableCount,
    updatedAt: Date.now(),
  };

  store.sharedDatabases.push(record);
  writeStore(store);

  ensureDirs();
  fs.writeFileSync(
    path.join(SHARED_DBS_DIR, `${safeIdSlug(id)}.sqlite`),
    Buffer.from(params.binaryBase64, 'base64'),
  );

  return record;
}

export function onPremListSharedDatabases(userEmailRaw: string): OnPremSharedDbRecord[] {
  const email = normalizeEmail(userEmailRaw);
  const store = readStore();
  return store.sharedDatabases.filter(
    (db) => db.ownerEmail === email || db.members.some((m) => m.email === email),
  );
}

export function onPremJoinSharedDatabase(
  shareCode: string,
  userEmailRaw: string,
): OnPremSharedDbRecord {
  const email = normalizeEmail(userEmailRaw);
  const normalizedCode = shareCode.trim().toUpperCase();
  const store = readStore();
  const record = store.sharedDatabases.find((db) => db.shareCode === normalizedCode);
  if (!record) {
    throw new Error(`No shared database found with code "${normalizedCode}".`);
  }
  if (record.ownerEmail !== email && !record.members.some((m) => m.email === email)) {
    record.members.push({
      email,
      role: 'editor',
      addedAt: Date.now(),
    });
    record.updatedAt = Date.now();
    writeStore(store);
  }
  return record;
}

export function onPremAddSharedMember(
  sharedId: string,
  requesterEmailRaw: string,
  memberEmailRaw: string,
  role: 'editor' | 'viewer',
): OnPremSharedDbRecord {
  const requesterEmail = normalizeEmail(requesterEmailRaw);
  const memberEmail = normalizeEmail(memberEmailRaw);
  if (!memberEmail.includes('@')) {
    throw new Error('Enter a valid collaborator email address.');
  }
  const store = readStore();
  const record = store.sharedDatabases.find((db) => db.id === sharedId);
  if (!record) throw new Error('Shared database not found.');
  if (record.ownerEmail !== requesterEmail) {
    throw new Error('Only the database owner can manage collaborators.');
  }
  if (memberEmail === record.ownerEmail) {
    return record;
  }
  const existing = record.members.find((m) => m.email === memberEmail);
  if (existing) {
    existing.role = role;
  } else {
    record.members.push({ email: memberEmail, role, addedAt: Date.now() });
  }
  record.updatedAt = Date.now();
  writeStore(store);
  return record;
}

export function onPremLoadSharedDatabaseSnapshot(
  sharedId: string,
  userEmailRaw: string,
): { record: OnPremSharedDbRecord; binaryBase64: string } {
  const email = normalizeEmail(userEmailRaw);
  const store = readStore();
  const record = store.sharedDatabases.find((db) => db.id === sharedId);
  if (!record) throw new Error('Shared database not found.');

  const hasAccess =
    record.ownerEmail === email || record.members.some((m) => m.email === email);
  if (!hasAccess) {
    throw new Error('You do not have access to this shared database.');
  }

  const filePath = path.join(SHARED_DBS_DIR, `${safeIdSlug(record.id)}.sqlite`);
  const binaryBase64 = fs.existsSync(filePath)
    ? fs.readFileSync(filePath).toString('base64')
    : '';

  return { record, binaryBase64 };
}

export function onPremPushSharedDatabaseSnapshot(
  sharedId: string,
  userEmailRaw: string,
  binaryBase64: string,
  tableCount: number,
): OnPremSharedDbRecord {
  const email = normalizeEmail(userEmailRaw);
  const store = readStore();
  const record = store.sharedDatabases.find((db) => db.id === sharedId);
  if (!record) throw new Error('Shared database not found.');

  const member = record.members.find((m) => m.email === email);
  const canEdit = record.ownerEmail === email || member?.role === 'editor';
  if (!canEdit) {
    throw new Error('You have read-only viewer access to this shared database.');
  }

  record.tableCount = tableCount;
  record.updatedAt = Date.now();
  writeStore(store);

  ensureDirs();
  fs.writeFileSync(
    path.join(SHARED_DBS_DIR, `${safeIdSlug(record.id)}.sqlite`),
    Buffer.from(binaryBase64, 'base64'),
  );

  return record;
}
