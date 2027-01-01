import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  anchoredScrollTop, layoutPdfPages, pdfWindow, thumbnailWindow, THUMB_ROW_HEIGHT,
} from '../engine/pdfLayout';
import { isRenderCancellation, PdfRenderQueue } from '../services/pdfRenderQueue';
import {
  bitmapScale, closePdfDocument, LARGE_PDF_BYTES, openPdfDocument, releaseCanvas,
  renderPdfPageToCanvas, renderPdfThumbnail,
} from '../services/pdfRenderer';

const portrait = { width: 595, height: 842, rotation: 0 };
const rotated = { width: 842, height: 595, rotation: 90 };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('pdfjs-dist/legacy/build/pdf.mjs');
});

describe('continuous PDF geometry', () => {
  it('preserves measured page sizes and the visible position while earlier mixed-size pages resolve', () => {
    const sizes = new Map([[1, portrait], [120, rotated]]);
    const initial = layoutPdfPages(240, sizes, portrait, 1.25, 0.35);
    const p120 = initial.rows[119];
    expect(p120.width).toBe(Math.round((842 + Math.round(842 * 0.35) * 2) * 1.25));
    expect(p120.height).toBe(Math.round(595 * 1.25));
    const top = p120.top + 123;
    expect(pdfWindow(initial.rows, top, 500)).toEqual({ first: 120, last: 120, focus: 120 });
    sizes.set(119, rotated);
    const measured = layoutPdfPages(240, sizes, portrait, 1.25, 0.35);
    expect(anchoredScrollTop(initial.rows, measured.rows, top)).toBe(measured.rows[119].top + 123);
    expect(measured.rows[119].size).toBe(rotated);
    expect(measured.rows[200].measured).toBe(false);
    const zoomed = layoutPdfPages(240, sizes, portrait, 2.5, 0);
    expect(zoomed.rows[119].size).toBe(rotated);
    const y = anchoredScrollTop(initial.rows, zoomed.rows, top);
    expect((y - zoomed.rows[119].top) / zoomed.rows[119].height).toBeCloseTo(123 / p120.height);
  });

  it('selects only intersecting pages at boundaries, far jumps, and high zoom-out', () => {
    const { rows, height } = layoutPdfPages(1000, new Map(), portrait, 0.5, 0);
    const top = rows[500].top;
    expect(pdfWindow(rows, top, 421)).toEqual({ first: 501, last: 501, focus: 501 });
    expect(pdfWindow(rows, top + 421, 120)).toMatchObject({ first: 502, last: 502 });
    expect(pdfWindow(rows, 0, 1200)).toEqual({ first: 1, last: 3, focus: 2 });
    expect(pdfWindow(rows, height - 25, 25)).toMatchObject({ first: 1000, last: 1000 });
    expect(pdfWindow(rows, -40, 270).first).toBe(1);
  });

  it('clips thumbnail rows to the exact viewport, including partial and hidden rows', () => {
    const h = THUMB_ROW_HEIGHT;
    expect(thumbnailWindow(400, 0, 0)).toEqual({ start: 0, end: 0 });
    expect(thumbnailWindow(400, 5 * h, 4 * h)).toEqual({ start: 5, end: 9 });
    expect(thumbnailWindow(400, 5 * h - 1, 4 * h + 2)).toEqual({ start: 4, end: 10 });
    expect(thumbnailWindow(400, 399 * h, 2000)).toEqual({ start: 399, end: 400 });
  });
});

describe('page rendering lifecycle', () => {
  const getViewport = ({ scale }: { scale: number }) => ({ width: 800 * scale, height: 1200 * scale });
  const canvas = () => ({ width: 0, height: 0, getContext: () => ({}) }) as unknown as HTMLCanvasElement;
  const pdf = (page: unknown) => ({ getPage: async () => page }) as unknown as PDFDocumentProxy;

  it('reads large local files in ranges and rejects a broken segment without awaiting a stuck worker', async () => {
    vi.stubGlobal('document', { baseURI: 'https://example.test/folio/index.html' });
    const destroy = vi.fn();
    const getDocument = vi.fn(({ range }: { range: { requestDataRange: (a: number, b: number) => void } }) => {
      queueMicrotask(() => range.requestDataRange(512, 1024));
      return { promise: new Promise(() => {}) };
    });
    vi.doMock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
      GlobalWorkerOptions: {}, getDocument, PDFDataRangeTransport: class {},
      PDFWorker: class { destroy = destroy; },
    }));
    const file = new Blob([new Uint8Array(LARGE_PDF_BYTES + 1)]);
    const whole = vi.spyOn(file, 'arrayBuffer');
    vi.spyOn(file, 'slice').mockReturnValueOnce(new Blob([new Uint8Array(256 * 1024)]))
      .mockReturnValueOnce(new Blob([]));
    await expect(openPdfDocument(file)).rejects.toMatchObject({ name: 'NotReadableError' });
    expect(whole).not.toHaveBeenCalled();
    expect(getDocument).toHaveBeenCalledWith(expect.objectContaining({
      disableAutoFetch: true, disableStream: true, length: file.size,
    }));
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('does not acquire a worker or allocate file bytes for an already cancelled open', async () => {
    vi.doMock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
      GlobalWorkerOptions: {}, getDocument: vi.fn(), PDFDataRangeTransport: class {}, PDFWorker: class {},
    }));
    const controller = new AbortController();
    controller.abort();
    const file = new Blob(['small']);
    const read = vi.spyOn(file, 'arrayBuffer');
    await expect(openPdfDocument(file, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).not.toHaveBeenCalled();
  });

  it('limits backing pixels for huge original media boxes while retaining logical coordinates', () => {
    for (const [w, h] of [[18000, 4000], [720, 90000], [20000, 16000]]) {
      const scale = bitmapScale(w, h, 5.2);
      expect(w * scale).toBeLessThanOrEqual(4096);
      expect(h * scale).toBeLessThanOrEqual(4096);
      expect(Math.floor(w * scale) * Math.floor(h * scale)).toBeLessThanOrEqual(6_000_000);
    }
    expect(bitmapScale(600, 800, 2)).toBe(2);
  });

  it('does not resize or paint when getPage completes after the row has left the window', async () => {
    const controller = new AbortController();
    const target = canvas();
    const page = { render: vi.fn(), cleanup: vi.fn(), getViewport };
    const result = renderPdfPageToCanvas({
      pdfDoc: pdf(page), pageNumber: 50, canvas: target, scale: 1, signal: controller.signal,
    });
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(page.render).not.toHaveBeenCalled();
    expect(target.width).toBe(0);
    expect(page.cleanup).toHaveBeenCalledOnce();
  });

  it('cancels a running PDF.js render once and releases page resources', async () => {
    const controller = new AbortController();
    let reject!: (reason: unknown) => void;
    const task = {
      promise: new Promise<void>((_, fail) => { reject = fail; }),
      cancel: vi.fn(() => reject({ name: 'RenderingCancelledException' })),
    };
    const page = { render: () => task, cleanup: vi.fn(), getViewport, rotate: 90 };
    const target = canvas();
    const result = renderPdfPageToCanvas({
      pdfDoc: pdf(page), pageNumber: 1, canvas: target, scale: 1, signal: controller.signal,
      onTaskCreated: () => controller.abort(),
    });
    await expect(result).rejects.toMatchObject({ name: 'RenderingCancelledException' });
    expect(task.cancel).toHaveBeenCalledOnce();
    expect(page.cleanup).toHaveBeenCalledOnce();
    expect(isRenderCancellation(new Error('file'))).toBe(false);
    releaseCanvas(target);
    expect([target.width, target.height]).toEqual([0, 0]);
  });

  it('encodes at 160 px independent of display DPR and discards its temporary canvas', async () => {
    const target = canvas();
    vi.stubGlobal('window', { devicePixelRatio: 3 });
    vi.stubGlobal('document', { createElement: () => target });
    target.toBlob = (resolve, type, quality) => {
      expect([target.width, target.height]).toEqual([160, 240]);
      expect([type, quality]).toEqual(['image/jpeg', 0.72]);
      resolve(new Blob(['jpeg'], { type }));
    };
    const page = { render: () => ({ promise: Promise.resolve() }), cleanup: vi.fn(), getViewport };
    const result = await renderPdfThumbnail(pdf(page), 1, new AbortController().signal);
    expect(result.size).toBe(4);
    expect([target.width, target.height]).toEqual([0, 0]);
    expect(page.cleanup).toHaveBeenCalledOnce();
  });

  it('destroys the PDF.js loading task on close', () => {
    const loadingTask = { destroyed: false, destroy: vi.fn(async () => { loadingTask.destroyed = true; }) };
    const doc = { loadingTask } as unknown as PDFDocumentProxy;
    closePdfDocument(doc);
    closePdfDocument(doc);
    expect(loadingTask.destroy).toHaveBeenCalledOnce();
  });
});

describe('PDF work scheduling', () => {
  it('prioritizes visible pages, limits HD concurrency and serializes background jobs', async () => {
    vi.useFakeTimers();
    const queue = new PdfRenderQueue();
    const events: string[] = [];
    const fail = vi.fn();
    for (const kind of ['thumbnail', 'adjacent', 'visible', 'visible', 'visible', 'thumbnail'] as const) {
      queue.schedule(kind, async () => {
        events.push(kind);
        await new Promise(resolve => setTimeout(resolve, 50));
        events.push('done');
      }, fail);
    }
    await vi.advanceTimersByTimeAsync(1);
    expect(events).toEqual(['visible', 'visible']);
    await vi.runAllTimersAsync();
    expect(events).toEqual([
      'visible', 'visible', 'done', 'visible', 'done', 'done',
      'adjacent', 'done', 'thumbnail', 'done', 'thumbnail', 'done',
    ]);
    expect(fail).not.toHaveBeenCalled();
  });

  it('yields immediately on pointer and scroll activity, resumes only live rows', async () => {
    vi.useFakeTimers();
    const queue = new PdfRenderQueue();
    const attempts: AbortSignal[] = [];
    const fail = vi.fn();
    const cancel = queue.schedule('thumbnail', signal => new Promise<void>((_, reject) => {
      attempts.push(signal);
      signal.addEventListener('abort', () => reject({ name: 'RenderingCancelledException' }));
    }), fail);
    await vi.advanceTimersByTimeAsync(20);
    queue.setInteracting(true);
    await vi.advanceTimersByTimeAsync(700);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].aborted).toBe(true);
    queue.setInteracting(false);
    await vi.advanceTimersByTimeAsync(90);
    queue.deferBackground();
    await vi.advanceTimersByTimeAsync(120);
    expect(attempts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60);
    expect(attempts).toHaveLength(2);
    cancel();
    await vi.runAllTimersAsync();
    expect(attempts[1].aborted).toBe(true);
    expect(attempts).toHaveLength(2);
    expect(fail).not.toHaveBeenCalled();
  });

  it('does not suppress genuine render failures or restart work after teardown', async () => {
    vi.useFakeTimers();
    const queue = new PdfRenderQueue();
    const fail = vi.fn();
    const normal = new Error('decode failed');
    const later = vi.fn(async () => {});
    queue.schedule('visible', async () => { throw { name: 'RenderingCancelledException' }; }, fail);
    queue.schedule('visible', async () => { throw normal; }, fail);
    queue.schedule('thumbnail', later, fail);
    await vi.advanceTimersByTimeAsync(1);
    queue.clear();
    await vi.runAllTimersAsync();
    expect(fail).toHaveBeenCalledExactlyOnceWith(normal);
    expect(later).not.toHaveBeenCalled();
  });
});
