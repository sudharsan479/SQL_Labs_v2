import { GoogleGenAI } from '@google/genai';

export async function POST(request: Request): Promise<Response> {
  const rawKey =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.VITE_GEMINI_API_KEY ||
    '';
  const apiKey = rawKey.trim().replace(/^["']|["']$/g, '');

  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return Response.json(
      {
        error:
          'GEMINI_API_KEY is not configured. Add GEMINI_API_KEY in Settings > Secrets or Vercel Environment Variables.',
      },
      { status: 503 },
    );
  }

  let body: {
    messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
    activeSql?: string;
    schemaSummary?: string;
    dialect?: string;
    lastError?: string;
  };

  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const messages = Array.isArray(body.messages) ? body.messages.slice(-12) : [];
  if (messages.length === 0) {
    return Response.json({ error: 'At least one message is required.' }, { status: 400 });
  }

  const dialect = typeof body.dialect === 'string' ? body.dialect : 'sqlite';
  const schemaSummary = typeof body.schemaSummary === 'string' ? body.schemaSummary.slice(0, 8000) : '';
  const activeSql = typeof body.activeSql === 'string' ? body.activeSql.slice(0, 8000) : '';
  const lastError = typeof body.lastError === 'string' ? body.lastError.slice(0, 1500) : '';

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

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

    return Response.json({ reply, suggestedSql });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : 'AI SQL Assistant request failed.' },
      { status: 500 },
    );
  }
}
