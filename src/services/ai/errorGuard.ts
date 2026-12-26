import type { PresetId, SlotId } from '../../db/types';
import { PROVIDER_PRESETS } from './presets';

export type AiErrorKind =
  | 'billing_exhausted'
  | 'cors_or_network'
  | 'auth_error'
  | 'model_error'
  | 'rate_limit'
  | 'timeout'
  | 'unknown';

export interface ClassifiedAiError {
  kind: AiErrorKind;
  /** 是否允许自动重试（欠费与余额不足严格为 false） */
  shouldRetry: boolean;
  slotId: SlotId;
  presetId: PresetId;
  providerName: string;
  httpStatus?: number;
  matchedRule?: string;
  title: string;
  message: string;
  suggestion: string;
  rechargeUrl: string;
  rawSnippet?: string;
}

export interface ClassifyAiErrorInput {
  status?: number;
  bodyText?: string;
  error?: unknown;
  slotId: SlotId;
  presetId: PresetId;
  rechargeUrl?: string;
}

export function detectBillingExhaustion(
  status?: number,
  bodyText = '',
): { matched: boolean; rule?: string } {
  const lower = bodyText.toLowerCase();

  // 1) 通用 HTTP 402 Payment Required
  if (status === 402) {
    return { matched: true, rule: 'HTTP 402（需要充值/账户额度不足）' };
  }

  // 2) OpenAI 风格 429 credit_balance_exhausted / insufficient_quota
  if (
    status === 429 &&
    (lower.includes('credit_balance_exhausted') ||
      lower.includes('insufficient_quota') ||
      lower.includes('billing_hard_limit_reached') ||
      lower.includes('exceeded your current quota'))
  ) {
    return { matched: true, rule: 'OpenAI 风格 429（credit_balance_exhausted / quota）' };
  }

  // 3) Anthropic 风格 400 低余额提示
  if (
    status === 400 &&
    (lower.includes('credit balance is too low') ||
      (lower.includes('credit balance') && lower.includes('low')) ||
      lower.includes('insufficient credit'))
  ) {
    return { matched: true, rule: 'Anthropic 风格 400（低余额提示）' };
  }

  // 4) Gemini 风格 429 带 billing 提示
  if (
    status === 429 &&
    (lower.includes('billing') ||
      lower.includes('billing_disabled') ||
      (lower.includes('resource_exhausted') && lower.includes('bill')))
  ) {
    return { matched: true, rule: 'Gemini 风格 429（billing 计费提示）' };
  }

  // 5) 显式余额不足中英文报错兜底（如 DeepSeek / Kimi / 中转站）
  if (
    lower.includes('余额不足') ||
    lower.includes('balance is insufficient') ||
    lower.includes('insufficient_balance') ||
    lower.includes('insufficient balance') ||
    lower.includes('credit_balance_exhausted')
  ) {
    return { matched: true, rule: '余额不足关键词拦截' };
  }

  return { matched: false };
}

function isLikelyCorsOrNetworkError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof TypeError) return true;
  if (typeof error === 'object' && 'name' in error) {
    const name = String((error as { name?: unknown }).name ?? '');
    if (name === 'TypeError') return true;
  }
  const msg = String((error as { message?: unknown }).message ?? error).toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed') ||
    msg.includes('cors')
  );
}

function normalizeAndTruncateDetail(text: string, maxLength: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength).trimEnd()}…`;
}

function normalizeCode(code: unknown): string {
  if (typeof code === 'string' || typeof code === 'number') {
    return String(code).trim();
  }
  return '';
}

function combineCodeAndMessage(code: string, message: string): string {
  if (code && message) {
    return message.includes(code) ? message : `[${code}] ${message}`;
  }
  if (message) return message;
  if (code) return `错误码 ${code}`;
  return '';
}

export function extractProviderErrorDetail(bodyText = '', maxLength = 180): string {
  const trimmed = bodyText.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: unknown; msg?: unknown; code?: unknown; type?: unknown } | string;
      message?: unknown;
      msg?: unknown;
      detail?: unknown;
      code?: unknown;
    };
    if (parsed.error && typeof parsed.error === 'object') {
      const code = normalizeCode(parsed.error.code);
      const rawMsg =
        typeof parsed.error.message === 'string'
          ? parsed.error.message
          : typeof parsed.error.msg === 'string'
            ? parsed.error.msg
            : '';
      const combined = combineCodeAndMessage(code, rawMsg.trim());
      if (combined) return normalizeAndTruncateDetail(combined, maxLength);
    }
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return normalizeAndTruncateDetail(parsed.error, maxLength);
    }
    const topCode = normalizeCode(parsed.code);
    const topMsg =
      typeof parsed.message === 'string'
        ? parsed.message
        : typeof parsed.msg === 'string'
          ? parsed.msg
          : typeof parsed.detail === 'string'
            ? parsed.detail
            : '';
    const topCombined = combineCodeAndMessage(topCode, topMsg.trim());
    if (topCombined) return normalizeAndTruncateDetail(topCombined, maxLength);
  } catch {
    // 非 JSON 文本直接截取
  }
  return normalizeAndTruncateDetail(trimmed, maxLength);
}

export function formatAiErrorMessage(
  error?: ClassifiedAiError,
  fallback = '请求未通过',
): string {
  if (!error) return fallback;
  const snippet = error.rawSnippet?.trim();
  if (snippet && !error.message.includes(snippet)) {
    return `${error.message}（服务商返回：${snippet}）`;
  }
  return error.message;
}

export function classifyAiError(input: ClassifyAiErrorInput): ClassifiedAiError {
  const preset = PROVIDER_PRESETS[input.presetId] ?? PROVIDER_PRESETS.custom;
  const providerName = preset.name;
  const rechargeUrl = input.rechargeUrl || preset.rechargeUrl || '';
  const bodyText = input.bodyText ?? '';
  const rawSnippet = extractProviderErrorDetail(bodyText);
  const detailSuffix = rawSnippet ? `：${rawSnippet}` : '。';

  // 优先检测超时
  if (
    input.error &&
    typeof input.error === 'object' &&
    'name' in input.error &&
    String((input.error as { name?: unknown }).name) === 'TimeoutError'
  ) {
    return {
      kind: 'timeout',
      shouldRetry: false,
      slotId: input.slotId,
      presetId: input.presetId,
      providerName,
      title: '请求等待超时',
      message: `连接 ${providerName} 响应太慢，已主动停止等待。`,
      suggestion: '可以检查网络状况、换用更快的模型，或切换至备用兜底模型再试。',
      rechargeUrl,
      rawSnippet: String((input.error as Error).message || ''),
    };
  }

  // 第三层：欠费/余额耗尽智能拦截（命中后绝不自动重试）
  const billingCheck = detectBillingExhaustion(input.status, bodyText);
  if (billingCheck.matched) {
    return {
      kind: 'billing_exhausted',
      shouldRetry: false,
      slotId: input.slotId,
      presetId: input.presetId,
      providerName,
      httpStatus: input.status,
      matchedRule: billingCheck.rule,
      title: '账户余额或额度已耗尽',
      message: `检测到 ${providerName} 返回余额不足/计费拦截信号，已立即停止自动重试，帮你守住钱包不乱扣费。`,
      suggestion: '你可以直接前往官方充值页补充额度，或先一键切换备用兜底模型继续学习。',
      rechargeUrl,
      rawSnippet,
    };
  }

  // 跨域（CORS）或网络阻断检测
  if (input.status === undefined && isLikelyCorsOrNetworkError(input.error)) {
    const offline =
      typeof navigator !== 'undefined' && navigator.onLine === false;
    return {
      kind: 'cors_or_network',
      shouldRetry: false,
      slotId: input.slotId,
      presetId: input.presetId,
      providerName,
      title: offline ? '当前设备似乎离线了' : '浏览器拦截了网页直连（疑似跨域 CORS）',
      message: offline
        ? '没有检测到可用网络连接，请确认 Wi-Fi 或移动数据已打开。'
        : `请求 ${providerName} 时被浏览器拦住。通常不是你 API Key 填错了，而是该平台接口没有开放网页直接访问权限（CORS 限制）。`,
      suggestion:
        '你可以先换用支持网页直连的服务商（如 OpenRouter / 部分中转端点），或查看设置页底部的「轻量无状态代理 / 后续 APK & EXE 原生直连」说明。',
      rechargeUrl,
      rawSnippet: input.error instanceof Error ? input.error.message : String(input.error ?? ''),
    };
  }

  // 鉴权失败
  if (input.status === 401 || input.status === 403) {
    return {
      kind: 'auth_error',
      shouldRetry: false,
      slotId: input.slotId,
      presetId: input.presetId,
      providerName,
      httpStatus: input.status,
      title: 'API Key 无效或没有访问权限',
      message: `${providerName} 拒绝了本次身份验证（HTTP ${input.status}）${detailSuffix}`,
      suggestion: '请回到「模型与 Key 设置」检查 Key 是否复制完整、有没有多余空格或是否已失效。',
      rechargeUrl,
      rawSnippet,
    };
  }

  // 普通频率限制（非欠费）
  if (input.status === 429) {
    return {
      kind: 'rate_limit',
      shouldRetry: false,
      slotId: input.slotId,
      presetId: input.presetId,
      providerName,
      httpStatus: 429,
      title: '请求太频繁，触发临时限流',
      message: `${providerName} 暂时限制了请求速度（HTTP 429），未发现明显欠费提示${detailSuffix}`,
      suggestion: '稍等 10～30 秒再试，或者切换到备用兜底模型。',
      rechargeUrl,
      rawSnippet,
    };
  }

  // 模型名或看图能力错误
  if (
    input.status === 404 ||
    bodyText.toLowerCase().includes('model_not_found') ||
    bodyText.toLowerCase().includes('does not exist') ||
    bodyText.toLowerCase().includes('image_url') ||
    bodyText.includes('模型不存在')
  ) {
    return {
      kind: 'model_error',
      shouldRetry: false,
      slotId: input.slotId,
      presetId: input.presetId,
      providerName,
      httpStatus: input.status,
      title: '模型名称有误或不支持看图',
      message: `${providerName} 无法按当前配置调用该模型（HTTP ${input.status ?? '未知'}）${detailSuffix}`,
      suggestion: '请确认模型名称拼写准确；如果是「拍题识图」槽位，请务必选用支持 Vision 看图的多模态模型。',
      rechargeUrl,
      rawSnippet,
    };
  }

  return {
    kind: 'unknown',
    shouldRetry: false,
    slotId: input.slotId,
    presetId: input.presetId,
    providerName,
    httpStatus: input.status,
    title: '请求未能完成',
    message: `调用 ${providerName} 时返回异常${input.status ? `（HTTP ${input.status}）` : ''}${detailSuffix}`,
    suggestion: '请核对 Base URL、模型名称与网络状态；若反复出现，可尝试切换到备用兜底模型。',
    rechargeUrl,
    rawSnippet,
  };
}
