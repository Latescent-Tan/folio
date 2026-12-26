import type { OverviewCardData, OverviewCardTheme } from '../../../db/types';
import { computeSafeCanvasDpr } from '../../pdf-studio/services/documentRegistry';

export interface OverviewThemeStyle {
  id: OverviewCardTheme;
  label: string;
  bgHex: string;
  surfaceHex: string;
  accentHex: string;
  accentSoftHex: string;
  textHex: string;
  mutedHex: string;
  borderHex: string;
  pitfallBgHex: string;
  pitfallBorderHex: string;
  pitfallTextHex: string;
}

export const OVERVIEW_THEMES: Record<OverviewCardTheme, OverviewThemeStyle> = {
  forest: {
    id: 'forest',
    label: '墨绿书院',
    bgHex: '#F6F5F0',
    surfaceHex: '#FFFFFF',
    accentHex: '#2E6F5E',
    accentSoftHex: '#EAF3F0',
    textHex: '#1F2937',
    mutedHex: '#57606A',
    borderHex: '#DCEAE4',
    pitfallBgHex: '#FFF8EB',
    pitfallBorderHex: '#F2D29B',
    pitfallTextHex: '#8A5300',
  },
  warm_paper: {
    id: 'warm_paper',
    label: '暖纸手账',
    bgHex: '#FBF5E9',
    surfaceHex: '#FFFDF8',
    accentHex: '#9A5B25',
    accentSoftHex: '#F8EBDA',
    textHex: '#2D241E',
    mutedHex: '#6F5E52',
    borderHex: '#E8D9C5',
    pitfallBgHex: '#FEF2F2',
    pitfallBorderHex: '#FECACA',
    pitfallTextHex: '#991B1B',
  },
  indigo: {
    id: 'indigo',
    label: '静谧靛蓝',
    bgHex: '#F2F5FA',
    surfaceHex: '#FFFFFF',
    accentHex: '#334E7B',
    accentSoftHex: '#E6ECF5',
    textHex: '#1E293B',
    mutedHex: '#52627A',
    borderHex: '#D3DCEB',
    pitfallBgHex: '#FFF8EB',
    pitfallBorderHex: '#F2D29B',
    pitfallTextHex: '#8A5300',
  },
};

export const OVERVIEW_THEME_LIST: OverviewThemeStyle[] = [
  OVERVIEW_THEMES.forest,
  OVERVIEW_THEMES.warm_paper,
  OVERVIEW_THEMES.indigo,
];

import { buildAiLanguageInstruction } from '../../../i18n';

export function buildOverviewCardSystemPrompt(): string {
  return `你是一名擅长制作清爽护眼「复习信息速览图」的大学生学霸助教。
请根据用户提供的笔记或错题内容，提炼成严格 JSON 对象（不要输出多余解释或原始 HTML 标签；数学公式请使用 LaTeX $...$ / $$...$$），格式如下：
{
  "title": "卡片主标题（8-18字）",
  "subject": "科目名称",
  "subtitle": "一句话核心导语（15-35字）",
  "coreConcepts": ["核心概念1", "核心概念2", "核心概念3"],
  "keyFormulasOrSteps": ["关键公式或解题步骤1（可用 $$...$$）", "步骤2"],
  "pitfalls": ["易错避坑提醒1", "易错避坑提醒2"]
}${buildAiLanguageInstruction()}`;
}

function pickLines(text: string, maxItems = 4): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s#>*\-•\d.]+/, '').trim())
    .filter((line) => line.length >= 4)
    .slice(0, maxItems);
}

/**
 * 容错解析 AI 返回的信息速览图 JSON
 */
export function parseOverviewCardResponse(
  rawText: string,
  fallbackTitle: string,
  fallbackSubject: string,
  theme: OverviewCardTheme = 'forest',
): OverviewCardData {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    const parsed = JSON.parse(candidate) as Record<string, unknown>;
    const toList = (val: unknown, fb: string[]) => {
      if (!Array.isArray(val)) return fb;
      const arr = val.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 6);
      return arr.length > 0 ? arr : fb;
    };
    return {
      title:
        typeof parsed.title === 'string' && parsed.title.trim()
          ? parsed.title.trim().slice(0, 48)
          : fallbackTitle,
      subject:
        typeof parsed.subject === 'string' && parsed.subject.trim()
          ? parsed.subject.trim().slice(0, 24)
          : fallbackSubject,
      subtitle:
        typeof parsed.subtitle === 'string' && parsed.subtitle.trim()
          ? parsed.subtitle.trim().slice(0, 80)
          : '浓缩核心知识、公式步骤与易错避坑，一图看透本节重点。',
      coreConcepts: toList(parsed.coreConcepts, ['双击此处即可补充核心概念要点。']),
      keyFormulasOrSteps: toList(parsed.keyFormulasOrSteps, ['双击此处补充关键公式或步骤。']),
      pitfalls: toList(parsed.pitfalls, ['检查定义域、边界条件与正负号变化。']),
      theme,
    };
  } catch {
    const lines = pickLines(rawText, 6);
    return {
      title: fallbackTitle || '复习信息速览图',
      subject: fallbackSubject || '通用',
      subtitle: '（AI 未返回标准 JSON，已按原内容自动填好草稿，双击任意文字即可精修）',
      coreConcepts: lines.slice(0, 3).length > 0 ? lines.slice(0, 3) : ['双击此处编辑核心概念'],
      keyFormulasOrSteps:
        lines.slice(3, 5).length > 0 ? lines.slice(3, 5) : ['双击此处编辑关键公式或步骤'],
      pitfalls: ['注意核对公式符号与适用条件。'],
      theme,
    };
  }
}

/**
 * 无需 API Key 的离线/快速模板生成（保留原内容中的公式，如无公式则提供带分式/积分/求和的标准示例）
 */
export function buildLocalOverviewCardDraft(params: {
  title: string;
  subject: string;
  rawContent: string;
  theme?: OverviewCardTheme;
}): OverviewCardData {
  const { title, subject, rawContent, theme = 'forest' } = params;
  const hasMath = /\$|\\frac|\\int|\\sum/.test(rawContent);
  const lines = pickLines(rawContent, 8);

  const mathLines = rawContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /\$|\\frac|\\int|\\sum/.test(l))
    .slice(0, 3);

  return {
    title: title.trim() || '高等数学 · 核心知识点速览',
    subject: subject.trim() || '高等数学',
    subtitle: '双击任意文字即可修改，多行文本框支持正常换行，改完一键导出高清 PNG。',
    coreConcepts:
      lines.filter((l) => !mathLines.includes(l)).slice(0, 3).length > 0
        ? lines.filter((l) => !mathLines.includes(l)).slice(0, 3)
        : [
            '定积分换元法务必做到“换元必换限”，防止上下限沿用原变量出错。',
            '正项级数判别先看通项极限，再用比值/比较判别法确认收敛性。',
          ],
    keyFormulasOrSteps:
      mathLines.length > 0
        ? mathLines
        : hasMath
          ? [rawContent.slice(0, 120)]
          : [
              '牛顿-莱布尼茨公式：$$\\int_a^b f(x)\\,\\mathrm{d}x = F(b) - F(a)$$',
              '核心泰勒级数：$$e^x = \\sum_{n=0}^{\\infty} \\frac{x^n}{n!}$$',
              '常见极限模板：$$\\lim_{x \\to 0} \\frac{\\sin x - x}{x^3} = -\\frac{1}{6}$$',
            ],
    pitfalls: [
      '加减运算消去时不能粗暴使用一阶等价无穷小，需展开到首次不再相消阶次。',
      '比值判别法极限等于 1 时结论失效，必须改用其他判别法验证。',
    ],
    theme,
  };
}

export interface ExportCardResult {
  fileName: string;
  dataUrl: string;
  width: number;
  height: number;
  warning?: string;
}

/**
 * 导出高清 PNG 信息速览图（关键细节）：
 * - 仅通过 stylesheetFilter 跳过外部跨域样式表（如 Google Fonts CDN），
 * - 完整保留 Vite 同源本地打包的 KaTeX 字体（KaTeX_Main / KaTeX_Math / KaTeX_AMS 等），
 *   确保分式、积分号、求和号导出高清锐利、零乱码、零方框！
 */
export async function exportOverviewCardToPng(
  cardElement: HTMLElement,
  fileTitle: string,
  backgroundColor = '#F6F5F0',
): Promise<ExportCardResult> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // 忽略字体就绪检测异常
    }
  }

  const rect = cardElement.getBoundingClientRect();
  const w = Math.max(320, Math.ceil(cardElement.scrollWidth || rect.width || 720));
  const h = Math.max(240, Math.ceil(cardElement.scrollHeight || rect.height || 640));
  const ratio = computeSafeCanvasDpr(w, h, 2);

  const { toCanvas } = await import('html-to-image');
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  let canvas: HTMLCanvasElement | null = null;
  let warning: string | undefined;

  // 第 1 级：保留全部同源样式表（含本地 KaTeX 字体），仅跳过外部跨域样式表（如 Google Fonts CDN）
  try {
    canvas = await toCanvas(cardElement, {
      pixelRatio: ratio,
      width: w,
      height: h,
      backgroundColor,
      cacheBust: false,
      timeout: 15000,
      stylesheetFilter: (sheet) => {
        if (!sheet.href) return true;
        return origin ? sheet.href.startsWith(origin) : false;
      },
    });
  } catch {
    // 第 2 级兜底：极端情况下跳过字体嵌入重试并给出清晰提示
    canvas = await toCanvas(cardElement, {
      pixelRatio: ratio,
      width: w,
      height: h,
      backgroundColor,
      cacheBust: false,
      skipFonts: true,
      timeout: 15000,
    });
    warning =
      '浏览器拦截了部分字体读取，已切换兼容模式导出 PNG；如发现公式符号异常，请截图保存。';
  }

  const dataUrl = canvas.toDataURL('image/png');
  const safeBase = fileTitle.replace(/[\\/:*?"<>|]/g, '_').trim() || '信息速览图';
  const fileName = `${safeBase}-信息速览图.png`;

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas!.toBlob((b) => resolve(b), 'image/png'),
  );
  if (blob) {
    const { saveOrShareExportFile } = await import('../../../platform/fileExport');
    await saveOrShareExportFile({
      blob,
      fileName,
      mimeType: 'image/png',
      shareTitle: fileTitle,
    });
  }

  return {
    fileName,
    dataUrl,
    width: canvas.width,
    height: canvas.height,
    warning,
  };
}
