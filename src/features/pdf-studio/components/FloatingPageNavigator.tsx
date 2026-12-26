import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { useViewportLayout } from '../../../hooks/useViewportLayout';

interface FloatingPageNavigatorProps {
  pageNumber: number;
  totalPages: number;
  currentLabel?: string;
  onPageChange: (nextPage: number) => void;
}

/**
 * 多页文档底部轻量悬浮快捷翻页条：
 * - 写字中途无需切回抓手模式，单点「上一页 / 下一页」即可切页
 * - 点击页码胶囊原地弹出轻量跳页输入框，支持回车直达目标页
 */
export function FloatingPageNavigator({
  pageNumber,
  totalPages,
  currentLabel,
  onPageChange,
}: FloatingPageNavigatorProps) {
  const { t } = useI18n();
  const { isLandscapeWide } = useViewportLayout();
  const [jumpOpen, setJumpOpen] = useState(false);
  const [inputValue, setInputValue] = useState(String(pageNumber));

  useEffect(() => {
    setInputValue(String(pageNumber));
  }, [pageNumber]);

  if (totalPages <= 1) return null;

  const commitJump = () => {
    const parsed = Number.parseInt(inputValue.trim(), 10);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(1, Math.min(totalPages, parsed));
      onPageChange(clamped);
    }
    setJumpOpen(false);
  };

  return (
    <div
      style={{
        bottom: isLandscapeWide
          ? 'calc(1.25rem + var(--safe-bottom))'
          : 'calc(4.8rem + var(--safe-bottom))',
      }}
      className="pointer-events-none fixed left-1/2 z-30 -translate-x-1/2"
    >
      <div className="pointer-events-auto relative flex items-center gap-1 rounded-full border border-[var(--divider)]/90 bg-[var(--surface-container)]/90 px-2 py-1.5 shadow-lg backdrop-blur-sm">
        <button
          type="button"
          disabled={pageNumber <= 1}
          onClick={() => onPageChange(Math.max(1, pageNumber - 1))}
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-primary)] transition hover:bg-[var(--accent-container)] hover:text-[var(--accent-primary)] disabled:opacity-30"
          aria-label={t('pdf.prevPage')}
          title={t('pdf.prevPage')}
        >
          <ChevronLeft className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => {
            setInputValue(String(pageNumber));
            setJumpOpen((v) => !v);
          }}
          className="inline-flex min-w-[78px] items-center justify-center gap-1 rounded-full bg-[var(--surface-hover)] px-3 py-1 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--divider)] hover:bg-[var(--accent-container)] hover:text-[var(--accent-on-container)]"
          title="点击快速跳页"
        >
          <span>{pageNumber}</span>
          <span className="text-[var(--text-tertiary)]">/</span>
          <span className="text-[var(--text-secondary)]">{totalPages}</span>
        </button>

        <button
          type="button"
          disabled={pageNumber >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, pageNumber + 1))}
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-primary)] transition hover:bg-[var(--accent-container)] hover:text-[var(--accent-primary)] disabled:opacity-30"
          aria-label={t('pdf.nextPage')}
          title={t('pdf.nextPage')}
        >
          <ChevronRight className="h-4 w-4" />
        </button>

        {jumpOpen && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              commitJump();
            }}
            className="absolute bottom-12 left-1/2 flex w-56 -translate-x-1/2 flex-col gap-2 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-3 shadow-xl"
          >
            <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
              <span className="font-semibold text-[var(--text-primary)]">{t('pdf.quickJump')}</span>
              {currentLabel && <span className="max-w-[115px] truncate">{currentLabel}</span>}
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={1}
                max={totalPages}
                autoFocus
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setJumpOpen(false);
                }}
                className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-center text-xs font-semibold text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                aria-label={t('pdf.quickJump')}
              />
              <button
                type="submit"
                className="shrink-0 rounded-xl bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
              >
                {t('pdf.jumpBtn')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
