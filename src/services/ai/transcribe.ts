import type { SlotConfig } from '../../db/types';
import { transportFetch } from '../../platform/transport';
import { recordAudioTranscribeUsage, type CycleUsageSummary } from './balance';
import { validateTranscribeConfig, type SlotTestResult } from './client';
import {
  classifyAiError,
  formatAiErrorMessage,
  type ClassifiedAiError,
} from './errorGuard';

export const MAX_RECOMMENDED_AUDIO_MB = 25;

export const SUPPORTED_AUDIO_ACCEPT =
  '.mp3,.m4a,.wav,.ogg,.webm,.flac,.aac,.mp4,audio/*';

/**
 * 规范化 OpenAI 兼容音频转写地址（兼容末尾有无斜杠、有无 /v1）
 */
export function buildTranscriptionsUrl(baseUrl: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  if (/\/audio\/transcriptions$/i.test(cleaned)) return cleaned;
  if (/\/v\d+$/i.test(cleaned)) return `${cleaned}/audio/transcriptions`;
  try {
    const parsed = new URL(cleaned);
    if (parsed.pathname === '' || parsed.pathname === '/') {
      return `${cleaned}/v1/audio/transcriptions`;
    }
  } catch {
    // 忽略非标准 URL，走默认拼接
  }
  return `${cleaned}/audio/transcriptions`;
}

/**
 * 确保上传文件名后缀与实际 MIME 类型一致（如 MediaRecorder 录制的 webm/mp4），
 * 减少服务端因后缀与编码不匹配拒收的问题。
 */
export function normalizeAudioFileName(
  originalName: string,
  mimeType = '',
): string {
  const safeBase =
    (originalName || 'recording')
      .replace(/\.[^.]+$/, '')
      .replace(/[^\w\u4e00-\u9fa5-]+/g, '_')
      .slice(0, 48) || 'recording';

  const mime = mimeType.toLowerCase();
  let ext = '';
  if (mime.includes('webm')) ext = '.webm';
  else if (mime.includes('mp4')) ext = '.mp4';
  else if (mime.includes('x-m4a') || mime.includes('m4a')) ext = '.m4a';
  else if (mime.includes('mpeg') || mime.includes('mp3')) ext = '.mp3';
  else if (mime.includes('wav')) ext = '.wav';
  else if (mime.includes('ogg')) ext = '.ogg';
  else if (mime.includes('flac')) ext = '.flac';
  else if (mime.includes('aac')) ext = '.aac';

  if (!ext) {
    const dot = originalName.lastIndexOf('.');
    ext = dot >= 0 ? originalName.slice(dot).toLowerCase() : '.webm';
  }
  return `${safeBase}${ext}`;
}

/**
 * 合成一段合法的 16-bit PCM 单声道静音 WAV 测试音（约 32KB），
 * 供「设置页 → 语音转写槽位」实测接口连通性，零外部文件依赖。
 */
export function createSilentWavBlob(durationSec = 1, sampleRate = 16000): Blob {
  const numSamples = Math.max(1600, Math.round(durationSec * sampleRate));
  const dataBytes = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  return new Blob([buf], { type: 'audio/wav' });
}

export interface AudioTranscribeResult {
  ok: boolean;
  text?: string;
  emptyTranscript?: boolean;
  usageSummary?: CycleUsageSummary;
  error?: ClassifiedAiError;
}

/**
 * 调用 OpenAI 兼容的音频转写接口 POST {baseUrl}/audio/transcriptions：
 * - 严格使用 FormData，绝不手动设置 Content-Type 头（由浏览器自动生成 boundary）
 * - 完整接入欠费不重试拦截与 CORS 提示
 * - 对裸 .aac / 格式不兼容报错追加大白话转换建议
 */
export async function transcribeAudioFile(params: {
  config: SlotConfig;
  file: Blob;
  fileName: string;
  durationSec?: number;
  language?: string;
  prompt?: string;
  signal?: AbortSignal;
}): Promise<AudioTranscribeResult> {
  const { config, file, fileName, durationSec, language, prompt, signal } = params;

  const validated = validateTranscribeConfig(config);
  if (!validated.ok) {
    return {
      ok: false,
      error: {
        kind: 'model_error',
        shouldRetry: false,
        slotId: config.slotId,
        presetId: config.presetId,
        providerName: '语音转写槽位',
        title: '语音转写配置未填完整',
        message: validated.message,
        suggestion: '请先到「模型与 Key 设置 → 语音转写」补全后再试。',
        rechargeUrl: config.rechargeUrl,
      },
    };
  }

  const endpoint = buildTranscriptionsUrl(config.baseUrl);
  const normalizedName = normalizeAudioFileName(fileName, file.type);

  const formData = new FormData();
  formData.append('file', file, normalizedName);
  formData.append('model', config.model.trim());
  if (language?.trim()) formData.append('language', language.trim());
  if (prompt?.trim()) formData.append('prompt', prompt.trim());

  try {
    // 重要：只传递 Authorization，绝不手写 Content-Type，交由浏览器自动生成 multipart boundary
    const response = await transportFetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: formData,
      timeoutMs: 180000,
      signal,
    });

    const bodyText = await response.text();
    if (!response.ok) {
      const classified = classifyAiError({
        status: response.status,
        bodyText,
        slotId: config.slotId,
        presetId: config.presetId,
        rechargeUrl: config.rechargeUrl,
      });

      const isFormatError =
        normalizedName.endsWith('.aac') ||
        response.status === 415 ||
        /audio|format|codec|unsupported|aac|decode|invalid file/i.test(bodyText);

      if (isFormatError && classified.kind !== 'billing_exhausted') {
        classified.suggestion =
          '部分语音服务商对裸 .aac 或特殊编码支持不一，建议先用剪映/格式工厂/系统工具转为 .m4a、.mp3 或 .wav 后再重新导入。';
      }

      return { ok: false, error: classified };
    }

    let transcript = '';
    try {
      const json = JSON.parse(bodyText) as { text?: unknown };
      transcript = typeof json.text === 'string' ? json.text : '';
    } catch {
      transcript = bodyText.trim();
    }

    const usageSummary = await recordAudioTranscribeUsage({
      config,
      durationSec,
      outputTextChars: transcript.length,
    });

    return {
      ok: true,
      text: transcript,
      emptyTranscript: transcript.trim().length === 0,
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
 * 语音转写槽位真实接口连通测试：发送 1 秒静音 WAV，
 * 只要 HTTP 200 即判定连通正常（静音未识别出文字属正常现象，绝不误报失败）。
 */
export async function testTranscribeAudioConnection(
  config: SlotConfig,
): Promise<SlotTestResult> {
  const formatCheck = validateTranscribeConfig(config);
  if (!formatCheck.ok) {
    return formatCheck;
  }

  const startedAt = Date.now();
  const silentWav = createSilentWavBlob(1, 16000);
  const res = await transcribeAudioFile({
    config,
    file: silentWav,
    fileName: 'silence-test.wav',
    durationSec: 1,
  });
  const latencyMs = Date.now() - startedAt;

  if (!res.ok) {
    return {
      ok: false,
      mode: 'chat_probe',
      latencyMs,
      message: formatAiErrorMessage(res.error, '语音接口实测未通过'),
      error: res.error,
    };
  }

  return {
    ok: true,
    mode: 'chat_probe',
    latencyMs,
    message: res.emptyTranscript
      ? `接口连通正常！（耗时 ${latencyMs} ms，1 秒静音测试音返回 HTTP 200，未识别出文字属正常现象）`
      : `接口连通正常！（耗时 ${latencyMs} ms，模型已响应）`,
  };
}

/**
 * 按优先级选取已配置好的文本大模型槽位（深度复盘 → 拍题识图 → 备用兜底）
 */
export function resolveAvailableTextSlot(configs: SlotConfig[]): SlotConfig | null {
  const order: SlotConfig['slotId'][] = ['review', 'vision', 'fallback'];
  for (const id of order) {
    const found = configs.find((c) => c.slotId === id);
    if (found && found.baseUrl.trim() && found.apiKey.trim() && found.model.trim()) {
      return found;
    }
  }
  return null;
}
