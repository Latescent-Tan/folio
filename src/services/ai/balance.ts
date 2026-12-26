import { db } from '../../db/database';
import type { PresetId, SlotConfig, SlotId } from '../../db/types';
import { transportFetch } from '../../platform/transport';
import { classifyAiError, type ClassifiedAiError } from './errorGuard';

export function supportsActiveBalanceQuery(presetId: PresetId): boolean {
  return presetId === 'deepseek' || presetId === 'kimi_cn' || presetId === 'kimi_global';
}

/**
 * 规范化主动精查余额 URL：
 * - DeepSeek 官方查余额地址：GET /user/balance（不带 /v1）
 * - Kimi（国内/国际）官方查余额地址：GET /v1/users/me/balance
 */
export function buildBalanceUrl(presetId: PresetId, baseUrl: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '');
  if (presetId === 'deepseek') {
    const withoutV1 = cleaned.replace(/\/v1$/i, '');
    return `${withoutV1 || 'https://api.deepseek.com'}/user/balance`;
  }
  if (presetId === 'kimi_cn' || presetId === 'kimi_global') {
    const withV1 = /\/v1$/i.test(cleaned) ? cleaned : `${cleaned}/v1`;
    return `${withV1}/users/me/balance`;
  }
  return '';
}

export interface ActiveBalanceResult {
  ok: boolean;
  amount?: number;
  currency?: string;
  note?: string;
  isBelowThreshold?: boolean;
  checkedAt?: number;
  error?: ClassifiedAiError;
}

export async function fetchActiveBalance(config: SlotConfig): Promise<ActiveBalanceResult> {
  if (!supportsActiveBalanceQuery(config.presetId)) {
    return {
      ok: false,
      note: '当前服务商不支持普通 API Key 主动查余额，请使用本地估算记账。',
    };
  }
  if (!config.apiKey.trim()) {
    return {
      ok: false,
      note: '请先填写 API Key 后再刷新余额。',
    };
  }

  const url = buildBalanceUrl(config.presetId, config.baseUrl);
  try {
    const response = await transportFetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.apiKey.trim()}`,
        Accept: 'application/json',
      },
      timeoutMs: 15000,
    });

    const bodyText = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        error: classifyAiError({
          status: response.status,
          bodyText,
          slotId: config.slotId,
          presetId: config.presetId,
          rechargeUrl: config.rechargeUrl,
        }),
      };
    }

    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    let amount = 0;
    let currency = config.presetId === 'kimi_global' ? 'USD' : 'CNY';
    let note = '';

    if (config.presetId === 'deepseek') {
      const infos = parsed.balance_infos as Array<{
        currency?: string;
        total_balance?: string | number;
      }> | undefined;
      if (Array.isArray(infos) && infos.length > 0) {
        const preferred = infos.find((i) => i.currency === 'CNY') ?? infos[0];
        amount = Number(preferred.total_balance ?? 0);
        currency = String(preferred.currency ?? 'CNY');
      }
      if (parsed.is_available === false) {
        note = '官方返回账户暂不可用（可能已欠费或受限）';
      }
    } else {
      const data = (parsed.data as Record<string, unknown> | undefined) ?? parsed;
      const available = data.available_balance ?? data.cash_balance ?? 0;
      amount = Number(available);
      currency = config.presetId === 'kimi_global' ? 'USD' : 'CNY';
    }

    if (!Number.isFinite(amount)) amount = 0;
    const checkedAt = Date.now();
    await db.slotConfigs.update(config.slotId, {
      lastKnownBalance: { amount, currency, checkedAt, note: note || undefined },
      updatedAt: checkedAt,
    });

    return {
      ok: true,
      amount,
      currency,
      note: note || undefined,
      checkedAt,
      isBelowThreshold: amount < config.lowBalanceThreshold,
    };
  } catch (err) {
    return {
      ok: false,
      error: classifyAiError({
        error: err,
        slotId: config.slotId,
        presetId: config.presetId,
        rechargeUrl: config.rechargeUrl,
      }),
    };
  }
}

export interface CycleUsageSummary {
  spent: number;
  budgetLimit: number;
  currency: 'CNY' | 'USD';
  ratio: number;
  reached80Percent: boolean;
  totalTokens: number;
  callCount: number;
}

export function computeBudgetRatio(spent: number, budgetLimit: number): {
  ratio: number;
  reached80Percent: boolean;
} {
  if (!Number.isFinite(budgetLimit) || budgetLimit <= 0) {
    return { ratio: 0, reached80Percent: false };
  }
  const ratio = Math.max(0, spent / budgetLimit);
  return {
    ratio,
    reached80Percent: ratio >= 0.8,
  };
}

export function estimateCostFromTokens(
  promptTokens: number,
  completionTokens: number,
  inputPricePer1M: number,
  outputPricePer1M: number,
): number {
  const inputCost = (Math.max(0, promptTokens) / 1_000_000) * Math.max(0, inputPricePer1M);
  const outputCost =
    (Math.max(0, completionTokens) / 1_000_000) * Math.max(0, outputPricePer1M);
  return Number((inputCost + outputCost).toFixed(6));
}

export async function getSlotCycleUsage(config: SlotConfig): Promise<CycleUsageSummary> {
  const logs = await db.usageLogs
    .where('slotId')
    .equals(config.slotId)
    .filter((item) => item.createdAt >= (config.usageResetAt || 0))
    .toArray();

  const spent = logs.reduce((sum, item) => sum + (item.estimatedCost || 0), 0);
  const totalTokens = logs.reduce((sum, item) => sum + (item.totalTokens || 0), 0);
  const { ratio, reached80Percent } = computeBudgetRatio(spent, config.budgetLimit);

  return {
    spent: Number(spent.toFixed(4)),
    budgetLimit: config.budgetLimit,
    currency: config.budgetCurrency,
    ratio,
    reached80Percent,
    totalTokens,
    callCount: logs.length,
  };
}

export async function recordSlotUsage(params: {
  config: SlotConfig;
  promptTokens: number;
  completionTokens: number;
  isEstimatedTokens: boolean;
  usageNote?: string;
}): Promise<CycleUsageSummary> {
  const { config, isEstimatedTokens, usageNote } = params;
  const promptTokens = Number.isFinite(params.promptTokens)
    ? Math.max(0, Math.round(params.promptTokens))
    : 0;
  const completionTokens = Number.isFinite(params.completionTokens)
    ? Math.max(0, Math.round(params.completionTokens))
    : 0;
  const totalTokens = promptTokens + completionTokens;
  const estimatedCost = estimateCostFromTokens(
    promptTokens,
    completionTokens,
    config.inputPricePer1M,
    config.outputPricePer1M,
  );

  await db.usageLogs.add({
    slotId: config.slotId,
    presetId: config.presetId,
    model: config.model,
    promptTokens,
    completionTokens,
    totalTokens,
    estimatedCost: Number.isFinite(estimatedCost) ? estimatedCost : 0,
    currency: config.budgetCurrency,
    isEstimatedTokens,
    usageNote,
    createdAt: Date.now(),
  });

  return getSlotCycleUsage(config);
}

/**
 * 语音转写专用用量记账兜底：
 * 大多数音频转写端点不返回常规 Token 字段，按时长/输出文字做安全估算（绝不产生 NaN）。
 */
export async function recordAudioTranscribeUsage(params: {
  config: SlotConfig;
  durationSec?: number;
  outputTextChars?: number;
  usageNote?: string;
}): Promise<CycleUsageSummary> {
  const safeDuration =
    typeof params.durationSec === 'number' && Number.isFinite(params.durationSec)
      ? Math.max(0, params.durationSec)
      : 0;
  const safeChars =
    typeof params.outputTextChars === 'number' && Number.isFinite(params.outputTextChars)
      ? Math.max(0, params.outputTextChars)
      : 0;
  const estimatedInputTokens = safeDuration > 0 ? Math.max(1, Math.round(safeDuration * 25)) : 0;
  const estimatedOutputTokens = safeChars > 0 ? Math.max(1, Math.ceil(safeChars / 2.2)) : 0;

  return recordSlotUsage({
    config: params.config,
    promptTokens: estimatedInputTokens,
    completionTokens: estimatedOutputTokens,
    isEstimatedTokens: true,
    usageNote:
      params.usageNote ||
      (safeDuration > 0
        ? `音频接口未返回 Token 用量（已按约 ${Math.round(safeDuration)} 秒音频估算）`
        : '音频接口未返回常规 Token 用量（已做本地空值兜底）'),
  });
}

export async function resetSlotCycleUsage(slotId: SlotId): Promise<void> {
  await db.slotConfigs.update(slotId, {
    usageResetAt: Date.now(),
    updatedAt: Date.now(),
  });
}

export function formatCurrency(amount: number, currency: string): string {
  const symbol = currency === 'USD' ? '$' : '¥';
  if (!Number.isFinite(amount)) return `${symbol}0.00`;
  if (amount > 0 && amount < 0.01) return `${symbol}${amount.toFixed(4)}`;
  return `${symbol}${amount.toFixed(2)}`;
}
