import { Calculator, Loader2, RefreshCw, RotateCcw, Wallet } from 'lucide-react';
import type { SlotConfig } from '../../db/types';
import {
  buildBalanceUrl,
  formatCurrency,
  supportsActiveBalanceQuery,
  type CycleUsageSummary,
} from '../../services/ai/balance';
import { formatLocaleDate, useI18n } from '../../i18n';

interface SlotBalancePanelProps {
  config: SlotConfig;
  cycleUsage?: CycleUsageSummary;
  isRefreshing: boolean;
  refreshNotice: string;
  onUpdateField: <K extends keyof SlotConfig>(key: K, value: SlotConfig[K]) => void;
  onRefreshBalance: () => void;
  onResetCycle: () => void;
}

export function SlotBalancePanel({
  config,
  cycleUsage,
  isRefreshing,
  refreshNotice,
  onUpdateField,
  onRefreshBalance,
  onResetCycle,
}: SlotBalancePanelProps) {
  const { t, locale } = useI18n();
  const canActiveQuery = supportsActiveBalanceQuery(config.presetId);
  const balanceUrl = canActiveQuery ? buildBalanceUrl(config.presetId, config.baseUrl) : '';
  const spent = cycleUsage?.spent ?? 0;
  const pct = Math.min(100, Math.round((cycleUsage?.ratio ?? 0) * 100));
  const isWarning80 = Boolean(cycleUsage?.reached80Percent);

  if (canActiveQuery) {
    const known = config.lastKnownBalance;
    const isLow = known ? known.amount < config.lowBalanceThreshold : false;
    return (
      <div className="rounded-xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wallet className="h-4 w-4 text-[var(--accent-primary)]" />
            <h4 className="text-sm font-semibold text-[var(--accent-on-container)]">
              {t('balance.tier1Title')}
            </h4>
          </div>
          <button
            type="button"
            disabled={isRefreshing}
            onClick={onRefreshBalance}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            {isRefreshing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {t('balance.refreshBtn')}
          </button>
        </div>

        <p className="mt-1.5 break-all font-mono text-[11px] text-[#35544B]">
          {t('balance.endpointLabel', { url: balanceUrl })}
        </p>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-xl bg-[var(--surface-container)] p-3 ring-1 ring-[#E2ECE8]">
            <div className="text-xs text-[var(--text-secondary)]">
              {t('balance.lastKnownLabel')}
            </div>
            {known ? (
              <div className="mt-1 flex items-baseline gap-2">
                <span
                  className={`text-xl font-semibold ${
                    isLow ? 'text-[var(--sem-warn-fg)]' : 'text-[var(--text-primary)]'
                  }`}
                >
                  {formatCurrency(known.amount, known.currency)}
                </span>
                {isLow && (
                  <span className="rounded bg-[var(--sem-warn-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-warn-fg)] ring-1 ring-[#F2D29B]">
                    {t('balance.belowThreshold')}
                  </span>
                )}
              </div>
            ) : (
              <div className="mt-1 text-sm text-[var(--text-tertiary)]">
                {t('balance.notChecked')}
              </div>
            )}
            {known && (
              <div className="mt-1 text-[11px] text-[var(--text-tertiary)]">
                {t('balance.updatedAt', { time: formatLocaleDate(known.checkedAt, locale) })}
              </div>
            )}
          </div>

          <div className="rounded-xl bg-[var(--surface-container)] p-3 ring-1 ring-[#E2ECE8]">
            <label className="block text-xs text-[var(--text-secondary)]">
              {t('balance.thresholdLabel')}
            </label>
            <input
              type="number"
              min={0}
              step={0.5}
              value={config.lowBalanceThreshold}
              onChange={(e) =>
                onUpdateField('lowBalanceThreshold', Math.max(0, Number(e.target.value) || 0))
              }
              className="mt-1.5 w-full rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-sm focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
            />
          </div>
        </div>

        {refreshNotice && (
          <p className="mt-2.5 rounded-lg bg-[var(--surface-container)]/85 px-3 py-1.5 text-xs text-[#35544B] ring-1 ring-[#DCEAE4]">
            {refreshNotice}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Calculator className="h-4 w-4 text-[var(--accent-primary)]" />
          <h4 className="text-sm font-semibold text-[var(--text-primary)]">
            {t('balance.tier2Title')}
          </h4>
          <span className="rounded bg-[var(--sem-warn-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-warn-fg)] ring-1 ring-[#F2D29B]">
            {t('common.estimateDisclaimer')}
          </span>
        </div>
        <button
          type="button"
          onClick={onResetCycle}
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--divider)] bg-[var(--surface-container)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-base)]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t('balance.resetCycle')}
        </button>
      </div>

      <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
        {t('balance.tier2Desc')}
      </p>

      {/* 进度条 */}
      <div className="mt-3 rounded-xl bg-[var(--surface-container)] p-3 ring-1 ring-[var(--divider)]">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
          <span className="text-[var(--text-secondary)]">
            {t('balance.spentLabel')}
            <strong className={isWarning80 ? 'text-[var(--sem-warn-fg)]' : 'text-[var(--text-primary)]'}>
              {formatCurrency(spent, config.budgetCurrency)}
            </strong>
            {t('balance.budgetOf', {
              limit: formatCurrency(config.budgetLimit, config.budgetCurrency),
            })}
          </span>
          <span className={`font-semibold ${isWarning80 ? 'text-[var(--sem-warn-fg)]' : 'text-[var(--accent-primary)]'}`}>
            {pct}%{isWarning80 ? t('balance.reached80') : ''}
          </span>
        </div>
        <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[#EFECE2]">
          <div
            className={`h-full rounded-full transition-all ${
              isWarning80 ? 'bg-[#D97706]' : 'bg-[var(--accent-primary)]'
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>
        <div className="mt-1.5 text-[11px] text-[var(--text-tertiary)]">
          {t('balance.usageCalls', {
            calls: cycleUsage?.callCount ?? 0,
            tokens: (cycleUsage?.totalTokens ?? 0).toLocaleString(),
          })}
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <label className="block text-[11px] text-[var(--text-secondary)]">
            {t('balance.currencyLabel')}
          </label>
          <select
            value={config.budgetCurrency}
            onChange={(e) =>
              onUpdateField('budgetCurrency', e.target.value as 'CNY' | 'USD')
            }
            className="mt-1 w-full rounded-lg border border-[var(--divider)] bg-[var(--surface-container)] px-2 py-1.5 text-sm focus:border-[var(--accent-primary)] focus:outline-none"
          >
            <option value="CNY">CNY (¥)</option>
            <option value="USD">USD ($)</option>
          </select>
        </div>
        <div>
          <label className="block text-[11px] text-[var(--text-secondary)]">
            {t('balance.budgetLimitLabel')}
          </label>
          <input
            type="number"
            min={0}
            step={1}
            value={config.budgetLimit}
            onChange={(e) =>
              onUpdateField('budgetLimit', Math.max(0, Number(e.target.value) || 0))
            }
            className="mt-1 w-full rounded-lg border border-[var(--divider)] bg-[var(--surface-container)] px-2 py-1.5 text-sm focus:border-[var(--accent-primary)] focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-[11px] text-[var(--text-secondary)]">
            {t('balance.inputPriceLabel')}
          </label>
          <input
            type="number"
            min={0}
            step={0.1}
            value={config.inputPricePer1M}
            onChange={(e) =>
              onUpdateField('inputPricePer1M', Math.max(0, Number(e.target.value) || 0))
            }
            className="mt-1 w-full rounded-lg border border-[var(--divider)] bg-[var(--surface-container)] px-2 py-1.5 text-sm focus:border-[var(--accent-primary)] focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-[11px] text-[var(--text-secondary)]">
            {t('balance.outputPriceLabel')}
          </label>
          <input
            type="number"
            min={0}
            step={0.1}
            value={config.outputPricePer1M}
            onChange={(e) =>
              onUpdateField('outputPricePer1M', Math.max(0, Number(e.target.value) || 0))
            }
            className="mt-1 w-full rounded-lg border border-[var(--divider)] bg-[var(--surface-container)] px-2 py-1.5 text-sm focus:border-[var(--accent-primary)] focus:outline-none"
          />
        </div>
      </div>
    </div>
  );
}
