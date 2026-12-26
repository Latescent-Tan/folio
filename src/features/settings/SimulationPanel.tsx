import { FlaskConical, RotateCcw } from 'lucide-react';
import { classifyAiError, type ClassifiedAiError } from '../../services/ai/errorGuard';
import type { BalanceBannerItem } from '../../components/BalanceWarningBanner';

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
          验收自检 · 模拟报警演示（无需填写任何真实 API Key）
        </span>
        <span className="text-xs font-normal text-[var(--text-secondary)]">点击展开</span>
      </summary>

      <p className="mt-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
        你可以直接点击下方按钮，验证三层余额查询、80% 预算提醒、4 种主流欠费报错拦截弹窗，以及 CORS 跨域大白话说明卡。所有操作均为本地模拟，不会发出网络请求。
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={trigger402}
          className="rounded-lg border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-danger-fg)] hover:bg-[#FEE2E2]"
        >
          模拟 HTTP 402 弹窗
        </button>
        <button
          type="button"
          onClick={triggerOpenAi429}
          className="rounded-lg border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-danger-fg)] hover:bg-[#FEE2E2]"
        >
          模拟 OpenAI 429 欠费
        </button>
        <button
          type="button"
          onClick={triggerAnthropic400}
          className="rounded-lg border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-danger-fg)] hover:bg-[#FEE2E2]"
        >
          模拟 Anthropic 400 低余额
        </button>
        <button
          type="button"
          onClick={triggerGemini429}
          className="rounded-lg border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-danger-fg)] hover:bg-[#FEE2E2]"
        >
          模拟 Gemini 429 Billing
        </button>
        <button
          type="button"
          onClick={() =>
            onSimulateBanner({
              id: 'sim-tier1',
              tier: 'active_low',
              slotTitle: '深度复盘模型（DeepSeek）',
              text: '当前可用余额 ¥1.80，已低于你设置的警戒线 ¥5.00，记得及时充值。',
              isSimulated: true,
            })
          }
          className="rounded-lg border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-warn-fg)] hover:bg-[#FDECC8]"
        >
          模拟 Tier 1 低余额横幅
        </button>
        <button
          type="button"
          onClick={() =>
            onSimulateBanner({
              id: 'sim-tier2',
              tier: 'estimate_80',
              slotTitle: '拍题识图模型（OpenRouter）',
              text: '本周期本地估算已用 $8.40 / 预算 $10.00（84%），已超过 80% 提醒线。',
              isSimulated: true,
            })
          }
          className="rounded-lg border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-1.5 text-xs font-medium text-[var(--sem-warn-fg)] hover:bg-[#FDECC8]"
        >
          模拟 Tier 2 达 80% 提醒
        </button>
        <button
          type="button"
          onClick={onSimulateCors}
          className="rounded-lg border border-[var(--accent-primary)]/25 bg-[var(--accent-container)]/45 px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--accent-container)]"
        >
          模拟 CORS 跨域说明卡
        </button>
        <button
          type="button"
          onClick={onClearSimulations}
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[#EFECE2]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          清除模拟状态
        </button>
      </div>
    </details>
  );
}
