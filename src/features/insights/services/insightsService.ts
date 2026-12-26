import { db } from '../../../db/database';
import {
  MASTERY_LABELS,
  createUuid,
  type InsightCardRecord,
  type InsightCategory,
  type InsightReference,
  type MistakeRecord,
  type SlotConfig,
  type StudyNote,
} from '../../../db/types';
import { callChatCompletion } from '../../../services/ai/client';
import { buildAiLanguageInstruction } from '../../../i18n';
import type { ClassifiedAiError } from '../../../services/ai/errorGuard';

/** 默认单次最多汇总最近 60 条记录（错题 30 + 笔记 30），控制 Token 消耗 */
export const INSIGHTS_MAX_RECENT_ITEMS = 60;
export const INSIGHTS_MAX_PER_TYPE = 30;

export const INSIGHT_CATEGORY_META: Record<
  InsightCategory,
  { label: string; badgeClass: string; borderClass: string }
> = {
  repeated_pitfall: {
    label: '重复踩坑预警',
    badgeClass: 'bg-[var(--sem-danger-bg)] text-[var(--sem-danger-fg)]',
    borderClass: 'border-transparent',
  },
  cross_chapter: {
    label: '跨章节相通概念',
    badgeClass: 'bg-[var(--accent-container)] text-[var(--accent-on-container)]',
    borderClass: 'border-transparent',
  },
  priority_review: {
    label: '优先复习建议',
    badgeClass: 'bg-[var(--sem-warn-bg)] text-[var(--sem-warn-fg)]',
    borderClass: 'border-transparent',
  },
};

export interface RefLookupEntry {
  uuid: string;
  label: string;
  kind: 'mistake' | 'note';
}

export interface CompactKnowledgeDigest {
  digestText: string;
  mistakeRefMap: Record<string, RefLookupEntry>;
  noteRefMap: Record<string, RefLookupEntry>;
  includedMistakes: number;
  includedNotes: number;
  totalRecentCount: number;
  totalAvailableCount: number;
  estimatedChars: number;
}

/** 剥离一切图片链接与 Base64 内容，确保绝不把原图喂给 AI */
export function stripImagesAndTruncate(raw: string, maxLen = 140): string {
  const cleaned = raw
    .replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen)}…`;
}

export function buildCompactKnowledgeDigest(
  mistakes: MistakeRecord[],
  notes: StudyNote[],
  maxPerType = INSIGHTS_MAX_PER_TYPE,
): CompactKnowledgeDigest {
  const aliveMistakes = mistakes
    .filter((m) => !m.deletedAt)
    .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
  const aliveNotes = notes
    .filter((n) => !n.deletedAt)
    .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));

  const pickedMistakes = aliveMistakes.slice(0, maxPerType);
  const pickedNotes = aliveNotes.slice(0, maxPerType);

  const mistakeRefMap: Record<string, RefLookupEntry> = {};
  const noteRefMap: Record<string, RefLookupEntry> = {};
  const lines: string[] = [];

  lines.push('【近期错题纯文字摘要】');
  if (pickedMistakes.length === 0) {
    lines.push('（暂无错题记录）');
  } else {
    pickedMistakes.forEach((m, idx) => {
      const code = `M${idx + 1}`;
      const shortTitle = stripImagesAndTruncate(m.pitfall || m.questionText || `${m.subject}错题`, 32);
      mistakeRefMap[code] = {
        uuid: m.uuid,
        label: `[${m.subject}] ${shortTitle}`,
        kind: 'mistake',
      };
      const brief = stripImagesAndTruncate(
        m.questionText || m.pitfall || m.personalNote || '',
        110,
      );
      lines.push(
        `${code} | 科目:${m.subject} | 错因:${m.errorReason} | 掌握:${MASTERY_LABELS[m.mastery]} | 标签:${m.tags.join('/') || '无'} | 避坑:${stripImagesAndTruncate(m.pitfall, 80)} | 摘要:${brief}`,
      );
    });
  }

  lines.push('');
  lines.push('【近期学习笔记纯文字摘要】');
  if (pickedNotes.length === 0) {
    lines.push('（暂无学习笔记）');
  } else {
    pickedNotes.forEach((n, idx) => {
      const code = `N${idx + 1}`;
      const shortTitle = stripImagesAndTruncate(n.title || '未命名笔记', 32);
      noteRefMap[code] = {
        uuid: n.uuid,
        label: `[${n.subject}] ${shortTitle}`,
        kind: 'note',
      };
      const brief = stripImagesAndTruncate(n.contentMarkdown || '', 120);
      lines.push(
        `${code} | 科目:${n.subject} | 标签:${n.tags.join('/') || '无'} | 标题:${shortTitle} | 摘要:${brief}`,
      );
    });
  }

  const digestText = lines.join('\n');
  return {
    digestText,
    mistakeRefMap,
    noteRefMap,
    includedMistakes: pickedMistakes.length,
    includedNotes: pickedNotes.length,
    totalRecentCount: pickedMistakes.length + pickedNotes.length,
    totalAvailableCount: aliveMistakes.length + aliveNotes.length,
    estimatedChars: digestText.length,
  };
}

/** 优先使用「深度复盘 (review)」，未配置时自动回退备用/默认文本槽位 */
export function pickInsightsSlotConfig(
  slotConfigs: SlotConfig[],
): SlotConfig | undefined {
  const ready = (c?: SlotConfig) =>
    Boolean(c && c.baseUrl.trim() && c.apiKey.trim() && c.model.trim());
  const review = slotConfigs.find((c) => c.slotId === 'review');
  if (ready(review)) return review;
  const fallback = slotConfigs.find((c) => c.slotId === 'fallback');
  if (ready(fallback)) return fallback;
  const vision = slotConfigs.find((c) => c.slotId === 'vision');
  if (ready(vision)) return vision;
  return undefined;
}

function normalizeCategory(raw: unknown): InsightCategory {
  if (raw === 'repeated_pitfall' || raw === 'cross_chapter' || raw === 'priority_review') {
    return raw;
  }
  const s = String(raw ?? '');
  if (s.includes('踩坑') || s.includes('错因') || s.includes('重复')) return 'repeated_pitfall';
  if (s.includes('相通') || s.includes('跨') || s.includes('关联')) return 'cross_chapter';
  return 'priority_review';
}

function extractJsonArrayText(raw: string): string | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw.trim();
  const start = candidate.indexOf('[');
  const end = candidate.lastIndexOf(']');
  if (start >= 0 && end > start) {
    return candidate.slice(start, end + 1);
  }
  const objStart = candidate.indexOf('{');
  const objEnd = candidate.lastIndexOf('}');
  if (objStart >= 0 && objEnd > objStart) {
    return `[${candidate.slice(objStart, objEnd + 1)}]`;
  }
  return null;
}

export function parseInsightsResponse(
  rawText: string,
  mistakeRefMap: Record<string, RefLookupEntry>,
  noteRefMap: Record<string, RefLookupEntry>,
): InsightCardRecord[] {
  const now = Date.now();
  const resolveRefs = (codes: unknown): InsightReference[] => {
    if (!Array.isArray(codes)) return [];
    const seen = new Set<string>();
    const out: InsightReference[] = [];
    for (const c of codes) {
      const key = String(c).trim().toUpperCase();
      const hit = mistakeRefMap[key] ?? noteRefMap[key];
      if (hit && !seen.has(hit.uuid)) {
        seen.add(hit.uuid);
        out.push({ kind: hit.kind, uuid: hit.uuid, label: hit.label });
      }
    }
    return out;
  };

  try {
    const jsonText = extractJsonArrayText(rawText);
    if (!jsonText) throw new Error('no json');
    const parsed = JSON.parse(jsonText) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { insights?: unknown[] })?.insights)
        ? (parsed as { insights: unknown[] }).insights
        : [];
    const cards: InsightCardRecord[] = [];
    for (const row of list) {
      if (!row || typeof row !== 'object') continue;
      const obj = row as Record<string, unknown>;
      const title = String(obj.title ?? '').trim();
      const summary = String(obj.summary ?? '').trim();
      if (!title && !summary) continue;
      cards.push({
        uuid: createUuid(),
        category: normalizeCategory(obj.category),
        title: title || '知识关联洞察',
        subject: String(obj.subject ?? '综合').trim() || '综合',
        summary: summary || title,
        actionAdvice: String(obj.actionAdvice ?? obj.advice ?? '建议回看关联条目并做一次限时小测。').trim(),
        relatedTags: Array.isArray(obj.relatedTags)
          ? obj.relatedTags.map((t) => String(t).trim()).filter(Boolean).slice(0, 6)
          : [],
        refs: resolveRefs(obj.refIds ?? obj.refs),
        isDemo: false,
        createdAt: now,
        updatedAt: now,
        syncStatus: 'local',
        deletedAt: null,
      });
    }
    if (cards.length > 0) return cards;
  } catch {
    // 下面降级为单条可读卡片，绝不崩溃
  }

  return [
    {
      uuid: createUuid(),
      category: 'priority_review',
      title: 'AI 知识关联分析摘要',
      subject: '综合',
      summary: rawText.trim().slice(0, 600) || '模型已返回结果，但未按预期格式组织，请参考内容复盘。',
      actionAdvice: '可稍后点击「发现知识关联」重试获取结构化卡片。',
      relatedTags: [],
      refs: [],
      isDemo: false,
      createdAt: now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
    },
  ];
}

export async function generateKnowledgeInsights(params: {
  mistakes: MistakeRecord[];
  notes: StudyNote[];
  slotConfigs: SlotConfig[];
}): Promise<{
  ok: boolean;
  cards?: InsightCardRecord[];
  digest?: CompactKnowledgeDigest;
  usedSlot?: SlotConfig;
  error?: ClassifiedAiError;
  message?: string;
}> {
  const digest = buildCompactKnowledgeDigest(params.mistakes, params.notes);
  if (digest.totalRecentCount === 0) {
    return {
      ok: false,
      digest,
      message: '错题库和笔记库目前还是空的，先积累几条记录，或者点「载入离线演示洞察」体验吧～',
    };
  }

  const slot = pickInsightsSlotConfig(params.slotConfigs);
  if (!slot) {
    return {
      ok: false,
      digest,
      message: '尚未在设置页配置可用的文本模型 API Key，可以先点击「载入离线演示洞察」零成本验收。',
    };
  }

  const systemPrompt = [
    '你是严谨、友善的大学生学业复盘教练。',
    '请根据用户提供的近期错题与学习笔记纯文字摘要（不含原图），发现跨条目关联并输出 3 到 5 张结构化洞察卡片。',
    '严格只输出 JSON 数组，不要包含多余解释文字。',
    '每个对象的字段格式如下：',
    '{"category":"repeated_pitfall|cross_chapter|priority_review","title":"简短标题","subject":"科目","summary":"发现的规律/关联说明","actionAdvice":"具体可执行的复习建议","relatedTags":["知识点1","知识点2"],"refIds":["M1","N2"]}',
    '其中 refIds 必须只从输入里出现的 M#/N# 编号中选择。',
    buildAiLanguageInstruction().trim(),
  ].filter(Boolean).join('\n');

  const res = await callChatCompletion({
    config: slot,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: digest.digestText },
    ],
    temperature: 0.3,
    maxTokens: 1600,
  });

  if (!res.ok) {
    return {
      ok: false,
      digest,
      usedSlot: slot,
      error: res.error,
      message: res.error?.message ?? '调用模型失败',
    };
  }

  const cards = parseInsightsResponse(
    res.content ?? '',
    digest.mistakeRefMap,
    digest.noteRefMap,
  );
  await db.insightCards.bulkAdd(cards);
  return { ok: true, cards, digest, usedSlot: slot };
}

/** 零成本离线演示洞察（优先挂接本机真实未删错题与笔记，方便点击跳转验收） */
export async function createOfflineDemoInsights(
  mistakes: MistakeRecord[],
  notes: StudyNote[],
): Promise<InsightCardRecord[]> {
  const now = Date.now();
  const aliveMistakes = mistakes.filter((m) => !m.deletedAt).slice(0, 4);
  const aliveNotes = notes.filter((n) => !n.deletedAt).slice(0, 4);

  const pickRefs = (mStart: number, nStart: number): InsightReference[] => {
    const out: InsightReference[] = [];
    const m = aliveMistakes[mStart];
    const n = aliveNotes[nStart];
    if (m) {
      out.push({
        kind: 'mistake',
        uuid: m.uuid,
        label: `[${m.subject}] ${stripImagesAndTruncate(m.pitfall || '错题', 20)}`,
      });
    }
    if (n) {
      out.push({
        kind: 'note',
        uuid: n.uuid,
        label: `[${n.subject}] ${stripImagesAndTruncate(n.title || '学习笔记', 20)}`,
      });
    }
    return out;
  };

  const demoCards: InsightCardRecord[] = [
    {
      uuid: createUuid(),
      category: 'repeated_pitfall',
      title: '演示：符号与边界条件反复失分',
      subject: aliveMistakes[0]?.subject || '高等数学',
      summary:
        '【离线演示】近期多道题目在替换积分变量、分母非零约束或正负号判定环节出现同类失误，说明解题流程缺少“写完回查定义域”这一步。',
      actionAdvice: '每次算出最终答案后固定用 10 秒核对：上下限是否同步换元、分母/对数真数是否满足取值范围。',
      relatedTags: ['边界条件', '换元法', '审题漏条件'],
      refs: pickRefs(0, 0),
      isDemo: true,
      createdAt: now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
    },
    {
      uuid: createUuid(),
      category: 'cross_chapter',
      title: '演示：线性代数特征值与微分方程齐次解相通',
      subject: aliveNotes[0]?.subject || '跨章节关联',
      summary:
        '【离线演示】矩阵对角化找特征向量、与常系数线性微分方程的特征方程求根，本质都是在“好解的基”上把耦合问题拆成独立标量问题。',
      actionAdvice: '复习时把两章笔记并排放在文档批注中心里对比一次，用一张信息速览图固化“特征值 → 演化速率”直觉。',
      relatedTags: ['特征值', '基变换', '知识迁移'],
      refs: pickRefs(1, 1),
      isDemo: true,
      createdAt: now - 1000,
      updatedAt: now - 1000,
      syncStatus: 'local',
      deletedAt: null,
    },
    {
      uuid: createUuid(),
      category: 'priority_review',
      title: '演示：考前 48 小时优先清零清单',
      subject: aliveMistakes[0]?.subject || '综合复习',
      summary:
        '【离线演示】优先集中火力处理标记为「未掌握」和「模糊」的高频错题，配合笔记胶带自测模式做 2 轮闭卷复现，投入产出比最高。',
      actionAdvice: '今晚先重做 3 道相关联的未掌握错题，不看解析写完整步骤，卡壳处再揭开胶带对照补漏。',
      relatedTags: ['优先复盘', '二刷巩固', '胶带自测'],
      refs: pickRefs(2, 2),
      isDemo: true,
      createdAt: now - 2000,
      updatedAt: now - 2000,
      syncStatus: 'local',
      deletedAt: null,
    },
  ];

  await db.insightCards.bulkAdd(demoCards);
  return demoCards;
}

export async function clearDemoInsights(): Promise<number> {
  const demos = await db.insightCards.filter((c) => Boolean(c.isDemo) && !c.deletedAt).toArray();
  const now = Date.now();
  for (const item of demos) {
    if (item.id !== undefined) {
      await db.insightCards.update(item.id, {
        deletedAt: now,
        updatedAt: now,
        syncStatus: 'local',
      });
    }
  }
  return demos.length;
}
