import { useEffect, useMemo, useRef, useState } from 'react';
import Editor, { loader, type OnMount } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import { Bot, Bug, Eraser, FileCode2, Pencil, Play, Plus, Sparkles, X } from 'lucide-react';
import { getSqlDialectMeta, SQL_DIALECTS } from '../engine/sqlDialectEngine';
import type { EditorTab, SqlDiagnosticError, SqlDialect, ThemeMode } from '../engine/types';
import { findSqlStatementAtOffset } from '../engine/workspaceCommandRunner';

// Bundle Monaco locally so it works without external CDNs
if (typeof window !== 'undefined' && !window.MonacoEnvironment) {
  window.MonacoEnvironment = {
    getWorker() {
      return new editorWorker();
    },
  };
}

loader.config({ monaco });

let themesRegistered = false;
function ensureCustomThemes() {
  if (themesRegistered) return;
  themesRegistered = true;

  monaco.editor.defineTheme('querylab-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'keyword', foreground: '60A5FA', fontStyle: 'bold' },
      { token: 'string', foreground: '34D399' },
      { token: 'number', foreground: 'FBBF24' },
      { token: 'comment', foreground: '64748B', fontStyle: 'italic' },
      { token: 'operator', foreground: '94A3B8' },
    ],
    colors: {
      'editor.background': '#0B0F17',
      'editor.foreground': '#E2E8F0',
      'editor.lineHighlightBackground': '#131B2B',
      'editorLineNumber.foreground': '#475569',
      'editorLineNumber.activeForeground': '#94A3B8',
      'editor.selectionBackground': '#1D4ED84D',
      'editorCursor.foreground': '#60A5FA',
      'editorGutter.background': '#0B0F17',
    },
  });

  monaco.editor.defineTheme('querylab-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'keyword', foreground: '1D4ED8', fontStyle: 'bold' },
      { token: 'string', foreground: '047857' },
      { token: 'number', foreground: 'B45309' },
      { token: 'comment', foreground: '64748B', fontStyle: 'italic' },
    ],
    colors: {
      'editor.background': '#FFFFFF',
      'editor.foreground': '#0F172A',
      'editor.lineHighlightBackground': '#F1F5F9',
      'editorLineNumber.foreground': '#64748B',
      'editorLineNumber.activeForeground': '#0F172A',
      'editorSelectionBackground': '#2563EB33',
      'editorCursor.foreground': '#1D4ED8',
      'editorGutter.background': '#F8FAFC',
    },
  });
}

interface SqlEditorPanelProps {
  tabs: EditorTab[];
  activeTabId: string;
  onSelectTab: (tabId: string) => void;
  onAddTab: () => string;
  onCloseTab: (tabId: string) => void;
  onRenameTab: (tabId: string, newTitle: string) => void;
  value: string;
  onChange: (nextValue: string) => void;
  dialect: SqlDialect;
  onChangeDialect: (dialect: SqlDialect) => void;
  isMySqlConnected?: boolean;
  onRun: (sqlToExecute?: string) => void;
  onFormat: () => void;
  onClear: () => void;
  onAiBugCheck: (sqlToCheck: string) => void;
  onOpenAiAssistant: () => void;
  aiChecking: boolean;
  isReady: boolean;
  isExecuting: boolean;
  theme: ThemeMode;
  error: SqlDiagnosticError | null;
  insertTokenRequest: { text: string; seq: number } | null;
}

export function SqlEditorPanel({
  tabs,
  activeTabId,
  onSelectTab,
  onAddTab,
  onCloseTab,
  onRenameTab,
  value,
  onChange,
  dialect,
  onChangeDialect,
  isMySqlConnected = false,
  onRun,
  onFormat,
  onClear,
  onAiBugCheck,
  onOpenAiAssistant,
  aiChecking,
  isReady,
  isExecuting,
  theme,
  error,
  insertTokenRequest,
}: SqlEditorPanelProps) {
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const selectedSqlRef = useRef<string>('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [cursorOffset, setCursorOffset] = useState(0);

  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [tabTitleDraft, setTabTitleDraft] = useState('');

  const onRunRef = useRef(onRun);
  onRunRef.current = onRun;

  const activeStatementInfo = useMemo(
    () => findSqlStatementAtOffset(value, cursorOffset),
    [value, cursorOffset],
  );
  const hasMultipleStatements = (activeStatementInfo?.total ?? 0) > 1;

  useEffect(() => {
    if (editingTabId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingTabId]);

  const syncCursorOffsetFromEditor = (editor: monaco.editor.IStandaloneCodeEditor) => {
    const model = editor.getModel();
    const pos = editor.getPosition();
    if (model && pos) {
      setCursorOffset(model.getOffsetAt(pos));
    }
  };

  const handleMount: OnMount = (editor, monacoInstance) => {
    editorRef.current = editor;
    ensureCustomThemes();
    monacoInstance.editor.setTheme(theme === 'dark' ? 'querylab-dark' : 'querylab-light');

    monacoInstance.editor.remeasureFonts();
    if (typeof document !== 'undefined' && document.fonts) {
      void document.fonts.ready.then(() => {
        monacoInstance.editor.remeasureFonts();
        editor.layout();
      });
    }

    syncCursorOffsetFromEditor(editor);

    editor.onDidChangeCursorPosition(() => {
      syncCursorOffsetFromEditor(editor);
    });

    editor.onDidChangeCursorSelection(() => {
      const model = editor.getModel();
      const selection = editor.getSelection();
      if (model && selection && !selection.isEmpty()) {
        const selected = model.getValueInRange(selection);
        const trimmed = selected.trim();
        selectedSqlRef.current = trimmed;
        setHasSelection(trimmed.length > 0);
      } else {
        selectedSqlRef.current = '';
        setHasSelection(false);
      }
      syncCursorOffsetFromEditor(editor);
    });

    editor.addCommand(monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.Enter, () => {
      if (selectedSqlRef.current) {
        onRunRef.current(selectedSqlRef.current);
        return;
      }
      const model = editor.getModel();
      const pos = editor.getPosition();
      const fullSql = model ? model.getValue() : '';
      const offset = model && pos ? model.getOffsetAt(pos) : fullSql.length;
      const target = findSqlStatementAtOffset(fullSql, offset);
      onRunRef.current(target ? target.span.sql : fullSql);
    });

    editor.addCommand(
      monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyMod.Shift | monacoInstance.KeyCode.Enter,
      () => {
        onRunRef.current(editor.getValue());
      },
    );
  };

  useEffect(() => {
    if (typeof document === 'undefined' || !document.fonts) return;
    const onFontsLoaded = () => {
      monaco.editor.remeasureFonts();
      editorRef.current?.layout();
    };
    document.fonts.addEventListener('loadingdone', onFontsLoaded);
    return () => {
      document.fonts.removeEventListener('loadingdone', onFontsLoaded);
    };
  }, []);

  useEffect(() => {
    if (!insertTokenRequest || !editorRef.current) return;
    const editor = editorRef.current;
    const selection = editor.getSelection();
    if (!selection) return;
    editor.executeEdits('schema-insert', [
      {
        range: selection,
        text: insertTokenRequest.text,
        forceMoveMarkers: true,
      },
    ]);
    editor.focus();
  }, [insertTokenRequest]);

  useEffect(() => {
    ensureCustomThemes();
    monaco.editor.setTheme(theme === 'dark' ? 'querylab-dark' : 'querylab-light');
  }, [theme]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const model = editor.getModel();
    if (!model) return;

    if (!error) {
      monaco.editor.setModelMarkers(model, 'querylab-sql', []);
      return;
    }

    const lineNumber = Math.min(Math.max(1, error.line), model.getLineCount());
    const maxCol = model.getLineMaxColumn(lineNumber);
    const startCol = Math.min(Math.max(1, error.column), maxCol);
    const endCol = Math.min(startCol + 12, maxCol);

    monaco.editor.setModelMarkers(model, 'querylab-sql', [
      {
        startLineNumber: lineNumber,
        startColumn: startCol,
        endLineNumber: lineNumber,
        endColumn: Math.max(startCol + 1, endCol),
        message: `${error.category}: ${error.message}`,
        severity: monaco.MarkerSeverity.Error,
      },
    ]);
  }, [error]);

  const handleRunCurrentClick = () => {
    if (selectedSqlRef.current) {
      onRun(selectedSqlRef.current);
      return;
    }
    const editor = editorRef.current;
    if (editor) {
      const model = editor.getModel();
      const pos = editor.getPosition();
      const fullSql = model ? model.getValue() : value;
      const offset = model && pos ? model.getOffsetAt(pos) : fullSql.length;
      const target = findSqlStatementAtOffset(fullSql, offset);
      onRun(target ? target.span.sql : fullSql);
      return;
    }
    onRun(value);
  };

  const handleRunAllClick = () => {
    onRun(value);
  };

  const startInlineRename = (tabId: string, currentTitle: string) => {
    setEditingTabId(tabId);
    setTabTitleDraft(currentTitle);
  };

  const commitTabRename = () => {
    if (editingTabId && tabTitleDraft.trim()) {
      onRenameTab(editingTabId, tabTitleDraft.trim());
    }
    setEditingTabId(null);
  };

  const handleCreateTabInline = () => {
    const newId = onAddTab();
    const nextLabel = `Query ${tabs.length + 1}`;
    setEditingTabId(newId);
    setTabTitleDraft(nextLabel);
  };

  return (
    <section
      aria-label="SQL Editor"
      className="flex flex-col h-full min-h-0 bg-white dark:bg-[#0B0F17]"
    >
      {/* Multi-Tab Strip */}
      <div
        role="tablist"
        aria-label="Query tabs"
        className="h-9 px-2 flex items-center gap-1 border-b border-slate-300 dark:border-slate-800/90 bg-[#E9EEF5] dark:bg-[#0B0F17] overflow-x-auto shrink-0"
      >
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const isEditing = editingTabId === tab.id;

          return (
            <div
              key={tab.id}
              className={`group flex items-center gap-1.5 h-7 px-2.5 rounded-md text-xs shrink-0 transition-colors ${
                isActive
                  ? 'bg-white dark:bg-[#141B29] text-slate-900 dark:text-slate-100 font-semibold border border-slate-300 dark:border-slate-700 shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/60'
              }`}
            >
              {isEditing ? (
                <input
                  ref={renameInputRef}
                  type="text"
                  aria-label="Tab name"
                  placeholder="Tab name..."
                  value={tabTitleDraft}
                  onChange={(e) => setTabTitleDraft(e.target.value)}
                  onBlur={commitTabRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitTabRename();
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setEditingTabId(null);
                    }
                  }}
                  className="w-28 h-5 px-1.5 rounded text-xs bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-blue-500 focus:outline-none"
                />
              ) : (
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => onSelectTab(tab.id)}
                  onDoubleClick={() => startInlineRename(tab.id, tab.title)}
                  onKeyDown={(e) => {
                    if (e.key === 'F2') {
                      e.preventDefault();
                      startInlineRename(tab.id, tab.title);
                    }
                  }}
                  title="Click to switch, double-click or press F2 to rename"
                  className="truncate max-w-[140px] text-left focus:outline-none"
                >
                  {tab.title}
                </button>
              )}

              {!isEditing && isActive && (
                <button
                  type="button"
                  onClick={() => startInlineRename(tab.id, tab.title)}
                  title="Rename tab (or press F2)"
                  aria-label={`Rename ${tab.title}`}
                  className="p-0.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <Pencil className="w-3 h-3" />
                </button>
              )}

              {tabs.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  title={`Close ${tab.title} (can be restored within 5 min)`}
                  aria-label={`Close ${tab.title}`}
                  className="p-0.5 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={handleCreateTabInline}
          title="New query tab (name inline)"
          aria-label="New query tab"
          className="inline-flex items-center justify-center w-7 h-7 rounded-md text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/80 dark:hover:bg-slate-800 shrink-0 transition-colors"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Editor Action Toolbar */}
      <div className="min-h-9 px-3 py-1 flex flex-wrap items-center justify-between gap-2 border-b border-slate-300 dark:border-slate-800/90 bg-[#F4F7FB] dark:bg-[#0E131D] shrink-0">
        <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
          <label htmlFor="sql-flavor-select" className="sr-only">
            SQL Flavor
          </label>
          <select
            id="sql-flavor-select"
            aria-label="SQL Flavor"
            value={dialect}
            onChange={(e) => onChangeDialect(e.target.value as SqlDialect)}
            className="h-7 px-2 rounded text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700/80 bg-white dark:bg-[#141B29] focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            {SQL_DIALECTS.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>

          <span
            title={getSqlDialectMeta(dialect).executionNote}
            className="hidden xl:inline text-[11px] text-slate-500 dark:text-slate-400"
          >
            {isMySqlConnected && dialect === 'mysql'
              ? 'Live MySQL'
              : dialect === 'sqlite'
                ? 'Native WASM'
                : 'Compat Sandbox'}
          </span>

          <button
            type="button"
            onClick={() => onChange(getSqlDialectMeta(dialect).sampleSql)}
            title={`Load sample ${getSqlDialectMeta(dialect).shortLabel} query`}
            className="inline-flex items-center gap-1 h-7 px-2 rounded text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
          >
            <FileCode2 className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
            <span className="hidden md:inline">Sample</span>
          </button>

          {hasSelection ? (
            <span className="font-medium text-blue-700 dark:text-blue-400">Selection</span>
          ) : hasMultipleStatements && activeStatementInfo ? (
            <span className="tabular-nums text-slate-600 dark:text-slate-400">
              Statement {activeStatementInfo.index + 1} of {activeStatementInfo.total}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenAiAssistant}
            title="Open AI SQL Assistant chat"
            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded text-xs font-medium text-blue-800 dark:text-blue-300 border border-blue-300 dark:border-blue-800/80 bg-blue-50/70 dark:bg-blue-950/30 hover:bg-blue-100/80 dark:hover:bg-blue-900/40 transition-colors whitespace-nowrap"
          >
            <Bot className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">AI Assistant</span>
          </button>

          <button
            type="button"
            onClick={() => onAiBugCheck(selectedSqlRef.current || activeStatementInfo?.span.sql || value)}
            disabled={!value.trim() || aiChecking}
            title="Inspect query for SQL bugs with AI"
            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700/80 bg-white dark:bg-[#141B29] hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap"
          >
            <Bug className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            <span className="hidden sm:inline">{aiChecking ? 'Checking...' : 'Bug Check'}</span>
          </button>

          <button
            type="button"
            onClick={onFormat}
            disabled={!value.trim()}
            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700/80 bg-white dark:bg-[#141B29] hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
            <span className="hidden sm:inline">Format</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onClear();
              editorRef.current?.focus();
            }}
            disabled={!value}
            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700/80 bg-white dark:bg-[#141B29] hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap"
          >
            <Eraser className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
            <span className="hidden sm:inline">Clear</span>
          </button>

          {!hasSelection && hasMultipleStatements && (
            <button
              type="button"
              onClick={handleRunAllClick}
              disabled={!isReady || isExecuting}
              title="Run all statements in this tab (Ctrl/Cmd + Shift + Enter)"
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700/80 bg-white dark:bg-[#141B29] hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap"
            >
              <Play className="w-3 h-3" />
              <span>Run All</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleRunCurrentClick}
            disabled={!isReady || isExecuting}
            title={
              hasSelection
                ? 'Run selected SQL (Ctrl/Cmd + Enter)'
                : hasMultipleStatements
                  ? 'Run only the statement at your cursor (Ctrl/Cmd + Enter)'
                  : 'Run query (Ctrl/Cmd + Enter)'
            }
            className="inline-flex items-center gap-1.5 h-7 px-3.5 rounded text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-700 active:bg-blue-800 disabled:opacity-50 disabled:pointer-events-none transition-colors whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>
              {isExecuting
                ? 'Running...'
                : hasSelection
                  ? 'Run Selection'
                  : hasMultipleStatements
                    ? 'Run Statement'
                    : 'Run'}
            </span>
          </button>
        </div>
      </div>

      {/* Monaco Editor Surface */}
      <div className="flex-1 min-h-0 relative">
        <Editor
          height="100%"
          defaultLanguage="sql"
          path={`querylab://tab/${activeTabId}.sql`}
          value={value}
          onChange={(val) => onChange(val ?? '')}
          onMount={handleMount}
          theme={theme === 'dark' ? 'querylab-dark' : 'querylab-light'}
          loading={
            <div className="h-full w-full flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
              Loading SQL editor...
            </div>
          }
          options={{
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
            fontLigatures: false,
            fontSize: 13,
            lineHeight: 21,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            automaticLayout: true,
            padding: { top: 12, bottom: 12 },
            lineNumbersMinChars: 3,
            renderLineHighlight: 'line',
            tabSize: 2,
            wordWrap: 'on',
            suggestOnTriggerCharacters: true,
            quickSuggestions: true,
          }}
        />
      </div>
    </section>
  );
}
