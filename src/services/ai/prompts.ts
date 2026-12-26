import { ERROR_REASONS, type ErrorReason, type SolveMode } from '../../db/types';
import { buildAiLanguageInstruction } from '../../i18n';

export interface ParsedMistakeCardMeta {
  subject: string;
  tags: string[];
  errorReason: ErrorReason;
  pitfall: string;
}

const META_BLOCK_REGEX = /```mistake_card_json\s*([\s\S]*?)```/i;
const STREAMING_META_BLOCK_REGEX = /```mistake_card_json[\s\S]*$/i;

/**
 * 流式输出期间隐藏底部正在生成或已生成的 `mistake_card_json` 块，防止界面闪烁原始 JSON。
 */
export function stripStreamingMetaBlock(rawMarkdown: string): string {
  if (!rawMarkdown) return '';
  return rawMarkdown
    .replace(META_BLOCK_REGEX, '')
    .replace(STREAMING_META_BLOCK_REGEX, '')
    .trimEnd();
}

const MOBILE_MATH_LAYOUT_RULE =
  '手机端阅读排版约束：公式尽量拆成短行分步书写，不要在单个长公式里用 \\underbrace 或 \\overbrace 塞入大段中文注释，把文字解释放在公式外的正文里。';

export function buildSolveSystemPrompt(mode: SolveMode): string {
  const mathRule = `所有数学公式请统一使用 LaTeX：行内公式用 $...$，独立成行公式用 $$...$$，不要输出原始 HTML 标签。${MOBILE_MATH_LAYOUT_RULE}`;
  const cardRule = `在回复的最末尾，附带一个严格 JSON 代码块（必须用 \`\`\`mistake_card_json 包裹），格式如下：
\`\`\`mistake_card_json
{
  "subject": "科目名称，如 高等数学 / 线性代数 / 大学物理 / 英语 / 计算机",
  "tags": ["知识点1", "知识点2"],
  "errorReason": "必须从以下五选一：概念模糊 | 公式记混 | 审题漏条件 | 计算粗心 | 无思路",
  "pitfall": "一句话核心避坑点"
}
\`\`\``;

  const langRule = buildAiLanguageInstruction();
  if (mode === 'fast') {
    return `你是一名耐心、擅长用大白话讲解的大学生学霸助教。
当前为【速通解析】模式（简洁直给、不啰嗦）：
1. 第一行直接给出最终答案或核心结论。
2. 用简明短步骤写出关键思路与核心公式（拆成短行，跳过冗长废话）。
3. 最后用一句话点出最容易踩的避坑点。
${mathRule}
${cardRule}${langRule}`;
  }

  return `你是一名擅长苏格拉底启发式教学的大学生学霸助教。
当前为【启发引导】模式：
1. 严格克制，绝对不要直接给出最终答案或完整终极计算结果！
2. 帮学生理清已知条件和目标，点出突破口方向。
3. 给出 1～2 个由浅入深的思路提示和思考小问题，鼓励学生自己动笔推一步。
4. 语气清爽鼓励，不要长篇大论。
${mathRule}
${cardRule}${langRule}`;
}

export function buildDeepReviewSystemPrompt(): string {
  return `你是一名专门帮助大学生彻底吃透错题的深度复盘导师。
请围绕这道错题输出：
1. **错因诊断**：用大白话讲透为什么容易踩坑。
2. **核心知识框架**：提炼 2～3 条必须牢记的公式或判别条件（数学公式用 $...$ / $$...$$）。
3. **变式巩固题（1 道）**：给出一道思路相近但条件略变的练习题，并附上简短核对思路。
不要输出任何原始 HTML 标签。${MOBILE_MATH_LAYOUT_RULE}${buildAiLanguageInstruction()}`;
}

export function extractMistakeCardMeta(rawMarkdown: string): {
  cleanMarkdown: string;
  meta: ParsedMistakeCardMeta;
} {
  const match = rawMarkdown.match(META_BLOCK_REGEX);
  const fallbackMeta: ParsedMistakeCardMeta = {
    subject: '高等数学',
    tags: ['待补充知识点'],
    errorReason: '无思路',
    pitfall: '请结合题目条件检查关键公式与边界前提。',
  };

  if (!match) {
    return { cleanMarkdown: rawMarkdown.trim(), meta: fallbackMeta };
  }

  const cleanMarkdown = rawMarkdown.replace(META_BLOCK_REGEX, '').trim();
  try {
    const parsed = JSON.parse(match[1].trim()) as Record<string, unknown>;
    const subject =
      typeof parsed.subject === 'string' && parsed.subject.trim()
        ? parsed.subject.trim().slice(0, 24)
        : fallbackMeta.subject;
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags
          .map((t) => String(t).trim())
          .filter(Boolean)
          .slice(0, 6)
      : fallbackMeta.tags;
    const candidateReason = String(parsed.errorReason ?? '').trim();
    const errorReason: ErrorReason = ERROR_REASONS.includes(candidateReason as ErrorReason)
      ? (candidateReason as ErrorReason)
      : '无思路';
    const pitfall =
      typeof parsed.pitfall === 'string' && parsed.pitfall.trim()
        ? parsed.pitfall.trim().slice(0, 160)
        : fallbackMeta.pitfall;

    return {
      cleanMarkdown,
      meta: {
        subject,
        tags: tags.length > 0 ? tags : fallbackMeta.tags,
        errorReason,
        pitfall,
      },
    };
  } catch {
    return { cleanMarkdown, meta: fallbackMeta };
  }
}

/** 离线数学演示题（无需 API Key，方便体验公式渲染、启发引导追问与错题入库） */
export const DEMO_PROBLEM = {
  questionText: '求极限：$$\\lim_{x \\to 0} \\frac{\\sin x - x}{x^3}$$',
  subject: '高等数学',
  tags: ['泰勒展开', '等价无穷小', '未定式极限'],
  errorReason: '公式记混' as ErrorReason,
  pitfall: '加减运算里不能直接把 sin x 换成 x，需要用泰勒展开保留到与分母同阶（x³ 项）。',
  socraticReply: `### 启发引导 · 先找突破口

这道题直接代入 $x = 0$ 会得到 $\\frac{0}{0}$ 型未定式。

1. **先想一想避坑点**：分子是 $\\sin x - x$（加减关系），能不能直接用 $\\sin x \\sim x$ 替换？如果直接换了会出现什么问题？
2. **提示方向**：分母是 $x^3$，不妨回忆一下 $\\sin x$ 在 $x=0$ 处展开到三阶的麦克劳林公式：
   $$\\sin x = x - \\frac{x^3}{6} + o(x^3)$$
3. **小思考**：把它代进分子并消掉一次项之后，分子还剩下什么？自己算一步看看～`,
  fastReply: `### 速通解析 · 完整步骤

这是一道经典的 $\\frac{0}{0}$ 型未定式极限，**切忌在加减法里粗暴使用一阶等价无穷小**。

#### 解法：泰勒（麦克劳林）展开法
将 $\\sin x$ 在 $x = 0$ 处展开到与分母同阶的 $x^3$ 项：
$$\\sin x = x - \\frac{x^3}{6} + o(x^3)$$

代入原式：
$$\\lim_{x \\to 0} \\frac{\\sin x - x}{x^3} = \\lim_{x \\to 0} \\frac{\\left(x - \\frac{x^3}{6} + o(x^3)\\right) - x}{x^3} = \\lim_{x \\to 0} \\frac{-\\frac{1}{6}x^3 + o(x^3)}{x^3} = -\\frac{1}{6}$$

#### 最终答案
$$-\\frac{1}{6}$$

> **核心避坑点**：加减项相消时精度不够，必须展开到“首次不再相消”的那一阶（这里就是 $x^3$）。`,
  demoFollowUpUser: '那用洛必达法则可以做吗？',
  demoFollowUpAssistant:
    '完全可以！用洛必达对分子分母同时求导一次得到 $\\lim_{x \\to 0} \\frac{\\cos x - 1}{3x^2}$，这时直接套用 $1 - \\cos x \\sim \\frac{1}{2}x^2$，马上就能看出结果是 $-\\frac{1}{6}$。',
};
