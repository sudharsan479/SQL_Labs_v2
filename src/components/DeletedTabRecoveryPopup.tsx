import { useEffect, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { DeletedTabRecord } from '../engine/types';

interface DeletedTabRecoveryPopupProps {
  deletedTabs: DeletedTabRecord[];
  onApproveRollback: (tabId: string) => void;
  onDismiss: (tabId: string) => void;
}

function formatRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

export function DeletedTabRecoveryPopup({
  deletedTabs,
  onApproveRollback,
  onDismiss,
}: DeletedTabRecoveryPopupProps) {
  const [now, setNow] = useState(() => Date.now());
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (deletedTabs.length === 0) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [deletedTabs.length]);

  const activeItems = deletedTabs.filter((item) => item.expiresAt > now);
  if (activeItems.length === 0) return null;

  const latest = activeItems[0];
  const remaining = formatRemaining(latest.expiresAt - now);

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-40 max-w-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#141B29] shadow-xl p-3 space-y-2"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            title="View recently closed tabs"
            aria-label="Recently closed tabs"
            className="w-7 h-7 rounded-md bg-blue-600/15 text-blue-700 dark:text-blue-400 flex items-center justify-center shrink-0 hover:bg-blue-600/25"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
              Closed &ldquo;{latest.tab.title}&rdquo;
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              Rollback available for {remaining}
              {activeItems.length > 1 ? ` · +${activeItems.length - 1} more` : ''}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onApproveRollback(latest.tab.id)}
            className="h-7 px-2.5 rounded text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-700 transition-colors"
          >
            Restore Tab
          </button>
          <button
            type="button"
            onClick={() => onDismiss(latest.tab.id)}
            aria-label="Dismiss tab rollback"
            className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {expanded && activeItems.length > 1 && (
        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1 max-h-32 overflow-y-auto">
          {activeItems.slice(1).map((item) => (
            <div
              key={item.tab.id}
              className="flex items-center justify-between gap-2 text-xs py-1"
            >
              <span className="truncate text-slate-700 dark:text-slate-300">
                {item.tab.title} ({formatRemaining(item.expiresAt - now)})
              </span>
              <button
                type="button"
                onClick={() => onApproveRollback(item.tab.id)}
                className="text-blue-700 dark:text-blue-400 font-medium hover:underline shrink-0"
              >
                Restore
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
