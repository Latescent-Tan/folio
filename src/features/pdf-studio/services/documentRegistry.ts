import type { DocumentFormatCategory } from '../../../db/types';

/** 单个分段/页面的最大逻辑高度，防止长文档在平板/手机端撑爆 Canvas 显存白屏 */
export const MAX_SECTION_LOGICAL_HEIGHT = 1123;

/** 各格式进入批注模式后锁定的默认逻辑基准宽度（px） */
export const DEFAULT_LOCKED_WIDTHS: Record<DocumentFormatCategory, number> = {
  pdf: 595,
  word: 794,
  ppt: 960,
  excel: 1120,
  ebook: 720,
  markdown: 760,
  text: 760,
  image: 1000,
  comic: 1000,
  legacy_office: 794,
};

export const SUPPORTED_DOCUMENT_ACCEPT = [
  '.pdf',
  '.docx',
  '.xlsx',
  '.csv',
  '.pptx',
  '.epub',
  '.mobi',
  '.azw3',
  '.cbz',
  '.md',
  '.markdown',
  '.txt',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.doc',
  '.xls',
  '.ppt',
  '.odt',
  '.ods',
  '.odp',
  '.pages',
  '.key',
  '.numbers',
  '.rtf',
].join(',');

export interface DocumentFormatInfo {
  docType: DocumentFormatCategory;
  fileExtension: string;
  isExperimental: boolean;
  label: string;
  badgeColorClass: string;
  defaultLockedWidth: number;
  defaultMimeType: string;
}

const FORMAT_LABELS: Record<DocumentFormatCategory, string> = {
  pdf: 'PDF',
  word: 'Word',
  excel: 'Excel / CSV',
  ppt: 'PPT',
  ebook: '电子书',
  markdown: 'Markdown',
  text: '纯文本',
  image: '图片',
  comic: '漫画',
  legacy_office: '实验性办公',
};

const FORMAT_BADGE_CLASSES: Record<DocumentFormatCategory, string> = {
  pdf: 'bg-[#FEF2F2] text-[#991B1B] ring-[#FECACA]',
  word: 'bg-[#EFF6FF] text-[#1D4ED8] ring-[#BFDBFE]',
  excel: 'bg-[#ECFDF5] text-[#047857] ring-[#A7F3D0]',
  ppt: 'bg-[#FFF7ED] text-[#C2410C] ring-[#FED7AA]',
  ebook: 'bg-[#F5F3FF] text-[#6D28D9] ring-[#DDD6FE]',
  markdown: 'bg-[#F0FDFA] text-[#0F766E] ring-[#99F6E4]',
  text: 'bg-[#F3F4F6] text-[#374151] ring-[#E5E7EB]',
  image: 'bg-[#FDF2F8] text-[#BE185D] ring-[#FBCFE8]',
  comic: 'bg-[#FEFCE8] text-[#A16207] ring-[#FEF08A]',
  legacy_office: 'bg-[#FFF8EB] text-[#8A5300] ring-[#F2D29B]',
};

export const FORMAT_FILTER_OPTIONS: Array<{
  id: 'all' | DocumentFormatCategory;
  label: string;
}> = [
  { id: 'all', label: '全部格式' },
  { id: 'pdf', label: 'PDF' },
  { id: 'word', label: 'Word' },
  { id: 'excel', label: 'Excel / CSV' },
  { id: 'ppt', label: 'PPT' },
  { id: 'ebook', label: '电子书' },
  { id: 'comic', label: '漫画' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'text', label: '纯文本' },
  { id: 'image', label: '图片' },
  { id: 'legacy_office', label: '实验性预览' },
];

export function getFormatLabel(docType?: DocumentFormatCategory): string {
  return FORMAT_LABELS[docType ?? 'pdf'] ?? 'PDF';
}

export function getFormatBadgeClass(docType?: DocumentFormatCategory): string {
  return FORMAT_BADGE_CLASSES[docType ?? 'pdf'] ?? FORMAT_BADGE_CLASSES.pdf;
}

export function extractFileExtension(fileName: string): string {
  const clean = fileName.trim().toLowerCase();
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx) : '';
}

export function detectDocumentFormat(
  fileName: string,
  mimeType = '',
): DocumentFormatInfo {
  const ext = extractFileExtension(fileName);
  const mime = mimeType.toLowerCase();

  let docType: DocumentFormatCategory = 'pdf';
  let isExperimental = false;
  let defaultMimeType = mimeType || 'application/octet-stream';

  if (ext === '.pdf' || mime === 'application/pdf') {
    docType = 'pdf';
    defaultMimeType = 'application/pdf';
  } else if (ext === '.docx') {
    docType = 'word';
    defaultMimeType =
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  } else if (ext === '.xlsx') {
    docType = 'excel';
    defaultMimeType =
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  } else if (ext === '.csv') {
    docType = 'excel';
    defaultMimeType = 'text/csv';
  } else if (ext === '.pptx') {
    docType = 'ppt';
    defaultMimeType =
      'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  } else if (ext === '.epub' || ext === '.mobi' || ext === '.azw3') {
    docType = 'ebook';
    defaultMimeType =
      ext === '.epub' ? 'application/epub+zip' : 'application/x-mobipocket-ebook';
  } else if (ext === '.cbz') {
    docType = 'comic';
    defaultMimeType = 'application/vnd.comicbook+zip';
  } else if (ext === '.md' || ext === '.markdown') {
    docType = 'markdown';
    defaultMimeType = 'text/markdown';
  } else if (ext === '.txt') {
    docType = 'text';
    defaultMimeType = 'text/plain';
  } else if (
    ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) ||
    mime.startsWith('image/')
  ) {
    docType = 'image';
    defaultMimeType = mime || 'image/png';
  } else if (
    [
      '.doc',
      '.xls',
      '.ppt',
      '.odt',
      '.ods',
      '.odp',
      '.pages',
      '.key',
      '.numbers',
      '.rtf',
    ].includes(ext)
  ) {
    docType = 'legacy_office';
    isExperimental = true;
  } else {
    throw new Error(
      `暂不支持该文件格式（${ext || '无扩展名'}）。常见支持：PDF、DOCX、XLSX、CSV、PPTX、EPUB/MOBI/AZW3/CBZ、MD、TXT、图片，以及实验性支持的 DOC/XLS/PPT/ODT/ODS/ODP/Pages/Key/Numbers/RTF。`,
    );
  }

  let defaultLockedWidth = DEFAULT_LOCKED_WIDTHS[docType];
  if (docType === 'legacy_office') {
    if (ext === '.ppt' || ext === '.odp' || ext === '.key') {
      defaultLockedWidth = DEFAULT_LOCKED_WIDTHS.ppt;
    } else if (ext === '.xls' || ext === '.ods' || ext === '.numbers') {
      defaultLockedWidth = DEFAULT_LOCKED_WIDTHS.excel;
    }
  }

  return {
    docType,
    fileExtension: ext,
    isExperimental,
    label: FORMAT_LABELS[docType],
    badgeColorClass: FORMAT_BADGE_CLASSES[docType],
    defaultLockedWidth,
    defaultMimeType,
  };
}

function startsWithBytes(bytes: Uint8Array, sig: number[]): boolean {
  if (bytes.length < sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (bytes[i] !== sig[i]) return false;
  }
  return true;
}

function isZipHeader(bytes: Uint8Array): boolean {
  return (
    startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWithBytes(bytes, [0x50, 0x4b, 0x07, 0x08])
  );
}

/**
 * 魔数校验：在送入重型解析器前拦住空文件、改后缀伪装文件或明显损坏的文件头
 */
export function validateFileHeader(
  bytes: Uint8Array,
  docType: DocumentFormatCategory,
  fileExtension: string,
): { ok: boolean; reason?: string } {
  if (!bytes || bytes.length === 0) {
    return { ok: false, reason: '文件内容为空，请确认文件未损坏后重试。' };
  }

  const ext = fileExtension.toLowerCase();

  if (docType === 'pdf' || ext === '.pdf') {
    // 兼容前部少量空白的 PDF 文件头
    const slice = bytes.subarray(0, Math.min(1024, bytes.length));
    const header = new TextDecoder('ascii').decode(slice);
    if (!header.includes('%PDF-')) {
      return {
        ok: false,
        reason: '未检测到有效的 PDF 文件头（%PDF-），该文件可能已损坏或并非真实 PDF。',
      };
    }
    return { ok: true };
  }

  if (
    ['.docx', '.xlsx', '.pptx', '.epub', '.cbz', '.odt', '.ods', '.odp'].includes(
      ext,
    )
  ) {
    if (!isZipHeader(bytes)) {
      return {
        ok: false,
        reason: `该 ${ext.toUpperCase()} 文件结构异常（并非标准容器包），可能已损坏或被改过后缀名。`,
      };
    }
    return { ok: true };
  }

  if (docType === 'image') {
    const isPng = startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47]);
    const isJpg = startsWithBytes(bytes, [0xff, 0xd8, 0xff]);
    const isGif = startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38]);
    const isWebp =
      startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) &&
      bytes.length >= 12 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50;
    if (!isPng && !isJpg && !isGif && !isWebp) {
      return {
        ok: false,
        reason: '未识别到有效的 PNG / JPG / GIF / WEBP 图片文件头，文件可能已损坏。',
      };
    }
    return { ok: true };
  }

  return { ok: true };
}

/**
 * 手写笔优先（防手掌误触）判定：
 * - 开启时，仅拦截手指 touch 用于拖动/捏合；
 * - 触控笔 pen 与电脑普通鼠标 mouse 始终允许正常书写，方便桌面验收！
 */
export function shouldAllowWriting(
  pointerType: string,
  stylusOnlyMode: boolean,
): boolean {
  if (!stylusOnlyMode) return true;
  if (pointerType === 'pen' || pointerType === 'mouse') return true;
  return pointerType !== 'touch';
}

/**
 * 安全计算 Canvas DPR：
 * 避免宽表格或放大时 Canvas 像素维度超过移动端/平板上限导致白屏爆显存
 */
export function computeSafeCanvasDpr(
  displayW: number,
  displayH: number,
  rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
): number {
  const safeW = Math.max(1, displayW);
  const safeH = Math.max(1, displayH);
  const maxDim = 4096;
  const maxArea = 12_000_000;
  let dpr = Math.min(Math.max(1, rawDpr), 2);
  if (safeW * dpr > maxDim) dpr = maxDim / safeW;
  if (safeH * dpr > maxDim) dpr = Math.min(dpr, maxDim / safeH);
  if (safeW * safeH * dpr * dpr > maxArea) {
    dpr = Math.min(dpr, Math.sqrt(maxArea / (safeW * safeH)));
  }
  return Math.max(0.5, Number(dpr.toFixed(3)));
}

/**
 * 图片/漫画逻辑坐标系归一化（长边 ≤ 1000px，仅用于批注坐标系基准，绝不降低底图清晰度）
 */
export function computeNormalizedImageLogicalSize(
  naturalWidth: number,
  naturalHeight: number,
  maxLongEdge = 1000,
): { width: number; height: number } {
  const w = Math.max(1, naturalWidth || 800);
  const h = Math.max(1, naturalHeight || 600);
  const longEdge = Math.max(w, h);
  if (longEdge <= maxLongEdge) {
    return { width: Math.round(w), height: Math.round(h) };
  }
  const ratio = maxLongEdge / longEdge;
  return {
    width: Math.max(1, Math.round(w * ratio)),
    height: Math.max(1, Math.round(h * ratio)),
  };
}
