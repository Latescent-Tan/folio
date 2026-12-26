import {
  DEFAULT_LOCKED_WIDTHS,
  MAX_SECTION_LOGICAL_HEIGHT,
  computeNormalizedImageLogicalSize,
} from './documentRegistry';
import { sanitizeDocumentHtml } from './htmlSanitizer';

export const DRM_ERROR_MESSAGE =
  '该电子书受 DRM 版权加密保护，无法在本地直接解析阅读。请导入无 DRM 加密的电子书文件，或转换为 PDF 后再导入。';

export interface EbookSection {
  label: string;
  kind: 'html' | 'image';
  html?: string;
  imageUrl?: string;
  width: number;
  height: number;
  offsetY?: number;
  totalVirtualHeight?: number;
}

export interface ParsedEbook {
  sections: EbookSection[];
  cleanup: () => void;
}

/**
 * 检查 EPUB 容器的 META-INF/encryption.xml 是否含有真正的内容 DRM 加密
 * （IDPF / Adobe 字体混淆不算内容 DRM，不误报！）
 */
export function isEpubEncryptionXmlDrmProtected(xmlText: string): boolean {
  if (!xmlText || !xmlText.includes('EncryptedData')) return false;
  const blocks = xmlText.split(/<(?:\w+:)?EncryptedData\b/i).slice(1);
  if (blocks.length === 0) return false;
  for (const block of blocks) {
    const isFontObfuscation =
      /http:\/\/www\.idpf\.org\/2008\/embedding/i.test(block) ||
      /http:\/\/ns\.adobe\.com\/pdf\/enc#RC/i.test(block);
    if (!isFontObfuscation) {
      return true;
    }
  }
  return false;
}

/**
 * 检查 MOBI / AZW3 的 PalmDOC 头部第 12–13 字节加密标记（大端 uint16 != 0 即受 DRM 保护）
 */
export function isMobiBufferDrmProtected(bytes: Uint8Array): boolean {
  if (bytes.length < 96) return false;
  // PDB 记录表从偏移 78 开始：第 0 条记录的绝对偏移位于 [78..81]
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const record0Offset = dv.getUint32(78, false);
  if (record0Offset === 0 || record0Offset + 14 > bytes.length) return false;
  const encryptionType = dv.getUint16(record0Offset + 12, false);
  return encryptionType !== 0;
}

/**
 * 检测电子书文件是否带 DRM 保护（支持 .epub / .mobi / .azw3）
 */
export async function checkEbookDrm(blob: Blob, ext: string): Promise<boolean> {
  const lower = ext.toLowerCase();
  if (lower === '.mobi' || lower === '.azw3') {
    const header = new Uint8Array(await blob.slice(0, 4096).arrayBuffer());
    return isMobiBufferDrmProtected(header);
  }
  if (lower === '.epub') {
    const JSZipModule = await import('jszip');
    const JSZip = JSZipModule.default ?? JSZipModule;
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const encFile = zip.file('META-INF/encryption.xml');
    if (!encFile) return false;
    const xml = await encFile.async('text');
    return isEpubEncryptionXmlDrmProtected(xml);
  }
  return false;
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * 解析 .cbz 漫画压缩包：保留原始高清图片 Blob（绝不降采样），仅将逻辑坐标归一化至长边 ≤ 1000px
 */
export async function parseCbzDocument(blob: Blob): Promise<ParsedEbook> {
  const JSZipModule = await import('jszip');
  const JSZip = JSZipModule.default ?? JSZipModule;
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());

  const imgNames = Object.keys(zip.files)
    .filter((name) => {
      const f = zip.files[name];
      if (!f || f.dir) return false;
      if (name.includes('__MACOSX')) return false;
      return /\.(png|jpe?g|webp|gif)$/i.test(name);
    })
    .sort(naturalCompare);

  if (imgNames.length === 0) {
    throw new Error('该 CBZ 漫画包中没有找到可读的图片页面。');
  }

  const createdUrls: string[] = [];
  const sections: EbookSection[] = [];

  for (let i = 0; i < imgNames.length; i += 1) {
    const name = imgNames[i];
    const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
    const mime =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.gif'
            ? 'image/gif'
            : 'image/jpeg';
    const rawBlob = await zip.files[name].async('blob');
    const typedBlob = new Blob([rawBlob], { type: mime });
    const url = URL.createObjectURL(typedBlob);
    createdUrls.push(url);

    let logical = { width: DEFAULT_LOCKED_WIDTHS.comic, height: 1000 };
    if (typeof Image !== 'undefined' && i === 0) {
      try {
        const dims = await new Promise<{ w: number; h: number }>((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve({ w: im.naturalWidth, h: im.naturalHeight });
          im.onerror = reject;
          im.src = url;
        });
        logical = computeNormalizedImageLogicalSize(dims.w, dims.h, 1000);
      } catch {
        // 使用默认比例兜底
      }
    }

    sections.push({
      label: `第 ${i + 1} 页`,
      kind: 'image',
      imageUrl: url,
      width: logical.width,
      height: logical.height,
    });
  }

  return {
    sections,
    cleanup: () => {
      createdUrls.forEach((u) => URL.revokeObjectURL(u));
    },
  };
}

/**
 * 解析 .epub / .mobi / .azw3（基于 foliate-js MIT，仅 367KB，按需懒加载）：
 * - 先执行 DRM 预检，加密电子书给出清晰中文提示；
 * - 将章节 HTML 净化（防 XSS）后直接渲染在锁定宽度 720px 的宿主中，
 *   避免 iframe 吞掉手写事件或拦截 html-to-image 截图，并按固定页高分段防止超高 Canvas 白屏。
 */
export async function parseEbookDocument(
  blob: Blob,
  fileName: string,
  ext: string,
): Promise<ParsedEbook> {
  const isDrm = await checkEbookDrm(blob, ext);
  if (isDrm) {
    throw new Error(DRM_ERROR_MESSAGE);
  }

  const createdUrls: string[] = [];
  const cleanup = () => {
    createdUrls.forEach((u) => URL.revokeObjectURL(u));
  };

  try {
    const viewMod = (await import('foliate-js/view.js')) as {
      makeBook: (file: File) => Promise<{
        sections?: Array<{
          id?: string;
          load?: () => Promise<string | Document>;
          createDocument?: () => Promise<Document>;
        }>;
        toc?: Array<{ label?: string; href?: string }>;
        destroy?: () => void;
      }>;
    };

    const file = new File([blob], fileName, {
      type:
        ext.toLowerCase() === '.epub'
          ? 'application/epub+zip'
          : 'application/x-mobipocket-ebook',
    });

    const book = await viewMod.makeBook(file);
    const rawSections = book.sections ?? [];
    if (rawSections.length === 0) {
      cleanup();
      throw new Error('电子书中没有检测到可读章节内容。');
    }

    const lockedWidth = DEFAULT_LOCKED_WIDTHS.ebook;
    const sections: EbookSection[] = [];
    const maxChapters = Math.min(rawSections.length, 200);

    for (let i = 0; i < maxChapters; i += 1) {
      const sec = rawSections[i];
      let html = '';
      if (typeof sec.createDocument === 'function') {
        const doc = await sec.createDocument();
        html = doc?.body?.innerHTML ?? '';
      } else if (typeof sec.load === 'function') {
        const loaded = await sec.load();
        if (typeof loaded === 'string') {
          const match = loaded.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
          html = match ? match[1] : loaded;
          // 某些情况下 foliate-js 返回 blob URL，需读取其文本
          if (html.startsWith('blob:')) {
            try {
              const txt = await (await fetch(html)).text();
              const bodyMatch = txt.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
              html = bodyMatch ? bodyMatch[1] : txt;
              createdUrls.push(loaded);
            } catch {
              html = '<p>该章节采用受隔离资源格式，暂无法内联渲染。</p>';
            }
          }
        } else if (loaded && 'body' in loaded) {
          html = loaded.body?.innerHTML ?? '';
        }
      }

      // 严格 XSS 过滤，同时去掉任何 iframe/script/内联事件
      const safeHtml = sanitizeDocumentHtml(html);
      const chapterLabel =
        book.toc?.[i]?.label?.trim() || `第 ${i + 1} 章`;

      // 简单估算高度并按固定页高分页（精确渲染时会用容器切片保护）
      const plainLen = safeHtml.replace(/<[^>]+>/g, '').length;
      const estHeight = Math.max(
        520,
        Math.min(MAX_SECTION_LOGICAL_HEIGHT * 4, Math.ceil((plainLen / 34) * 26) + 140),
      );
      const sliceCount = Math.max(1, Math.ceil(estHeight / MAX_SECTION_LOGICAL_HEIGHT));
      const wrapped = `<div class="ebook-chapter-body" style="padding:36px 42px;line-height:1.85;font-size:16px;color:#1F2937;">${safeHtml || '<p style="color:#6B7280;">（本章暂无文本内容）</p>'}</div>`;

      for (let k = 0; k < sliceCount; k += 1) {
        const offsetY = k * MAX_SECTION_LOGICAL_HEIGHT;
        sections.push({
          label: sliceCount > 1 ? `${chapterLabel} (${k + 1}/${sliceCount})` : chapterLabel,
          kind: 'html',
          html: wrapped,
          width: lockedWidth,
          height: Math.min(MAX_SECTION_LOGICAL_HEIGHT, Math.max(360, estHeight - offsetY)),
          offsetY,
          totalVirtualHeight: estHeight,
        });
      }
    }

    if (typeof book.destroy === 'function') {
      try {
        book.destroy();
      } catch {
        // 忽略清理异常
      }
    }

    return { sections, cleanup };
  } catch (err) {
    cleanup();
    const msg = err instanceof Error ? err.message : String(err);
    if (/drm|encrypt|cipher|adept|kfx/i.test(msg)) {
      throw new Error(DRM_ERROR_MESSAGE);
    }
    throw new Error(
      `电子书解析失败：${msg}。若为加密或特殊排版电子书，建议转换为无密码 PDF 后再导入。`,
    );
  }
}
