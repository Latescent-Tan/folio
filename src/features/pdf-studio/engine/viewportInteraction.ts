/**
 * 鼠标与触控板画布视口交互纯逻辑：
 * - Ctrl/Cmd + 滚轮：平滑缩放 + 指针锚点零漂移补偿
 * - Shift + 滚轮：兼容 Windows (deltaY) 与 macOS (deltaX) 横向滚动
 * - 普通滚轮边缘翻页：阈值累积 + 冷却防误翻
 */

export interface SimpleRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ZoomAnchor {
  ratioX: number;
  ratioY: number;
  pointerInViewportX: number;
  pointerInViewportY: number;
}

export interface WheelFlipState {
  accDelta: number;
  lastEventMs: number;
  lastFlipMs: number;
}

function normalizeWheelDelta(delta: number, deltaMode = 0): number {
  if (!Number.isFinite(delta)) return 0;
  if (deltaMode === 1) return delta * 32;
  if (deltaMode === 2) return delta * 400;
  return delta;
}

export function computeWheelZoomScale(
  currentScale: number,
  deltaY: number,
  deltaMode = 0,
  minScale = 0.4,
  maxScale = 2.6,
): number {
  const normalized = normalizeWheelDelta(deltaY, deltaMode);
  const clampedDelta = Math.max(-240, Math.min(240, normalized));
  const rawNext = currentScale * Math.exp(-clampedDelta * 0.0014);
  const clampedScale = Math.max(minScale, Math.min(maxScale, rawNext));
  return Number(clampedScale.toFixed(3));
}

export function computeLogicalZoomScroll(params: {
  scrollLeft: number;
  scrollTop: number;
  pointerX: number;
  pointerY: number;
  oldZoom: number;
  newZoom: number;
}): { scrollLeft: number; scrollTop: number; logicalX: number; logicalY: number } {
  const safeOldZoom = Math.max(0.01, params.oldZoom);
  const logicalX = (params.scrollLeft + params.pointerX) / safeOldZoom;
  const logicalY = (params.scrollTop + params.pointerY) / safeOldZoom;
  return {
    logicalX,
    logicalY,
    scrollLeft: logicalX * params.newZoom - params.pointerX,
    scrollTop: logicalY * params.newZoom - params.pointerY,
  };
}

export function computeZoomAnchor(
  clientX: number,
  clientY: number,
  scrollerRect: { left: number; top: number },
  stageRect: SimpleRect,
): ZoomAnchor {
  const safeW = Math.max(1, stageRect.width);
  const safeH = Math.max(1, stageRect.height);
  return {
    ratioX: (clientX - stageRect.left) / safeW,
    ratioY: (clientY - stageRect.top) / safeH,
    pointerInViewportX: clientX - scrollerRect.left,
    pointerInViewportY: clientY - scrollerRect.top,
  };
}

export function computeZoomScrollDelta(
  anchor: ZoomAnchor,
  scrollerRect: { left: number; top: number },
  nextStageRect: SimpleRect,
): { dx: number; dy: number } {
  const nextAnchorClientX = nextStageRect.left + anchor.ratioX * nextStageRect.width;
  const nextAnchorClientY = nextStageRect.top + anchor.ratioY * nextStageRect.height;
  const desiredClientX = scrollerRect.left + anchor.pointerInViewportX;
  const desiredClientY = scrollerRect.top + anchor.pointerInViewportY;
  return {
    dx: nextAnchorClientX - desiredClientX,
    dy: nextAnchorClientY - desiredClientY,
  };
}

/**
 * 将缩放补偿位移施加到水平滚动容器 scroller 与实际承载纵向滚动的容器（scroller 或 [data-tab-panel]）。
 */
export function applyScrollOffset(
  scroller: HTMLElement | null,
  dx: number,
  dy: number,
): void {
  if (!scroller) return;
  if (Math.abs(dx) > 0.1) {
    scroller.scrollLeft += dx;
  }
  let remainingY = dy;
  if (Math.abs(remainingY) > 0.1) {
    const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (maxScrollTop > 1) {
      const before = scroller.scrollTop;
      const target = Math.max(0, Math.min(maxScrollTop, before + remainingY));
      scroller.scrollTop = target;
      remainingY -= target - before;
    }
  }
  if (Math.abs(remainingY) > 0.25) {
    const panel = scroller.closest<HTMLElement>('[data-tab-panel]');
    if (panel) {
      panel.scrollTop += remainingY;
    } else if (typeof window !== 'undefined') {
      window.scrollBy({ top: remainingY, left: 0, behavior: 'auto' });
    }
  }
}

export function resolveShiftWheelHorizontalDelta(
  deltaX: number,
  deltaY: number,
  deltaMode = 0,
): number {
  const dominant = Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
  return normalizeWheelDelta(dominant, deltaMode);
}

export function evaluateWheelPageFlip(
  state: WheelFlipState,
  input: {
    deltaY: number;
    nowMs: number;
    atTop: boolean;
    atBottom: boolean;
    pageNumber: number;
    totalPages: number;
  },
  options?: {
    threshold?: number;
    cooldownMs?: number;
    resetGapMs?: number;
  },
): { direction: -1 | 0 | 1; nextState: WheelFlipState } {
  const threshold = options?.threshold ?? 40;
  const cooldownMs = options?.cooldownMs ?? 320;
  const resetGapMs = options?.resetGapMs ?? 260;

  if (input.totalPages <= 1 || !Number.isFinite(input.deltaY) || input.deltaY === 0) {
    return {
      direction: 0,
      nextState: { accDelta: 0, lastEventMs: input.nowMs, lastFlipMs: state.lastFlipMs },
    };
  }

  const canGoNext = input.deltaY > 0 && input.atBottom && input.pageNumber < input.totalPages;
  const canGoPrev = input.deltaY < 0 && input.atTop && input.pageNumber > 1;
  if (!canGoNext && !canGoPrev) {
    return {
      direction: 0,
      nextState: { accDelta: 0, lastEventMs: input.nowMs, lastFlipMs: state.lastFlipMs },
    };
  }

  const sameDir =
    state.accDelta === 0 || (state.accDelta > 0 && input.deltaY > 0) || (state.accDelta < 0 && input.deltaY < 0);
  const withinGap = input.nowMs - state.lastEventMs <= resetGapMs;
  const baseAcc = sameDir && withinGap ? state.accDelta : 0;
  const nextAcc = baseAcc + input.deltaY;

  if (Math.abs(nextAcc) >= threshold && input.nowMs - state.lastFlipMs >= cooldownMs) {
    return {
      direction: nextAcc > 0 ? 1 : -1,
      nextState: { accDelta: 0, lastEventMs: input.nowMs, lastFlipMs: input.nowMs },
    };
  }

  return {
    direction: 0,
    nextState: { accDelta: nextAcc, lastEventMs: input.nowMs, lastFlipMs: state.lastFlipMs },
  };
}
