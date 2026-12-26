import { FlaskConical, RotateCcw } from 'lucide-react';
import { classifyAiError, type ClassifiedAiError } from '../../services/ai/errorGuard';
import type { BalanceBannerItem } from '../../components/BalanceWarningBanner';
import { useI18n } from '../../i18n';

interface SimulationPanelProps {
  onSimulateError: (error: ClassifiedAiError) => void;
  onSimulateBanner: (item: BalanceBannerItem) => void;
  onSimulateCors: () => void;
  onClearSimulations: () => void;
}

export function SimulationPanel({
  onSimulateError,
  onSimulateBanner,
  onSimulateCors,
  onClearSimulations,
}: SimulationPanelProps) {
  const { t } = useI18n();
  const trigger402 = () => {
    onSimulateError(
      classifyAiError({
        status: 402,
        bodyText: JSON.stringify({
          error: { message: 'Insufficient Balance (simulated HTTP 402)' },
        }),
        slotId: 'vision',
        presetId: 'deepseek',
      }),
    );
  };

  const triggerOpenAi429 = () => {
    onSimulateError(
      classifyAiError({
        status: 429,
        bodyText: JSON.stringify({
          error: {
            code: 'credit_balance_exhausted',
            message: 'You exceeded your current quota (simulated OpenAI 429).',
          },
        }),
        slotId: 'vision',
        presetId: 'openrouter',
      }),
    );
  };

  const triggerAnthropic400 = () => {
    onSimulateError(
      classifyAiError({
        status: 400,
        bodyText: JSON.stringify({
          error: {
            type: 'invalid_request_error',
            message: 'Your credit balance is too low to access the Anthropic API.',
          },
        }),
        slotId: 'review',
        presetId: 'custom',
        rechargeUrl: 'https://console.anthropic.com/settings/billing',
      }),
    );
  };

  const triggerGemini429 = () => {
    onSimulateError(
      classifyAiError({
        status: 429,
        bodyText: JSON.stringify({
          error: {
            status: 'RESOURCE_EXHAUSTED',
            message: 'Quota exceeded for quota metric. Please check your billing account.',
          },
        }),
        slotId: 'vision',
        presetId: 'custom',
        rechargeUrl: 'https://aistudio.google.com/billing',
      }),
    );
  };

  return (
    <details className="rounded-2xl border border-dashed border-[var(--accent-primary)]/25 bg-[var(--surface-container)] p-4">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-[var(--accent-on-container)]">
        <span className="inline-flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-[var(--accent-primary)]" />
          {t('sim.summary')}
        </span>
        <span className="text-xs font-normal text-[var(--text-secondary)]">{t('sim.expand')}</span>
      </summary>

      <p className="mt-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
        {t('sim.desc')}
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={trigger402}
          className="rounded-lg border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-danger-fg)] hover:bg-[#FEE2E2]"
        >
          {t('sim.btn402')}
        </button>
        <button
          type="button"
          onClick={triggerOpenAi429}
          className="rounded-lg border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-danger-fg)] hover:bg-[#FEE2E2]"
        >
          {t('sim.btn429')}
        </button>
        <button
          type="button"
          onClick={triggerAnthropic400}
          className="rounded-lg border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-danger-fg)] hover:bg-[#FEE2E2]"
        >
          {t('sim.btn400')}
        </button>
        <button
          type="button"
          onClick={triggerGemini429}
          className="rounded-lg border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-danger-fg)] hover:bg-[#FEE2E2]"
        >
          {t('sim.btnGemini')}
        </button>
        <button
          type="button"
          onClick={() =>
            onSimulateBanner({
              id: 'sim-tier1',
              tier: 'active_low',
              slotTitle: t('sim.tier1Slot'),
              text: t('sim.tier1Text'),
              isSimulated: true,
            })
          }
          className="rounded-lg border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-warn-fg)] hover:bg-[#FDECC8]"
        >
          {t('sim.btnTier1')}
        </button>
        <button
          type="button"
          onClick={() =>
            onSimulateBanner({
              id: 'sim-tier2',
              tier: 'estimate_80',
              slotTitle: t('sim.tier2Slot'),
              text: t('sim.tier2Text'),
              isSimulated: true,
            })
          }
          className="rounded-lg border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-warn-fg)] hover:bg-[#FDECC8]"
        >
          {t('sim.btnTier2')}
        </button>
        <button
          type="button"
          onClick={onSimulateCors}
          className="rounded-lg border border-[var(--accent-primary)]/25 bg-[var(--accent-container)]/45 px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--accent-container)]"
        >
          {t('sim.btnCors')}
        </button>
        <button
          type="button"
          onClick={onClearSimulations}
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[#EFECE2]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t('sim.btnClear')}
        </button>
      </div>
    </details>
  );
}
