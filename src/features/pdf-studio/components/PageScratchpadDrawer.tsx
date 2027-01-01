import { useEffect, useRef, useState } from 'react';
import { Eraser, Palette, PenTool, Redo2, Trash2, Undo2, X } from 'lucide-react';
import { db, makePageKey } from '../../../db/database';
import {
  createUuid,
  type BrushType,
  type VectorStroke,
} from '../../../db/types';
import {
  bakeStroke,
  BRUSH_PRESETS,
  resolveStrokePressure,
} from '../engine/strokeEngine';
import {
  hydrateSavedColorsFromDb,
  loadLastBrushColor,
  loadSavedColors,
  persistLastBrushColor,
  persistSavedColors,
  QUICK_INK_COLORS,
} from '../engine/colorSystem';
import { ColorPickerPopover } from './ColorPickerPopover';
import { applyEraserSweep } from '../engine/lassoUtils';
import { renderStrokeToCanvas } from '../engine/canvasRender';
import {
  extractCoalescedPointerEvents,
  safeReleasePointerCapture,
  safeSetPointerCapture,
} from '../engine/stylusEngine';

interface PageScratchpadDrawerProps {
  open: boolean;
  isActive?: boolean;
  docUuid: string;
  pageNumber: number;
  stylusOnlyMode: boolean;
  onClose: () => void;
}

export function PageScratchpadDrawer({
  open,
  isActive = true,
  docUuid,
  pageNumber,
  stylusOnlyMode,
  onClose,
}: PageScratchpadDrawerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [strokes, setStrokes] = useState<VectorStroke[]>([]);
  const [undoStack, setUndoStack] = useState<VectorStroke[][]>([]);
  const [redoStack, setRedoStack] = useState<VectorStroke[][]>([]);
  const [tool, setTool] = useState<'pen' | 'eraser'>('pen');
  const [brush, setBrush] = useState<BrushType>('fountain');
  const [color, setColor] = useState(() => loadLastBrushColor('pen'));
  const [savedColors, setSavedColors] = useState<string[]>(() => loadSavedColors());
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteAnchor, setPaletteAnchor] = useState<{
    left: number;
    top: number;
    bottom: number;
    width: number;
  } | null>(null);

  useEffect(() => {
    void hydrateSavedColorsFromDb().then((list) => setSavedColors(list));
  }, []);

  const activeStrokeRef = useRef<VectorStroke | null>(null);
  const eraserDirtyRef = useRef<VectorStroke[] | null>(null);
  const eraserLastPtRef = useRef<{ x: number; y: number } | null>(null);
  const eraserChangedRef = useRef<boolean>(false);
  const prevTimeRef = useRef<number>(0);
  const prevPressureRef = useRef<number>(0.5);
  const pageKey = makePageKey(docUuid, pageNumber);
  const [loadedPage, setLoadedPage] = useState<string | null>(null);

  // 随文档与页码自动加载本页专属草稿
  useEffect(() => {
    activeStrokeRef.current = null;
    eraserDirtyRef.current = null;
    eraserLastPtRef.current = null;
    eraserChangedRef.current = false;
    if (!open || !isActive) {
      setLoadedPage(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      const rec = await db.pdfScratchpads.get(pageKey);
      if (cancelled) return;
      setStrokes(rec && !rec.deletedAt ? rec.strokes : []);
      setLoadedPage(pageKey);
      setUndoStack([]);
      setRedoStack([]);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [pageKey, open, isActive]);

  const persistStrokes = async (next: VectorStroke[]) => {
    await db.pdfScratchpads.put({
      pageKey,
      docUuid,
      pageNumber,
      strokes: next,
      updatedAt: Date.now(),
      syncStatus: 'local',
      deletedAt: null,
    });
  };

  const commitStrokes = (next: VectorStroke[]) => {
    setUndoStack((prev) => [...prev.slice(-29), strokes]);
    setRedoStack([]);
    setStrokes(next);
    void persistStrokes(next);
  };

  // 重绘草稿纸
  const redraw = (overrideActive?: VectorStroke | null) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    // 隐藏保护：切页保活后尺寸变为 0 时跳过重绘
    if (rect.width <= 1 || rect.height <= 1) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(dpr, dpr);

    // 淡点阵草稿背景
    ctx.fillStyle = '#FCFBF7';
    ctx.fillRect(0, 0, rect.width, rect.height);
    ctx.fillStyle = '#DDD9CB';
    for (let x = 20; x < rect.width; x += 22) {
      for (let y = 20; y < rect.height; y += 22) {
        ctx.fillRect(x, y, 1.5, 1.5);
      }
    }

    const list = eraserDirtyRef.current ?? strokes;
    for (const s of list) renderStrokeToCanvas(ctx, s);
    const active = overrideActive !== undefined ? overrideActive : activeStrokeRef.current;
    if (active) renderStrokeToCanvas(ctx, active);
  };

  useEffect(() => {
    if (open && isActive) redraw();
  }, [open, isActive, strokes]);

  if (!open || !isActive || loadedPage !== pageKey) return null;

  const getLocalPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (stylusOnlyMode && e.pointerType === 'touch') return;
    safeSetPointerCapture(e.currentTarget, e.pointerId);
    const { x, y } = getLocalPoint(e);
    const now = performance.now();

    if (tool === 'eraser') {
      eraserDirtyRef.current = strokes;
      eraserLastPtRef.current = { x, y };
      const res = applyEraserSweep(
        strokes,
        { x, y },
        { x, y },
        12,
        'precise',
        'all',
        { base: true, lecture: true, review: true },
      );
      eraserChangedRef.current = res.changed;
      if (res.changed) eraserDirtyRef.current = res.nextStrokes;
      redraw();
      return;
    }

    const p = resolveStrokePressure({
      pointerType: e.pointerType,
      rawPressure: e.pressure,
      x,
      y,
      now,
    });
    prevTimeRef.current = now;
    prevPressureRef.current = p;

    const preset = BRUSH_PRESETS[brush];
    activeStrokeRef.current = {
      id: createUuid(),
      layerId: 'lecture',
      brush,
      lineStyle: 'solid',
      color,
      size: preset.defaultSize,
      opacity: preset.defaultOpacity,
      smoothing: 0.2,
      points: [[x, y, p]],
      createdAt: Date.now(),
    };
    redraw(activeStrokeRef.current);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (stylusOnlyMode && e.pointerType === 'touch') return;
    const events = extractCoalescedPointerEvents(e.nativeEvent);
    const rect = canvasRef.current!.getBoundingClientRect();

    if (tool === 'eraser' && eraserDirtyRef.current) {
      const { x, y } = getLocalPoint(e);
      const fromPt = eraserLastPtRef.current ?? { x, y };
      const res = applyEraserSweep(
        eraserDirtyRef.current,
        fromPt,
        { x, y },
        12,
        'precise',
        'all',
        { base: true, lecture: true, review: true },
      );
      eraserLastPtRef.current = { x, y };
      if (res.changed) {
        eraserChangedRef.current = true;
        eraserDirtyRef.current = res.nextStrokes;
      }
      redraw();
      return;
    }

    const active = activeStrokeRef.current;
    if (!active) return;

    for (const ev of events) {
      const x = ev.clientX - rect.left;
      const y = ev.clientY - rect.top;
      const now = performance.now();
      const prevPt = active.points[active.points.length - 1];
      const p = resolveStrokePressure({
        pointerType: ev.pointerType,
        rawPressure: ev.pressure,
        prevPoint: prevPt,
        prevTime: prevTimeRef.current,
        x,
        y,
        now,
        prevPressure: prevPressureRef.current,
      });
      prevTimeRef.current = now;
      prevPressureRef.current = p;
      active.points.push([x, y, p]);
    }
    redraw(active);
  };

  const handlePointerUp = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (e) safeReleasePointerCapture(e.currentTarget, e.pointerId);
    if (tool === 'eraser' && eraserDirtyRef.current) {
      const next = eraserDirtyRef.current;
      const changed = eraserChangedRef.current;
      eraserDirtyRef.current = null;
      eraserLastPtRef.current = null;
      eraserChangedRef.current = false;
      if (changed) commitStrokes(next);
      return;
    }
    const active = activeStrokeRef.current;
    if (!active) return;
    activeStrokeRef.current = null;
    if (active.points.length > 0) {
      commitStrokes([...strokes, bakeStroke(active)]);
    }
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r, strokes]);
    setStrokes(prev);
    void persistStrokes(prev);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, strokes]);
    setStrokes(next);
    void persistStrokes(next);
  };

  return (
    <aside className="folio-glass folio-scratchpad fixed inset-x-0 bottom-0 z-40 flex h-[44dvh] flex-col rounded-t-3xl border-t border-[var(--divider)] bg-[var(--surface-container)] shadow-2xl lg:static lg:h-full lg:w-80 lg:shrink-0 lg:rounded-2xl lg:border lg:shadow-xs">
      <div className="flex items-center justify-between border-b border-[var(--divider-subtle)] px-3.5 py-2.5">
        <div>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            本页专属草稿区（第 {pageNumber} 页）
          </h3>
          <p className="text-[11px] text-[var(--text-tertiary)]">随当前页自动保存到 IndexedDB</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--surface-base)]"
          aria-label="收起草稿区"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--divider-subtle)] px-3 py-2 text-xs">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTool('pen')}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 ${
              tool === 'pen' ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]' : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
            }`}
          >
            <PenTool className="h-3.5 w-3.5" />
            写
          </button>
          <button
            type="button"
            onClick={() => setTool('eraser')}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 ${
              tool === 'eraser' ? 'bg-[var(--sem-danger-fg)] text-[var(--surface-base)]' : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
            }`}
          >
            <Eraser className="h-3.5 w-3.5" />
            擦
          </button>
          <select
            value={brush}
            onChange={(e) => setBrush(e.target.value as BrushType)}
            className="rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-1.5 py-1 text-[11px]"
          >
            <option value="fountain">钢笔</option>
            <option value="ballpoint">圆珠笔</option>
            <option value="brush">毛笔</option>
            <option value="pencil">铅笔</option>
          </select>
        </div>

        <div className="flex items-center gap-1">
          {QUICK_INK_COLORS.slice(0, 4).map((hex) => (
            <button
              key={hex}
              type="button"
              onClick={() => {
                setColor(hex);
                persistLastBrushColor('pen', hex);
              }}
              className={`h-4 w-4 rounded-full border ${
                color.toUpperCase() === hex.toUpperCase()
                  ? 'border-[var(--text-primary)] ring-1 ring-[var(--accent-primary)]'
                  : 'border-black/15'
              }`}
              style={{ backgroundColor: hex }}
              aria-label={`草稿颜色 ${hex}`}
            />
          ))}
          <button
            type="button"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setPaletteAnchor({ left: r.left, top: r.top, bottom: r.bottom, width: r.width });
              setPaletteOpen(true);
            }}
            className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--surface-base)]"
            aria-label="草稿调色盘"
          >
            <Palette className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--surface-base)] disabled:opacity-35"
            aria-label="草稿撤销"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--surface-base)] disabled:opacity-35"
            aria-label="草稿重做"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => commitStrokes([])}
            className="rounded-lg p-1 text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]"
            title="清空本页草稿"
            aria-label="清空本页草稿"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="relative flex-1 overflow-hidden rounded-b-2xl">
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            touchAction: 'none',
            userSelect: 'none',
            WebkitUserSelect: 'none',
            WebkitTouchCallout: 'none',
          }}
          className="h-full w-full cursor-crosshair select-none"
        />
      </div>

      <ColorPickerPopover
        open={paletteOpen}
        anchorRect={paletteAnchor}
        value={color}
        savedColors={savedColors}
        onChange={(hex) => {
          setColor(hex);
          persistLastBrushColor('pen', hex);
        }}
        onSavedColorsChange={(next) => {
          setSavedColors(next);
          persistSavedColors(next);
        }}
        onClose={() => setPaletteOpen(false)}
      />
    </aside>
  );
}
