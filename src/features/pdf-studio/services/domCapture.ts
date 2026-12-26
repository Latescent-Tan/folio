import type {
  LayerVisibility,
  PageOverlayElement,
  TapeMask,
  VectorStroke,
} from '../../../db/types';
import { renderStrokeToCanvas } from '../engine/canvasRender';
import { computeSafeCanvasDpr } from './documentRegistry';

export interface CaptureCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CaptureRegionResult {
  dataUrl: string;
  fallbackWarning?: string;
}

function drawVisibleAnnotations(params: {
  ctx: CanvasRenderingContext2D;
  offsetX: number;
  offsetY: number;
  scale: number;
  strokes: VectorStroke[];
  elements: PageOverlayElement[];
  layerVisibility: LayerVisibility;
}) {
  const { ctx, offsetX, offsetY, scale, strokes, elements, layerVisibility } = params;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(offsetX, offsetY);

  const visibleStrokes = strokes.filter((s) => layerVisibility[s.layerId]);
  for (const s of visibleStrokes) {
    if (s.brush === 'highlighter') renderStrokeToCanvas(ctx, s);
  }
  for (const s of visibleStrokes) {
    if (s.brush !== 'highlighter') renderStrokeToCanvas(ctx, s);
  }

  const visibleTexts = elements.filter(
    (el) => el.kind === 'text' && el.text && layerVisibility[el.layerId],
  );
  for (const el of visibleTexts) {
    ctx.fillStyle = el.color ?? '#1F2937';
    ctx.font = `500 ${el.fontSize ?? 14}px "Google Sans", "Noto Sans SC", "PingFang SC", "Roboto", "Microsoft YaHei", sans-serif`;
    ctx.fillText(el.text ?? '', el.x + 4, el.y + (el.fontSize ?? 14));
  }
  ctx.restore();
}

/**
 * 优雅三级兜底的 DOM 转 Canvas 捕获：
 * - 遇到跨域字体 / 样式表 / iframe / 隔离 DOM 拦截时，先尝试 skipFonts 降级；
 * - 若仍受限，返回清晰中文提示并回退截取可见画布与批注层，绝不静默空白！
 */
async function safeHtmlToCanvas(
  el: HTMLElement,
  baseWidth: number,
  baseHeight: number,
): Promise<{ canvas: HTMLCanvasElement | null; warning?: string }> {
  // 如果底图里只有一个同源/blob/data 图片，直接绘制原图（零 CORS 报错且最高清）
  const imgs = el.querySelectorAll('img');
  if (imgs.length === 1 && (el.textContent ?? '').trim() === '') {
    const img = imgs[0];
    if (img.complete && img.naturalWidth > 0) {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d');
      if (ctx) {
        try {
          ctx.drawImage(img, 0, 0);
          return { canvas: c };
        } catch {
          // 继续尝试 html-to-image
        }
      }
    }
  }

  const hasIframe = el.querySelectorAll('iframe').length > 0;
  const { toCanvas } = await import('html-to-image');
  const ratio = computeSafeCanvasDpr(baseWidth, baseHeight, 1.5);

  // 第 1 级：完整渲染
  try {
    const c = await toCanvas(el, {
      pixelRatio: ratio,
      width: baseWidth,
      height: baseHeight,
      backgroundColor: '#FFFFFF',
      cacheBust: false,
      timeout: 12000,
    });
    if (c.width > 0 && c.height > 0) {
      return {
        canvas: c,
        warning: hasIframe
          ? '检测到文档内含隔离 iframe，浏览器可能隐藏 iframe 内部画面；若截图不全，请改用「另存为 PDF」后框选。'
          : undefined,
      };
    }
  } catch {
    // 进入第 2 级降级
  }

  // 第 2 级：跳过外部/跨域字体嵌入重试
  try {
    const c = await toCanvas(el, {
      pixelRatio: ratio,
      width: baseWidth,
      height: baseHeight,
      backgroundColor: '#FFFFFF',
      cacheBust: false,
      skipFonts: true,
      timeout: 12000,
    });
    if (c.width > 0 && c.height > 0) {
      return {
        canvas: c,
        warning:
          '底层文档包含跨域字体或受保护样式，已自动切换轻量兼容模式截取可见层（文字样式可能略有差异）。',
      };
    }
  } catch {
    // 进入第 3 级兜底
  }

  // 第 3 级：完全拦截时给出友好中文提示，绝不静默空白
  return {
    canvas: null,
    warning:
      '当前文档底层包含受浏览器隔离保护的 iframe、跨域字体或图片，自动截取底图被拦截，已为您回退截取当前可见批注层。如需完整识别原题，建议先将文档另存为 PDF 后再框选，或直接截图到「拍题答疑」上传。',
  };
}

/**
 * 统一 AI 框选截图（兼容 PDF Canvas、高清图片与所有 DOM 排版文档）
 */
export async function captureStageRegion(params: {
  cropRect: CaptureCropRect;
  baseCanvas: HTMLCanvasElement | null;
  baseDomElement?: HTMLElement | null;
  baseWidth: number;
  baseHeight: number;
  strokes: VectorStroke[];
  elements: PageOverlayElement[];
  layerVisibility: LayerVisibility;
  includeNotes: boolean;
}): Promise<CaptureRegionResult> {
  const {
    cropRect,
    baseCanvas,
    baseDomElement,
    baseWidth,
    baseHeight,
    strokes,
    elements,
    layerVisibility,
    includeNotes,
  } = params;

  const targetScale = Math.min(
    2.2,
    1200 / Math.max(200, Math.max(cropRect.width, cropRect.height)),
  );
  const outW = Math.max(60, Math.round(cropRect.width * targetScale));
  const outH = Math.max(40, Math.round(cropRect.height * targetScale));

  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext('2d');
  if (!ctx) return { dataUrl: '', fallbackWarning: '浏览器无法创建截图画布。' };

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, outW, outH);

  let sourceCanvas: HTMLCanvasElement | null = null;
  let fallbackWarning: string | undefined;

  if (baseCanvas && baseCanvas.width > 0 && baseCanvas.height > 0) {
    sourceCanvas = baseCanvas;
  } else if (baseDomElement && layerVisibility.base) {
    const captured = await safeHtmlToCanvas(baseDomElement, baseWidth, baseHeight);
    sourceCanvas = captured.canvas;
    fallbackWarning = captured.warning;
  }

  if (sourceCanvas && layerVisibility.base) {
    const ratioX = sourceCanvas.width / Math.max(1, baseWidth);
    const ratioY = sourceCanvas.height / Math.max(1, baseHeight);
    const sx = Math.max(0, cropRect.x * ratioX);
    const sy = Math.max(0, cropRect.y * ratioY);
    const sw = Math.min(sourceCanvas.width - sx, cropRect.width * ratioX);
    const sh = Math.min(sourceCanvas.height - sy, cropRect.height * ratioY);
    if (sw > 0 && sh > 0) {
      const dx = sx === 0 && cropRect.x < 0 ? -cropRect.x * targetScale : 0;
      const dy = sy === 0 && cropRect.y < 0 ? -cropRect.y * targetScale : 0;
      try {
        ctx.drawImage(
          sourceCanvas,
          sx,
          sy,
          sw,
          sh,
          dx,
          dy,
          (sw / ratioX) * targetScale,
          (sh / ratioY) * targetScale,
        );
      } catch {
        fallbackWarning =
          '底图包含受浏览器跨域保护的资源，已为您回退截取当前可见批注层。';
      }
    }
  }

  if (includeNotes) {
    drawVisibleAnnotations({
      ctx,
      offsetX: -cropRect.x,
      offsetY: -cropRect.y,
      scale: targetScale,
      strokes,
      elements,
      layerVisibility,
    });
  }

  try {
    return { dataUrl: out.toDataURL('image/jpeg', 0.88), fallbackWarning };
  } catch {
    return {
      dataUrl: '',
      fallbackWarning:
        '画布包含跨域受限内容导致无法导出截图，请尝试另存为 PDF 后导入或直接截图上传到「拍题答疑」。',
    };
  }
}

/**
 * 为非 PDF 文档导出当前页/工作表的高清带批注 PNG 快照
 */
export async function exportCurrentSectionPngSnapshot(params: {
  title: string;
  sectionLabel: string;
  baseDomElement: HTMLElement | null;
  baseWidth: number;
  baseHeight: number;
  marginPx: number;
  strokes: VectorStroke[];
  tapes: TapeMask[];
  elements: PageOverlayElement[];
  layerVisibility: LayerVisibility;
}): Promise<{ fileName: string; warning?: string }> {
  const {
    title,
    sectionLabel,
    baseDomElement,
    baseWidth,
    baseHeight,
    marginPx,
    strokes,
    tapes,
    elements,
    layerVisibility,
  } = params;

  const totalW = baseWidth + marginPx * 2;
  const totalH = baseHeight;
  const ratio = computeSafeCanvasDpr(totalW, totalH, 2);

  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(totalW * ratio));
  out.height = Math.max(1, Math.round(totalH * ratio));
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('无法创建快照画布。');

  ctx.fillStyle = marginPx > 0 ? '#FCFBF7' : '#FFFFFF';
  ctx.fillRect(0, 0, out.width, out.height);

  let warning: string | undefined;
  if (baseDomElement && layerVisibility.base) {
    const captured = await safeHtmlToCanvas(baseDomElement, baseWidth, baseHeight);
    warning = captured.warning;
    if (captured.canvas) {
      ctx.drawImage(
        captured.canvas,
        marginPx * ratio,
        0,
        baseWidth * ratio,
        baseHeight * ratio,
      );
    }
  }

  // 绘制可见胶带（未揭开状态）
  ctx.save();
  ctx.scale(ratio, ratio);
  ctx.translate(marginPx, 0);
  for (const t of tapes) {
    if (!layerVisibility[t.layerId] || t.revealed) continue;
    ctx.fillStyle = t.color;
    ctx.fillRect(t.x, t.y, t.width, t.height);
  }
  ctx.restore();

  drawVisibleAnnotations({
    ctx,
    offsetX: marginPx,
    offsetY: 0,
    scale: ratio,
    strokes,
    elements,
    layerVisibility,
  });

  const safeTitle = title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'document';
  const safeLabel = sectionLabel.replace(/[\\/:*?"<>|]/g, '_').trim() || 'page';
  const fileName = `${safeTitle}-${safeLabel}-批注快照.png`;

  const blob = await new Promise<Blob | null>((resolve) =>
    out.toBlob((b) => resolve(b), 'image/png'),
  );
  if (!blob) throw new Error('生成 PNG 快照失败。');

  const { saveOrShareExportFile } = await import('../../../platform/fileExport');
  await saveOrShareExportFile({
    blob,
    fileName,
    mimeType: 'image/png',
    shareTitle: `${title} 批注快照`,
  });

  return { fileName, warning };
}
