import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { anchoredScrollTop, layoutPdfPages, PAPER_GAP, pdfWindow } from '../engine/pdfLayout';
import type { RenderedPageInfo } from '../services/pdfRenderer';
import { PdfRenderQueue } from '../services/pdfRenderQueue';

export interface OpenPdf {
  proxy: PDFDocumentProxy;
  initialPage: number;
  initialSize: RenderedPageInfo;
}

export function usePdfViewport(options: {
  book: OpenPdf | null;
  enabled: boolean;
  scroller: RefObject<HTMLDivElement>;
  page: number;
  setPage: (page: number) => void;
  scale: number;
  marginRatio: number;
  pendingZoom: RefObject<unknown>;
}) {
  const { book, enabled, scroller, page, setPage, scale, marginRatio, pendingZoom } = options;
  const queue = useMemo(() => new PdfRenderQueue(), [book]);
  const sizes = useMemo(() => new Map<number, RenderedPageInfo>(
    book ? [[book.initialPage, book.initialSize]] : [],
  ), [book]);
  const [revision, setRevision] = useState(0);
  const measure = useCallback((number: number, info: RenderedPageInfo) => {
    if (sizes.has(number)) return;
    sizes.set(number, info);
    setRevision(prev => prev + 1);
  }, [sizes]);
  const layout = useMemo(() => book
    ? layoutPdfPages(book.proxy.numPages, sizes, book.initialSize, scale, marginRatio)
    : null, [book, sizes, revision, scale, marginRatio]);
  const previous = useRef<{ book: OpenPdf; layout: NonNullable<typeof layout>; scale: number }>();
  const [range, setRange] = useState({ first: 1, last: 1 });
  const lastTop = useRef(0);
  const down = useRef(new Set<number>());
  const followOnRelease = useRef(false);
  const refresh = useCallback((follow = false) => {
    const el = scroller.current;
    if (!el || !layout || !el.clientHeight) return;
    const { first, last, focus } = pdfWindow(layout.rows, el.scrollTop, el.clientHeight);
    setRange(old => old.first === first && old.last === last ? old : { first, last });
    if (follow && down.current.size) followOnRelease.current = true;
    if (follow && !down.current.size) {
      // At the ends a short first/last page may never reach the viewport midpoint.
      setPage(el.scrollTop < 1 ? 1 :
        el.scrollTop + el.clientHeight >= el.scrollHeight - 1 ? layout.rows.length : focus);
    }
    lastTop.current = el.scrollTop;
  }, [layout, scroller, setPage]);

  const jump = useCallback((next: number) => {
    const el = scroller.current;
    const row = layout?.rows[next - 1];
    if (el && row) {
      el.scrollTop = row.top - PAPER_GAP;
      refresh();
    }
    setPage(next);
  }, [layout, refresh, scroller, setPage]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!book || !layout || !el || !enabled) return;
    const old = previous.current;
    if (!old || old.book !== book) {
      el.scrollTop = layout.rows[book.initialPage - 1].top - PAPER_GAP;
      el.scrollLeft = 0;
    } else if (old.layout !== layout && !pendingZoom.current) {
      const wasAtEnd = lastTop.current > 0 && lastTop.current + el.clientHeight >= old.layout.height - 1;
      const priorY = old.scale === scale && el.scrollTop < el.scrollHeight - el.clientHeight - 1
        ? el.scrollTop : lastTop.current;
      el.scrollTop = wasAtEnd ? layout.height : anchoredScrollTop(old.layout.rows, layout.rows, priorY);
    }
    previous.current = { book, layout, scale };
    if (!pendingZoom.current) refresh();
    let frame = 0;
    const onScroll = () => {
      queue.deferBackground();
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        refresh(el.scrollTop !== lastTop.current);
      });
    };
    const resize = () => refresh();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    observer?.observe(el);
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', resize);
    return () => {
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', resize);
    };
  }, [book, layout, scale, scroller, enabled, refresh, pendingZoom, queue]);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useLayoutEffect(() => {
    if (!book) previous.current = undefined;
    if (!book || !enabled) return;
    const el = scroller.current;
    if (!el) return;
    const inputRoot = el.closest<HTMLElement>('.pdf-reader-split') ?? el;
    const start = (event: PointerEvent) => {
      down.current.add(event.pointerId);
      queue.setInteracting(true);
    };
    const end = (event: PointerEvent) => {
      if (down.current.delete(event.pointerId) && !down.current.size) {
        queue.setInteracting(false);
        if (followOnRelease.current) refreshRef.current(true);
        followOnRelease.current = false;
      }
    };
    const reset = () => {
      down.current.clear();
      followOnRelease.current = false;
      queue.setInteracting(false);
    };
    inputRoot.addEventListener('pointerdown', start, true);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', reset);
    return () => {
      inputRoot.removeEventListener('pointerdown', start, true);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', reset);
      down.current.clear();
      followOnRelease.current = false;
      queue.clear();
    };
  }, [book, enabled, scroller, queue]);

  const mounted = useMemo(() => !enabled || !layout ? [] :
    layout.rows.slice(Math.max(0, range.first - 2), range.last + 1), [enabled, layout, range]);
  return { layout, mounted, range, jump, queue, measure, refresh, size: layout?.rows[page - 1]?.size };
}
