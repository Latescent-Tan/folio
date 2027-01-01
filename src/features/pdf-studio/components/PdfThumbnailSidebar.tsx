import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FileText, X } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useI18n } from '../../../i18n';
import { THUMB_ROW_HEIGHT, thumbnailWindow } from '../engine/pdfLayout';
import type { PdfRenderQueue } from '../services/pdfRenderQueue';
import { renderPdfThumbnail } from '../services/pdfRenderer';
import { attachThumbnailUrl } from '../services/thumbnailUrl';
import type { PdfThumbnailCache } from '../services/pdfThumbnailCache';

interface SidebarProps {
  pdf: PDFDocumentProxy;
  cache: PdfThumbnailCache;
  queue: PdfRenderQueue;
  pageNumber: number;
  onJump: (page: number) => void;
  onClose: () => void;
}

function ThumbnailImage({ image, onError }: { image: Blob; onError: () => void }) {
  const ref = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    if (ref.current) return attachThumbnailUrl(ref.current, image);
  }, [image]);

  return (
    <img ref={ref} alt="" draggable={false} decoding="async" onError={onError}
      className="light-paper-island max-h-full max-w-full rounded-sm bg-white object-contain shadow-sm" />
  );
}

function Thumbnail({ pdf, cache, queue, page }: Pick<SidebarProps, 'pdf' | 'cache' | 'queue'> & { page: number }) {
  const [image, setImage] = useState<Blob>();
  const [failed, setFailed] = useState(false);
  const [skipCache, setSkipCache] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let cancel: (() => void) | undefined;
    const load = async () => {
      const hit = !skipCache && await cache.get(page, controller.signal);
      if (controller.signal.aborted) return;
      if (hit) return setImage(hit);
      cancel = queue.schedule('thumbnail', async signal => {
        const result = await renderPdfThumbnail(pdf, page, signal);
        if (signal.aborted || controller.signal.aborted) return;
        setImage(result);
        void cache.put(page, result, controller.signal);
      }, () => setFailed(true));
    };
    void load().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      cancel?.();
    };
  }, [pdf, cache, queue, page, skipCache]);

  if (failed) return <FileText size={22} className="text-[var(--text-tertiary)]" />;
  if (!image) return <span className="h-full w-full animate-pulse rounded bg-[var(--surface-hover-strong)]" />;
  return (
    <ThumbnailImage image={image} onError={() => {
      setImage(undefined);
      if (skipCache) setFailed(true);
      else setSkipCache(true);
    }} />
  );
}

export function PdfThumbnailSidebar({ pdf, cache, queue, pageNumber, onJump, onClose }: SidebarProps) {
  const { t } = useI18n();
  const list = useRef<HTMLDivElement>(null);
  const tap = useRef<{ page: number; top: number; x: number; y: number; id: number; time: number }>();
  const [range, setRange] = useState({ start: 0, end: 0 });
  const count = pdf.numPages;

  // A mobile browser can suppress the synthetic click after a fling. Accept a
  // stationary single touch exactly once, and leave scrolling and pinching native.
  const trackTap = (event: React.TouchEvent<HTMLButtonElement>) => {
    const start = tap.current;
    const point = event.changedTouches[0];
    if (!start || !point || point.identifier !== start.id || event.touches.length > 1 ||
        list.current?.scrollTop !== start.top || Math.hypot(point.clientX - start.x, point.clientY - start.y) > 8) {
      tap.current = undefined;
    }
  };
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const update = () => {
      const { start, end } = thumbnailWindow(count, el.scrollTop, el.clientHeight);
      setRange(prev => prev.start === start && prev.end === end ? prev : { start, end });
    };
    const scroll = () => { queue.deferBackground(); update(); };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(el);
    el.addEventListener('scroll', scroll, { passive: true });
    window.addEventListener('resize', update);
    update();
    return () => {
      observer?.disconnect();
      el.removeEventListener('scroll', scroll);
      window.removeEventListener('resize', update);
    };
  }, [count, queue]);

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const y = (pageNumber - 1) * THUMB_ROW_HEIGHT;
    if (y < el.scrollTop || y + THUMB_ROW_HEIGHT > el.scrollTop + el.clientHeight) {
      el.scrollTop = y - (el.clientHeight - THUMB_ROW_HEIGHT) / 2;
      setRange(thumbnailWindow(count, el.scrollTop, el.clientHeight));
    }
  }, [pageNumber, count]);

  return (
    <aside id="pdf-thumbnails" aria-label={t('pdf.thumbnails')}
      className="absolute inset-y-0 left-0 z-30 flex w-32 shrink-0 flex-col overflow-hidden rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] shadow-lg sm:relative sm:z-auto sm:w-36 sm:shadow-none">
      <div className="flex shrink-0 items-center justify-between gap-1 border-b border-[var(--divider)] py-1 pr-1 pl-3">
        <h2 className="text-xs font-semibold text-[var(--text-primary)]">{t('pdf.thumbnails')}</h2>
        <button type="button" aria-label={t('common.close')} onClick={onClose}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full hover:bg-[var(--surface-hover)]">
          <X size={16} />
        </button>
      </div>
      <div ref={list} data-testid="pdf-thumbnail-scroll" tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="relative" style={{ height: count * THUMB_ROW_HEIGHT }}>
          {Array.from({ length: range.end - range.start }, (_, offset) => {
            const page = range.start + offset + 1;
            const current = page === pageNumber;
            return (
              <button key={page} type="button" data-thumbnail-page={page}
                aria-label={t('pdf.pageLabel', { page })} aria-current={current ? 'page' : undefined}
                className="absolute inset-x-0 flex w-full touch-manipulation flex-col items-center gap-1 px-2 py-1.5"
                style={{ top: (page - 1) * THUMB_ROW_HEIGHT, height: THUMB_ROW_HEIGHT }}
                onTouchStart={event => {
                  const point = event.touches[0];
                  tap.current = event.touches.length === 1 && list.current ? {
                    page, top: list.current.scrollTop, x: point.clientX, y: point.clientY,
                    id: point.identifier, time: event.timeStamp,
                  } : undefined;
                }}
                onTouchMove={trackTap}
                onTouchCancel={() => { tap.current = undefined; }}
                onTouchEnd={event => {
                  trackTap(event);
                  const start = tap.current;
                  tap.current = undefined;
                  if (event.cancelable && !event.touches.length && start?.page === page &&
                      event.timeStamp - start.time < 500) {
                    event.preventDefault();
                    onJump(page);
                  }
                }}
                onClick={() => onJump(page)}>
                <span className={`pointer-events-none flex h-[118px] w-full items-center justify-center rounded-lg p-1.5 ${current
                  ? 'bg-[var(--accent-container)] ring-2 ring-[var(--accent-primary)]'
                  : 'bg-[var(--surface-hover)] hover:bg-[var(--surface-hover-strong)]'}`}>
                  <Thumbnail pdf={pdf} cache={cache} queue={queue} page={page} />
                </span>
                <span className={`pointer-events-none text-xs tabular-nums ${current ? 'font-bold text-[var(--accent-primary)]' : 'text-[var(--text-secondary)]'}`}>
                  {page}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
