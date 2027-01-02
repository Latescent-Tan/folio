import { PDFDocument, rgb } from 'pdf-lib';
import type { PaperTemplateType } from '../../../db/types';
import { readBlobAsArrayBuffer } from '../../../services/backup/blobCompat';

const PAGE_W = 595;
const PAGE_H = 842; // 标准 A4 纵向逻辑尺寸

/**
 * 在 PDF 文档中追加一页纯矢量手写模板纸（无字体依赖、零乱码、放大无限清晰）
 */
export function drawTemplatePage(doc: PDFDocument, template: PaperTemplateType): void {
  const page = doc.addPage([PAGE_W, PAGE_H]);

  // 柔和护眼暖白纸底
  page.drawRectangle({
    x: 0,
    y: 0,
    width: PAGE_W,
    height: PAGE_H,
    color: rgb(0.996, 0.994, 0.98),
  });

  if (template === 'lined') {
    const marginX = 48;
    const topY = PAGE_H - 72;
    const bottomY = 54;
    // 顶部青灰页眉双线
    page.drawLine({
      start: { x: marginX, y: PAGE_H - 46 },
      end: { x: PAGE_W - marginX, y: PAGE_H - 46 },
      thickness: 1.1,
      color: rgb(0.18, 0.435, 0.369),
      opacity: 0.45,
    });
    // 左侧淡红边线
    page.drawLine({
      start: { x: marginX + 24, y: bottomY },
      end: { x: marginX + 24, y: topY + 22 },
      thickness: 0.7,
      color: rgb(0.84, 0.46, 0.46),
      opacity: 0.45,
    });
    // 横线（28pt 行距）
    for (let y = topY; y >= bottomY; y -= 28) {
      page.drawLine({
        start: { x: marginX, y },
        end: { x: PAGE_W - marginX, y },
        thickness: 0.55,
        color: rgb(0.8, 0.79, 0.74),
      });
    }
    return;
  }

  if (template === 'grid') {
    const step = 18;
    const startX = 34;
    const endX = PAGE_W - 34;
    const startY = 36;
    const endY = PAGE_H - 36;

    let col = 0;
    for (let x = startX; x <= endX; x += step) {
      const major = col % 5 === 0;
      page.drawLine({
        start: { x, y: startY },
        end: { x, y: endY },
        thickness: major ? 0.7 : 0.4,
        color: major ? rgb(0.71, 0.77, 0.74) : rgb(0.84, 0.85, 0.81),
      });
      col += 1;
    }

    let row = 0;
    for (let y = startY; y <= endY; y += step) {
      const major = row % 5 === 0;
      page.drawLine({
        start: { x: startX, y },
        end: { x: endX, y },
        thickness: major ? 0.7 : 0.4,
        color: major ? rgb(0.71, 0.77, 0.74) : rgb(0.84, 0.85, 0.81),
      });
      row += 1;
    }
    return;
  }

  if (template === 'dot') {
    const step = 20;
    for (let x = 38; x <= PAGE_W - 38; x += step) {
      for (let y = 40; y <= PAGE_H - 40; y += step) {
        page.drawCircle({
          x,
          y,
          size: 0.95,
          color: rgb(0.72, 0.71, 0.65),
          opacity: 0.85,
        });
      }
    }
    return;
  }

  // cornell：康奈尔笔记纸（顶部标题区 + 左侧线索栏 + 右侧正文横线区 + 底部总结区）
  const padX = 32;
  const topBorder = PAGE_H - 34;
  const headerBottom = PAGE_H - 96;
  const summaryTop = 152;
  const bottomBorder = 34;
  const cueRight = padX + 160;

  // 淡色分区底纹
  page.drawRectangle({
    x: padX,
    y: headerBottom,
    width: PAGE_W - padX * 2,
    height: topBorder - headerBottom,
    color: rgb(0.918, 0.953, 0.941),
    opacity: 0.75,
  });
  page.drawRectangle({
    x: padX,
    y: summaryTop,
    width: cueRight - padX,
    height: headerBottom - summaryTop,
    color: rgb(0.968, 0.961, 0.933),
    opacity: 0.8,
  });
  page.drawRectangle({
    x: padX,
    y: bottomBorder,
    width: PAGE_W - padX * 2,
    height: summaryTop - bottomBorder,
    color: rgb(1, 0.973, 0.922),
    opacity: 0.7,
  });

  // 右侧正文横线
  for (let y = headerBottom - 26; y >= summaryTop + 14; y -= 26) {
    page.drawLine({
      start: { x: cueRight + 10, y },
      end: { x: PAGE_W - padX - 8, y },
      thickness: 0.5,
      color: rgb(0.81, 0.8, 0.75),
    });
  }

  // 底部总结区淡横线
  for (let y = summaryTop - 28; y >= bottomBorder + 16; y -= 26) {
    page.drawLine({
      start: { x: padX + 10, y },
      end: { x: PAGE_W - padX - 10, y },
      thickness: 0.5,
      color: rgb(0.86, 0.82, 0.73),
    });
  }

  // 分区主框线
  page.drawRectangle({
    x: padX,
    y: bottomBorder,
    width: PAGE_W - padX * 2,
    height: topBorder - bottomBorder,
    borderColor: rgb(0.18, 0.435, 0.369),
    borderWidth: 1.0,
    borderOpacity: 0.55,
  });
  page.drawLine({
    start: { x: padX, y: headerBottom },
    end: { x: PAGE_W - padX, y: headerBottom },
    thickness: 1.0,
    color: rgb(0.18, 0.435, 0.369),
    opacity: 0.55,
  });
  page.drawLine({
    start: { x: padX, y: summaryTop },
    end: { x: PAGE_W - padX, y: summaryTop },
    thickness: 1.0,
    color: rgb(0.18, 0.435, 0.369),
    opacity: 0.55,
  });
  page.drawLine({
    start: { x: cueRight, y: summaryTop },
    end: { x: cueRight, y: headerBottom },
    thickness: 1.0,
    color: rgb(0.18, 0.435, 0.369),
    opacity: 0.55,
  });
}

export async function createNotebookPdfBlob(
  template: PaperTemplateType,
  initialPages = 2,
): Promise<{
  blob: Blob;
  pageCount: number;
  fileSizeKB: number;
  sectionLabels: string[];
}> {
  const safeCount = Math.max(1, Math.min(20, Math.floor(initialPages) || 2));
  const doc = await PDFDocument.create();
  for (let i = 0; i < safeCount; i += 1) {
    drawTemplatePage(doc, template);
  }
  const bytes = await doc.save();
  const blob = new Blob([bytes.slice().buffer], { type: 'application/pdf' });
  return {
    blob,
    pageCount: safeCount,
    fileSizeKB: Math.max(1, Math.round(blob.size / 1024)),
    sectionLabels: Array.from({ length: safeCount }, (_, i) => `第 ${i + 1} 页`),
  };
}

export async function appendNotebookPageBlob(
  existingBlob: Blob,
  template: PaperTemplateType,
): Promise<{ blob: Blob; pageCount: number; fileSizeKB: number }> {
  const srcBytes = await readBlobAsArrayBuffer(existingBlob);
  const doc = await PDFDocument.load(srcBytes);
  drawTemplatePage(doc, template);
  const bytes = await doc.save();
  const blob = new Blob([bytes.slice().buffer], { type: 'application/pdf' });
  return {
    blob,
    pageCount: doc.getPageCount(),
    fileSizeKB: Math.max(1, Math.round(blob.size / 1024)),
  };
}

/**
 * Append a new blank page to any notebook PDF:
 * - For built-in / JSON templates: draws the vector template page.
 * - For image template notebooks: reuses an existing body page from the PDF itself
 *   (skipping page 0 when hasCover is true). Annotations live in IndexedDB separately,
 *   so copying the PDF page never duplicates ink.
 * - Edge case (only cover page remains): never duplicates the cover; appends a clean
 *   blank lined page and reports fallbackUsed = true.
 */
export async function appendNotebookPageFromPdfBlob(
  existingBlob: Blob,
  options: {
    template?: PaperTemplateType;
    isImageTemplate?: boolean;
    hasCover?: boolean;
  },
): Promise<{ blob: Blob; pageCount: number; fileSizeKB: number; fallbackUsed: boolean }> {
  const srcBytes = await readBlobAsArrayBuffer(existingBlob);
  const doc = await PDFDocument.load(srcBytes);
  const count = doc.getPageCount();
  let fallbackUsed = false;

  if (options.isImageTemplate) {
    const bodyIndex = options.hasCover ? 1 : 0;
    if (count > bodyIndex) {
      const [copied] = await doc.copyPages(doc, [bodyIndex]);
      doc.addPage(copied);
    } else {
      fallbackUsed = true;
      drawTemplatePage(doc, options.template ?? 'lined');
    }
  } else {
    drawTemplatePage(doc, options.template ?? 'lined');
  }

  const bytes = await doc.save();
  const blob = new Blob([bytes.slice().buffer], { type: 'application/pdf' });
  return {
    blob,
    pageCount: doc.getPageCount(),
    fileSizeKB: Math.max(1, Math.round(blob.size / 1024)),
    fallbackUsed,
  };
}

export async function removeNotebookPageBlob(
  existingBlob: Blob,
  pageIndexZeroBased: number,
): Promise<{ blob: Blob; pageCount: number; fileSizeKB: number }> {
  const srcBytes = await readBlobAsArrayBuffer(existingBlob);
  const doc = await PDFDocument.load(srcBytes);
  const count = doc.getPageCount();
  if (count <= 1) {
    throw new Error('笔记本至少需要保留 1 页，如需删除整本请在书架操作。');
  }
  const safeIdx = Math.min(Math.max(0, pageIndexZeroBased), count - 1);
  doc.removePage(safeIdx);
  const bytes = await doc.save();
  const blob = new Blob([bytes.slice().buffer], { type: 'application/pdf' });
  return {
    blob,
    pageCount: doc.getPageCount(),
    fileSizeKB: Math.max(1, Math.round(blob.size / 1024)),
  };
}
