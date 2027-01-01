import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { RotateCw } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useI18n } from '../../../i18n';
import type { PdfRow } from '../engine/pdfLayout';
import type { PdfRenderQueue } from '../services/pdfRenderQueue';
import { releaseCanvas, renderPdfPageToCanvas, type RenderedPageInfo } from '../services/pdfRenderer';

interface PdfPaperProps {
  pdf: PDFDocumentProxy;
  scroller: RefObject<HTMLDivElement>;
  row: PdfRow;
  queue: PdfRenderQueue;
  scale: number;
  visible: boolean;
  current: boolean;
  showBase: boolean;
  dim: boolean;
  marginRatio: number;
  onFocusPage: (page: number) => void;
  onMeasure: (page: number, info: RenderedPageInfo) => void;
  children?: ReactNode;
}

export function PdfPaper({
  pdf, scroller, row, queue, scale, visible, current, showBase, dim, marginRatio,
  onFocusPage, onMeasure, children,
}: PdfPaperProps) {
  const { t } = useI18n();
  const paper = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [drawnAt, setDrawnAt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const { page, size, top, width, height } = row;
  const ready = drawnAt === scale;
  const eligible = visible || near;

  useEffect(() => {
    const root = scroller.current;
    if (!paper.current || !root) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    // The binary search limits mounted DOM to one neighbor on either side. The observer
    // admits those neighbors for prefetch without waiting for a scroll event.
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root, rootMargin: `${height + 32}px 0px`,
    });
    observer.observe(paper.current);
    return () => observer.disconnect();
  }, [scroller, height]);

  useLayoutEffect(() => {
    const target = canvas.current;
    setDrawnAt(0);
    return () => { if (target) releaseCanvas(target); };
  }, [scale]);

  useLayoutEffect(() => {
    const target = canvas.current;
    if (!target || ready || !eligible) return;
    setFailed(false);
    return queue.schedule(visible ? 'visible' : 'adjacent', async signal => {
      await renderPdfPageToCanvas({
        pdfDoc: pdf, pageNumber: page, canvas: target, scale, signal, onMeasured: onMeasure,
      });
      if (!signal.aborted) setDrawnAt(scale);
    }, () => setFailed(true));
  }, [page, scale, pdf, queue, visible, eligible, ready, onMeasure, retry]);

  return (
    <div
      ref={paper}
      data-pdf-page={page}
      data-pdf-current={current || undefined}
      data-pdf-visible={visible || undefined}
      aria-label={t('pdf.pageLabel', { page })}
      aria-busy={!ready && !failed}
      onPointerDownCapture={event => {
        if (event.isPrimary && !current) onFocusPage(page);
      }}
      className="light-paper-island absolute right-0 left-0 mx-auto rounded-sm bg-[#FAF9F5] shadow-sm ring-1 ring-black/10"
      style={{ width, height, top, filter: dim ? 'brightness(0.88) contrast(0.96)' : undefined }}
    >
      <canvas
        ref={canvas}
        key={scale}
        data-pdf-bitmap={page}
        width={0}
        height={0}
        className="pointer-events-none absolute top-0 bg-white"
        style={{
          left: Math.round(size.width * marginRatio) * scale,
          width: Math.round(size.width * scale), height,
          opacity: ready ? (showBase ? 1 : 0.08) : 0,
        }}
      />
      {!ready && !failed && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white text-xs text-slate-500">
          <span className="h-1 w-24 animate-pulse rounded-full bg-slate-200" />
          <span>{t('pdf.pageLabel', { page })}</span>
        </div>
      )}
      {failed && (
        <button type="button" onClick={() => setRetry(n => n + 1)}
          className="absolute top-6 left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-2 rounded-full bg-slate-100 px-3 py-2 text-sm text-slate-800">
          <RotateCw size={14} />{t('pdf.retryPage')}
        </button>
      )}
      {children}
    </div>
  );
}
