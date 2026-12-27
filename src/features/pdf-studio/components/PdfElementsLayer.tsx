import { useRef } from 'react';
import { Lock, Trash2, Unlock } from 'lucide-react';
import type { LayerVisibility, PageOverlayElement } from '../../../db/types';
import { computeElementSnap, type SnapGuide } from '../engine/snapUtils';
import { safeSetPointerCapture } from '../engine/stylusEngine';

interface PdfElementsLayerProps {
  elements: PageOverlayElement[];
  visibility: LayerVisibility;
  offsetX: number;
  scale: number;
  baseWidth: number;
  baseHeight: number;
  selectedId: string | null;
  interactive: boolean;
  onSelect: (id: string | null) => void;
  onUpdateElement: (id: string, patch: Partial<PageOverlayElement>) => void;
  onCommitElements: (next: PageOverlayElement[]) => void;
  onDeleteElement: (id: string) => void;
  onSnapGuidesChange: (guides: SnapGuide[]) => void;
}

export function PdfElementsLayer({
  elements,
  visibility,
  offsetX,
  scale,
  baseWidth,
  baseHeight,
  selectedId,
  interactive,
  onSelect,
  onUpdateElement,
  onCommitElements,
  onDeleteElement,
  onSnapGuidesChange,
}: PdfElementsLayerProps) {
  const dragStateRef = useRef<{
    id: string;
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    latest?: PageOverlayElement[];
  } | null>(null);

  const visible = elements.filter((el) => visibility[el.layerId]);

  const handlePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    el: PageOverlayElement,
    mode: 'move' | 'resize',
  ) => {
    if (!interactive && el.locked) return;
    if (el.locked) {
      e.stopPropagation();
      onSelect(el.id);
      return;
    }
    e.stopPropagation();
    onSelect(el.id);
    safeSetPointerCapture(e.currentTarget, e.pointerId);
    dragStateRef.current = {
      id: el.id,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      origX: el.x,
      origY: el.y,
      origW: el.width,
      origH: el.height,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st) return;
    e.stopPropagation();
    const dx = (e.clientX - st.startX) / scale;
    const dy = (e.clientY - st.startY) / scale;

    if (st.mode === 'move') {
      const others = visible
        .filter((item) => item.id !== st.id)
        .map((item) => ({
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
        }));
      const snapped = computeElementSnap(
        {
          x: st.origX + dx,
          y: st.origY + dy,
          width: st.origW,
          height: st.origH,
        },
        others,
        baseWidth,
        baseHeight,
        8,
      );
      onSnapGuidesChange(snapped.guides);
      const nextList = elements.map((item) =>
        item.id === st.id ? { ...item, x: snapped.x, y: snapped.y } : item,
      );
      st.latest = nextList;
      onUpdateElement(st.id, { x: snapped.x, y: snapped.y });
    } else {
      const nextW = Math.max(60, st.origW + dx);
      const nextH = Math.max(36, st.origH + dy);
      const nextList = elements.map((item) =>
        item.id === st.id ? { ...item, width: nextW, height: nextH } : item,
      );
      st.latest = nextList;
      onUpdateElement(st.id, { width: nextW, height: nextH });
    }
  };

  const handlePointerUp = () => {
    const st = dragStateRef.current;
    if (!st) return;
    onSnapGuidesChange([]);
    if (st.latest) {
      onCommitElements(st.latest);
    }
    dragStateRef.current = null;
  };

  return (
    <div className="pointer-events-none absolute inset-0">
      {visible.map((el) => {
        const isSelected = selectedId === el.id;
        const leftPx = (offsetX + el.x) * scale;
        const topPx = el.y * scale;
        const widthPx = el.width * scale;
        const heightPx = el.height * scale;
        const canManipulate = interactive || isSelected;

        return (
          <div
            key={el.id}
            style={{
              left: leftPx,
              top: topPx,
              width: widthPx,
              height: heightPx,
              pointerEvents: el.locked && !interactive ? 'none' : canManipulate ? 'auto' : 'none',
            }}
            onPointerDown={(e) => handlePointerDown(e, el, 'move')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className={`group absolute rounded-lg transition ${
              isSelected
                ? 'ring-2 ring-[var(--accent-primary)]'
                : el.locked
                  ? 'ring-1 ring-[#D97706]/35'
                  : 'ring-1 ring-[var(--accent-primary)]/25'
            } ${el.locked ? 'cursor-default' : 'cursor-move'}`}
          >
            {el.kind === 'image' && el.imageDataUrl && (
              <img
                src={el.imageDataUrl}
                alt="插入的图片"
                draggable={false}
                className="h-full w-full rounded-lg object-contain"
              />
            )}

            {el.kind === 'text' && (
              <textarea
                value={el.text ?? ''}
                readOnly={el.locked}
                onPointerDown={(e) => {
                  if (!el.locked) e.stopPropagation();
                }}
                onChange={(e) => onUpdateElement(el.id, { text: e.target.value })}
                placeholder="在此输入中文批注…"
                style={{
                  fontSize: Math.max(10, (el.fontSize ?? 14) * scale),
                  color: el.color ?? '#1F2937',
                  backgroundColor: el.bgColor ?? 'rgba(255,255,255,0.92)',
                }}
                className="h-full w-full resize-none rounded-lg border border-[var(--divider-subtle)] px-2 py-1 leading-snug focus:border-[var(--accent-primary)] focus:outline-none"
              />
            )}

            {/* 顶部迷你控制栏（锁位置 / 删除） */}
            {(isSelected || interactive) && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="pointer-events-auto absolute -top-7 left-0 flex items-center gap-1 rounded-lg border border-[var(--divider)] bg-[var(--surface-container)] px-1.5 py-0.5 shadow-sm"
              >
                <button
                  type="button"
                  onClick={() => {
                    const next = elements.map((item) =>
                      item.id === el.id ? { ...item, locked: !item.locked } : item,
                    );
                    onCommitElements(next);
                  }}
                  className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    el.locked
                      ? 'bg-[var(--sem-warn-bg)] text-[var(--sem-warn-fg)]'
                      : 'bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:bg-[var(--accent-container)]'
                  }`}
                  title={el.locked ? '已锁定位置（防写字误拖走），点击解锁' : '点击锁定位置'}
                >
                  {el.locked ? (
                    <>
                      <Lock className="h-3 w-3" />
                      已锁
                    </>
                  ) : (
                    <>
                      <Unlock className="h-3 w-3" />
                      锁定
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteElement(el.id)}
                  className="rounded p-0.5 text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]"
                  aria-label="删除元素"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            )}

            {/* 右下角缩放手柄（仅未锁定可拖动） */}
            {!el.locked && (isSelected || interactive) && (
              <div
                onPointerDown={(e) => handlePointerDown(e, el, 'resize')}
                className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm bg-[var(--accent-primary)] shadow-xs"
                title="拖动缩放"
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
