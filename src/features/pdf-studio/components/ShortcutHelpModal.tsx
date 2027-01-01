import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { registerBackHandler } from '../../../platform/backHandler';
import {
  formatShortcutCombo,
  isMacPlatform,
} from '../engine/shortcuts';

interface ShortcutHelpModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  keys: string[];
  label: string;
}

interface ShortcutGroup {
  title: string;
  rows: ShortcutRow[];
}

export function ShortcutHelpModal({ open, onClose }: ShortcutHelpModalProps) {
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return undefined;
    return registerBackHandler(() => {
      onClose();
      return true;
    });
  }, [open, onClose]);

  if (!open) return null;

  const isMac = isMacPlatform();
  const undoKey = formatShortcutCombo(['Mod', 'Z'], isMac);
  const redoKey = formatShortcutCombo(['Mod', 'Shift', 'Z'], isMac);
  const redoAltKey = formatShortcutCombo(['Mod', 'Y'], isMac);
  const zoomInKey = formatShortcutCombo(['Mod', '='], isMac);
  const zoomOutKey = formatShortcutCombo(['Mod', '-'], isMac);
  const zoomFitKey = formatShortcutCombo(['Mod', '0'], isMac);
  const wheelZoomKey = formatShortcutCombo(['Mod', 'Wheel'], isMac);
  const shiftWheelKey = formatShortcutCombo(['Shift', 'Wheel'], isMac);

  const groups: ShortcutGroup[] = [
    {
      title: t('shortcuts.groupTools'),
      rows: [
        { keys: ['V'], label: t('shortcuts.toolLasso') },
        { keys: ['P'], label: t('shortcuts.toolPen') },
        { keys: ['H'], label: t('shortcuts.toolHighlighter') },
        { keys: ['E'], label: t('shortcuts.toolEraser') },
        { keys: ['S'], label: t('shortcuts.toolShape') },
        { keys: ['T'], label: t('shortcuts.toolText') },
        { keys: [t('shortcuts.keySpaceHold')], label: t('shortcuts.toolHandHold') },
      ],
    },
    {
      title: t('shortcuts.groupEdit'),
      rows: [
        { keys: [undoKey], label: t('shortcuts.undo') },
        { keys: [redoKey, redoAltKey], label: t('shortcuts.redo') },
        { keys: ['[', ']'], label: t('shortcuts.brushSize') },
      ],
    },
    {
      title: t('shortcuts.groupView'),
      rows: [
        { keys: [zoomInKey, zoomOutKey], label: t('shortcuts.zoomInOut') },
        { keys: [zoomFitKey], label: t('shortcuts.zoomFit') },
        { keys: ['PageUp / Down', '← →'], label: t('shortcuts.pageTurn') },
      ],
    },
    {
      title: t('shortcuts.groupTablet'),
      rows: [
        { keys: [wheelZoomKey], label: t('shortcuts.wheelZoom') },
        { keys: ['Middle Drag'], label: t('shortcuts.middlePan') },
        { keys: [shiftWheelKey], label: t('shortcuts.shiftWheel') },
        { keys: ['Side / Tail'], label: t('shortcuts.barrelMapping') },
        { keys: ['Hover'], label: t('shortcuts.hoverCursor') },
        { keys: ['?', 'F1'], label: t('shortcuts.helpToggle') },
      ],
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="folio-shortcut-help-title"
        onClick={(e) => e.stopPropagation()}
        className="folio-glass flex max-h-[86dvh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-[var(--divider)] bg-[var(--surface-container)] text-[var(--text-primary)] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--divider-subtle)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-container)] text-[var(--accent-primary)]">
              <Keyboard className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 id="folio-shortcut-help-title" className="text-base font-semibold">
                {t('shortcuts.title')}
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                {t('shortcuts.subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-full p-1.5 text-[var(--text-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 overflow-y-auto px-5 py-4 sm:grid-cols-2">
          {groups.map((group) => (
            <section
              key={group.title}
              className="rounded-2xl border border-[var(--divider-subtle)] bg-[var(--surface-base)] p-3.5"
            >
              <h3 className="mb-2.5 text-xs font-semibold tracking-wide text-[var(--accent-primary)]">
                {group.title}
              </h3>
              <ul className="space-y-2">
                {group.rows.map((row) => (
                  <li
                    key={row.label}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="text-[var(--text-secondary)]">{row.label}</span>
                    <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                      {row.keys.map((k) => (
                        <kbd
                          key={k}
                          className="rounded-md border border-[var(--divider)] bg-[var(--surface-container)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--text-primary)] shadow-xs"
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <div className="border-t border-[var(--divider-subtle)] bg-[var(--surface-base)]/70 px-5 py-3 text-[11px] leading-relaxed text-[var(--text-secondary)]">
          {t('shortcuts.inputGuardNote')}
        </div>
      </div>
    </div>
  );
}
