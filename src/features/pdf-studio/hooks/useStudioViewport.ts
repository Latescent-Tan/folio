import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePdfViewport, type OpenPdf } from './usePdfViewport';
import {
  applyScrollOffset,
  computeWheelZoomScale,
  computeZoomAnchor,
  computeZoomScrollDelta,
  evaluateWheelPageFlip,
  resolveShiftWheelHorizontalDelta,
  type WheelFlipState,
  type ZoomAnchor,
} from '../engine/viewportInteraction';

interface StudioViewportOptions {
  activeDocUuid: string | null;
  isActive: boolean;
  isDocLoading: boolean;
  isMissingOriginalBlob: boolean;
  isPdf: boolean;
  book: OpenPdf | null;
  pageNumber: number;
  setPageNumber: (page: number) => void;
  totalPages: number;
  sectionSize: { width: number; height: number };
  marginRatio: number;
}

const computeFitScaleForWidth = (lockedWidth: number, containerWidth?: number) => {
  const measuredAvail =
    containerWidth && containerWidth > 120
      ? containerWidth - 36
      : Math.max(300, window.innerWidth - (window.innerWidth >= 900 ? 180 : 48));
  // 宽表格保留可读缩放，允许横向平滑滚动，绝不缩到蚂蚁大小
  if (lockedWidth > 1200) return Math.max(0.75, Math.min(1, measuredAvail / 1120));
  return Math.max(
    0.45,
    Math.min(1.18, Number((measuredAvail / Math.max(520, lockedWidth + 16)).toFixed(2))),
  );
};

/** Coordinates fit-to-width, page-local zoom anchors and the shared document scroller. */
export function useStudioViewport({
  activeDocUuid, book, isActive, isDocLoading, isMissingOriginalBlob, isPdf,
  pageNumber, setPageNumber, totalPages, sectionSize, marginRatio,
}: StudioViewportOptions) {
  const [scale, setScale] = useState(1);
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const stageWrapperRef = useRef<HTMLDivElement | null>(null);
  const pendingZoomAnchorRef = useRef<(ZoomAnchor & { page?: string }) | null>(null);
  const wheelFlipStateRef = useRef<WheelFlipState>({
    accDelta: 0,
    lastEventMs: 0,
    lastFlipMs: 0,
  });
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const pageNumberRef = useRef(pageNumber);
  pageNumberRef.current = pageNumber;
  const userZoomedRef = useRef<boolean>(false);
  const viewport = usePdfViewport({
    book, enabled: isActive && !isDocLoading && isPdf,
    scroller: scrollContainerRef, page: pageNumber, setPage: setPageNumber,
    scale, marginRatio, pendingZoom: pendingZoomAnchorRef,
  });
  const baseSize = viewport.size ?? sectionSize;
  const baseSizeRef = useRef(baseSize);
  baseSizeRef.current = baseSize;

  const fitWidth = useCallback((width = baseSizeRef.current.width) => {
    userZoomedRef.current = false;
    setScale(computeFitScaleForWidth(width, scrollContainerRef.current?.clientWidth));
  }, []);

  // 转屏 & 侧边栏 260ms 动画收展防抖自愈（280ms 防抖避免过渡期间逐帧重绘 PDF）
  useEffect(() => {
    if (!activeDocUuid || !isActive) return undefined;
    let debounceTimer: number | null = null;
    let lastContainerWidth = scrollContainerRef.current?.clientWidth ?? 0;

    const scheduleRefit = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        const el = scrollContainerRef.current;
        if (!el || !isActive) return;
        const nextW = el.clientWidth;
        if (nextW <= 80) return;
        if (Math.abs(nextW - lastContainerWidth) < 24) return;
        lastContainerWidth = nextW;
        if (!userZoomedRef.current) {
          setScale(computeFitScaleForWidth(baseSizeRef.current.width, nextW));
        }
      }, 280);
    };

    const observer =
      typeof ResizeObserver !== 'undefined' && scrollContainerRef.current
        ? new ResizeObserver(scheduleRefit)
        : null;
    if (observer && scrollContainerRef.current) {
      observer.observe(scrollContainerRef.current);
    }
    window.addEventListener('folio:sidebar-settled', scheduleRefit);
    window.addEventListener('orientationchange', scheduleRefit);

    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      observer?.disconnect();
      window.removeEventListener('folio:sidebar-settled', scheduleRefit);
      window.removeEventListener('orientationchange', scheduleRefit);
    };
  }, [activeDocUuid, isActive, isDocLoading, book]);

  useLayoutEffect(() => {
    if (!book) return;
    const root = scrollContainerRef.current;
    stageWrapperRef.current = root?.querySelector(`[data-pdf-page="${pageNumber}"]`) ?? null;
    baseCanvasRef.current = root?.querySelector(`[data-pdf-bitmap="${pageNumber}"]`) ?? null;
    return () => {
      stageWrapperRef.current = null;
      baseCanvasRef.current = null;
    };
  }, [book, pageNumber, scale, viewport.mounted]);

  // The pointer can be on another visible page, including one rotated relative to the current page.
  const zoomAt = useCallback((nextScale: number, x: number, y: number) => {
    if (nextScale === scaleRef.current) return;
    const scroller = scrollContainerRef.current;
    const target = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-pdf-page]');
    const stage = target && scroller?.contains(target) ? target : stageWrapperRef.current;
    if (scroller && stage) {
      pendingZoomAnchorRef.current = {
        ...computeZoomAnchor(x, y, scroller.getBoundingClientRect(), stage.getBoundingClientRect()),
        page: stage.dataset.pdfPage,
      };
    }
    userZoomedRef.current = true;
    setScale(nextScale);
  }, []);

  // 指针中心缩放锚点补偿：scale 提交到 DOM 后、浏览器绘制前同步回滚，彻底避免漂移或跳回左上角
  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    if (!anchor) return;
    const scroller = scrollContainerRef.current;
    const stage = anchor.page
      ? scroller?.querySelector<HTMLElement>(`[data-pdf-page="${anchor.page}"]`)
      : stageWrapperRef.current;
    if (scroller && stage) {
      const { dx, dy } = computeZoomScrollDelta(
        anchor,
        scroller.getBoundingClientRect(),
        stage.getBoundingClientRect(),
      );
      applyScrollOffset(scroller, dx, dy);
      viewport.refresh(anchor.page !== undefined && anchor.page !== String(pageNumber));
    }
    pendingZoomAnchorRef.current = null;
  }, [scale, pageNumber, viewport.refresh]);

  // 非被动 wheel 监听：Ctrl/Cmd+滚轮指针中心缩放、Shift+滚轮横向滚动、普通滚轮边缘翻页
  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller || !isActive || !activeDocUuid) return undefined;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const currScale = scaleRef.current;
        const nextScale = computeWheelZoomScale(currScale, e.deltaY, e.deltaMode);
        zoomAt(nextScale, e.clientX, e.clientY);
        return;
      }

      if (e.shiftKey && !e.ctrlKey && !e.metaKey && e.deltaX === 0 && e.deltaY !== 0) {
        if (scroller.scrollWidth > scroller.clientWidth) {
          e.preventDefault();
          scroller.scrollLeft += resolveShiftWheelHorizontalDelta(
            0,
            e.deltaY,
            e.deltaMode,
          );
        }
        return;
      }

      if (isPdf && book) return; // Continuous PDF scrolling is native, including at page edges.
      // 普通滚轮：纵向滚动；抵达页面顶/底边后继续滚动平稳翻页
      const panel = scroller.closest<HTMLElement>('[data-tab-panel]');
      const scrollerCanScrollY = scroller.scrollHeight - scroller.clientHeight > 2;
      const vScroller = scrollerCanScrollY ? scroller : panel;
      const atTop = !vScroller || vScroller.scrollTop <= 2;
      const atBottom =
        !vScroller || vScroller.scrollTop + vScroller.clientHeight >= vScroller.scrollHeight - 2;

      const flip = evaluateWheelPageFlip(wheelFlipStateRef.current, {
        deltaY: e.deltaY,
        nowMs: performance.now(),
        atTop,
        atBottom,
        pageNumber: pageNumberRef.current,
        totalPages,
      });
      wheelFlipStateRef.current = flip.nextState;
      if (flip.direction !== 0) {
        e.preventDefault();
        const nextPage = Math.max(
          1,
          Math.min(totalPages, pageNumberRef.current + flip.direction),
        );
        if (nextPage !== pageNumberRef.current) {
          setPageNumber(nextPage);
          if (vScroller) {
            window.requestAnimationFrame(() => {
              vScroller.scrollTop = flip.direction > 0 ? 0 : vScroller.scrollHeight;
            });
          }
        }
      }
    };

    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      scroller.removeEventListener('wheel', onWheel);
    };
  }, [isActive, activeDocUuid, isDocLoading, isMissingOriginalBlob, isPdf, book, totalPages, setPageNumber, zoomAt]);

  const zoomAroundViewportCenter = (nextScale: number) => {
    const scroller = scrollContainerRef.current;
    const clamped = Math.max(0.4, Math.min(2.6, Number(nextScale.toFixed(2))));
    if (!scroller) return;
    const sr = scroller.getBoundingClientRect();
    zoomAt(clamped, sr.left + sr.width / 2, sr.top + sr.height / 2);
  };

  return {
    viewport, scale, setScale, baseSize, fitWidth, zoomAt, zoomAroundViewportCenter,
    baseCanvasRef, scrollContainerRef, stageWrapperRef,
  };
}
