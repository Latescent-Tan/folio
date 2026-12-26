import { createUuid, type VoiceTodoItem } from '../../../db/types';

export interface VoiceQuickPreset {
  id: string;
  label: string;
  instruction: string;
}

export const VOICE_QUICK_PRESETS: VoiceQuickPreset[] = [
  {
    id: 'summary',
    label: '提炼课堂重点',
    instruction: '请提炼本节课最核心的 3-5 条重点结论，用大白话表达。',
  },
  {
    id: 'outline',
    label: '分条整理笔记',
    instruction: '请按知识点逻辑分条整理成结构清晰的复习笔记，保留关键公式（LaTeX）。',
  },
  {
    id: 'exam',
    label: '标出期末考点',
    instruction: '重点揪出老师强调的高频考点、必背结论和常见扣分陷阱。',
  },
  {
    id: 'todo',
    label: '提取课后待办',
    instruction: '请提取所有布置的作业、预习任务、截止时间和复习待办事项。',
  },
];

export interface ParsedVoiceOrganization {
  title: string;
  subject: string;
  tags: string[];
  keyPoints: string[];
  structuredMarkdown: string;
  examPoints: string[];
  todos: VoiceTodoItem[];
}

import { buildAiLanguageInstruction } from '../../../i18n';

export function buildVoiceOrganizeSystemPrompt(): string {
  return `你是一名擅长听课整理的大学生学霸笔记助手。
请根据提供的【课堂录音转写稿】和【用户整理要求】，输出严格 JSON 对象（不要输出多余前缀或原始 HTML 标签；数学公式请使用 LaTeX $...$ / $$...$$），格式如下：
{
  "title": "简明清晰的笔记标题（10-20字）",
  "subject": "科目名称，如 高等数学 / 线性代数 / 大学物理 / 英语 / 通用",
  "tags": ["知识点1", "知识点2"],
  "keyPoints": ["核心重点1", "核心重点2", "核心重点3"],
  "structuredMarkdown": "分条整理后的完整复习笔记 Markdown（支持 LaTeX 数学公式）",
  "examPoints": ["期末考点或易错提醒1", "期末考点2"],
  "todos": ["课后待办或作业任务1", "复习动作2"]
}${buildAiLanguageInstruction()}`;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(candidate.slice(start, end + 1));
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object' && 'text' in item) {
        return String((item as { text?: unknown }).text ?? '').trim();
      }
      return String(item ?? '').trim();
    })
    .filter(Boolean)
    .slice(0, 12);
}

/**
 * 容错解析 AI 整理结果：标准 JSON 直接结构化映射；若模型未遵守 JSON，优雅降级保留全文 Markdown。
 */
export function parseVoiceOrganizeResponse(
  rawText: string,
  fallbackTitle = '课堂语音整理笔记',
): ParsedVoiceOrganization {
  const obj = extractJsonObject(rawText);
  if (!obj) {
    return {
      title: fallbackTitle,
      subject: '通用',
      tags: ['语音笔记'],
      keyPoints: ['AI 未按固定结构返回，已为你完整保留整理正文。'],
      structuredMarkdown: rawText.trim() || '（整理结果为空）',
      examPoints: [],
      todos: [],
    };
  }

  const title =
    typeof obj.title === 'string' && obj.title.trim()
      ? obj.title.trim().slice(0, 48)
      : fallbackTitle;
  const subject =
    typeof obj.subject === 'string' && obj.subject.trim()
      ? obj.subject.trim().slice(0, 24)
      : '通用';
  const tags = toStringList(obj.tags);
  const keyPoints = toStringList(obj.keyPoints);
  const examPoints = toStringList(obj.examPoints);
  const rawTodos = toStringList(obj.todos);
  const structuredMarkdown =
    typeof obj.structuredMarkdown === 'string' && obj.structuredMarkdown.trim()
      ? obj.structuredMarkdown.trim()
      : keyPoints.map((k, i) => `${i + 1}. ${k}`).join('\n');

  return {
    title,
    subject,
    tags: tags.length > 0 ? tags : ['语音笔记'],
    keyPoints,
    structuredMarkdown,
    examPoints,
    todos: rawTodos.map((text) => ({ id: createUuid(), text, done: false })),
  };
}

/**
 * 离线听课演示素材（零 API Key 也能完整体验转写修改、AI 整理、待办勾选持久化、存笔记与速览图 PNG 导出）
 */
export const DEMO_VOICE_LECTURE = {
  audioFileName: '高数第6讲-定积分与级数（离线演示）.m4a',
  audioDurationSec: 185,
  audioSizeKB: 2480,
  transcript:
    '同学们注意一下，今天第6讲重点讲定积分的换元和级数收敛判别。第一，牛顿-莱布尼茨公式计算定积分时，被积函数必须连续，换元之后一定要记得同时换上下限！很多人期末就在这里丢分。第二，正项级数求和我们最常用比值判别法，看 lim |a_{n+1}/a_n| 是否小于 1；等于 1 的时候判别法失效，不能瞎猜。第三，泰勒级数 e^x = sum x^n / n! 必须背熟。下周二交习题册第 42 页第 3、5、8 题，考前把分部积分例题再重做一遍。',
  organized: {
    title: '高数第6讲：定积分换元与级数判别',
    subject: '高等数学',
    tags: ['定积分', '级数收敛', '语音笔记'],
    keyPoints: [
      '牛顿-莱布尼茨公式要求被积函数连续，使用换元法必须同步更换积分上下限。',
      '正项级数常用比值判别法：极限 < 1 收敛，> 1 发散，= 1 时判别法失效需换法。',
      '熟记核心幂级数展开：$e^x = \\sum_{n=0}^{\\infty} \\frac{x^n}{n!}$。',
    ],
    structuredMarkdown: `### 一、定积分核心公式
若 $F'(x) = f(x)$ 在 $[a, b]$ 上连续，则：
$$\\int_a^b f(x)\\,\\mathrm{d}x = F(b) - F(a)$$
- **换元必换限**：设 $x = \\varphi(t)$ 后，务必把原上下限 $[a, b]$ 换成对应的 $[\\alpha, \\beta]$。

### 二、正项级数收敛判别（高频考点）
设 $\\rho = \\lim_{n \\to \\infty} \\left|\\frac{a_{n+1}}{a_n}\\right|$：
- $\\rho < 1$：级数绝对收敛；
- $\\rho > 1$：级数发散；
- $\\rho = 1$：**失效**，改用比较判别法或积分判别法。

### 三、必背展开式
$$e^x = \\sum_{n=0}^{\\infty} \\frac{x^n}{n!} = 1 + x + \\frac{x^2}{2!} + \\cdots$$`,
    examPoints: [
      '期末必考陷阱：定积分换元忘记同步修改上下限直接扣半分！',
      '比值判别法得到极限 = 1 时不能直接判断发散，必须换方法。',
    ],
    todos: [
      { id: 'demo-todo-1', text: '下周二前提交习题册第 42 页第 3、5、8 题', done: false },
      { id: 'demo-todo-2', text: '考前重做课堂分部积分例题一遍', done: false },
      { id: 'demo-todo-3', text: '默写 eˣ / sin x / cos x 泰勒级数展开', done: false },
    ],
  } as ParsedVoiceOrganization,
};
