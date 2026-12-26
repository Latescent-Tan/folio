import { PDFDocument, rgb, LineCapStyle } from 'pdf-lib';
import { db } from '../../../db/database';
import type {
  LayerVisibility,
  PageOverlayElement,
  PdfDocumentRecord,
  PdfPageAnnotationRecord,
  VectorStroke,
} from '../../../db/types';
import { getStrokeOutline, outlineToSvgPath } from '../engine/strokeEngine';

function hexToRgbColor(hex: string) {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  return rgb(
    Number.isFinite(r) ? r : 0.12,
    Number.isFinite(g) ? g : 0.16,
    Number.isFinite(b) ? b : 0.21,
  );
}

function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; isPng: boolean } {
  const isPng = dataUrl.startsWith('data:image/png');
  const base64 = dataUrl.split(',')[1] ?? '';
  const binStr = atob(base64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i += 1) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return { bytes, isPng };
}

/**
 * 将中文文本框通过浏览器 Offscreen/DOM Canvas 渲染成 2x 高清透明 PNG，
 * 再用 pdf-lib 的 embedPng 写入 PDF，彻底避开 pdf-lib 标准字体不支持中文的乱码/报错问题。
 */
async function renderTextBoxToPngBytes(
  el: PageOverlayElement,
): Promise<Uint8Array | null> {
  if (typeof document === 'undefined') return null;
  const text = (el.text ?? '').trim();
  if (!text) return null;

  const scale = 2;
  const w = Math.max(40, Math.round(el.width));
  const h = Math.max(24, Math.round(el.height));
  const canvas = document.createElement('canvas');
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.scale(scale, scale);

  if (el.bgColor && el.bgColor !== 'transparent') {
    ctx.fillStyle = el.bgColor;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(46, 111, 94, 0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
  }

  const fontSize = el.fontSize ?? 14;
  ctx.fillStyle = el.color ?? '#1F2937';
  ctx.font = `500 ${fontSize}px "Google Sans", "Noto Sans SC", "PingFang SC", "Roboto", "Microsoft YaHei", sans-serif`;
  ctx.textBaseline = 'top';

  const padX = 8;
  const padY = 6;
  const maxW = Math.max(20, w - padX * 2);
  const lineH = fontSize * 1.45;
  let y = padY;

  const paragraphs = text.split('\n');
  for (const para of paragraphs) {
    let line = '';
    for (const ch of para) {
      const test = line + ch;
      if (ctx.measureText(test).width > maxW && line.length > 0) {
        ctx.fillText(line, padX, y);
        line = ch;
        y += lineH;
      } else {
        line = test;
      }
      if (y > h - padY) break;
    }
    if (line && y <= h - padY) {
      ctx.fillText(line, padX, y);
      y += lineH;
    }
  }

  const dataUrl = canvas.toDataURL('image/png');
  return dataUrlToBytes(dataUrl).bytes;
}

export interface ExportPdfResult {
  bytes: Uint8Array;
  fileName: string;
  exportedPages: number;
  skippedMarginStrokes: boolean;
}

export interface ExportPdfOptions {
  doc: PdfDocumentRecord;
  /** 可选注入批注表（便于单元测试直接传入内存数据） */
  annotationsOverride?: Map<number, PdfPageAnnotationRecord>;
}

/**
 * 检查笔迹是否有一部分落在原稿左右留白扩边区（x < 0 或 x > pageWidth）
 */
export function isStrokeOutsideBasePage(
  stroke: VectorStroke,
  baseWidth: number,
): boolean {
  return stroke.points.some(([x]) => x < -0.5 || x > baseWidth + 0.5);
}

/**
 * 使用 pdf-lib（MIT）导出带批注 PDF：
 * - 开启左右扩边时，通过 embedPage 将原页内容可靠向右平移到中央再绘制左右留白笔迹，防止裁切；
 * - 关闭扩边但存在留白笔迹时，忽略留白笔迹并标记 skippedMarginStrokes = true 温和提示；
 * - 手写笔迹按原始矢量路径合并导出，保留荧光笔低透明度、虚线/点线与铅笔质感；
 * - 中文文本框转高清 PNG 嵌入，零编码错零乱码。
 */
export async function exportAnnotatedPdf(
  options: ExportPdfOptions,
): Promise<ExportPdfResult> {
  const { doc, annotationsOverride } = options;
  const sourceBytes = await doc.pdfBlob.arrayBuffer();
  const srcDoc = await PDFDocument.load(sourceBytes);
  const outDoc = await PDFDocument.create();

  const annotationsMap = new Map<number, PdfPageAnnotationRecord>();
  if (annotationsOverride) {
    for (const [k, v] of annotationsOverride.entries()) annotationsMap.set(k, v);
  } else {
    const records = await db.pdfPageAnnotations
      .where('docUuid')
      .equals(doc.uuid)
      .toArray();
    for (const rec of records) annotationsMap.set(rec.pageNumber, rec);
  }

  const pageCount = srcDoc.getPageCount();
  const visibility: LayerVisibility = doc.layerVisibility;
  let skippedMarginStrokes = false;

  for (let i = 0; i < pageCount; i += 1) {
    const pageNumber = i + 1;
    const srcPage = srcDoc.getPage(i);
    const { width: rawW, height: rawH } = srcPage.getSize();
    const rotation = ((srcPage.getRotation().angle % 360) + 360) % 360;
    const isRotated90 = rotation === 90 || rotation === 270;
    const logicalW = isRotated90 ? rawH : rawW;
    const logicalH = isRotated90 ? rawW : rawH;

    const leftMargin = doc.marginExpansionEnabled
      ? Math.round(logicalW * (doc.marginRatio || 0.35))
      : 0;
    const rightMargin = leftMargin;
    const outW = logicalW + leftMargin + rightMargin;
    const outH = logicalH;

    const outPage = outDoc.addPage([outW, outH]);

    // 淡米色扩边纸底，方便辨识左右书写区
    if (leftMargin > 0) {
      outPage.drawRectangle({
        x: 0,
        y: 0,
        width: outW,
        height: outH,
        color: rgb(0.985, 0.982, 0.968),
      });
      outPage.drawLine({
        start: { x: leftMargin, y: 0 },
        end: { x: leftMargin, y: outH },
        thickness: 0.7,
        color: rgb(0.84, 0.82, 0.76),
        dashArray: [4, 4],
      });
      outPage.drawLine({
        start: { x: leftMargin + logicalW, y: 0 },
        end: { x: leftMargin + logicalW, y: outH },
        thickness: 0.7,
        color: rgb(0.84, 0.82, 0.76),
        dashArray: [4, 4],
      });
    }

    // 使用 embedPage 可靠平移原页内容到中间，防止左留白负 X 坐标造成裁切；
    // 对没有任何绘制流（Contents）的纯空白页做容错，避免 pdf-lib 抛 MissingPageContentsEmbeddingError
    if (visibility.base) {
      const hasContents = Boolean(srcPage.node.Contents());
      if (hasContents) {
        const embedded = await outDoc.embedPage(srcPage);
        outPage.drawPage(embedded, {
          x: leftMargin,
          y: 0,
          width: logicalW,
          height: logicalH,
        });
      }
    }

    const ann = annotationsMap.get(pageNumber);
    if (!ann) continue;

    // 过滤可见图层笔迹
    const candidateStrokes = ann.strokes.filter((s) => visibility[s.layerId]);
    const renderStrokes: VectorStroke[] = [];
    for (const s of candidateStrokes) {
      if (!doc.marginExpansionEnabled && isStrokeOutsideBasePage(s, logicalW)) {
        skippedMarginStrokes = true;
        continue;
      }
      renderStrokes.push(s);
    }

    // 先画荧光笔（低透明度），再画普通墨迹
    const orderedStrokes = [
      ...renderStrokes.filter((s) => s.brush === 'highlighter'),
      ...renderStrokes.filter((s) => s.brush !== 'highlighter'),
    ];

    for (const stroke of orderedStrokes) {
      drawStrokeToPdfPage(outPage, stroke, leftMargin, logicalH);
    }

    // 绘制图片与中文文本框元素
    const visibleElements = ann.elements.filter((el) => visibility[el.layerId]);
    for (const el of visibleElements) {
      const drawX = leftMargin + el.x;
      const drawY = logicalH - el.y - el.height;
      if (!doc.marginExpansionEnabled && (el.x + el.width < 0 || el.x > logicalW)) {
        skippedMarginStrokes = true;
        continue;
      }
      try {
        if (el.kind === 'image' && el.imageDataUrl) {
          const { bytes, isPng } = dataUrlToBytes(el.imageDataUrl);
          const embeddedImg = isPng
            ? await outDoc.embedPng(bytes)
            : await outDoc.embedJpg(bytes);
          outPage.drawImage(embeddedImg, {
            x: drawX,
            y: drawY,
            width: el.width,
            height: el.height,
          });
        } else if (el.kind === 'text' && el.text) {
          const pngBytes = await renderTextBoxToPngBytes(el);
          if (pngBytes) {
            const embeddedText = await outDoc.embedPng(pngBytes);
            outPage.drawImage(embeddedText, {
              x: drawX,
              y: drawY,
              width: el.width,
              height: el.height,
            });
          }
        }
      } catch {
        // 单个元素损坏不影响整份 PDF 导出
      }
    }
  }

  const outBytes = await outDoc.save();
  const safeBase = doc.title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'annotated';
  return {
    bytes: outBytes,
    fileName: `${safeBase}-已批注.pdf`,
    exportedPages: pageCount,
    skippedMarginStrokes,
  };
}

function drawStrokeToPdfPage(
  outPage: ReturnType<PDFDocument['addPage']>,
  stroke: VectorStroke,
  offsetX: number,
  logicalH: number,
) {
  if (stroke.points.length === 0) return;
  const color = hexToRgbColor(stroke.color);
  const opacity =
    stroke.brush === 'highlighter'
      ? Math.min(0.28, stroke.opacity)
      : stroke.brush === 'pencil'
        ? Math.min(0.72, stroke.opacity)
        : stroke.opacity;

  // 几何图形规整覆盖层
  if (stroke.shapeOverride) {
    const s = stroke.shapeOverride;
    const dash =
      stroke.lineStyle === 'dashed'
        ? [stroke.size * 3, stroke.size * 2]
        : stroke.lineStyle === 'dotted'
          ? [0.6, stroke.size * 2]
          : undefined;
    if (s.kind === 'line') {
      outPage.drawLine({
        start: { x: offsetX + s.x1, y: logicalH - s.y1 },
        end: { x: offsetX + s.x2, y: logicalH - s.y2 },
        thickness: stroke.size,
        color,
        opacity,
        dashArray: dash,
        lineCap: LineCapStyle.Round,
      });
    } else if (s.kind === 'triangle' && s.vertices && s.vertices.length >= 3) {
      const verts = s.vertices;
      for (let i = 0; i < 3; i += 1) {
        const a = verts[i];
        const b = verts[(i + 1) % 3];
        outPage.drawLine({
          start: { x: offsetX + a[0], y: logicalH - a[1] },
          end: { x: offsetX + b[0], y: logicalH - b[1] },
          thickness: stroke.size,
          color,
          opacity,
          dashArray: dash,
          lineCap: LineCapStyle.Round,
        });
      }
    } else if (s.kind === 'rect') {
      outPage.drawRectangle({
        x: offsetX + Math.min(s.x1, s.x2),
        y: logicalH - Math.max(s.y1, s.y2),
        width: Math.abs(s.x2 - s.x1),
        height: Math.abs(s.y2 - s.y1),
        borderColor: color,
        borderWidth: stroke.size,
        borderOpacity: opacity,
        borderDashArray: dash,
      });
    } else {
      outPage.drawEllipse({
        x: offsetX + (s.x1 + s.x2) / 2,
        y: logicalH - (s.y1 + s.y2) / 2,
        xScale: Math.max(1, Math.abs(s.x2 - s.x1) / 2),
        yScale: Math.max(1, Math.abs(s.y2 - s.y1) / 2),
        borderColor: color,
        borderWidth: stroke.size,
        borderOpacity: opacity,
        borderDashArray: dash,
      });
    }
    return;
  }

  // 虚线 / 点线：忠实沿原始点序列绘制矢量线段
  if (stroke.lineStyle !== 'solid') {
    const dashArray =
      stroke.lineStyle === 'dashed'
        ? [Math.max(4, stroke.size * 2.8), Math.max(3, stroke.size * 1.9)]
        : [0.6, Math.max(3.5, stroke.size * 2.1)];
    for (let i = 1; i < stroke.points.length; i += 1) {
      const a = stroke.points[i - 1];
      const b = stroke.points[i];
      outPage.drawLine({
        start: { x: offsetX + a[0], y: logicalH - a[1] },
        end: { x: offsetX + b[0], y: logicalH - b[1] },
        thickness: Math.max(1.1, stroke.size),
        color,
        opacity,
        dashArray,
        lineCap: LineCapStyle.Round,
      });
    }
    return;
  }

  // 实线：使用 perfect-freehand 矢量轮廓路径写入 PDF
  const outline = getStrokeOutline(stroke);
  const svgPath = outlineToSvgPath(outline);
  if (svgPath) {
    outPage.drawSvgPath(svgPath, {
      x: offsetX,
      y: logicalH,
      color,
      opacity,
    });
  }

  // 铅笔叠加一层极细的微颗粒感断续中心线，保留铅笔韵味
  if (stroke.brush === 'pencil' && stroke.points.length > 2) {
    for (let i = 1; i < stroke.points.length; i += 2) {
      const a = stroke.points[i - 1];
      const b = stroke.points[i];
      outPage.drawLine({
        start: { x: offsetX + a[0], y: logicalH - a[1] },
        end: { x: offsetX + b[0], y: logicalH - b[1] },
        thickness: Math.max(0.8, stroke.size * 0.45),
        color,
        opacity: 0.28,
        dashArray: [1.5, 2.2],
        lineCap: LineCapStyle.Round,
      });
    }
  }
}
