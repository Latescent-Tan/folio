import { AlertTriangle, ExternalLink, RefreshCw, ShieldAlert, X } from 'lucide-react';
import type { SlotId } from '../db/types';
import type { ClassifiedAiError } from '../services/ai/errorGuard';
import { useI18n, type TranslationKey } from '../i18n';

const SLOT_TITLE_KEYS: Record<SlotId, TranslationKey> = {
  vision: 'settings.slot.vision.title',
  review: 'settings.slot.review.title',
  transcribe: 'settings.slot.transcribe.title',
  fallback: 'settings.slot.fallback.title',
};

interface BillingAlertModalProps {
  alert: ClassifiedAiError | null;
  isSimulated?: boolean;
  hasFallbackConfigured: boolean;
  onClose: () => void;
  onSwitchToFallback: () => void;
}

export function BillingAlertModal({
  alert,
  isSimulated = false,
  hasFallbackConfigured,
  onClose,
  onSwitchToFallback,
}: BillingAlertModalProps) {
  const { t } = useI18n();
  if (!alert) return null;

  const slotTitle = SLOT_TITLE_KEYS[alert.slotId]
    ? t(SLOT_TITLE_KEYS[alert.slotId])
    : t('common.billingCurrentModel');

  return (
    <div
      className="folio-dialog fixed inset-0 z-50 flex items-center justify-center bg-[#1E1F20]/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="billing-alert-title"
    >
      <div className="folio-glass relative w-full max-w-md rounded-2xl border border-[var(--sem-warn-fg)]/25 bg-[var(--surface-container)] p-6 shadow-xl">
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-base)] hover:text-[var(--text-primary)]"
          aria-label={t('common.closeModal')}
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--sem-danger-bg)] text-[var(--sem-danger-fg)]">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <div className="min-w-0 pr-6">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="billing-alert-title" className="text-lg font-semibold text-[var(--text-primary)]">
                {alert.title}
              </h2>
              {isSimulated && (
                <span className="rounded-full bg-[var(--accent-container)] px-2 py-0.5 text-xs font-medium text-[var(--accent-primary)]">
                  {t('common.simulatedDemo')}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              {t('common.billingAffected', {
                slot: slotTitle,
                provider: alert.providerName,
              })}
              {alert.httpStatus ? ` · HTTP ${alert.httpStatus}` : ''}
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-3 rounded-xl border border-[var(--divider-subtle)] bg-[var(--surface-hover)] p-3.5 text-sm text-[var(--text-primary)]">
          <p className="leading-relaxed">{alert.message}</p>
          <div className="flex items-start gap-2 rounded-lg bg-[var(--sem-warn-bg)] px-3 py-2 text-xs text-[var(--sem-warn-fg)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {t('common.billingStopped', {
                rule: alert.matchedRule ?? t('common.billingRuleDefault'),
              })}
            </span>
          </div>
          {alert.rawSnippet && (
            <p className="break-words rounded-lg bg-[var(--surface-container)] px-3 py-2 font-mono text-xs text-[var(--text-secondary)] ring-1 ring-[var(--divider)]">
              {alert.rawSnippet}
            </p>
          )}
        </div>

        <p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">{alert.suggestion}</p>

        <div className="mt-5 flex flex-col gap-2.5 sm:flex-row">
          {alert.rechargeUrl ? (
            <a
              href={alert.rechargeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--accent-primary)] px-4 py-2.5 text-sm font-medium text-[var(--accent-on-primary)] transition hover:bg-[var(--accent-hover)]"
            >
              <ExternalLink className="h-4 w-4" />
              {t('common.billingOpenRecharge')}
            </a>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-4 py-2.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-base)]"
            >
              {t('common.billingNoRechargeUrl')}
            </button>
          )}

          <button
            type="button"
            onClick={onSwitchToFallback}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-container)] px-4 py-2.5 text-sm font-medium text-[var(--accent-primary)] transition hover:bg-[var(--surface-hover-strong)]"
          >
            <RefreshCw className="h-4 w-4" />
            {hasFallbackConfigured
              ? t('common.billingSwitchFallback')
              : t('common.billingConfigFallback')}
          </button>
        </div>
      </div>
    </div>
  );
}
