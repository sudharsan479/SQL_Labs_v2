import { useState } from 'react';
import { Bot, Play, Send, Sparkles, Wand2, X } from 'lucide-react';
import type { AiChatMessage, SqlDialect } from '../engine/types';

interface AiAssistantDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  dialect: SqlDialect;
  messages: AiChatMessage[];
  isLoading: boolean;
  error: string | null;
  onSendMessage: (text: string) => void;
  onInsertSql: (sql: string) => void;
  onRunSql: (sql: string) => void;
}

const QUICK_PROMPTS = [
  'Explain the current query and suggest improvements',
  'Write a JOIN query across my tables with totals',
  'Convert the current query to MySQL & PostgreSQL',
  'Suggest useful indexes for my current schema',
];

export function AiAssistantDrawer({
  isOpen,
  onClose,
  dialect,
  messages,
  isLoading,
  error,
  onSendMessage,
  onInsertSql,
  onRunSql,
}: AiAssistantDrawerProps) {
  const [draft, setDraft] = useState('');

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || isLoading) return;
    setDraft('');
    onSendMessage(text);
  };

  return (
    <aside
      aria-label="AI SQL Assistant"
      className="fixed inset-y-0 right-0 z-40 w-full max-w-md flex flex-col bg-white dark:bg-[#0E131D] border-l border-slate-300 dark:border-slate-800 shadow-2xl"
    >
      <div className="h-12 px-4 flex items-center justify-between border-b border-slate-300 dark:border-slate-800 bg-[#F4F7FB] dark:bg-[#111827] shrink-0">
        <div className="flex items-center gap-2">
          <Bot className="w-4 h-4 text-blue-700 dark:text-blue-400" />
          <h2
            className="text-sm font-semibold text-slate-900 dark:text-slate-100"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            AI SQL Assistant
          </h2>
          <span className="text-[11px] font-mono text-slate-500 uppercase">{dialect}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close AI Assistant"
          className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {messages.length === 0 ? (
          <div className="space-y-3">
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Ask in plain English to generate SQL, explain queries, optimize joins, convert
              between SQL dialects, or debug errors against your live schema.
            </p>
            <div className="space-y-1.5">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => onSendMessage(prompt)}
                  className="w-full text-left px-3 py-2 rounded-md text-xs text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#141B29] hover:border-blue-500/70 transition-colors flex items-center gap-2"
                >
                  <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>{prompt}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-lg p-3 text-xs space-y-2 ${
                msg.role === 'user'
                  ? 'ml-6 bg-blue-600 text-white'
                  : 'mr-2 border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#141B29] text-slate-800 dark:text-slate-200'
              }`}
            >
              <div className="whitespace-pre-wrap leading-relaxed">{msg.content}</div>
              {msg.sql && (
                <div className="space-y-1.5 pt-1">
                  <pre className="p-2 rounded bg-white dark:bg-[#0B0F17] border border-slate-300 dark:border-slate-800 font-mono text-[11px] text-slate-900 dark:text-slate-100 overflow-x-auto whitespace-pre-wrap">
                    {msg.sql}
                  </pre>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onInsertSql(msg.sql!)}
                      className="inline-flex items-center gap-1 h-6 px-2 rounded text-[11px] font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Wand2 className="w-3 h-3" />
                      <span>Insert</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRunSql(msg.sql!)}
                      className="inline-flex items-center gap-1 h-6 px-2.5 rounded text-[11px] font-semibold bg-blue-700 hover:bg-blue-800 text-white"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      <span>Insert &amp; Run</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))
        )}

        {isLoading && (
          <div className="text-xs text-slate-500 dark:text-slate-400 animate-pulse">
            Thinking with schema context...
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/25 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}
      </div>

      <form
        onSubmit={handleSubmit}
        className="p-3 border-t border-slate-300 dark:border-slate-800 bg-[#F4F7FB] dark:bg-[#111827] flex items-center gap-2 shrink-0"
      >
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Ask AI to write, optimize, or explain SQL..."
          className="flex-1 h-9 px-3 rounded-md text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
        />
        <button
          type="submit"
          disabled={!draft.trim() || isLoading}
          aria-label="Send message"
          className="h-9 px-3 rounded-md text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 inline-flex items-center gap-1"
        >
          <Send className="w-3.5 h-3.5" />
          <span>Ask</span>
        </button>
      </form>
    </aside>
  );
}
