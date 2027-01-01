import type { PDFDocumentProxy, PDFPageProxy, PDFWorker, RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';

const PDFJS_ASSET_BASE = `${import.meta.env.BASE_URL || './'}pdfjs/`;
const RANGE_BYTES = 256 * 1024;
export const LARGE_PDF_BYTES = 4 * 1024 * 1024;
export const THUMBNAIL_WIDTH = 160;
const MAX_BITMAP_PIXELS = 6_000_000;
const MAX_BITMAP_SIDE = 4096;
const rangeWorkers = new WeakMap<PDFDocumentProxy, PDFWorker>();

export function readBlobBytes(blob: Blob): Promise<ArrayBuffer> {
  return typeof blob.arrayBuffer === 'function' ? blob.arrayBuffer() : new Response(blob).arrayBuffer();
}

function checkActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

/** Keep the offline, subpath-aware worker. A large file is read from the local Blob in ranges. */
export async function openPdfDocument(
  blob: Blob, signal?: AbortSignal, onReadError?: () => void,
): Promise<PDFDocumentProxy> {
  const { GlobalWorkerOptions, getDocument, PDFDataRangeTransport, PDFWorker } =
    await import('pdfjs-dist/legacy/build/pdf.mjs');
  checkActive(signal);
  const assetBase = new URL(PDFJS_ASSET_BASE, document.baseURI);
  GlobalWorkerOptions.workerSrc = new URL('pdf.worker.compat.mjs', assetBase).href;
  const useRanges = blob.size > LARGE_PDF_BYTES;
  const initial = new Uint8Array(await readBlobBytes(useRanges ? blob.slice(0, RANGE_BYTES) : blob));
  checkActive(signal);

  // PDFDataRangeTransport has no way to reject a range request. Own the ranged
  // worker so an unreadable Blob can fail the open operation even before GetDoc.
  let opened: PDFDocumentProxy | undefined;
  let interrupt!: (error: DOMException) => void;
  const interrupted = new Promise<never>((_, reject) => { interrupt = reject; });

  class LocalRanges extends PDFDataRangeTransport {
    stopped = false;
    requestDataRange(begin: number, end: number) {
      void readBlobBytes(blob.slice(begin, end)).then(buffer => {
        if (this.stopped) return;
        if (buffer.byteLength !== end - begin) throw new Error('Incomplete PDF segment');
        this.onDataRange(begin, new Uint8Array(buffer));
      }).catch(() => {
        if (this.stopped || task.destroyed) return;
        this.abort();
        if (opened) {
          closePdfDocument(opened);
          onReadError?.();
        } else {
          interrupt(new DOMException('PDF read failed', 'NotReadableError'));
        }
      });
    }
    abort() { this.stopped = true; }
  }

  const range = useRanges ? new LocalRanges(blob.size, initial, true) : undefined;
  const worker = range ? new PDFWorker() : undefined;
  const task = getDocument({
    ...(range ? {
      worker, range, length: blob.size, rangeChunkSize: RANGE_BYTES,
      disableStream: true, disableAutoFetch: true,
    } : { data: initial }),
    cMapUrl: new URL('cmaps/', assetBase).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('standard_fonts/', assetBase).href,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
  });
  const cancel = () => interrupt(new DOMException('Aborted', 'AbortError'));
  signal?.addEventListener('abort', cancel);
  try {
    opened = await Promise.race([task.promise, interrupted]);
    checkActive(signal);
    if (worker) rangeWorkers.set(opened, worker);
    return opened;
  } catch (error) {
    range?.abort();
    // During initial parsing a Terminate round trip can itself wait for the
    // missing range. This worker belongs exclusively to this failed load.
    if (worker) worker.destroy();
    else if (!task.destroyed) void task.destroy().catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

export function closePdfDocument(proxy: PDFDocumentProxy | null) {
  if (!proxy || proxy.loadingTask.destroyed) return;
  const worker = rangeWorkers.get(proxy);
  rangeWorkers.delete(proxy);
  void proxy.loadingTask.destroy().catch(() => {}).finally(() => worker?.destroy());
}

export interface RenderedPageInfo {
  width: number;
  height: number;
  rotation: number;
}

export function pageInfo(page: PDFPageProxy): RenderedPageInfo {
  const { width, height } = page.getViewport({ scale: 1 });
  return { width, height, rotation: page.rotate };
}

/** Cap actual backing-store pixels only. CSS dimensions and logical ink coordinates never change. */
export function bitmapScale(width: number, height: number, requested: number) {
  return Math.min(requested, MAX_BITMAP_SIDE / Math.max(width, height),
    Math.sqrt(MAX_BITMAP_PIXELS / (width * height)));
}

export function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

export async function renderPdfPageToCanvas(params: {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  canvas: HTMLCanvasElement;
  scale: number;
  thumbnail?: boolean;
  signal?: AbortSignal;
  onMeasured?: (page: number, info: RenderedPageInfo) => void;
  onTaskCreated?: (task: RenderTask) => void;
}): Promise<RenderedPageInfo> {
  const { pdfDoc, pageNumber, canvas, scale, thumbnail, signal, onTaskCreated } = params;
  checkActive(signal);
  const page = await pdfDoc.getPage(pageNumber);
  try {
    // getPage itself is asynchronous. Never let a stale response resize a recycled canvas.
    checkActive(signal);
    const info = pageInfo(page);
    params.onMeasured?.(pageNumber, info);
    const dpr = typeof window === 'undefined' ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    const actual = thumbnail
      ? Math.min(THUMBNAIL_WIDTH / info.width, 320 / info.height)
      : bitmapScale(info.width, info.height, scale * dpr);
    const viewport = page.getViewport({ scale: actual });
    const pixels = thumbnail ? Math.round : Math.floor;
    canvas.width = Math.max(1, pixels(viewport.width));
    canvas.height = Math.max(1, pixels(viewport.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas unavailable');
    const task = page.render({ canvas, canvasContext: ctx, viewport, background: '#ffffff' });
    const cancel = () => task.cancel();
    signal?.addEventListener('abort', cancel);
    try {
      onTaskCreated?.(task);
      await task.promise;
      checkActive(signal);
      return info;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  } finally {
    // The raster lives on the canvas. Release decoded scans/operators, even on cancellation.
    // PDF.js defers cleanup if another render of this page is still active.
    page.cleanup();
  }
}

export async function renderPdfThumbnail(
  pdfDoc: PDFDocumentProxy, pageNumber: number, signal: AbortSignal,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  try {
    await renderPdfPageToCanvas({ pdfDoc, pageNumber, canvas, scale: 1, thumbnail: true, signal });
    checkActive(signal);
    const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.72));
    checkActive(signal);
    if (!image) throw new Error('JPEG encoding failed');
    return image;
  } finally {
    releaseCanvas(canvas);
  }
}
