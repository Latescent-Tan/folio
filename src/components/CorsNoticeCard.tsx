import { Globe, Info, ShieldCheck } from 'lucide-react';
import { useI18n } from '../i18n';

interface CorsNoticeCardProps {
  providerName?: string;
  detailText?: string;
  onDismiss?: () => void;
}

export function CorsNoticeCard({
  providerName,
  detailText,
  onDismiss,
}: CorsNoticeCardProps) {
  const { t } = useI18n();
  return (
    <div className="rounded-2xl border border-[var(--accent-primary)]/25 bg-[var(--accent-container)]/45 p-4 text-sm text-[var(--text-primary)]">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-container)] text-[var(--accent-primary)]">
            <Globe className="h-4 w-4" />
          </div>
          <div>
            <h4 className="font-semibold text-[var(--accent-on-container)]">
              {t('common.corsTitle')}
            </h4>
            <p className="mt-1 leading-relaxed text-[#35544B]">
              {providerName
                ? t('common.corsProviderMsg', { name: providerName })
                : t('common.corsGeneralMsg')}{' '}
              {t('common.corsNotKeyError')}
            </p>
          </div>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="shrink-0 rounded-lg px-2 py-1 text-xs text-[#35544B] hover:bg-[var(--accent-container)]"
          >
            {t('common.gotIt')}
          </button>
        )}
      </div>

      {detailText && (
        <p className="mt-2.5 rounded-lg bg-[var(--surface-container)]/80 px-3 py-1.5 font-mono text-xs text-[var(--text-secondary)] ring-1 ring-[#D7E6E0]">
          {t('common.corsSummaryLabel')}
          {detailText}
        </p>
      )}

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <div className="flex items-start gap-2 rounded-xl bg-[var(--surface-container)]/90 p-3 text-xs leading-relaxed text-[var(--text-primary)] ring-1 ring-[#E2ECE8]">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          <div>
            <div className="font-medium text-[var(--text-primary)]">{t('common.corsNowTitle')}</div>
            <p className="mt-0.5 text-[var(--text-secondary)]">{t('common.corsNowDesc')}</p>
          </div>
        </div>
        <div className="flex items-start gap-2 rounded-xl bg-[var(--surface-container)]/90 p-3 text-xs leading-relaxed text-[var(--text-primary)] ring-1 ring-[#E2ECE8]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          <div>
            <div className="font-medium text-[var(--text-primary)]">{t('common.corsNextTitle')}</div>
            <p className="mt-0.5 text-[var(--text-secondary)]">{t('common.corsNextDesc')}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
