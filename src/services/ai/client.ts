import type { SlotConfig } from '../../db/types';
import { transportFetch, transportStreamText } from '../../platform/transport';
import { recordSlotUsage, type CycleUsageSummary } from './balance';
import {
  classifyAiError,
  formatAiErrorMessage,
  type ClassifiedAiError,
} from './errorGuard';
import { SLOT_METADATA } from './presets';

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessageInput {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContentPart[];
}

export interface ChatCompletionResult {
  ok: boolean;
  content?: string;
  usageSummary?: CycleUsageSummary;
  error?: ClassifiedAiError;
  aborted?: boolean;
  fellBackToNonStream?: boolean;
}

export interface ParsedSseChunk {
  done: boolean;
  contentDelta: string;
  thinking: boolean;
  usage?: { promptTokens?: number; completionTokens?: number };
  errorBodyText?: string;
}

/**
 * 解析单条 OpenAI 兼容 SSE `data:` 负载（支持 `[DONE]`、推理过程 `reasoning_content`、末尾 `usage` 与内嵌错误）。
 */
export function parseOpenAiSseChunk(dataPayload: string): ParsedSseChunk {
  const trimmed = dataPayload.trim();
  if (!trimmed) {
    return { done: false, contentDelta: '', thinking: false };
  }
  if (trimmed === '[DONE]') {
    return { done: true, contentDelta: '', thinking: false };
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: unknown;
      choices?: Array<{
        delta?: { content?: unknown; reasoning_content?: unknown };
        message?: { content?: unknown };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    if (parsed.error) {
      return {
        done: true,
        contentDelta: '',
        thinking: false,
        errorBodyText: trimmed,
      };
    }
    const choice = parsed.choices?.[0];
    let contentDelta = '';
    if (typeof choice?.delta?.content === 'string') {
      contentDelta = choice.delta.content;
    } else if (Array.isArray(choice?.delta?.content)) {
      contentDelta = choice.delta.content
        .map((part) => (typeof part === 'string' ? part : String((part as { text?: unknown })?.text ?? '')))
        .join('');
    } else if (typeof choice?.message?.content === 'string') {
      contentDelta = choice.message.content;
    }
    const thinking =
      typeof choice?.delta?.reasoning_content === 'string' &&
      choice.delta.reasoning_content.length > 0;
    const usage =
      parsed.usage &&
      (typeof parsed.usage.prompt_tokens === 'number' ||
        typeof parsed.usage.completion_tokens === 'number')
        ? {
            promptTokens: parsed.usage.prompt_tokens,
            completionTokens: parsed.usage.completion_tokens,
          }
        : undefined;
    return { done: false, contentDelta, thinking, usage };
  } catch {
    return { done: false, contentDelta: '', thinking: false };
  }
}

function isStreamUnsupportedError(status?: number, bodyText = ''): boolean {
  if (status !== 400) return false;
  const lower = bodyText.toLowerCase();
  return (
    (lower.includes('stream') &&
      (lower.includes('unsupported') ||
        lower.includes('not support') ||
        lower.includes('invalid') ||
        lower.includes('does not support'))) ||
    bodyText.includes('不支持流式')
  );
}

export function buildChatCompletionsUrl(baseUrl: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  if (/\/chat\/completions$/i.test(cleaned)) return cleaned;
  return `${cleaned}/chat/completions`;
}

function estimateTokensFromText(text: string): number {
  return Math.max(1, Math.ceil(text.length / 2.2));
}

function estimatePromptTokens(messages: ChatMessageInput[]): number {
  let chars = 0;
  let imageCount = 0;
  for (const msg of messages) {
    if (typeof msg.content === 'string') {
      chars += msg.content.length;
    } else {
      for (const part of msg.content) {
        if (part.type === 'text') chars += part.text.length;
        if (part.type === 'image_url') imageCount += 1;
      }
    }
  }
  return estimateTokensFromText('x'.repeat(chars)) + imageCount * 765;
}

/**
 * 统一 OpenAI 兼容格式请求（单次执行，绝不对欠费报错自动重试）
 */
export async function callChatCompletion(params: {
  config: SlotConfig;
  messages: ChatMessageInput[];
  temperature?: number;
  maxTokens?: number;
}): Promise<ChatCompletionResult> {
  const { config, messages, temperature = 0.3, maxTokens } = params;

  if (!config.baseUrl.trim() || !config.apiKey.trim() || !config.model.trim()) {
    return {
      ok: false,
      error: {
        kind: 'model_error',
        shouldRetry: false,
        slotId: config.slotId,
        presetId: config.presetId,
        providerName: '当前槽位',
        title: '模型配置还没填完整',
        message: '请先在「模型与 Key 设置」里补全 Base URL、API Key 和模型名称。',
        suggestion: '点击左侧或底部导航进入设置页配置后即可使用。',
        rechargeUrl: config.rechargeUrl,
      },
    };
  }

  const endpoint = buildChatCompletionsUrl(config.baseUrl);
  const payload: Record<string, unknown> = {
    model: config.model.trim(),
    messages,
    temperature,
    stream: false,
  };
  if (typeof maxTokens === 'number') {
    payload.max_tokens = maxTokens;
  }

  try {
    const response = await transportFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify(payload),
      timeoutMs: 60000,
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

    const parsed = JSON.parse(bodyText) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const content = parsed.choices?.[0]?.message?.content ?? '';
    const hasExactUsage =
      typeof parsed.usage?.prompt_tokens === 'number' ||
      typeof parsed.usage?.completion_tokens === 'number';
    const promptTokens = hasExactUsage
      ? Number(parsed.usage?.prompt_tokens ?? 0)
      : estimatePromptTokens(messages);
    const completionTokens = hasExactUsage
      ? Number(parsed.usage?.completion_tokens ?? 0)
      : estimateTokensFromText(content);

    const usageSummary = await recordSlotUsage({
      config,
      promptTokens,
      completionTokens,
      isEstimatedTokens: !hasExactUsage,
    });

    return {
      ok: true,
      content,
      usageSummary,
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

/**
 * 统一 OpenAI 兼容 SSE 流式请求：
 * - 发送 `stream: true`（绝不强制添加 `stream_options`，避免智谱等平台 HTTP 400 拒收）
 * - 支持实时 token / thinking 回调与 AbortSignal 主动中断
 * - 若遇不支持流式的接口（或返回普通 JSON）自动静默回退到非流式并正常记账
 * - 对欠费/鉴权/限流错误严格零重试
 */
export async function callChatCompletionStream(params: {
  config: SlotConfig;
  messages: ChatMessageInput[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  onToken?: (delta: string, fullText: string) => void;
  onThinking?: () => void;
}): Promise<ChatCompletionResult> {
  const {
    config,
    messages,
    temperature = 0.3,
    maxTokens,
    signal,
    onToken,
    onThinking,
  } = params;

  if (!config.baseUrl.trim() || !config.apiKey.trim() || !config.model.trim()) {
    return {
      ok: false,
      error: {
        kind: 'model_error',
        shouldRetry: false,
        slotId: config.slotId,
        presetId: config.presetId,
        providerName: '当前槽位',
        title: '模型配置还没填完整',
        message: '请先在「模型与 Key 设置」里补全 Base URL、API Key 和模型名称。',
        suggestion: '点击左侧或底部导航进入设置页配置后即可使用。',
        rechargeUrl: config.rechargeUrl,
      },
    };
  }

  const endpoint = buildChatCompletionsUrl(config.baseUrl);
  const payload: Record<string, unknown> = {
    model: config.model.trim(),
    messages,
    temperature,
    stream: true,
  };
  if (typeof maxTokens === 'number') {
    payload.max_tokens = maxTokens;
  }

  let accumulated = '';
  let exactUsage: { promptTokens?: number; completionTokens?: number } | undefined;
  let inlineErrorBody: string | undefined;

  const streamRes = await transportStreamText(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey.trim()}`,
    },
    body: JSON.stringify(payload),
    timeoutMs: 180000,
    signal,
    onDataLine: (dataPayload) => {
      const chunk = parseOpenAiSseChunk(dataPayload);
      if (chunk.errorBodyText) {
        inlineErrorBody = chunk.errorBodyText;
        return;
      }
      if (chunk.usage) {
        exactUsage = chunk.usage;
      }
      if (chunk.thinking) {
        onThinking?.();
      }
      if (chunk.contentDelta) {
        accumulated += chunk.contentDelta;
        onToken?.(chunk.contentDelta, accumulated);
      }
    },
  });

  // 1) 用户主动点击「停止生成」：已出字则照常记账并保留半截结果
  if (streamRes.aborted || signal?.aborted) {
    if (accumulated.trim().length > 0) {
      const usageSummary = await recordSlotUsage({
        config,
        promptTokens: exactUsage?.promptTokens ?? estimatePromptTokens(messages),
        completionTokens: exactUsage?.completionTokens ?? estimateTokensFromText(accumulated),
        isEstimatedTokens: !exactUsage,
      });
      return {
        ok: true,
        content: accumulated,
        aborted: true,
        usageSummary,
      };
    }
    return { ok: false, aborted: true };
  }

  // 2) 非 2xx 响应：仅对明确提示不支持 stream 且非欠费的 HTTP 400 静默回退
  if (!streamRes.ok && streamRes.status !== undefined) {
    const classified = classifyAiError({
      status: streamRes.status,
      bodyText: streamRes.bodyText,
      slotId: config.slotId,
      presetId: config.presetId,
      rechargeUrl: config.rechargeUrl,
    });
    if (
      classified.kind !== 'billing_exhausted' &&
      isStreamUnsupportedError(streamRes.status, streamRes.bodyText)
    ) {
      const fallback = await callChatCompletion({ config, messages, temperature, maxTokens });
      if (fallback.ok && fallback.content) onToken?.(fallback.content, fallback.content);
      return { ...fallback, fellBackToNonStream: true };
    }
    return { ok: false, error: classified };
  }

  // 3) 流内嵌错误（如中途欠费或超限）
  if (inlineErrorBody) {
    return {
      ok: false,
      error: classifyAiError({
        status: 400,
        bodyText: inlineErrorBody,
        slotId: config.slotId,
        presetId: config.presetId,
        rechargeUrl: config.rechargeUrl,
      }),
    };
  }

  // 4) 服务商以普通 JSON 返回（未走 SSE）
  if (streamRes.ok && streamRes.nonStreamBodyText !== undefined) {
    try {
      const parsed = JSON.parse(streamRes.nonStreamBodyText) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = parsed.choices?.[0]?.message?.content ?? '';
      const hasExactUsage =
        typeof parsed.usage?.prompt_tokens === 'number' ||
        typeof parsed.usage?.completion_tokens === 'number';
      const usageSummary = await recordSlotUsage({
        config,
        promptTokens: hasExactUsage
          ? Number(parsed.usage?.prompt_tokens ?? 0)
          : estimatePromptTokens(messages),
        completionTokens: hasExactUsage
          ? Number(parsed.usage?.completion_tokens ?? 0)
          : estimateTokensFromText(content),
        isEstimatedTokens: !hasExactUsage,
      });
      if (content) onToken?.(content, content);
      return { ok: true, content, usageSummary, fellBackToNonStream: true };
    } catch {
      const fallback = await callChatCompletion({ config, messages, temperature, maxTokens });
      if (fallback.ok && fallback.content) onToken?.(fallback.content, fallback.content);
      return { ...fallback, fellBackToNonStream: true };
    }
  }

  // 5) 流式网络异常或空响应：除 CORS 外自动静默回退到非流式（零重复扣费前确保无已输出文字）
  if (!streamRes.ok) {
    const classified = classifyAiError({
      error: streamRes.error,
      slotId: config.slotId,
      presetId: config.presetId,
      rechargeUrl: config.rechargeUrl,
    });
    if (classified.kind === 'cors_or_network') {
      return { ok: false, error: classified };
    }
    if (accumulated.trim().length > 0) {
      const usageSummary = await recordSlotUsage({
        config,
        promptTokens: exactUsage?.promptTokens ?? estimatePromptTokens(messages),
        completionTokens: exactUsage?.completionTokens ?? estimateTokensFromText(accumulated),
        isEstimatedTokens: !exactUsage,
      });
      return { ok: true, content: accumulated, usageSummary };
    }
    const fallback = await callChatCompletion({ config, messages, temperature, maxTokens });
    if (fallback.ok && fallback.content) onToken?.(fallback.content, fallback.content);
    return { ...fallback, fellBackToNonStream: true };
  }

  if (!accumulated.trim()) {
    const fallback = await callChatCompletion({ config, messages, temperature, maxTokens });
    if (fallback.ok && fallback.content) onToken?.(fallback.content, fallback.content);
    return { ...fallback, fellBackToNonStream: true };
  }

  const hasExactUsage =
    exactUsage !== undefined &&
    (typeof exactUsage.promptTokens === 'number' ||
      typeof exactUsage.completionTokens === 'number');
  const usageSummary = await recordSlotUsage({
    config,
    promptTokens: hasExactUsage
      ? Number(exactUsage?.promptTokens ?? 0)
      : estimatePromptTokens(messages),
    completionTokens: hasExactUsage
      ? Number(exactUsage?.completionTokens ?? 0)
      : estimateTokensFromText(accumulated),
    isEstimatedTokens: !hasExactUsage,
  });

  return {
    ok: true,
    content: accumulated,
    usageSummary,
  };
}

export interface SlotTestResult {
  ok: boolean;
  mode: 'chat_probe' | 'validate_only';
  latencyMs?: number;
  message: string;
  error?: ClassifiedAiError;
}

/**
 * 语音转写槽位（Slot 3）专用本地配置格式校验：
 * 绝不发送文字聊天探测请求，避免接口类型不匹配误报。
 */
export function validateTranscribeConfig(config: SlotConfig): SlotTestResult {
  const baseUrl = config.baseUrl.trim();
  const apiKey = config.apiKey.trim();
  const model = config.model.trim();

  if (!baseUrl) {
    return {
      ok: false,
      mode: 'validate_only',
      message: '请填写 Base URL（例如 https://api.siliconflow.cn/v1）。',
    };
  }
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('protocol');
    }
  } catch {
    return {
      ok: false,
      mode: 'validate_only',
      message: 'Base URL 格式不正确，请以 https:// 开头。',
    };
  }
  if (!apiKey) {
    return {
      ok: false,
      mode: 'validate_only',
      message: '请填写 API Key（仅保存于本地浏览器，不会上传）。',
    };
  }
  if (!model) {
    return {
      ok: false,
      mode: 'validate_only',
      message: '请填写语音转写模型名称（如 FunAudioLLM/SenseVoiceSmall 或 gpt-4o-mini-transcribe）。',
    };
  }

  return {
    ok: true,
    mode: 'validate_only',
    message: `格式校验通过！已本地保存「${model}」。${SLOT_METADATA.transcribe.statusNote ?? '语音接口将在 V3 正式启用并支持音频实测'}。`,
  };
}

/**
 * 测试连接：
 * - 语音转写槽位只做本地格式校验
 * - 其余 3 个槽位发送极小 Token 的聊天探测请求
 */
export async function testSlotConnection(config: SlotConfig): Promise<SlotTestResult> {
  if (config.slotId === 'transcribe') {
    return validateTranscribeConfig(config);
  }

  const startedAt = Date.now();
  const result = await callChatCompletion({
    config,
    messages: [{ role: 'user', content: '回复OK' }],
    maxTokens: 8,
    temperature: 0,
  });
  const latencyMs = Date.now() - startedAt;

  if (!result.ok) {
    return {
      ok: false,
      mode: 'chat_probe',
      latencyMs,
      message: formatAiErrorMessage(result.error, '连接测试未通过'),
      error: result.error,
    };
  }

  return {
    ok: true,
    mode: 'chat_probe',
    latencyMs,
    message: `连接畅通！耗时 ${latencyMs} ms，模型已正常响应。`,
  };
}
