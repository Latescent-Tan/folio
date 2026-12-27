import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';

// 指向构建时经 esbuild(chrome70) 转译并注入 ES2018 Polyfill 的本地离线 Worker（兼容子路径部署）
const PDFJS_ASSET_BASE = `${import.meta.env.BASE_URL || './'}pdfjs/`;

/**
 * 打开本地 PDF Blob：
 * 配置离线 cmaps 与 standard_fonts（由 vite.config.ts 复制到 public/pdfjs/），
 * 确保中文课件 PDF 离线打开也不会变空白，并兼容 Android WebView 70+。
 */
export async function openPdfDocument(blob: Blob): Promise<PDFDocumentProxy> {
  const { GlobalWorkerOptions, getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const assetBase = new URL(PDFJS_ASSET_BASE, document.baseURI);
  GlobalWorkerOptions.workerSrc = new URL('pdf.worker.compat.mjs', assetBase).href;
  const buffer = await blob.arrayBuffer();
  const data = new Uint8Array(buffer);
  const loadingTask = getDocument({
    data,
    cMapUrl: new URL('cmaps/', assetBase).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('standard_fonts/', assetBase).href,
  });
  return loadingTask.promise;
}

export interface RenderedPageInfo {
  width: number;
  height: number;
  rotation: number;
}

/**
 * 懒加载渲染单页 PDF 到 Canvas：
 * - 严格尊重原页旋转角度（rotate）与宽高比；
 * - 按 devicePixelRatio 最高 2x 高清渲染，避免大屏糊字或手机爆内存；
 * - 支持传入 abort/cancel 管理，快速翻页/缩放时自动取消旧渲染任务。
 */
export async function renderPdfPageToCanvas(params: {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  canvas: HTMLCanvasElement;
  scale: number;
  onTaskCreated?: (task: RenderTask) => void;
}): Promise<RenderedPageInfo> {
  const { pdfDoc, pageNumber, canvas, scale, onTaskCreated } = params;
  const page = await pdfDoc.getPage(pageNumber);

  const baseViewport = page.getViewport({ scale: 1 });
  const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
  const renderViewport = page.getViewport({ scale: scale * dpr });

  canvas.width = Math.max(1, Math.floor(renderViewport.width));
  canvas.height = Math.max(1, Math.floor(renderViewport.height));
  canvas.style.width = `${Math.max(1, Math.round(baseViewport.width * scale))}px`;
  canvas.style.height = `${Math.max(1, Math.round(baseViewport.height * scale))}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      width: baseViewport.width,
      height: baseViewport.height,
      rotation: page.rotate,
    };
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const task = page.render({
    canvas,
    canvasContext: ctx,
    viewport: renderViewport,
  });
  onTaskCreated?.(task);
  await task.promise;

  return {
    width: baseViewport.width,
    height: baseViewport.height,
    rotation: page.rotate,
  };
}
