import { useState } from 'react';
import { Palette, Trash2, X } from 'lucide-react';
import type { BrushType, LineStyle } from '../../../db/types';
import { useI18n } from '../../../i18n';
import { BRUSH_LIST } from '../engine/strokeEngine';
import { QUICK_INK_COLORS } from '../engine/colorSystem';
import { ColorPickerPopover } from './ColorPickerPopover';

interface LassoQuickBarProps {
  selectedCount: number;
  currentColor?: string;
  savedColors: string[];
  onSavedColorsChange: (next: string[]) => void;
  onChangeBrush: (brush: BrushType) => void;
  onChangeColor: (color: string) => void;
  onChangeLineStyle: (style: LineStyle) => void;
  onScaleSize: (factor: number) => void;
  onDelete: () => void;
  onClearSelection: () => void;
}

/**
 * 套索圈中笔迹后的浮动操作条：
 * 一键切换笔触类型（圆珠笔→钢笔/毛笔/铅笔/荧光笔）、改颜色（含 32 色与自定义调色盘）、改粗细、改线型。
 */
export function LassoQuickBar({
  selectedCount,
  currentColor = '#111111',
  savedColors,
  onSavedColorsChange,
  onChangeBrush,
  onChangeColor,
  onChangeLineStyle,
  onScaleSize,
  onDelete,
  onClearSelection,
}: LassoQuickBarProps) {
  const { t } = useI18n();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [anchor, setAnchor] = useState<{
    left: number;
    top: number;
    bottom: number;
    width: number;
  } | null>(null);

  if (selectedCount === 0) return null;

  return (
    <div className="folio-glass folio-interactive-glass folio-lasso fixed left-1/2 z-40 flex max-w-[95vw] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-2xl border border-[var(--accent-primary)]/35 bg-[var(--surface-container)]/95 px-3 py-2 text-xs shadow-xl">
      <span className="font-semibold text-[var(--accent-on-container)]">
        已选中 {selectedCount} 笔
      </span>

      <div className="h-4 w-px bg-[var(--divider)]" />

      {/* 一键换笔触 */}
      <div className="flex flex-wrap items-center gap-1">
        {BRUSH_LIST.map((b) => (
          <button
            key={b.id}
            type="button"
            onClick={() => onChangeBrush(b.id)}
            className="rounded-lg bg-[var(--surface-hover)] px-2 py-1 font-medium text-[var(--text-primary)] hover:bg-[var(--accent-container)] hover:text-[var(--accent-on-container)]"
          >
            {b.label}
          </button>
        ))}
      </div>

      <div className="h-4 w-px bg-[var(--divider)]" />

      {/* 换颜色（快捷色 + 完整 32 色与自定义 HSV 调色盘） */}
      <div className="flex items-center gap-1">
        {QUICK_INK_COLORS.map((hex) => (
          <button
            key={hex}
            type="button"
            onClick={() => onChangeColor(hex)}
            className="h-4 w-4 rounded-full border border-black/15 transition hover:scale-110"
            style={{ backgroundColor: hex }}
            aria-label={`套索改为颜色 ${hex}`}
          />
        ))}
        <button
          type="button"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setAnchor({ left: r.left, top: r.top, bottom: r.bottom, width: r.width });
            setPaletteOpen(true);
          }}
          className="inline-flex items-center gap-1 rounded-full border border-[var(--divider)] bg-[var(--surface-hover)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-container)]"
          title={t('color.moreColors')}
        >
          <Palette className="h-3 w-3" />
          <span>{t('color.lassoPalette')}</span>
        </button>
      </div>

      {/* 改粗细 */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onScaleSize(0.8)}
          className="rounded-lg border border-[var(--divider)] px-1.5 py-0.5 text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
        >
          细一点
        </button>
        <button
          type="button"
          onClick={() => onScaleSize(1.25)}
          className="rounded-lg border border-[var(--divider)] px-1.5 py-0.5 text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
        >
          粗一点
        </button>
      </div>

      {/* 线型 */}
      <select
        defaultValue=""
        onChange={(e) => {
          if (e.target.value) {
            onChangeLineStyle(e.target.value as LineStyle);
            e.target.value = '';
          }
        }}
        className="rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-1.5 py-1 text-[11px]"
      >
        <option value="" disabled>
          换线型
        </option>
        <option value="solid">实线</option>
        <option value="dashed">虚线</option>
        <option value="dotted">点线</option>
      </select>

      <button
        type="button"
        onClick={onDelete}
        className="inline-flex items-center gap-1 rounded-lg bg-[var(--sem-danger-bg)] px-2 py-1 font-medium text-[var(--sem-danger-fg)] hover:bg-[#FEE2E2]"
      >
        <Trash2 className="h-3.5 w-3.5" />
        删除
      </button>

      <button
        type="button"
        onClick={onClearSelection}
        className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--surface-base)]"
        aria-label="取消选中"
      >
        <X className="h-3.5 w-3.5" />
      </button>

      <ColorPickerPopover
        open={paletteOpen}
        anchorRect={anchor}
        value={currentColor}
        savedColors={savedColors}
        onChange={onChangeColor}
        onSavedColorsChange={onSavedColorsChange}
        onClose={() => setPaletteOpen(false)}
      />
    </div>
  );
}
