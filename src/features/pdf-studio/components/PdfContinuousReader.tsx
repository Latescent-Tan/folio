import { useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import type { PdfDocumentRecord } from '../../../db/types';
import { applyPanDelta } from '../engine/gestureController';
import { safeSetPointerCapture } from '../engine/stylusEngine';
import type { OpenPdf, usePdfViewport } from '../hooks/usePdfViewport';
import { flushThumbnailAccesses, PdfThumbnailCache } from '../services/pdfThumbnailCache';
import { PdfPaper } from './PdfPaper';
import { PdfThumbnailSidebar } from './PdfThumbnailSidebar';

interface ScrollerProps {
  scroller: RefObject<HTMLDivElement>;
  continuous?: boolean;
  children: ReactNode;
}

/** The stage handles middle-button panning on the paper. Handle the space around it here. */
export function DocumentScroller({ scroller, continuous, children }: ScrollerProps) {
  const pan = useRef<{ x: number; y: number; id: number }>();
  const reset = () => { pan.current = undefined; };
  useEffect(() => {
    window.addEventListener('blur', reset);
    return () => window.removeEventListener('blur', reset);
  }, []);

  return (
    <div
      ref={scroller}
      onMouseDown={e => { if (e.button === 1) e.preventDefault(); }}
      onAuxClick={e => { if (e.button === 1) e.preventDefault(); }}
      onPointerDown={e => {
        if (e.defaultPrevented || e.pointerType !== 'mouse' || (e.button !== 1 && !(e.buttons & 4))) return;
        e.preventDefault();
        pan.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        safeSetPointerCapture(e.currentTarget, e.pointerId);
      }}
      onPointerMove={e => {
        const start = pan.current;
        if (!start || start.id !== e.pointerId) return;
        applyPanDelta(scroller.current, e.clientX - start.x, e.clientY - start.y);
        start.x = e.clientX;
        start.y = e.clientY;
      }}
      onPointerUp={e => { if (pan.current?.id === e.pointerId) reset(); }}
      onPointerCancel={reset}
      onLostPointerCapture={reset}
      className={`folio-ink-scroll min-w-0 flex-1 overflow-auto rounded-3xl bg-[var(--workbench-bg)] ${continuous ? 'pdf-scroll' : 'p-3 sm:p-5'}`}
    >
      {children}
    </div>
  );
}

interface PdfContinuousReaderProps {
  book: OpenPdf;
  documentRecord: PdfDocumentRecord;
  active: boolean;
  scroller: RefObject<HTMLDivElement>;
  viewport: ReturnType<typeof usePdfViewport>;
  page: number;
  scale: number;
  dim: boolean;
  marginRatio: number;
  showThumbnails: boolean;
  onCloseThumbnails: () => void;
  onFocusPage: (page: number) => void;
  renderStage: (page: number, size: { width: number; height: number }) => ReactNode;
}

export function PdfContinuousReader({
  book, documentRecord, active, scroller, viewport, page, scale, dim, marginRatio,
  showThumbnails, onCloseThumbnails, onFocusPage, renderStage,
}: PdfContinuousReaderProps) {
  const { proxy } = book;
  const { uuid, pdfBlob, layerVisibility } = documentRecord;
  const cache = useMemo(() => {
    if (!active) return null;
    const source = [proxy.fingerprints.join('/'), proxy.numPages, pdfBlob.size].join(':');
    return new PdfThumbnailCache(uuid, source);
  }, [uuid, proxy, active, pdfBlob.size]);

  useEffect(() => {
    if (!cache) return;
    const flush = () => { void flushThumbnailAccesses(); };
    const onVisibility = () => { if (document.hidden) flush(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [cache]);

  return (
    <>
      {showThumbnails && cache && (
        <PdfThumbnailSidebar
          pdf={proxy} pageNumber={page} queue={viewport.queue} cache={cache}
          onClose={onCloseThumbnails}
          onJump={target => {
            viewport.jump(target);
            if (window.innerWidth < 640) onCloseThumbnails();
          }}
        />
      )}
      <DocumentScroller scroller={scroller} continuous>
        <div className="relative min-w-full" style={{ height: viewport.layout?.height }}>
          {viewport.mounted.map(row => {
            const visible = row.page >= viewport.range.first && row.page <= viewport.range.last;
            return (
              <PdfPaper
                key={`${proxy.loadingTask.docId}:${row.page}`} pdf={proxy} scroller={scroller}
                row={row} queue={viewport.queue} scale={scale}
                current={page === row.page} visible={visible}
                showBase={layerVisibility.base} dim={dim}
                marginRatio={marginRatio} onMeasure={viewport.measure} onFocusPage={onFocusPage}
              >
                {visible && row.measured && renderStage(row.page, row.size)}
              </PdfPaper>
            );
          })}
        </div>
      </DocumentScroller>
    </>
  );
}
