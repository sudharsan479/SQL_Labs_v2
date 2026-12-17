import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, KeyRound, Link2, Maximize2, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { TableSummary } from '../engine/types';

interface NodePos {
  x: number;
  y: number;
}

interface ErEdge {
  id: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
}

const NODE_WIDTH = 210;
const HEADER_HEIGHT = 30;
const ROW_HEIGHT = 20;

function computeInitialPositions(tables: TableSummary[]): Record<string, NodePos> {
  const positions: Record<string, NodePos> = {};
  const cols = Math.max(2, Math.ceil(Math.sqrt(tables.length)));
  const gapX = 270;
  const gapY = 220;

  tables.forEach((tbl, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    positions[tbl.name] = {
      x: 32 + col * gapX,
      y: 32 + row * gapY,
    };
  });
  return positions;
}

function buildEdges(tables: TableSummary[]): ErEdge[] {
  const tableSet = new Set(tables.map((t) => t.name));
  const edges: ErEdge[] = [];
  for (const tbl of tables) {
    for (const col of tbl.columns) {
      if (col.foreignKey && tableSet.has(col.foreignKey.targetTable)) {
        edges.push({
          id: `${tbl.name}.${col.name}->${col.foreignKey.targetTable}.${col.foreignKey.targetColumn}`,
          fromTable: tbl.name,
          fromColumn: col.name,
          toTable: col.foreignKey.targetTable,
          toColumn: col.foreignKey.targetColumn,
        });
      }
    }
  }
  return edges;
}

function getNodeHeight(table: TableSummary, maxCols = 8): number {
  const visibleCount = Math.min(table.columns.length, maxCols);
  const hasOverflow = table.columns.length > maxCols ? 1 : 0;
  return HEADER_HEIGHT + Math.max(1, visibleCount + hasOverflow) * ROW_HEIGHT + 8;
}

interface ErSidebarPanelProps {
  tables: TableSummary[];
  onExpand: () => void;
  onSelectTableQuery: (table: TableSummary) => void;
}

export function ErSidebarPanel({
  tables,
  onExpand,
  onSelectTableQuery,
}: ErSidebarPanelProps) {
  const mainTables = useMemo(() => tables.filter((t) => t.schema === 'main'), [tables]);
  const edges = useMemo(() => buildEdges(mainTables), [mainTables]);
  const positions = useMemo(() => computeInitialPositions(mainTables), [mainTables]);

  const bounds = useMemo(() => {
    if (mainTables.length === 0) return { w: 400, h: 240 };
    let maxX = 400;
    let maxY = 220;
    for (const tbl of mainTables) {
      const p = positions[tbl.name] ?? { x: 20, y: 20 };
      maxX = Math.max(maxX, p.x + NODE_WIDTH + 32);
      maxY = Math.max(maxY, p.y + getNodeHeight(tbl, 5) + 32);
    }
    return { w: maxX, h: maxY };
  }, [mainTables, positions]);

  return (
    <div
      data-testid="er-sidebar-panel"
      className="border-t border-slate-300 dark:border-slate-800/90 p-2 shrink-0 bg-[#E9EEF5]/70 dark:bg-[#0B0F17]/50"
    >
      <div className="flex items-center justify-between mb-1.5 px-1">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-600 dark:text-slate-400 uppercase">
          <Link2 className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
          <span>ER Diagram</span>
          <span className="font-mono normal-case text-[10px] text-slate-500 tabular-nums">
            ({mainTables.length} · {edges.length} FK)
          </span>
        </div>
        <button
          type="button"
          onClick={onExpand}
          disabled={mainTables.length === 0}
          title="Open interactive ER Diagram canvas"
          aria-label="Expand ER Diagram"
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:bg-blue-100/80 dark:hover:bg-blue-950/40 disabled:opacity-40"
        >
          <Maximize2 className="w-3 h-3" />
          <span>Expand</span>
        </button>
      </div>

      {mainTables.length === 0 ? (
        <div className="h-28 rounded border border-dashed border-slate-300 dark:border-slate-800 flex items-center justify-center text-[11px] text-slate-500 px-3 text-center">
          Create or import tables to visualize relationships
        </div>
      ) : (
        <div
          onClick={onExpand}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onExpand();
            }
          }}
          aria-label="Open interactive ER Diagram"
          title="Click to open interactive ER Diagram"
          className="h-36 w-full rounded border border-slate-300 dark:border-slate-800 bg-white dark:bg-[#0E131D] overflow-hidden cursor-pointer hover:border-blue-500/70 transition-colors"
        >
          <svg
            viewBox={`0 0 ${bounds.w} ${bounds.h}`}
            className="w-full h-full"
            preserveAspectRatio="xMidYMid meet"
          >
            <defs>
              <marker
                id="er-mini-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#3B82F6" />
              </marker>
            </defs>

            {edges.map((edge) => {
              const fromPos = positions[edge.fromTable];
              const toPos = positions[edge.toTable];
              if (!fromPos || !toPos) return null;
              const x1 = fromPos.x + NODE_WIDTH / 2;
              const y1 = fromPos.y + HEADER_HEIGHT + 16;
              const x2 = toPos.x + NODE_WIDTH / 2;
              const y2 = toPos.y + HEADER_HEIGHT + 16;
              const midX = (x1 + x2) / 2;
              return (
                <path
                  key={edge.id}
                  d={`M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`}
                  fill="none"
                  stroke="#3B82F6"
                  strokeWidth="2"
                  strokeOpacity="0.65"
                  markerEnd="url(#er-mini-arrow)"
                />
              );
            })}

            {mainTables.map((tbl) => {
              const pos = positions[tbl.name] ?? { x: 20, y: 20 };
              const h = getNodeHeight(tbl, 5);
              return (
                <g
                  key={tbl.name}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectTableQuery(tbl);
                  }}
                >
                  <rect
                    width={NODE_WIDTH}
                    height={h}
                    rx="6"
                    className="fill-slate-50 dark:fill-[#141B29] stroke-slate-300 dark:stroke-slate-700"
                    strokeWidth="1.5"
                  />
                  <rect
                    width={NODE_WIDTH}
                    height={HEADER_HEIGHT}
                    rx="6"
                    className="fill-blue-600/15 dark:fill-blue-500/20"
                  />
                  <text
                    x="10"
                    y="20"
                    fontSize="12"
                    fontWeight="700"
                    fontFamily="ui-monospace, monospace"
                    className="fill-slate-900 dark:fill-slate-100"
                  >
                    {tbl.name}
                  </text>
                  {tbl.columns.slice(0, 5).map((col, idx) => (
                    <text
                      key={col.name}
                      x="10"
                      y={HEADER_HEIGHT + 16 + idx * ROW_HEIGHT}
                      fontSize="10.5"
                      fontFamily="ui-monospace, monospace"
                      className="fill-slate-700 dark:fill-slate-300"
                    >
                      {col.primaryKey ? 'PK ' : col.foreignKey ? 'FK ' : '   '}
                      {col.name}
                    </text>
                  ))}
                  {tbl.columns.length > 5 && (
                    <text
                      x="10"
                      y={HEADER_HEIGHT + 16 + 5 * ROW_HEIGHT}
                      fontSize="10"
                      className="fill-slate-500"
                    >
                      +{tbl.columns.length - 5} more...
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}

interface ErDiagramModalProps {
  isOpen: boolean;
  dbName: string;
  tables: TableSummary[];
  onClose: () => void;
  onPasteSelectQuery: (table: TableSummary) => void;
}

export function ErDiagramModal({
  isOpen,
  dbName,
  tables,
  onClose,
  onPasteSelectQuery,
}: ErDiagramModalProps) {
  const mainTables = useMemo(() => tables.filter((t) => t.schema === 'main'), [tables]);
  const edges = useMemo(() => buildEdges(mainTables), [mainTables]);
  const [positions, setPositions] = useState<Record<string, NodePos>>(() =>
    computeInitialPositions(mainTables),
  );
  const [zoom, setZoom] = useState(1);
  const [draggingTable, setDraggingTable] = useState<{
    name: string;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    setPositions((prev) => {
      const defaults = computeInitialPositions(mainTables);
      const next: Record<string, NodePos> = {};
      for (const t of mainTables) {
        next[t.name] = prev[t.name] ?? defaults[t.name];
      }
      return next;
    });
  }, [mainTables]);

  if (!isOpen) return null;

  const canvasBounds = (() => {
    let maxX = 1140;
    let maxY = 640;
    for (const tbl of mainTables) {
      const p = positions[tbl.name] ?? { x: 40, y: 40 };
      maxX = Math.max(maxX, p.x + NODE_WIDTH + 60);
      maxY = Math.max(maxY, p.y + getNodeHeight(tbl, 12) + 60);
    }
    return { w: maxX, h: maxY };
  })();

  const handleExportSvg = () => {
    if (!svgRef.current) return;
    const serializer = new XMLSerializer();
    const svgStr = serializer.serializeToString(svgRef.current);
    const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${dbName}-er-diagram.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Entity Relationship Diagram"
    >
      <div className="w-full max-w-6xl h-[84vh] flex flex-col rounded-lg border border-slate-300 dark:border-slate-800 bg-white dark:bg-[#0E131D] shadow-2xl overflow-hidden">
        <div className="h-12 px-4 flex items-center justify-between border-b border-slate-300 dark:border-slate-800 bg-[#F4F7FB] dark:bg-[#111827] shrink-0">
          <div className="flex items-center gap-2.5">
            <Link2 className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <h2
              className="text-sm font-semibold text-slate-900 dark:text-slate-100"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              ER Diagram — {dbName}
            </h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {mainTables.length} {mainTables.length === 1 ? 'table' : 'tables'} · {edges.length}{' '}
              {edges.length === 1 ? 'relationship' : 'relationships'} (drag tables to arrange)
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(1))))}
              title="Zoom out"
              aria-label="Zoom out"
              className="p-1.5 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-xs font-mono tabular-nums px-1.5 text-slate-600 dark:text-slate-300">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.1).toFixed(1))))}
              title="Zoom in"
              aria-label="Zoom in"
              className="p-1.5 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setPositions(computeInitialPositions(mainTables));
                setZoom(1);
              }}
              title="Reset layout"
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset</span>
            </button>
            <button
              type="button"
              onClick={handleExportSvg}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800"
            >
              <Download className="w-3 h-3" />
              <span>Export SVG</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close ER Diagram"
              className="p-1.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-[#F8FAFC] dark:bg-[#0B0F17] p-4">
          {mainTables.length === 0 ? (
            <div className="h-full flex items-center justify-center text-sm text-slate-500">
              No tables in this database yet.
            </div>
          ) : (
            <svg
              ref={svgRef}
              width={canvasBounds.w * zoom}
              height={canvasBounds.h * zoom}
              viewBox={`0 0 ${canvasBounds.w} ${canvasBounds.h}`}
              onMouseMove={(e) => {
                if (!draggingTable || !svgRef.current) return;
                const rect = svgRef.current.getBoundingClientRect();
                const x = Math.max(12, (e.clientX - rect.left) / zoom - draggingTable.offsetX);
                const y = Math.max(12, (e.clientY - rect.top) / zoom - draggingTable.offsetY);
                setPositions((prev) => ({
                  ...prev,
                  [draggingTable.name]: { x, y },
                }));
              }}
              onMouseUp={() => setDraggingTable(null)}
              onMouseLeave={() => setDraggingTable(null)}
              className="select-none"
            >
              <defs>
                <pattern id="er-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                  <path
                    d="M 24 0 L 0 0 0 24"
                    fill="none"
                    stroke="currentColor"
                    className="text-slate-200 dark:text-slate-800/50"
                    strokeWidth="0.75"
                  />
                </pattern>
                <marker
                  id="er-arrow"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563EB" />
                </marker>
              </defs>

              <rect width={canvasBounds.w} height={canvasBounds.h} fill="url(#er-grid)" />

              {/* Relationship lines */}
              {edges.map((edge) => {
                const fromTable = mainTables.find((t) => t.name === edge.fromTable);
                const toTable = mainTables.find((t) => t.name === edge.toTable);
                const fromPos = positions[edge.fromTable];
                const toPos = positions[edge.toTable];
                if (!fromTable || !toTable || !fromPos || !toPos) return null;

                const fromColIdx = Math.max(
                  0,
                  fromTable.columns.findIndex((c) => c.name === edge.fromColumn),
                );
                const toColIdx = Math.max(
                  0,
                  toTable.columns.findIndex((c) => c.name === edge.toColumn),
                );

                const fromLeft = fromPos.x;
                const fromRight = fromPos.x + NODE_WIDTH;
                const toLeft = toPos.x;
                const toRight = toPos.x + NODE_WIDTH;

                const x1 = fromRight < toLeft ? fromRight : fromLeft > toRight ? fromLeft : fromRight;
                const x2 = fromRight < toLeft ? toLeft : fromLeft > toRight ? toRight : toRight;
                const y1 = HEADER_HEIGHT + 16 + Math.min(fromColIdx, 11) * ROW_HEIGHT + fromPos.y;
                const y2 = HEADER_HEIGHT + 16 + Math.min(toColIdx, 11) * ROW_HEIGHT + toPos.y;
                const c1x = x1 + (x2 >= x1 ? 55 : -55);
                const c2x = x2 + (x2 >= x1 ? -55 : 55);

                return (
                  <g key={edge.id}>
                    <path
                      d={`M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`}
                      fill="none"
                      stroke="#2563EB"
                      strokeWidth="2"
                      strokeOpacity="0.8"
                      markerEnd="url(#er-arrow)"
                    />
                    <title>{`${edge.fromTable}.${edge.fromColumn} → ${edge.toTable}.${edge.toColumn}`}</title>
                  </g>
                );
              })}

              {/* Table nodes */}
              {mainTables.map((tbl) => {
                const pos = positions[tbl.name] ?? { x: 32, y: 32 };
                const visibleCols = tbl.columns.slice(0, 12);
                const height = getNodeHeight(tbl, 12);

                return (
                  <g
                    key={tbl.name}
                    transform={`translate(${pos.x}, ${pos.y})`}
                    onMouseDown={(e) => {
                      if (!svgRef.current) return;
                      const rect = svgRef.current.getBoundingClientRect();
                      const pointerX = (e.clientX - rect.left) / zoom;
                      const pointerY = (e.clientY - rect.top) / zoom;
                      setDraggingTable({
                        name: tbl.name,
                        offsetX: pointerX - pos.x,
                        offsetY: pointerY - pos.y,
                      });
                    }}
                    className="cursor-grab active:cursor-grabbing"
                  >
                    <rect
                      width={NODE_WIDTH}
                      height={height}
                      rx="6"
                      className="fill-white dark:fill-[#141B29] stroke-slate-300 dark:stroke-slate-700"
                      strokeWidth="1.5"
                    />
                    <rect
                      width={NODE_WIDTH}
                      height={HEADER_HEIGHT}
                      rx="6"
                      className="fill-blue-600/15 dark:fill-blue-600/25"
                    />
                    <text
                      x="10"
                      y="20"
                      fontSize="12"
                      fontWeight="700"
                      fontFamily="ui-monospace, monospace"
                      className="fill-slate-900 dark:fill-slate-100"
                    >
                      {tbl.name}
                    </text>
                    <text
                      x={NODE_WIDTH - 10}
                      y="20"
                      fontSize="10"
                      textAnchor="end"
                      fontFamily="ui-monospace, monospace"
                      className="fill-slate-500 dark:fill-slate-400"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPasteSelectQuery(tbl);
                        onClose();
                      }}
                    >
                      {tbl.rowCount}r
                    </text>

                    {visibleCols.map((col, idx) => {
                      const rowY = HEADER_HEIGHT + 16 + idx * ROW_HEIGHT;
                      return (
                        <g key={col.name}>
                          <text
                            x="10"
                            y={rowY}
                            fontSize="11"
                            fontFamily="ui-monospace, monospace"
                            className={
                              col.primaryKey
                                ? 'fill-amber-700 dark:fill-amber-400 font-semibold'
                                : col.foreignKey
                                  ? 'fill-blue-700 dark:fill-blue-400 font-medium'
                                  : 'fill-slate-800 dark:fill-slate-200'
                            }
                          >
                            {col.primaryKey ? 'PK ' : col.foreignKey ? 'FK ' : ''}
                            {col.name}
                          </text>
                          <text
                            x={NODE_WIDTH - 10}
                            y={rowY}
                            fontSize="10"
                            textAnchor="end"
                            fontFamily="ui-monospace, monospace"
                            className="fill-slate-500 dark:fill-slate-400"
                          >
                            {col.type}
                          </text>
                        </g>
                      );
                    })}

                    {tbl.columns.length > 12 && (
                      <text
                        x="10"
                        y={HEADER_HEIGHT + 16 + 12 * ROW_HEIGHT}
                        fontSize="10"
                        className="fill-slate-500"
                      >
                        +{tbl.columns.length - 12} more columns
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          )}
        </div>

        <div className="h-9 px-4 flex items-center justify-between border-t border-slate-300 dark:border-slate-800 bg-[#F4F7FB] dark:bg-[#111827] text-xs text-slate-600 dark:text-slate-400 shrink-0">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1">
              <KeyRound className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
              <span>PK = Primary Key</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Link2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>FK = Foreign Key reference</span>
            </span>
          </div>
          <span>Click row count on any table to paste SELECT query</span>
        </div>
      </div>
    </div>
  );
}
