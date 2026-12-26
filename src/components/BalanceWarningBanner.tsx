import { AlertCircle, ArrowRight, X } from 'lucide-react';
import { useI18n } from '../i18n';

export interface BalanceBannerItem {
  id: string;
  tier: 'active_low' | 'estimate_80';
  slotTitle: string;
  text: string;
  isSimulated?: boolean;
}

interface BalanceWarningBannerProps {
  items: BalanceBannerItem[];
  onOpenSettings: () => void;
  onDismissSimulated?: (id: string) => void;
}

export function BalanceWarningBanner({
  items,
  onOpenSettings,
  onDismissSimulated,
}: BalanceWarningBannerProps) {
  const { t } = useI18n();
  if (items.length === 0) return null;

  return (
    <div className="border-b border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-4 py-2.5 text-sm text-[var(--sem-warn-fg)]">
      <div className="mx-auto flex max-w-6xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1.5">
          {items.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-[#C27803]" />
              <span className="font-medium">{item.slotTitle}:</span>
              <span>{item.text}</span>
              {item.tier === 'estimate_80' && (
                <span className="rounded bg-[#FDECC8] px-1.5 py-0.5 text-xs text-[var(--sem-warn-fg)]">
                  {t('common.estimateDisclaimer')}
                </span>
              )}
              {item.isSimulated && (
                <span className="rounded bg-[var(--surface-container)]/80 px-1.5 py-0.5 text-xs text-[var(--accent-primary)] ring-1 ring-[var(--accent-primary)]/20">
                  {t('common.simulated')}
                </span>
              )}
              {item.isSimulated && onDismissSimulated && (
                <button
                  type="button"
                  onClick={() => onDismissSimulated(item.id)}
                  className="inline-flex items-center rounded p-0.5 text-[var(--sem-warn-fg)]/70 hover:bg-[#FDECC8] hover:text-[var(--sem-warn-fg)]"
                  aria-label={t('common.dismissSim')}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex shrink-0 items-center gap-1 self-start rounded-lg bg-[var(--surface-container)] px-3 py-1.5 text-xs font-medium text-[var(--sem-warn-fg)] shadow-xs ring-1 ring-[#F2D29B] transition hover:bg-[#FFF3D6] sm:self-center"
        >
          {t('common.viewBalanceSettings')}
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
