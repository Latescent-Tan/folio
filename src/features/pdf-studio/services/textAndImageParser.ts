import {
  DEFAULT_LOCKED_WIDTHS,
  MAX_SECTION_LOGICAL_HEIGHT,
  computeNormalizedImageLogicalSize,
} from './documentRegistry';
import { decodeTextBuffer } from './spreadsheetParser';

export interface TextPageSection {
  label: string;
  content: string;
  width: number;
  height: number;
}

export interface ImagePageInfo {
  objectUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  /** 仅用于批注坐标系的归一化逻辑尺寸（长边 ≤ 1000px） */
  logicalWidth: number;
  logicalHeight: number;
}

const TXT_LINES_PER_PAGE = 36;
const MD_CHARS_PER_PAGE = 1400;

/**
 * 将 Markdown 按标题/段落切分成固定阅读宽度的分页片段，避免超长文档撑爆显存
 */
export async function parseMarkdownDocument(
  blob: Blob,
): Promise<{ sections: TextPageSection[]; encoding: string }> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const decoded = decodeTextBuffer(bytes);
  const raw = decoded.text.replace(/\r\n/g, '\n');

  const chunks: string[] = [];
  const blocks = raw.split(/\n{2,}/);
  let buf = '';
  for (const block of blocks) {
    const candidate = buf ? `${buf}\n\n${block}` : block;
    const isMajorHeading = /^#{1,2}\s/.test(block.trim()) && buf.length > 360;
    if ((candidate.length > MD_CHARS_PER_PAGE || isMajorHeading) && buf) {
      chunks.push(buf.trim());
      buf = block;
    } else {
      buf = candidate;
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  if (chunks.length === 0) chunks.push('（空白 Markdown 文档）');

  const sections = chunks.map((content, idx) => ({
    label: `第 ${idx + 1} 页`,
    content,
    width: DEFAULT_LOCKED_WIDTHS.markdown,
    height: Math.min(MAX_SECTION_LOGICAL_HEIGHT, 1080),
  }));

  return { sections, encoding: decoded.encoding };
}

/**
 * 将 TXT 按固定行数分页（UTF-8 / GB18030 自动兼容）
 */
export async function parseTextDocument(
  blob: Blob,
): Promise<{ sections: TextPageSection[]; encoding: string }> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const decoded = decodeTextBuffer(bytes);
  const lines = decoded.text.replace(/\r\n/g, '\n').split('\n');
  const sections: TextPageSection[] = [];

  for (let i = 0; i < Math.max(1, lines.length); i += TXT_LINES_PER_PAGE) {
    const slice = lines.slice(i, i + TXT_LINES_PER_PAGE);
    const estHeight = Math.min(
      MAX_SECTION_LOGICAL_HEIGHT,
      Math.max(460, 72 + slice.length * 26),
    );
    sections.push({
      label: `第 ${sections.length + 1} 页`,
      content: slice.join('\n') || '（空白文本）',
      width: DEFAULT_LOCKED_WIDTHS.text,
      height: estHeight,
    });
  }

  return { sections, encoding: decoded.encoding };
}

/**
 * 读取图片原始分辨率（绝不降采样底图），同时计算长边 ≤ 1000px 的逻辑坐标基准尺寸
 */
export async function loadHighResImageInfo(blob: Blob): Promise<ImagePageInfo> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('图片解码失败，文件可能已损坏或格式不支持。'));
      el.src = objectUrl;
    });
    const logical = computeNormalizedImageLogicalSize(
      img.naturalWidth,
      img.naturalHeight,
      1000,
    );
    return {
      objectUrl,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      logicalWidth: logical.width,
      logicalHeight: logical.height,
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}
