import 'dotenv/config';
import express from 'express';
import path from 'path';
import { GoogleGenAI, Type } from '@google/genai';
import {
  executeMySqlQuery,
  listMySqlSchema,
  testMySqlConnection,
} from './server/mysqlBridge';
import {
  onPremAddSharedMember,
  onPremCreateResetCode,
  onPremCreateSharedDatabase,
  onPremGetStats,
  onPremGetUserFromToken,
  onPremJoinSharedDatabase,
  onPremListSharedDatabases,
  onPremLoadSharedDatabaseSnapshot,
  onPremLoadWorkspace,
  onPremPushSharedDatabaseSnapshot,
  onPremResetPassword,
  onPremSaveWorkspace,
  onPremSignin,
  onPremSignout,
  onPremSignup,
} from './server/onpremStore';
import type { MySqlConnectionConfig } from './src/engine/types';

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

function cleanEnv(val: string | undefined): string {
  return (val ?? '').trim().replace(/^["']|["']$/g, '');
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = cleanEnv(
    process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      process.env.VITE_GEMINI_API_KEY,
  );
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractBearerToken(req: express.Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return undefined;
  return authHeader.slice(7).trim();
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/config', (_req, res) => {
    const supabaseUrl = cleanEnv(
      process.env.VITE_SUPABASE_URL ||
        process.env.SUPABASE_URL ||
        process.env.NEXT_PUBLIC_SUPABASE_URL,
    );
    const supabaseAnonKey = cleanEnv(
      process.env.VITE_SUPABASE_ANON_KEY ||
        process.env.SUPABASE_ANON_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY,
    );
    const geminiKey = cleanEnv(
      process.env.GEMINI_API_KEY ||
        process.env.GOOGLE_API_KEY ||
        process.env.VITE_GEMINI_API_KEY,
    );

    const onPremStats = onPremGetStats();

    res.json({
      supabaseUrl: supabaseUrl.startsWith('http') ? supabaseUrl : '',
      supabaseAnonKey: supabaseAnonKey.length > 10 ? supabaseAnonKey : '',
      aiConfigured: Boolean(geminiKey && geminiKey !== 'MY_GEMINI_API_KEY'),
      onPremAvailable: true,
      onPremUserCount: onPremStats.userCount,
    });
  });

  // --- AI Bug Finder ---
  app.post('/api/ai/debug-sql', async (req, res) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured. Add it in environment variables and redeploy.',
      });
      return;
    }

    const body = req.body as {
      sql?: string;
      errorMessage?: string;
      schemaSummary?: string;
      dialect?: string;
    };

    const sql = typeof body.sql === 'string' ? body.sql.slice(0, 12000) : '';
    const errorMessage = typeof body.errorMessage === 'string' ? body.errorMessage.slice(0, 2000) : '';
    const schemaSummary =
      typeof body.schemaSummary === 'string' ? body.schemaSummary.slice(0, 8000) : '';
    const dialect = typeof body.dialect === 'string' ? body.dialect : 'sqlite';

    if (!sql.trim()) {
      res.status(400).json({ error: 'SQL text is required.' });
      return;
    }

    try {
      const prompt = [
        `Analyze this ${dialect.toUpperCase()} query and find the bug.`,
        errorMessage ? `Engine Error: ${errorMessage}` : 'No runtime error provided; inspect for logical or syntax bugs.',
        schemaSummary ? `Current Database Schema:\n${schemaSummary}` : 'No tables currently exist in the database.',
        `SQL Query:\n${sql}`,
      ].join('\n\n');

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: `You are a concise ${dialect.toUpperCase()} SQL bug finder inside a SQL IDE. Return a brief, accurate explanation (1-2 sentences), the exact bugLocation (e.g. Line 2, near "FROM"), and a corrected query in fixedSql. Do not invent tables or columns that are not in the schema or created inside the script itself.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              explanation: {
                type: Type.STRING,
                description: 'Concise 1-2 sentence explanation of the bug in plain language.',
              },
              bugLocation: {
                type: Type.STRING,
                description: 'Short pointer to where the issue is in the SQL query.',
              },
              fixedSql: {
                type: Type.STRING,
                description: 'Corrected SQL query preserving user intent.',
              },
            },
            required: ['explanation', 'bugLocation', 'fixedSql'],
          },
        },
      });

      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText) as {
        explanation?: string;
        bugLocation?: string;
        fixedSql?: string;
      };

      res.json({
        explanation: parsed.explanation ?? 'Could not identify a specific bug.',
        bugLocation: parsed.bugLocation ?? 'Query',
        fixedSql: parsed.fixedSql ?? sql,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Bug Finder request failed.';
      res.status(500).json({ error: msg });
    }
  });

  // --- Conversational AI SQL Assistant ---
  app.post('/api/ai/chat', async (req, res) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to use the AI SQL Assistant.',
      });
      return;
    }

    const body = req.body as {
      messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
      activeSql?: string;
      schemaSummary?: string;
      dialect?: string;
      lastError?: string;
    };

    const messages = Array.isArray(body.messages) ? body.messages.slice(-12) : [];
    if (messages.length === 0) {
      res.status(400).json({ error: 'At least one message is required.' });
      return;
    }

    const dialect = typeof body.dialect === 'string' ? body.dialect : 'sqlite';
    const schemaSummary =
      typeof body.schemaSummary === 'string' ? body.schemaSummary.slice(0, 8000) : '';
    const activeSql = typeof body.activeSql === 'string' ? body.activeSql.slice(0, 8000) : '';
    const lastError = typeof body.lastError === 'string' ? body.lastError.slice(0, 1500) : '';

    try {
      const contextBlock = [
        `Active SQL Dialect: ${dialect}`,
        schemaSummary ? `Database Schema:\n${schemaSummary}` : 'No tables currently exist.',
        activeSql ? `Current Editor SQL:\n${activeSql}` : '',
        lastError ? `Latest Execution Error:\n${lastError}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const conversation = messages
        .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
        .join('\n\n');

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `${contextBlock}\n\nConversation:\n${conversation}`,
        config: {
          systemInstruction:
            'You are an expert SQL assistant embedded in SQL Labs. Help the user write queries from natural language, explain SQL, optimize joins/indexes, convert between SQL dialects (SQLite, MySQL, PostgreSQL, T-SQL, Oracle, DuckDB, MS Access), and debug issues. When providing runnable SQL, always wrap it in a single ```sql ... ``` fenced block matching the active dialect and referencing only real tables/columns from the schema unless the user asks to create new tables. Keep prose concise and practical.',
        },
      });

      const reply = (response.text ?? '').trim();
      const sqlMatch = /```sql\s*([\s\S]*?)```/i.exec(reply);
      const suggestedSql = sqlMatch ? sqlMatch[1].trim() : undefined;

      res.json({ reply, suggestedSql });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI SQL Assistant request failed.';
      res.status(500).json({ error: msg });
    }
  });

  // --- Local MySQL Server Bridge ---
  app.post('/api/connections/mysql/test', async (req, res) => {
    try {
      const cfg = req.body as MySqlConnectionConfig;
      const result = await testMySqlConnection(cfg);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to connect to MySQL server.';
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.post('/api/connections/mysql/schema', async (req, res) => {
    try {
      const cfg = req.body as MySqlConnectionConfig;
      const tables = await listMySqlSchema(cfg);
      res.json({ tables });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to inspect MySQL schema.';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/connections/mysql/query', async (req, res) => {
    try {
      const body = req.body as { config: MySqlConnectionConfig; sql: string; maxRows?: number };
      if (!body.sql?.trim()) {
        res.status(400).json({ error: 'SQL text is required.' });
        return;
      }
      const result = await executeMySqlQuery(body.config, body.sql, body.maxRows ?? 5000);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'MySQL query failed.';
      res.status(400).json({ error: msg });
    }
  });

  // --- On-Premise Auth & Workspace Persistence ---
  app.post('/api/onprem/auth/signup', (req, res) => {
    try {
      const { email, password, displayName } = req.body as {
        email: string;
        password: string;
        displayName?: string;
      };
      const session = onPremSignup(email, password, displayName);
      res.json(session);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Sign up failed.' });
    }
  });

  app.post('/api/onprem/auth/signin', (req, res) => {
    try {
      const { email, password } = req.body as { email: string; password: string };
      const session = onPremSignin(email, password);
      res.json(session);
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Sign in failed.' });
    }
  });

  app.get('/api/onprem/auth/me', (req, res) => {
    const user = onPremGetUserFromToken(extractBearerToken(req));
    if (!user) {
      res.status(401).json({ error: 'Not authenticated.' });
      return;
    }
    res.json({ user });
  });

  app.post('/api/onprem/auth/signout', (req, res) => {
    onPremSignout(extractBearerToken(req));
    res.json({ ok: true });
  });

  app.post('/api/onprem/auth/forgot-password', (req, res) => {
    try {
      const { email } = req.body as { email: string };
      const { code } = onPremCreateResetCode(email);
      res.json({
        ok: true,
        message: 'On-premise password reset code generated (valid 15 minutes).',
        resetCodePreview: code,
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Reset failed.' });
    }
  });

  app.post('/api/onprem/auth/reset-password', (req, res) => {
    try {
      const { email, code, newPassword } = req.body as {
        email: string;
        code: string;
        newPassword: string;
      };
      onPremResetPassword(email, code, newPassword);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Password reset failed.' });
    }
  });

  app.get('/api/onprem/workspace', (req, res) => {
    const user = onPremGetUserFromToken(extractBearerToken(req));
    if (!user) {
      res.status(401).json({ error: 'Sign in to on-premise account first.' });
      return;
    }
    const data = onPremLoadWorkspace(user.id);
    res.json(data);
  });

  app.post('/api/onprem/workspace/sync', (req, res) => {
    const user = onPremGetUserFromToken(extractBearerToken(req));
    if (!user) {
      res.status(401).json({ error: 'Sign in to on-premise account first.' });
      return;
    }
    try {
      const { workspace, binaries } = req.body as {
        workspace: Parameters<typeof onPremSaveWorkspace>[1];
        binaries: Record<string, string>;
      };
      onPremSaveWorkspace(user.id, workspace, binaries ?? {});
      res.json({ ok: true, syncedAt: Date.now() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Sync failed.' });
    }
  });

  // --- Shared Databases (Cross-user collaboration by Email / Share Code) ---
  app.get('/api/onprem/shared/list', (req, res) => {
    const user = onPremGetUserFromToken(extractBearerToken(req));
    if (!user) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    res.json({ databases: onPremListSharedDatabases(user.email) });
  });

  app.post('/api/onprem/shared/create', (req, res) => {
    const user = onPremGetUserFromToken(extractBearerToken(req));
    if (!user) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    try {
      const { name, binaryBase64, tableCount, memberEmails } = req.body as {
        name: string;
        binaryBase64: string;
        tableCount: number;
        memberEmails?: string[];
      };
      const record = onPremCreateSharedDatabase({
        ownerId: user.id,
        ownerEmail: user.email,
        name,
        binaryBase64,
        tableCount: Number(tableCount ?? 0),
        memberEmails,
      });
      res.json({ database: record });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not share DB.' });
    }
  });

  app.post('/api/onprem/shared/join', (req, res) => {
    const user = onPremGetUserFromToken(extractBearerToken(req));
    if (!user) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    try {
      const { shareCode } = req.body as { shareCode: string };
      const record = onPremJoinSharedDatabase(shareCode, user.email);
      res.json({ database: record });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Could not join shared DB.' });
    }
  });

  app.post('/api/onprem/shared/:id/members', (req, res) => {
    const user = onPremGetUserFromToken(extractBearerToken(req));
    if (!user) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    try {
      const { email, role } = req.body as { email: string; role?: 'editor' | 'viewer' };
      const record = onPremAddSharedMember(
        req.params.id,
        user.email,
        email,
        role === 'viewer' ? 'viewer' : 'editor',
      );
      res.json({ database: record });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add collaborator.' });
    }
  });

  app.get('/api/onprem/shared/:id', (req, res) => {
    const user = onPremGetUserFromToken(extractBearerToken(req));
    if (!user) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    try {
      const snapshot = onPremLoadSharedDatabaseSnapshot(req.params.id, user.email);
      res.json(snapshot);
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Access denied.' });
    }
  });

  app.post('/api/onprem/shared/:id/push', (req, res) => {
    const user = onPremGetUserFromToken(extractBearerToken(req));
    if (!user) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    try {
      const { binaryBase64, tableCount } = req.body as {
        binaryBase64: string;
        tableCount: number;
      };
      const record = onPremPushSharedDatabaseSnapshot(
        req.params.id,
        user.email,
        binaryBase64,
        Number(tableCount ?? 0),
      );
      res.json({ database: record });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Push failed.' });
    }
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(import.meta.dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`QueryLab server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start QueryLab server:', err);
  process.exit(1);
});
