import type { PresetId, SlotId } from '../../db/types';

export interface ProviderPreset {
  id: PresetId;
  name: string;
  shortName: string;
  baseUrl: string;
  rechargeUrl: string;
  defaultCurrency: 'CNY' | 'USD';
  balanceMode: 'active_api' | 'local_estimate';
  balanceHint: string;
  exampleModels: string[];
  defaultInputPrice: number;
  defaultOutputPrice: number;
}

export const PROVIDER_PRESETS: Record<PresetId, ProviderPreset> = {
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    shortName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    rechargeUrl: 'https://platform.deepseek.com/top_up',
    defaultCurrency: 'CNY',
    balanceMode: 'active_api',
    balanceHint: '支持主动精查余额（GET /user/balance）',
    exampleModels: ['deepseek-chat', 'deepseek-reasoner'],
    defaultInputPrice: 2,
    defaultOutputPrice: 8,
  },
  kimi_cn: {
    id: 'kimi_cn',
    name: 'Kimi 国内（Moonshot）',
    shortName: 'Kimi 国内',
    baseUrl: 'https://api.moonshot.cn/v1',
    rechargeUrl: 'https://platform.moonshot.cn/console/pay',
    defaultCurrency: 'CNY',
    balanceMode: 'active_api',
    balanceHint: '支持主动精查余额（GET /v1/users/me/balance）',
    exampleModels: ['kimi-k2-0905-preview', 'moonshot-v1-8k-vision-preview'],
    defaultInputPrice: 4,
    defaultOutputPrice: 12,
  },
  kimi_global: {
    id: 'kimi_global',
    name: 'Kimi 国际（Moonshot AI）',
    shortName: 'Kimi 国际',
    baseUrl: 'https://api.moonshot.ai/v1',
    rechargeUrl: 'https://platform.moonshot.ai/console/pay',
    defaultCurrency: 'USD',
    balanceMode: 'active_api',
    balanceHint: '支持主动精查余额（GET /v1/users/me/balance）',
    exampleModels: ['kimi-k2-0905-preview', 'moonshot-v1-8k-vision-preview'],
    defaultInputPrice: 0.6,
    defaultOutputPrice: 2.5,
  },
  siliconflow_cn: {
    id: 'siliconflow_cn',
    name: '硅基流动 国内',
    shortName: '硅基国内',
    baseUrl: 'https://api.siliconflow.cn/v1',
    rechargeUrl: 'https://cloud.siliconflow.cn/expensebill',
    defaultCurrency: 'CNY',
    balanceMode: 'local_estimate',
    balanceHint: '不支持普通 Key 查余额，采用本地估算记账',
    exampleModels: [
      'Qwen/Qwen2.5-VL-72B-Instruct',
      'FunAudioLLM/SenseVoiceSmall',
      'deepseek-ai/DeepSeek-V3',
    ],
    defaultInputPrice: 1,
    defaultOutputPrice: 2,
  },
  siliconflow_global: {
    id: 'siliconflow_global',
    name: '硅基流动 国际',
    shortName: '硅基国际',
    baseUrl: 'https://api.siliconflow.com/v1',
    rechargeUrl: 'https://cloud.siliconflow.com/expensebill',
    defaultCurrency: 'USD',
    balanceMode: 'local_estimate',
    balanceHint: '采用本地估算记账，达到预算 80% 提醒',
    exampleModels: ['Qwen/Qwen2.5-VL-72B-Instruct', 'deepseek-ai/DeepSeek-V3'],
    defaultInputPrice: 0.5,
    defaultOutputPrice: 1.5,
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    shortName: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    rechargeUrl: 'https://openrouter.ai/credits',
    defaultCurrency: 'USD',
    balanceMode: 'local_estimate',
    balanceHint: '采用本地估算记账，达到预算 80% 提醒',
    exampleModels: [
      'google/gemini-2.5-flash',
      'openai/gpt-4o-mini',
      'anthropic/claude-sonnet-4',
    ],
    defaultInputPrice: 0.5,
    defaultOutputPrice: 2,
  },
  custom: {
    id: 'custom',
    name: '自定义（OpenAI 兼容）',
    shortName: '自定义',
    baseUrl: '',
    rechargeUrl: '',
    defaultCurrency: 'USD',
    balanceMode: 'local_estimate',
    balanceHint: '适合 OpenAI / Gemini 兼容端点 / Claude 代理 / 个人中转',
    exampleModels: ['gpt-4o-mini', 'gpt-4o-mini-transcribe', 'gemini-2.5-flash'],
    defaultInputPrice: 1,
    defaultOutputPrice: 3,
  },
};

export const PRESET_LIST: ProviderPreset[] = [
  PROVIDER_PRESETS.deepseek,
  PROVIDER_PRESETS.kimi_cn,
  PROVIDER_PRESETS.kimi_global,
  PROVIDER_PRESETS.siliconflow_cn,
  PROVIDER_PRESETS.siliconflow_global,
  PROVIDER_PRESETS.openrouter,
  PROVIDER_PRESETS.custom,
];

export interface SlotMetadata {
  slotId: SlotId;
  title: string;
  shortTitle: string;
  badge: string;
  description: string;
  warning?: string;
  exampleModels: string[];
  testStrategy: 'chat_probe' | 'validate_only';
  statusNote?: string;
}

export const SLOT_METADATA: Record<SlotId, SlotMetadata> = {
  vision: {
    slotId: 'vision',
    title: '拍题识图模型',
    shortTitle: '拍题识图',
    badge: 'V1 核心',
    description: '用于拍照答疑、识别题目文字与数学公式，生成速通解析或启发引导。',
    warning:
      '请务必填写支持 Vision 看图的多模态模型（如 gemini-2.5-flash、gpt-4o-mini、Qwen2.5-VL 等）；纯文本模型无法识别题目图片。',
    exampleModels: [
      'google/gemini-2.5-flash',
      'openai/gpt-4o-mini',
      'Qwen/Qwen2.5-VL-72B-Instruct',
    ],
    testStrategy: 'chat_probe',
  },
  review: {
    slotId: 'review',
    title: '深度复盘模型',
    shortTitle: '深度复盘',
    badge: 'V1 启用',
    description: '在错题库详情页调用，用于剖析错因本质、举一反三生成变式练习。',
    exampleModels: ['deepseek-reasoner', 'deepseek-chat', 'kimi-k2-0905-preview'],
    testStrategy: 'chat_probe',
  },
  transcribe: {
    slotId: 'transcribe',
    title: '语音转写模型',
    shortTitle: '语音转写',
    badge: 'V3 已启用',
    description:
      '兼容 OpenAI 音频转写格式（POST /audio/transcriptions），支持本地录音导入与实时录音转写。',
    warning:
      '可先点「保存并校验格式」检查配置，也可点「发送 1 秒静音测试音实测接口」直接验证语音端点连通性与跨域状态。',
    exampleModels: ['FunAudioLLM/SenseVoiceSmall', 'gpt-4o-mini-transcribe'],
    testStrategy: 'validate_only',
    statusNote: 'V3 已正式启用，可发送 1 秒静音测试音实测接口',
  },
  fallback: {
    slotId: 'fallback',
    title: '备用兜底模型',
    shortTitle: '备用兜底',
    badge: '防断连',
    description: '当主力模型余额不足或被拦截时，可在弹窗中「一键切换备用模型」无缝顶上。',
    exampleModels: ['kimi-k2-0905-preview', 'deepseek-chat', 'openai/gpt-4o-mini'],
    testStrategy: 'chat_probe',
  },
};

export const SLOT_ORDER: SlotId[] = ['vision', 'review', 'transcribe', 'fallback'];
