import { useState } from 'react';
import {
  Activity,
  Bandage,
  Crop,
  Download,
  Eraser,
  Eye,
  EyeOff,
  Hand,
  HelpCircle,
  ImagePlus,
  Keyboard,
  Lasso,
  Layers,
  NotebookPen,
  PanelsLeftRight,
  PenTool,
  Redo2,
  Type,
  Undo2,
} from 'lucide-react';
import type {
  AnnotationLayerId,
  BrushType,
  LayerVisibility,
  LineStyle,
} from '../../../db/types';
import {
  Check,
  Palette,
} from 'lucide-react';
import {
  getSwatchCheckColor,
  needsDarkModeBorder,
  needsLightModeBorder,
  normalizeHex,
  QUICK_HIGHLIGHTER_COLORS,
  QUICK_INK_COLORS,
} from '../engine/colorSystem';
import { ColorPickerPopover } from './ColorPickerPopover';
import {
  getPressureCurveGamma,
  PRESSURE_SENSITIVITY_LIST,
  STYLUS_BARREL_ACTION_LIST,
  type PressureSensitivity,
  type StylusBarrelAction,
} from '../engine/stylusEngine';
import {
  formatShortcutCombo,
  isMacPlatform,
} from '../engine/shortcuts';
import { BRUSH_LIST } from '../engine/strokeEngine';
import { useI18n } from '../../../i18n';

export type PdfToolMode =
  | 'hand'
  | 'pen'
  | 'eraser'
  | 'lasso'
  | 'tape'
  | 'text'
  | 'image'
  | 'ai_crop';

interface PdfToolbarProps {
  tool: PdfToolMode;
  onToolChange: (t: PdfToolMode) => void;
  brush: BrushType;
  onBrushChange: (b: BrushType) => void;
  lineStyle: LineStyle;
  onLineStyleChange: (s: LineStyle) => void;
  color: string;
  onColorChange: (c: string) => void;
  savedColors: string[];
  onSavedColorsChange: (next: string[]) => void;
  size: number;
  onSizeChange: (n: number) => void;
  smoothing: number;
  onSmoothingChange: (n: number) => void;
  pressureSensitivity: PressureSensitivity;
  onPressureSensitivityChange: (m: PressureSensitivity) => void;
  stylusBarrelAction: StylusBarrelAction;
  onStylusBarrelActionChange: (action: StylusBarrelAction) => void;
  onOpenShortcutHelp?: () => void;
  autoShapeEnabled: boolean;
  onToggleAutoShape: (v: boolean) => void;
  eraserKind: 'precise' | 'whole';
  onEraserKindChange: (k: 'precise' | 'whole') => void;
  eraserSize: number;
  onEraserSizeChange: (n: number) => void;
  eraserMode: 'highlighter_only' | 'all';
  onEraserModeChange: (m: 'highlighter_only' | 'all') => void;
  stylusOnlyMode: boolean;
  onToggleStylusOnly: (v: boolean) => void;
  softPaperDim?: boolean;
  onToggleSoftPaperDim?: () => void;
  betaDiagnosticsEnabled?: boolean;
  onToggleBetaDiagnostics?: (v: boolean) => void;
  marginExpanded: boolean;
  onToggleMarginExpanded: (v: boolean) => void;
  scratchpadOpen: boolean;
  onToggleScratchpad: () => void;
  activeLayer: AnnotationLayerId;
  onActiveLayerChange: (layer: AnnotationLayerId) => void;
  layerVisibility: LayerVisibility;
  onToggleLayerVisibility: (key: keyof LayerVisibility) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onTapeAction: (action: 'reveal_all' | 'cover_all' | 'clear_all') => void;
  onTriggerInsertImage: () => void;
  onOpenPackManager?: () => void;
  onExportPdf: () => void;
  isExporting: boolean;
  /** V2b：区分 PDF 与非 PDF 导出按钮及低调排版提示 */
  isPdf?: boolean;
  isExperimental?: boolean;
  onExportPngSnapshot?: () => void;
}

export function PdfToolbar(props: PdfToolbarProps) {
  const { t } = useI18n();
  const [layerOpen, setLayerOpen] = useState(false);
  const [layoutHintOpen, setLayoutHintOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteAnchor, setPaletteAnchor] = useState<{
    left: number;
    top: number;
    bottom: number;
    width: number;
  } | null>(null);
  const isPdf = props.isPdf !== false;
  const isMac = isMacPlatform();
  const undoShortcutLabel = formatShortcutCombo(['Mod', 'Z'], isMac);
  const redoShortcutLabel = `${formatShortcutCombo(['Mod', 'Shift', 'Z'], isMac)} / ${formatShortcutCombo(['Mod', 'Y'], isMac)}`;
  const activeGamma = getPressureCurveGamma(props.pressureSensitivity);
  const curveMidY = Number((16 - Math.pow(0.5, activeGamma) * 14).toFixed(1));
  const curveQ1Y = Number((16 - Math.pow(0.25, activeGamma) * 14).toFixed(1));
  const curveQ3Y = Number((16 - Math.pow(0.75, activeGamma) * 14).toFixed(1));
  const curvePath = `M 2 16 L 5.5 ${curveQ1Y} L 9 ${curveMidY} L 12.5 ${curveQ3Y} L 16 2`;
  const isDarkTheme =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

  const tools: Array<{
    id: PdfToolMode;
    label: string;
    icon: typeof PenTool;
    hint?: string;
    shortcut?: string;
  }> = [
    {
      id: 'hand',
      label: t('pdf.toolHand'),
      icon: Hand,
      hint: t('pdf.handTipDesc'),
      shortcut: t('shortcuts.keySpaceHold'),
    },
    { id: 'pen', label: t('pdf.toolPen'), icon: PenTool, shortcut: 'P' },
    { id: 'eraser', label: t('pdf.toolEraser'), icon: Eraser, shortcut: 'E' },
    { id: 'lasso', label: t('pdf.toolLasso'), icon: Lasso, shortcut: 'V' },
    { id: 'tape', label: t('pdf.toolTape'), icon: Bandage },
    { id: 'text', label: t('pdf.toolText'), icon: Type, shortcut: 'T' },
    { id: 'image', label: t('pdf.toolImage'), icon: ImagePlus },
    { id: 'ai_crop', label: t('pdf.toolAiCrop'), icon: Crop },
  ];

  // Keep a selected specialist tool visible when the user collapses the toolbar.
  const quickTools: PdfToolMode[] = ['hand', 'pen', 'eraser'];
  quickTools.push(quickTools.includes(props.tool) ? 'lasso' : props.tool);
  const swatches =
    props.brush === 'highlighter' ? QUICK_HIGHLIGHTER_COLORS : QUICK_INK_COLORS;
  const normalizedActiveColor = normalizeHex(props.color) ?? props.color.toUpperCase();
  const isCustomActiveColor = !swatches.some(
    (s) => s.toUpperCase() === normalizedActiveColor,
  );

  return (
    <div id="annotation-tools" className="folio-tools folio-glass folio-interactive-glass relative z-10 space-y-2 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-2.5 shadow-xs">
      {/* 第一行：主工具 + Undo/Redo + 核心开关 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="folio-tool-rail flex flex-wrap items-center gap-1">
          {tools.map((t) => {
            const Icon = t.icon;
            const active = props.tool === t.id;
            const titleText = t.shortcut
              ? t.hint
                ? `${t.label} (${t.shortcut}) — ${t.hint}`
                : `${t.label} (${t.shortcut})`
              : (t.hint ?? t.label);
            return (
              <button
                key={t.id}
                type="button"
                title={titleText}
                aria-label={t.shortcut ? `${t.label} (${t.shortcut})` : t.label}
                aria-pressed={active}
                data-secondary={!quickTools.includes(t.id) || undefined}
                onClick={() => {
                  if (t.id === 'image') {
                    if (props.onOpenPackManager) {
                      props.onToolChange('image');
                    } else {
                      props.onTriggerInsertImage();
                    }
                  } else if ((t.id === 'pen' || t.id === 'eraser') && props.tool === t.id) {
                    // 单手快速切换：再次点击已选中的书写笔/橡皮擦，自动退回抓手翻页模式
                    props.onToolChange('hand');
                  } else {
                    props.onToolChange(t.id);
                  }
                }}
                className={`inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium transition ${
                  active
                    ? t.id === 'hand'
                      ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)] shadow-xs ring-2 ring-[var(--accent-primary)]/35'
                      : 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)] shadow-xs'
                    : t.id === 'hand'
                      ? 'border border-[var(--accent-primary)]/35 bg-[var(--accent-container)] text-[var(--accent-on-container)] hover:bg-[var(--surface-hover-strong)]'
                      : 'bg-[var(--surface-hover)] text-[var(--text-primary)] hover:bg-[var(--surface-hover-strong)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
                {t.shortcut && t.id !== 'hand' && (
                  <kbd
                    aria-hidden="true"
                    className={`hidden rounded px-1 py-0 font-mono text-[9px] leading-tight sm:inline-block ${
                      active
                        ? 'bg-white/20 text-[var(--accent-on-primary)]'
                        : 'bg-[var(--surface-container)] text-[var(--text-tertiary)]'
                    }`}
                  >
                    {t.shortcut}
                  </kbd>
                )}
              </button>
            );
          })}

          <div className="mx-1 h-5 w-px bg-[var(--divider)]" />

          <button
            type="button"
            disabled={!props.canUndo}
            onClick={props.onUndo}
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-35"
            title={`${t('common.undo')} (${undoShortcutLabel})`}
            aria-label={t('common.undo')}
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!props.canRedo}
            onClick={props.onRedo}
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-35"
            title={`${t('common.redo')} (${redoShortcutLabel})`}
            aria-label={t('common.redo')}
          >
            <Redo2 className="h-4 w-4" />
          </button>
          {props.onOpenShortcutHelp && (
            <button
              type="button"
              onClick={props.onOpenShortcutHelp}
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              title={`${t('shortcuts.title')} (? / F1)`}
              aria-label={t('shortcuts.openBtn')}
            >
              <Keyboard className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* 右侧功能开关 */}
        <div className="folio-secondary relative flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => props.onToggleStylusOnly(!props.stylusOnlyMode)}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-medium transition active:scale-[0.97] ${
              props.stylusOnlyMode
                ? 'bg-[var(--accent-container)] text-[var(--accent-on-container)]'
                : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
            }`}
            title="开启后优先响应触控笔（普通鼠标仍可正常书写，方便电脑验收）；单指触摸仅拖动翻页、双指捏合缩放，防手掌误触"
          >
            <Hand className="h-3.5 w-3.5" />
            <span>{props.stylusOnlyMode ? t('pdf.stylusOnly') : t('pdf.touchWritable')}</span>
          </button>

          {props.onToggleSoftPaperDim && (
            <button
              type="button"
              onClick={props.onToggleSoftPaperDim}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-medium transition active:scale-[0.97] ${
                props.softPaperDim
                  ? 'bg-[var(--nav-pill-bg)] text-[var(--nav-pill-fg)]'
                  : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
              }`}
              title={t('pdf.paperDimHint')}
            >
              <span>{t('pdf.paperDim')}</span>
            </button>
          )}

          {props.onToggleBetaDiagnostics && (
            <button
              type="button"
              onClick={() => props.onToggleBetaDiagnostics!(!props.betaDiagnosticsEnabled)}
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                props.betaDiagnosticsEnabled
                  ? 'border-[var(--accent-primary)] bg-[#1E1F20] text-[#A7F3D0]'
                  : 'border-[var(--divider)] bg-[var(--surface-hover)] text-[var(--text-secondary)]'
              }`}
              title="开启后在画布角落显示 pointerType / 压感 / 采样点数与 UA 诊断浮标（默认关闭，与设置页联动）"
            >
              <Activity className="h-3.5 w-3.5" />
              <span>Beta 诊断</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setLayerOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover-strong)]"
          >
            <Layers className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            <span>图层：{props.activeLayer === 'lecture' ? '课堂笔记' : '二刷批注'}</span>
          </button>

          <button
            type="button"
            onClick={() => props.onToggleMarginExpanded(!props.marginExpanded)}
            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
              props.marginExpanded
                ? 'border-[var(--accent-primary)] bg-[var(--accent-container)] text-[var(--accent-on-container)]'
                : 'border-[var(--divider)] bg-[var(--surface-hover)] text-[var(--text-secondary)]'
            }`}
          >
            <PanelsLeftRight className="h-3.5 w-3.5" />
            <span>左右扩边</span>
          </button>

          <button
            type="button"
            onClick={props.onToggleScratchpad}
            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
              props.scratchpadOpen
                ? 'border-[var(--accent-primary)] bg-[var(--accent-container)] text-[var(--accent-on-container)]'
                : 'border-[var(--divider)] bg-[var(--surface-hover)] text-[var(--text-secondary)]'
            }`}
          >
            <NotebookPen className="h-3.5 w-3.5" />
            <span>本页草稿区</span>
          </button>

          <button
            type="button"
            disabled={props.isExporting}
            onClick={() => {
              if (isPdf) props.onExportPdf();
              else props.onExportPngSnapshot?.();
            }}
            title={
              isPdf
                ? '导出完整带批注 PDF'
                : '非 PDF 文档支持导出当前页/工作表高清批注快照（PNG）；如需多页带批注 PDF 可先转 PDF 导入'
            }
            className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            <Download className="h-3.5 w-3.5" />
            <span>
              {props.isExporting
                ? '导出中…'
                : isPdf
                  ? '导出带批注 PDF'
                  : '导出当前页快照 (PNG)'}
            </span>
          </button>

          {!isPdf && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setLayoutHintOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]"
              >
                <HelpCircle className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                <span>排版有偏差？</span>
              </button>
              {layoutHintOpen && (
                <div className="folio-glass absolute right-0 top-10 z-30 w-72 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-3.5 text-xs leading-relaxed text-[var(--text-primary)] shadow-xl">
                  <div className="mb-1.5 flex items-center justify-between font-semibold text-[var(--text-primary)]">
                    <span>锁定宽防漂移说明</span>
                    <button
                      type="button"
                      onClick={() => setLayoutHintOpen(false)}
                      className="text-[11px] font-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      收起
                    </button>
                  </div>
                  <p>
                    进入批注后已为您<strong>锁定固定版式逻辑宽度</strong>，跨设备打开仅做等比缩放、绝不重新折行，避免笔迹大幅飘走。
                  </p>
                  <p className="mt-1.5 text-[var(--text-secondary)]">
                    温和提示：因 Windows / Android / iOS 系统字体字宽略有差异，非 PDF 排版可能存在极轻微行高偏移；若追求像素级一致或导出多页带批注 PDF，建议先在原软件中「另存为 PDF」再导入。
                  </p>
                  {props.isExperimental && (
                    <p className="mt-1.5 rounded-lg bg-[var(--sem-warn-bg)] px-2 py-1 text-[11px] text-[var(--sem-warn-fg)]">
                      当前为「实验性预览」格式（懒加载解析引擎），复杂排版偶有偏差属正常现象。
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 图层管理弹窗 */}
          {layerOpen && (
            <div className="folio-glass absolute right-0 top-10 z-30 w-64 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-3 shadow-xl">
              <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-primary)]">
                <span>简易图层管理</span>
                <button
                  type="button"
                  onClick={() => setLayerOpen(false)}
                  className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  关闭
                </button>
              </div>
              <div className="mt-2.5 space-y-2 text-xs">
                {(
                  [
                    { key: 'base', label: '底图（PDF 原稿）', selectable: false },
                    { key: 'lecture', label: '课堂笔记层', selectable: true },
                    { key: 'review', label: '二刷批注层', selectable: true },
                  ] as const
                ).map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center justify-between rounded-xl bg-[var(--surface-hover)] px-2.5 py-2"
                  >
                    <button
                      type="button"
                      disabled={!item.selectable}
                      onClick={() => {
                        if (item.selectable) props.onActiveLayerChange(item.key);
                      }}
                      className={`text-left font-medium ${
                        item.selectable && props.activeLayer === item.key
                          ? 'text-[var(--accent-primary)]'
                          : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {item.label}
                      {item.selectable && props.activeLayer === item.key && (
                        <span className="ml-1 rounded bg-[var(--accent-container)] px-1 text-[10px]">
                          当前
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onToggleLayerVisibility(item.key)}
                      className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]"
                      aria-label={`切换${item.label}显隐`}
                    >
                      {props.layerVisibility[item.key] ? (
                        <Eye className="h-4 w-4 text-[var(--accent-primary)]" />
                      ) : (
                        <EyeOff className="h-4 w-4 text-[var(--text-tertiary)]" />
                      )}
                    </button>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[11px] leading-snug text-[var(--text-tertiary)]">
                提示：隐藏「课堂笔记层」并切到「二刷批注层」，就能干干净净重新刷题啦！
              </p>
            </div>
          )}
        </div>
      </div>

      {/* 第二行：按当前工具动态展开子参数条 */}
      {props.tool === 'hand' && (
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--divider-subtle)] pt-2 text-xs text-[var(--accent-on-container)]">
          <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-container)] px-2 py-0.5 font-medium text-[var(--accent-primary)]">
            <Hand className="h-3.5 w-3.5 shrink-0" />
            {t('pdf.handTipTitle')}
          </span>
          <span className="break-words text-[var(--text-secondary)]">{t('pdf.handTipDesc')}</span>
        </div>
      )}

      {props.tool === 'pen' && (
        <div className="folio-pen-options flex flex-wrap items-center gap-3 border-t border-[var(--divider-subtle)] pt-2 text-xs">
          {/* 5 种笔刷 */}
          <div className="flex flex-wrap items-center gap-1">
            {BRUSH_LIST.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => props.onBrushChange(b.id)}
                className={`rounded-lg px-2 py-1 font-medium transition ${
                  props.brush === b.id
                    ? 'bg-[var(--accent-container)] text-[var(--accent-on-container)] ring-1 ring-[var(--accent-primary)]/40'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-base)]'
                }`}
                title={
                  b.id === 'highlighter'
                    ? `${b.description} (H)`
                    : `${b.description} (P)`
                }
              >
                {b.label}
              </button>
            ))}
          </div>

          {/* 线型 */}
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'solid', label: '实线' },
                { id: 'dashed', label: '虚线' },
                { id: 'dotted', label: '点线' },
              ] as Array<{ id: LineStyle; label: string }>
            ).map((ls) => (
              <button
                key={ls.id}
                type="button"
                onClick={() => props.onLineStyleChange(ls.id)}
                className={`rounded-lg px-2 py-1 ${
                  props.lineStyle === ls.id
                    ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                    : 'bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]'
                }`}
              >
                {ls.label}
              </button>
            ))}
          </div>

          {/* 精简 5 快捷色 + 32 色/自定义 HSV 调色盘按钮 */}
          <div className="folio-swatches flex items-center gap-1.5">
            {swatches.map((hex) => {
              const selected = normalizedActiveColor === hex.toUpperCase();
              const borderStyle =
                !isDarkTheme && needsLightModeBorder(hex)
                  ? '1px solid rgba(15, 23, 42, 0.25)'
                  : isDarkTheme && needsDarkModeBorder(hex)
                    ? '1px solid rgba(255, 255, 255, 0.34)'
                    : '1px solid rgba(128, 128, 128, 0.18)';
              return (
                <button
                  key={hex}
                  type="button"
                  onClick={(e) => {
                    if (selected) {
                      const r = e.currentTarget.getBoundingClientRect();
                      setPaletteAnchor({
                        left: r.left,
                        top: r.top,
                        bottom: r.bottom,
                        width: r.width,
                      });
                      setPaletteOpen(true);
                    } else {
                      props.onColorChange(hex);
                    }
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-full transition hover:scale-105 active:scale-95"
                  style={{
                    backgroundColor: hex,
                    border: borderStyle,
                    boxShadow: selected
                      ? '0 0 0 2px var(--surface-container), 0 0 0 3.5px var(--accent-primary)'
                      : undefined,
                  }}
                  aria-label={`选择颜色 ${hex}`}
                >
                  {selected && (
                    <Check
                      className="h-3 w-3 stroke-[2.8]"
                      style={{ color: getSwatchCheckColor(hex) }}
                    />
                  )}
                </button>
              );
            })}

            <button
              type="button"
              data-testid="toolbar-palette-btn"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setPaletteAnchor({
                  left: r.left,
                  top: r.top,
                  bottom: r.bottom,
                  width: r.width,
                });
                setPaletteOpen((v) => !v);
              }}
              title={t('color.moreColors')}
              aria-label={t('color.moreColors')}
              className="relative flex h-6 w-6 items-center justify-center rounded-full transition hover:scale-105 active:scale-95"
              style={{
                background:
                  'conic-gradient(#EA4335, #FBBC04, #34A853, #4285F4, #9B72CB, #EA4335)',
                padding: '2px',
              }}
            >
              <span
                className="flex h-full w-full items-center justify-center rounded-full"
                style={{
                  backgroundColor: isCustomActiveColor
                    ? normalizedActiveColor
                    : 'var(--surface-container)',
                }}
              >
                {!isCustomActiveColor && (
                  <Palette className="h-3 w-3 text-[var(--text-primary)]" />
                )}
              </span>
            </button>
          </div>

          {/* 粗细 */}
          <label className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span>粗细 {props.size.toFixed(1)}</span>
            <input
              type="range"
              min={1}
              max={props.brush === 'highlighter' ? 32 : 16}
              step={0.5}
              value={props.size}
              onChange={(e) => props.onSizeChange(Number(e.target.value))}
              className="w-20 accent-[var(--accent-primary)]"
            />
          </label>

          {/* 防抖/平滑强度 */}
          <label
            className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]"
            title="拉到 0% 贴近最原始落笔轨迹，不强行改写字形"
          >
            <span>平滑 {Math.round(props.smoothing * 100)}%</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={props.smoothing}
              onChange={(e) => props.onSmoothingChange(Number(e.target.value))}
              className="w-20 accent-[var(--accent-primary)]"
            />
          </label>

          {/* 3 档硬件压感曲线（幂函数 gamma 映射 + 极简 SVG 曲线预览） */}
          <div
            className="flex items-center gap-1 rounded-full bg-[var(--surface-hover)] p-0.5 text-[11px]"
            title={t('stylus.pressureCurveHint')}
          >
            <span className="inline-flex items-center gap-1 px-1.5 text-[var(--text-secondary)]">
              <svg
                width="16"
                height="16"
                viewBox="0 0 18 18"
                aria-hidden="true"
                className="shrink-0 text-[var(--accent-primary)]"
              >
                <path
                  d="M 2 16 L 16 2"
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.22"
                  strokeWidth="1"
                  strokeDasharray="2 2"
                />
                <path
                  d={curvePath}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
              {t('stylus.pressureLabel')}
            </span>
            {PRESSURE_SENSITIVITY_LIST.map((mode) => {
              const label =
                mode === 'light'
                  ? t('stylus.pressureLight')
                  : mode === 'firm'
                    ? t('stylus.pressureFirm')
                    : t('stylus.pressureStandard');
              return (
                <button
                  key={mode}
                  type="button"
                  title={`${label} (γ=${getPressureCurveGamma(mode)})`}
                  onClick={() => props.onPressureSensitivityChange(mode)}
                  className={`rounded-full px-2 py-0.5 font-medium transition ${
                    props.pressureSensitivity === mode
                      ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* 数位笔笔身侧键临时工具映射 */}
          <div className="flex items-center gap-1 rounded-full bg-[var(--surface-hover)] p-0.5 text-[11px]">
            <span className="px-1.5 text-[var(--text-secondary)]">
              {t('stylus.barrelLabel')}
            </span>
            {STYLUS_BARREL_ACTION_LIST.map((action) => {
              const label =
                action === 'eraser'
                  ? t('stylus.barrelEraser')
                  : action === 'pan'
                    ? t('stylus.barrelHand')
                    : action === 'lasso'
                      ? t('stylus.barrelLasso')
                      : t('stylus.barrelNone');
              return (
                <button
                  key={action}
                  type="button"
                  onClick={() => props.onStylusBarrelActionChange(action)}
                  className={`rounded-full px-2 py-0.5 font-medium transition ${
                    props.stylusBarrelAction === action
                      ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* 默认关闭的几何规整开关 */}
          <label
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-hover)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
            title={`${t('shortcuts.toolShape')} (S)`}
          >
            <input
              type="checkbox"
              checked={props.autoShapeEnabled}
              onChange={(e) => props.onToggleAutoShape(e.target.checked)}
              className="rounded border-[var(--divider)] text-[var(--accent-primary)] accent-[var(--accent-primary)]"
            />
            <span>画完停顿自动规整几何图形</span>
          </label>
        </div>
      )}

      {props.tool === 'eraser' && (
        <div className="flex flex-wrap items-center gap-2.5 border-t border-[var(--divider-subtle)] pt-2 text-xs">
          <div className="flex items-center gap-1">
            <span className="text-[var(--text-secondary)]">{t('pdf.eraserMode')}：</span>
            <button
              type="button"
              onClick={() => props.onEraserKindChange('precise')}
              className={`rounded-lg px-2.5 py-1 font-medium ${
                props.eraserKind === 'precise'
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                  : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
              }`}
            >
              {t('pdf.eraserPrecise')}
            </button>
            <button
              type="button"
              onClick={() => props.onEraserKindChange('whole')}
              className={`rounded-lg px-2.5 py-1 font-medium ${
                props.eraserKind === 'whole'
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                  : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
              }`}
            >
              {t('pdf.eraserWhole')}
            </button>
          </div>

          <div className="flex items-center gap-1">
            <span className="text-[var(--text-secondary)]">{t('pdf.eraserScope')}：</span>
            <button
              type="button"
              onClick={() => props.onEraserModeChange('all')}
              className={`rounded-lg px-2.5 py-1 font-medium ${
                props.eraserMode === 'all'
                  ? 'bg-[var(--sem-danger-fg)] text-[var(--surface-base)]'
                  : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
              }`}
            >
              {t('pdf.eraserAll')}
            </button>
            <button
              type="button"
              onClick={() => props.onEraserModeChange('highlighter_only')}
              className={`rounded-lg px-2.5 py-1 font-medium ${
                props.eraserMode === 'highlighter_only'
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                  : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
              }`}
            >
              {t('pdf.eraserHiOnly')}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[var(--text-secondary)]">{t('pdf.eraserSize')} {props.eraserSize}px</span>
            {(
              [
                { label: t('pdf.eraserFine'), value: 10 },
                { label: t('pdf.eraserMed'), value: 22 },
                { label: t('pdf.eraserBold'), value: 40 },
              ] as const
            ).map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => props.onEraserSizeChange(preset.value)}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                  props.eraserSize === preset.value
                    ? 'bg-[var(--accent-container)] text-[var(--accent-on-container)] ring-1 ring-[var(--accent-primary)]/40'
                    : 'bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]'
                }`}
              >
                {preset.label}
              </button>
            ))}
            <input
              type="range"
              min={6}
              max={60}
              step={2}
              value={props.eraserSize}
              onChange={(e) => props.onEraserSizeChange(Number(e.target.value))}
              className="w-24 accent-[var(--sem-danger-fg)]"
              aria-label="橡皮擦大小"
            />
          </div>
        </div>
      )}

      {props.tool === 'tape' && (
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--divider-subtle)] pt-2 text-xs">
          <span className="text-[var(--text-secondary)]">
            在答案区域拖拽贴胶带；单击胶带可揭开/重新盖上。
          </span>
          <button
            type="button"
            onClick={() => props.onTapeAction('reveal_all')}
            className="rounded-lg bg-[var(--accent-container)] px-2.5 py-1 font-medium text-[var(--accent-primary)]"
          >
            全部揭开
          </button>
          <button
            type="button"
            onClick={() => props.onTapeAction('cover_all')}
            className="rounded-lg bg-[var(--sem-warn-bg)] px-2.5 py-1 font-medium text-[var(--sem-warn-fg)]"
          >
            全部盖上
          </button>
          <button
            type="button"
            onClick={() => props.onTapeAction('clear_all')}
            className="rounded-lg bg-[var(--sem-danger-bg)] px-2.5 py-1 font-medium text-[var(--sem-danger-fg)]"
          >
            清除本页全部胶带
          </button>
        </div>
      )}

      {props.tool === 'lasso' && (
        <div className="border-t border-[var(--divider-subtle)] pt-2 text-xs text-[var(--text-secondary)]">
          用套索圈住写好的笔迹后，可<strong>一键切换笔触类型、改颜色、改粗细、拖动或缩放</strong>，绝不改变文字本身形状。
        </div>
      )}

      {props.tool === 'ai_crop' && (
        <div className="border-t border-[var(--divider-subtle)] pt-2 text-xs text-[var(--text-secondary)]">
          在 PDF 上拖拽矩形框选题目或推导过程，直接调用 V1 拍题识图模型解题（默认含可见笔记、自动避开盖住的胶带，不改动原笔迹）。
        </div>
      )}

      {props.tool === 'text' && (
        <div className="border-t border-[var(--divider-subtle)] pt-2 text-xs text-[var(--text-secondary)]">
          在页面任意位置点击即可插入中文文本框，支持拖动对齐辅助线和点击小锁「锁定位置」防误触。
        </div>
      )}

      {props.tool === 'image' && (
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--divider-subtle)] pt-2 text-xs text-[var(--text-secondary)]">
          <span>{t('pack.studioStickerBarHint')}</span>
          <button
            type="button"
            onClick={props.onTriggerInsertImage}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-container)] px-2.5 py-1 font-medium text-[var(--accent-on-container)]"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            {t('pack.studioUploadLocal')}
          </button>
          {props.onOpenPackManager && (
            <button
              type="button"
              onClick={props.onOpenPackManager}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-primary)] px-2.5 py-1 font-medium text-[var(--accent-on-primary)]"
            >
              {t('pack.studioStickerBtn')}
            </button>
          )}
        </div>
      )}

      <ColorPickerPopover
        open={paletteOpen}
        anchorRect={paletteAnchor}
        value={props.color}
        isHighlighter={props.brush === 'highlighter'}
        savedColors={props.savedColors}
        onChange={props.onColorChange}
        onSavedColorsChange={props.onSavedColorsChange}
        onClose={() => setPaletteOpen(false)}
      />
    </div>
  );
}
