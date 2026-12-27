import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { registerBackHandler } from '../../../platform/backHandler';
import {
  addSavedColor,
  getSwatchCheckColor,
  hexToHsv,
  hsvToHex,
  needsDarkModeBorder,
  needsLightModeBorder,
  normalizeHex,
  PRESET_COLOR_GROUPS,
  removeSavedColor,
} from '../engine/colorSystem';

interface ColorPickerPopoverProps {
  open: boolean;
  anchorRect?: { left: number; top: number; bottom: number; width: number } | null;
  value: string;
  isHighlighter?: boolean;
  savedColors: string[];
  onChange: (hex: string) => void;
  onSavedColorsChange: (next: string[]) => void;
  onClose: () => void;
}

export function ColorPickerPopover({
  open,
  anchorRect,
  value,
  isHighlighter = false,
  savedColors,
  onChange,
  onSavedColorsChange,
  onClose,
}: ColorPickerPopoverProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'presets' | 'custom'>('presets');
  const [hsv, setHsv] = useState(() => hexToHsv(value));
  const [hexInput, setHexInput] = useState(() => normalizeHex(value) ?? '#111111');
  const [hexError, setHexError] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : true,
  );

  const svAreaRef = useRef<HTMLDivElement | null>(null);
  const hueBarRef = useRef<HTMLDivElement | null>(null);
  const draggingSvRef = useRef(false);
  const draggingHueRef = useRef(false);
  const currentHex = normalizeHex(value) ?? '#111111';

  useEffect(() => {
    if (!open) return undefined;
    const norm = normalizeHex(value) ?? '#111111';
    setHsv(hexToHsv(norm));
    setHexInput(norm);
    setHexError(false);

    const onResize = () => setIsMobile(window.innerWidth < 640);
    onResize();
    window.addEventListener('resize', onResize);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const unregisterBack = registerBackHandler(() => {
      onClose();
      return true;
    });

    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
      unregisterBack();
    };
  }, [open, onClose]);

  if (!open) return null;

  const isDarkTheme =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

  const getSwatchRingStyle = (hex: string): string => {
    if (!isDarkTheme && needsLightModeBorder(hex)) return '1px solid rgba(15, 23, 42, 0.22)';
    if (isDarkTheme && needsDarkModeBorder(hex)) return '1px solid rgba(255, 255, 255, 0.34)';
    return '1px solid rgba(128, 128, 128, 0.16)';
  };

  const applyHsv = (nextH: number, nextS: number, nextV: number) => {
    const clampedH = Math.max(0, Math.min(360, nextH));
    const clampedS = Math.max(0, Math.min(100, nextS));
    const clampedV = Math.max(0, Math.min(100, nextV));
    setHsv({ h: clampedH, s: clampedS, v: clampedV });
    const hex = hsvToHex(clampedH, clampedS, clampedV);
    setHexInput(hex);
    setHexError(false);
    onChange(hex);
  };

  const updateSvFromPointer = (clientX: number, clientY: number) => {
    const el = svAreaRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return;
    const s = ((clientX - rect.left) / rect.width) * 100;
    const v = (1 - (clientY - rect.top) / rect.height) * 100;
    applyHsv(hsv.h, s, v);
  };

  const updateHueFromPointer = (clientX: number) => {
    const el = hueBarRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1) return;
    const h = ((clientX - rect.left) / rect.width) * 360;
    applyHsv(h, hsv.s, hsv.v);
  };

  const handleHexInputChange = (raw: string) => {
    setHexInput(raw);
    const norm = normalizeHex(raw);
    if (norm) {
      setHexError(false);
      setHsv(hexToHsv(norm));
      onChange(norm);
    } else if (raw.trim().length > 0) {
      setHexError(true);
    }
  };

  const handleSaveCurrent = () => {
    const targetHex = normalizeHex(hexInput) ?? currentHex;
    const next = addSavedColor(savedColors, targetHex);
    onSavedColorsChange(next);
    onChange(targetHex);
    setJustSaved(true);
    window.setTimeout(() => setJustSaved(false), 1200);
  };

  const hueBaseColor = hsvToHex(hsv.h, 100, 100);
  const previewHex = hsvToHex(hsv.h, hsv.s, hsv.v);

  // 平板/桌面悬浮定位（视口防溢出）
  let desktopStyle: React.CSSProperties | undefined;
  if (!isMobile) {
    const panelW = 320;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    let left = anchorRect ? anchorRect.left + anchorRect.width / 2 - panelW / 2 : (vw - panelW) / 2;
    left = Math.max(12, Math.min(vw - panelW - 12, left));
    let top = anchorRect ? anchorRect.bottom + 8 : Math.max(80, (vh - 420) / 2);
    if (top + 430 > vh - 12 && anchorRect && anchorRect.top > 440) {
      top = Math.max(12, anchorRect.top - 430);
    } else if (top + 430 > vh - 12) {
      top = Math.max(12, vh - 440);
    }
    desktopStyle = { left, top, width: panelW };
  }

  // Keep fixed panels relative to the viewport, even inside blurred or transformed tools.
  return createPortal(
    <div
      className="fixed top-0 right-0 bottom-0 left-0 z-50"
      data-testid="color-picker-overlay"
      onClick={onClose}
      style={{ backgroundColor: isMobile ? 'rgba(0, 0, 0, 0.36)' : 'rgba(0, 0, 0, 0.08)' }}
    >
      <div
        role="dialog"
        aria-label={t('color.paletteTitle')}
        data-testid="color-picker-popover"
        onClick={(e) => e.stopPropagation()}
        style={
          isMobile
            ? { paddingBottom: 'calc(var(--safe-bottom, 0px) + 16px)' }
            : desktopStyle
        }
        className={
          isMobile
            ? 'folio-glass m3-sheet-enter fixed right-0 bottom-0 left-0 max-h-[82vh] overflow-y-auto rounded-t-3xl border-t border-[var(--divider)] bg-[var(--surface-container)] px-4 pt-3 text-[var(--text-primary)] shadow-2xl'
            : 'folio-glass m3-popover-enter fixed max-h-[85vh] overflow-y-auto rounded-3xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 text-[var(--text-primary)] shadow-2xl'
        }
      >
        {isMobile && (
          <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-[var(--divider)]" />
        )}

        {/* 顶栏 */}
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]">
              {t('color.paletteTitle')}
            </h3>
            {isHighlighter && (
              <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                {t('color.highlighterAlphaHint')}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]"
            aria-label={t('color.close')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 双标签切换：预设 32 色 / 自定义调色盘 */}
        <div className="mt-3 grid grid-cols-2 gap-1 rounded-full bg-[var(--surface-hover)] p-1 text-xs font-medium">
          <button
            type="button"
            onClick={() => setTab('presets')}
            className={`truncate rounded-full px-2.5 py-1.5 transition ${
              tab === 'presets'
                ? 'bg-[var(--surface-base)] text-[var(--accent-primary)] shadow-xs'
                : 'text-[var(--text-secondary)]'
            }`}
          >
            {t('color.tabPresets')}
          </button>
          <button
            type="button"
            onClick={() => setTab('custom')}
            className={`truncate rounded-full px-2.5 py-1.5 transition ${
              tab === 'custom'
                ? 'bg-[var(--surface-base)] text-[var(--accent-primary)] shadow-xs'
                : 'text-[var(--text-secondary)]'
            }`}
          >
            {t('color.tabCustom')}
          </button>
        </div>

        {/* 我的收藏 / 最近自定义色快捷条 */}
        <div className="mt-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
            <span>{t('color.savedTitle')}</span>
            <span>{savedColors.length}/10</span>
          </div>
          {savedColors.length === 0 ? (
            <p className="rounded-xl bg-[var(--surface-hover)] px-2.5 py-1.5 text-[11px] text-[var(--text-tertiary)]">
              {t('color.savedEmpty')}
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {savedColors.map((hex) => {
                const selected = currentHex === normalizeHex(hex);
                return (
                  <div key={hex} className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        onChange(hex);
                        setHsv(hexToHsv(hex));
                        setHexInput(hex);
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-full transition active:scale-95"
                      style={{
                        backgroundColor: hex,
                        border: getSwatchRingStyle(hex),
                        boxShadow: selected ? '0 0 0 2px var(--accent-primary)' : undefined,
                      }}
                      aria-label={hex}
                      title={hex}
                    >
                      {selected && (
                        <Check
                          className="h-3.5 w-3.5 stroke-[2.6]"
                          style={{ color: getSwatchCheckColor(hex) }}
                        />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onSavedColorsChange(removeSavedColor(savedColors, hex))}
                      aria-label={t('color.removeSaved')}
                      className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full border border-[var(--divider)] bg-[var(--surface-base)] text-[var(--text-secondary)] hover:text-[var(--sem-danger-fg)]"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 预设 32 色（4 行 × 8 列） */}
        {tab === 'presets' ? (
          <div className="mt-3 space-y-2.5" data-testid="preset-32-grid">
            {PRESET_COLOR_GROUPS.map((group) => (
              <div key={group.id}>
                <div className="mb-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  {t(group.labelKey)}
                </div>
                <div className="grid grid-cols-8 gap-2">
                  {group.colors.map((item) => {
                    const selected = currentHex === item.hex.toUpperCase();
                    return (
                      <button
                        key={item.hex}
                        type="button"
                        onClick={() => {
                          onChange(item.hex);
                          setHsv(hexToHsv(item.hex));
                          setHexInput(item.hex);
                        }}
                        title={`${item.name} ${item.hex}`}
                        aria-label={`${item.name} ${item.hex}`}
                        className="mx-auto flex h-7 w-7 items-center justify-center rounded-full transition hover:scale-110 active:scale-95"
                        style={{
                          backgroundColor: item.hex,
                          border: getSwatchRingStyle(item.hex),
                          boxShadow: selected
                            ? '0 0 0 2px var(--surface-container), 0 0 0 4px var(--accent-primary)'
                            : undefined,
                        }}
                      >
                        {selected && (
                          <Check
                            className="h-3.5 w-3.5 stroke-[2.8]"
                            style={{ color: getSwatchCheckColor(item.hex) }}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          /* 自研 60fps HSV 触控调色盘（绝不使用原生 <input type="color">） */
          <div className="mt-3 space-y-3" data-testid="custom-hsv-panel">
            {/* 2D 饱和度 - 明度梯度选择面板 */}
            <div
              ref={svAreaRef}
              onPointerDown={(e) => {
                draggingSvRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                updateSvFromPointer(e.clientX, e.clientY);
              }}
              onPointerMove={(e) => {
                if (!draggingSvRef.current) return;
                updateSvFromPointer(e.clientX, e.clientY);
              }}
              onPointerUp={() => {
                draggingSvRef.current = false;
              }}
              onPointerCancel={() => {
                draggingSvRef.current = false;
              }}
              style={{
                touchAction: 'none',
                backgroundImage: `linear-gradient(to top, #000000, rgba(0,0,0,0)), linear-gradient(to right, #FFFFFF, ${hueBaseColor})`,
              }}
              className="relative h-40 w-full cursor-crosshair overflow-hidden rounded-2xl border border-[var(--divider)]"
            >
              <div
                className="pointer-events-none absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md"
                style={{
                  left: `${hsv.s}%`,
                  top: `${100 - hsv.v}%`,
                  backgroundColor: previewHex,
                  boxShadow: '0 0 0 1px rgba(0,0,0,0.45), 0 2px 6px rgba(0,0,0,0.35)',
                }}
              />
            </div>

            {/* 360° 彩虹 Hue 平滑滑条 */}
            <div
              ref={hueBarRef}
              onPointerDown={(e) => {
                draggingHueRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                updateHueFromPointer(e.clientX);
              }}
              onPointerMove={(e) => {
                if (!draggingHueRef.current) return;
                updateHueFromPointer(e.clientX);
              }}
              onPointerUp={() => {
                draggingHueRef.current = false;
              }}
              onPointerCancel={() => {
                draggingHueRef.current = false;
              }}
              style={{
                touchAction: 'none',
                backgroundImage:
                  'linear-gradient(to right, #FF0000, #FFFF00, #00FF00, #00FFFF, #0000FF, #FF00FF, #FF0000)',
              }}
              className="relative h-5 w-full cursor-pointer rounded-full border border-[var(--divider)]"
              aria-label="Hue"
            >
              <div
                className="pointer-events-none absolute top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md"
                style={{
                  left: `${(hsv.h / 360) * 100}%`,
                  backgroundColor: hueBaseColor,
                  boxShadow: '0 0 0 1px rgba(0,0,0,0.35)',
                }}
              />
            </div>

            {/* 预览胶囊 + #HEX 输入框 + 保存按钮 */}
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="h-9 w-12 shrink-0 rounded-full"
                style={{
                  backgroundColor: previewHex,
                  border: getSwatchRingStyle(previewHex),
                }}
              />
              <div className="min-w-0 flex-1">
                <input
                  type="text"
                  value={hexInput}
                  onChange={(e) => handleHexInputChange(e.target.value)}
                  placeholder="#2563EB"
                  maxLength={7}
                  aria-label={t('color.hexPlaceholder')}
                  className={`w-full rounded-full border bg-[var(--surface-hover)] px-3 py-1.5 font-mono text-xs uppercase text-[var(--text-primary)] outline-none focus:ring-2 ${
                    hexError
                      ? 'border-[var(--sem-danger-fg)] focus:ring-[var(--sem-danger-fg)]/30'
                      : 'border-[var(--divider)] focus:ring-[var(--accent-primary)]/35'
                  }`}
                />
                {hexError && (
                  <p className="mt-1 px-2 text-[10px] text-[var(--sem-danger-fg)]">
                    {t('color.hexInvalid')}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={handleSaveCurrent}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent-primary)] px-3 py-2 text-xs font-medium text-[var(--accent-on-primary)] transition hover:bg-[var(--accent-hover)] active:scale-95"
              >
                {justSaved ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                <span>{justSaved ? t('color.savedDone') : t('color.saveBtn')}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
