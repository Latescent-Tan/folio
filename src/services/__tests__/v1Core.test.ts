import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import {
  classifyAiError,
  detectBillingExhaustion,
  extractProviderErrorDetail,
  formatAiErrorMessage,
} from '../ai/errorGuard';
import { buildBalanceUrl, computeBudgetRatio } from '../ai/balance';
import {
  callChatCompletionStream,
  parseOpenAiSseChunk,
  testSlotConnection,
  validateTranscribeConfig,
} from '../ai/client';
import {
  buildDeepReviewSystemPrompt,
  buildSolveSystemPrompt,
  extractMistakeCardMeta,
  stripStreamingMetaBlock,
} from '../ai/prompts';
import { normalizeMathDelimiters, safeUrlTransform } from '../../components/SafeMathMarkdown';
import { validateBackupPayload } from '../backup/backupService';
import type { SlotConfig } from '../../db/types';

describe('第三层欠费智能拦截与 CORS 识别', () => {
  it('识别 HTTP 402 并禁止自动重试', () => {
    const err = classifyAiError({
      status: 402,
      bodyText: '{"error":{"message":"Payment required"}}',
      slotId: 'vision',
      presetId: 'deepseek',
    });
    expect(err.kind).toBe('billing_exhausted');
    expect(err.shouldRetry).toBe(false);
    expect(err.rechargeUrl).toContain('deepseek.com');
  });

  it('识别 OpenAI 429 credit_balance_exhausted', () => {
    const err = classifyAiError({
      status: 429,
      bodyText: JSON.stringify({ error: { code: 'credit_balance_exhausted' } }),
      slotId: 'vision',
      presetId: 'openrouter',
    });
    expect(err.kind).toBe('billing_exhausted');
    expect(err.shouldRetry).toBe(false);
  });

  it('识别 Anthropic 400 低余额提示', () => {
    const check = detectBillingExhaustion(
      400,
      '{"error":{"message":"Your credit balance is too low to access the Anthropic API."}}',
    );
    expect(check.matched).toBe(true);
  });

  it('识别 Gemini 429 billing 提示', () => {
    const err = classifyAiError({
      status: 429,
      bodyText: '{"error":{"status":"RESOURCE_EXHAUSTED","message":"Please check your billing account."}}',
      slotId: 'vision',
      presetId: 'custom',
    });
    expect(err.kind).toBe('billing_exhausted');
    expect(err.shouldRetry).toBe(false);
  });

  it('识别浏览器 CORS / TypeError: Failed to fetch', () => {
    const err = classifyAiError({
      error: new TypeError('Failed to fetch'),
      slotId: 'vision',
      presetId: 'deepseek',
    });
    expect(err.kind).toBe('cors_or_network');
    expect(err.message).toContain('CORS');
  });

  it('提取智谱 BigModel HTTP 400 的 error.code 与 error.message 并拼入 message', () => {
    const err = classifyAiError({
      status: 400,
      bodyText: JSON.stringify({
        error: { code: '1211', message: '模型不存在，请检查模型代码。' },
      }),
      slotId: 'vision',
      presetId: 'custom',
    });
    expect(err.kind).toBe('model_error');
    expect(err.rawSnippet).toBe('[1211] 模型不存在，请检查模型代码。');
    expect(err.message).toContain('[1211] 模型不存在，请检查模型代码。');
  });

  it('HTTP 400 仅含 error.code 或顶层 message 时也能拼接到返回异常提示中', () => {
    const onlyCode = classifyAiError({
      status: 400,
      bodyText: JSON.stringify({ error: { code: 'invalid_parameter' } }),
      slotId: 'review',
      presetId: 'custom',
    });
    expect(onlyCode.kind).toBe('unknown');
    expect(onlyCode.message).toContain('返回异常（HTTP 400）：错误码 invalid_parameter');

    const topMsg = classifyAiError({
      status: 400,
      bodyText: JSON.stringify({ message: 'Unsupported temperature parameter' }),
      slotId: 'review',
      presetId: 'custom',
    });
    expect(topMsg.message).toContain('返回异常（HTTP 400）：Unsupported temperature parameter');
  });

  it('超过 180 字的超长报错响应会被截断并附加省略号', () => {
    const longText = `param error ${'x'.repeat(240)}`;
    const snippet = extractProviderErrorDetail(
      JSON.stringify({ error: { message: longText } }),
    );
    expect(snippet.endsWith('…')).toBe(true);
    expect(snippet.length).toBe(181);
  });

  it('欠费报错经 formatAiErrorMessage 后也能在测试连接框里透出服务商返回', () => {
    const billingErr = classifyAiError({
      status: 402,
      bodyText: JSON.stringify({ error: { code: '1113', message: '余额不足或无可用资源包。' } }),
      slotId: 'vision',
      presetId: 'custom',
    });
    expect(formatAiErrorMessage(billingErr)).toContain('[1113] 余额不足或无可用资源包。');
  });

  it('testSlotConnection 收到非 2xx 响应时透出服务商真实错误信息', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { code: '1211', message: '模型不存在，请检查模型代码。' } }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const cfg: SlotConfig = {
      slotId: 'vision',
      presetId: 'custom',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      apiKey: 'demo-placeholder-key',
      model: 'zhipu/glm-4v',
      rechargeUrl: '',
      balanceMode: 'local_estimate',
      lowBalanceThreshold: 5,
      budgetLimit: 20,
      budgetCurrency: 'CNY',
      inputPricePer1M: 1,
      outputPricePer1M: 1,
      usageResetAt: 0,
      updatedAt: 0,
    };
    try {
      const res = await testSlotConnection(cfg);
      expect(res.ok).toBe(false);
      expect(res.message).toContain('HTTP 400');
      expect(res.message).toContain('[1211] 模型不存在，请检查模型代码。');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('第一层主动精查 URL 与第二层 80% 预算提醒', () => {
  it('规范化 DeepSeek /user/balance（兼容带或不带 /v1）', () => {
    expect(buildBalanceUrl('deepseek', 'https://api.deepseek.com/v1')).toBe(
      'https://api.deepseek.com/user/balance',
    );
    expect(buildBalanceUrl('deepseek', 'https://api.deepseek.com/')).toBe(
      'https://api.deepseek.com/user/balance',
    );
  });

  it('规范化 Kimi /v1/users/me/balance', () => {
    expect(buildBalanceUrl('kimi_cn', 'https://api.moonshot.cn/v1')).toBe(
      'https://api.moonshot.cn/v1/users/me/balance',
    );
    expect(buildBalanceUrl('kimi_global', 'https://api.moonshot.ai')).toBe(
      'https://api.moonshot.ai/v1/users/me/balance',
    );
  });

  it('预算达到 80% 时触发提醒标记', () => {
    expect(computeBudgetRatio(7.9, 10).reached80Percent).toBe(false);
    expect(computeBudgetRatio(8.0, 10).reached80Percent).toBe(true);
  });
});

describe('语音转写槽位（Slot 3）单独格式校验', () => {
  it('不发起 fetch 请求，仅校验格式并提示 V3 启用', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const cfg: SlotConfig = {
      slotId: 'transcribe',
      presetId: 'siliconflow_cn',
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: 'demo-placeholder-key',
      model: 'FunAudioLLM/SenseVoiceSmall',
      rechargeUrl: '',
      balanceMode: 'local_estimate',
      lowBalanceThreshold: 5,
      budgetLimit: 20,
      budgetCurrency: 'CNY',
      inputPricePer1M: 1,
      outputPricePer1M: 1,
      usageResetAt: 0,
      updatedAt: 0,
    };
    const res = validateTranscribeConfig(cfg);
    expect(res.ok).toBe(true);
    expect(res.mode).toBe('validate_only');
    expect(res.message).toContain('V3');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('安全数学公式渲染与错题卡提取兜底', () => {
  it('将 \\[...\\] 与 \\(...\\) 转换并跳过代码块', () => {
    const raw = '公式 \\(a+b\\) 和 \\[x^2\\] 以及 `\\(skip\\)`';
    const out = normalizeMathDelimiters(raw);
    expect(out).toContain('$a+b$');
    expect(out).toContain('$$\nx^2\n$$');
    expect(out).toContain('`\\(skip\\)`');
  });

  it('拦截不安全的 javascript: 链接', () => {
    expect(safeUrlTransform('javascript:alert(1)')).toBe('');
    expect(safeUrlTransform('https://example.com')).toBe('https://example.com');
  });

  it('模型未返回 JSON 块时优雅兜底不崩溃', () => {
    const res = extractMistakeCardMeta('简单解题步骤：答案是 $2$');
    expect(res.cleanMarkdown).toContain('$2$');
    expect(res.meta.errorReason).toBe('无思路');
  });
});

describe('备份 JSON 格式校验', () => {
  it('接受合法 V1 备份并拒绝非法文件', () => {
    expect(validateBackupPayload({ foo: 'bar' }).valid).toBe(false);
    const valid = validateBackupPayload({
      schemaVersion: 1,
      appName: 'StudyWorkbench',
      exportedAt: '2026-12-26T00:00:00Z',
      includesApiKeys: false,
      data: { mistakes: [], notes: [] },
    });
    expect(valid.valid).toBe(true);
    expect(valid.summary?.includesApiKeys).toBe(false);
  });
});

describe('SSE 流式解析、自动回退、中止记账与手机公式排版规则', () => {
  const sampleCfg: SlotConfig = {
    slotId: 'vision',
    presetId: 'custom',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    apiKey: 'demo-placeholder-key',
    model: 'glm-4v-flash',
    rechargeUrl: '',
    balanceMode: 'local_estimate',
    lowBalanceThreshold: 5,
    budgetLimit: 20,
    budgetCurrency: 'CNY',
    inputPricePer1M: 1,
    outputPricePer1M: 1,
    usageResetAt: 0,
    updatedAt: 0,
  };

  it('parseOpenAiSseChunk 正确识别正文增量、思考过程、usage 与 [DONE]', () => {
    expect(parseOpenAiSseChunk('[DONE]').done).toBe(true);
    const reasoning = parseOpenAiSseChunk(
      JSON.stringify({ choices: [{ delta: { reasoning_content: '分析题干中' } }] }),
    );
    expect(reasoning.thinking).toBe(true);
    expect(reasoning.contentDelta).toBe('');

    const delta = parseOpenAiSseChunk(
      JSON.stringify({
        choices: [{ delta: { content: '答案是 1/2' } }],
        usage: { prompt_tokens: 12, completion_tokens: 6 },
      }),
    );
    expect(delta.contentDelta).toBe('答案是 1/2');
    expect(delta.usage).toEqual({ promptTokens: 12, completionTokens: 6 });
  });

  it('stripStreamingMetaBlock 隐藏流式未闭合与已闭合的 JSON 块', () => {
    const partial = '解：答案为 $2$。\n\n```mistake_card_json\n{"subject":"高数';
    expect(stripStreamingMetaBlock(partial)).toBe('解：答案为 $2$。');
    const complete = '解：答案为 $2$。\n```mistake_card_json\n{"subject":"高数"}\n```';
    expect(stripStreamingMetaBlock(complete)).toBe('解：答案为 $2$。');
  });

  it('提示词包含手机端短公式约束，禁止长 \\underbrace 中文注释', () => {
    const fast = buildSolveSystemPrompt('fast');
    const socratic = buildSolveSystemPrompt('socratic');
    const review = buildDeepReviewSystemPrompt();
    for (const p of [fast, socratic, review]) {
      expect(p).toContain('\\underbrace');
      expect(p).toContain('手机端');
    }
    expect(fast).toContain('最终答案');
  });

  it('callChatCompletionStream 实时推送 token 且不发送 stream_options', async () => {
    const sseBody = [
      'data: {"choices":[{"delta":{"content":"步骤1："}}]}',
      '',
      'data: {"choices":[{"delta":{"content":"答案是 42"}}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(sseBody));
        controller.close();
      },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
      const sent = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      expect(sent.stream).toBe(true);
      expect(sent.stream_options).toBeUndefined();
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    });

    const tokens: string[] = [];
    try {
      const res = await callChatCompletionStream({
        config: sampleCfg,
        messages: [{ role: 'user', content: '你好' }],
        onToken: (d) => tokens.push(d),
      });
      expect(res.ok).toBe(true);
      expect(res.content).toBe('步骤1：答案是 42');
      expect(tokens).toEqual(['步骤1：', '答案是 42']);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('不支持 stream 的 HTTP 400 自动静默回退到非流式，而 402 欠费绝不重试', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'stream is unsupported' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: '非流式兜底成功' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    try {
      const res = await callChatCompletionStream({
        config: sampleCfg,
        messages: [{ role: 'user', content: '测试回退' }],
      });
      expect(res.ok).toBe(true);
      expect(res.fellBackToNonStream).toBe(true);
      expect(res.content).toBe('非流式兜底成功');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
    }

    const billingSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: '1113', message: '余额不足' } }), {
        status: 402,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    try {
      const res = await callChatCompletionStream({
        config: sampleCfg,
        messages: [{ role: 'user', content: '测试欠费' }],
      });
      expect(res.ok).toBe(false);
      expect(res.error?.kind).toBe('billing_exhausted');
      expect(billingSpy).toHaveBeenCalledTimes(1);
    } finally {
      billingSpy.mockRestore();
    }
  });

  it('非 SSE 的普通 JSON 200 响应直接解析返回，不重复发请求', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { content: '普通JSON响应' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    try {
      const res = await callChatCompletionStream({
        config: sampleCfg,
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect(res.ok).toBe(true);
      expect(res.content).toBe('普通JSON响应');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
