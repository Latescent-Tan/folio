/**
 * 文档批注画布手势纯逻辑控制器：
 * - 手机窄屏或未检测到触控笔时，打开文档默认进入「抓手翻页」模式
 * - 「手指均可写」下双指落屏时，120ms 内误触起笔/擦除立即丢弃防黑点
 * - 双指捏合缩放带 6px 死区防滚屏抖动
 * - 滚动优先驱动内部滚动容器，未消化的垂直残余自动透传给 window，解决手机端翻不动问题
 */

export const MULTI_TOUCH_CANCEL_WINDOW_MS = 120;
export const PINCH_ZOOM_DEADZONE_PX = 6;
export const STALE_TOUCH_POINTER_MS = 1500;

export interface TrackedTouchPointer {
  x: number;
  y: number;
  isPrimary: boolean;
  lastSeenMs: number;
}

/**
 * 清理因漏发 pointerup / pointercancel（例如手指划出画布、系统手势拦截、切页保活或切后台）
 * 而残留在 Map 中的幽灵触控点，防止双指状态与 suppressUntilAllTouchUp 永久锁死。
 */
export function pruneStaleTouchPointers(
  pointers: Map<number, TrackedTouchPointer>,
  incoming: { pointerId: number; isPrimary: boolean; nowMs: number },
  staleMs = STALE_TOUCH_POINTER_MS,
): boolean {
  let pruned = false;
  for (const [id, info] of pointers.entries()) {
    if (id === incoming.pointerId) continue;
    const isDuplicatePrimary = incoming.isPrimary && info.isPrimary;
    const isExpiredOnNewPrimary =
      incoming.isPrimary && incoming.nowMs - info.lastSeenMs > staleMs;
    const isSeverelyStale = incoming.nowMs - info.lastSeenMs > staleMs * 4;
    if (isDuplicatePrimary || isExpiredOnNewPrimary || isSeverelyStale) {
      pointers.delete(id);
      pruned = true;
    }
  }
  return pruned;
}

export function getDefaultPdfTool(
  viewportWidth: number,
  hasDetectedStylus: boolean,
): 'hand' | 'pen' {
  if (viewportWidth < 768 || !hasDetectedStylus) {
    return 'hand';
  }
  return 'pen';
}

export function shouldCancelPendingStrokeForMultiTouch(
  strokeStartedAtMs: number,
  secondFingerAtMs: number,
  windowMs = MULTI_TOUCH_CANCEL_WINDOW_MS,
): boolean {
  if (strokeStartedAtMs <= 0) return false;
  return secondFingerAtMs - strokeStartedAtMs <= windowMs;
}

export interface TwoFingerState {
  dist: number;
  midX: number;
  midY: number;
  baseScale: number;
  anchorDist: number;
}

export interface TwoFingerTransformResult {
  panDx: number;
  panDy: number;
  nextScale: number;
  zoomChanged: boolean;
}

export function computeTwoFingerTransform(
  prev: TwoFingerState,
  curr: { dist: number; midX: number; midY: number },
  minScale = 0.45,
  maxScale = 2.6,
  deadzonePx = PINCH_ZOOM_DEADZONE_PX,
): TwoFingerTransformResult {
  const panDx = curr.midX - prev.midX;
  const panDy = curr.midY - prev.midY;
  const distDelta = Math.abs(curr.dist - prev.anchorDist);

  if (distDelta <= deadzonePx) {
    return {
      panDx,
      panDy,
      nextScale: prev.baseScale,
      zoomChanged: false,
    };
  }

  const ratio = curr.dist / Math.max(10, prev.anchorDist);
  const clamped = Math.max(minScale, Math.min(maxScale, prev.baseScale * ratio));
  return {
    panDx,
    panDy,
    nextScale: Number(clamped.toFixed(2)),
    zoomChanged: true,
  };
}

/**
 * 将手指移动位移转换为滚动增量（moveDeltaX = currX - prevX）：
 * 先驱动 scroller 内部滚动，若内部容器已到顶/底或不可滚动，把垂直残余透传给 window.scrollBy。
 */
export function applyPanDelta(
  scroller: HTMLElement | null,
  moveDeltaX: number,
  moveDeltaY: number,
): { remainingY: number } {
  const desiredScrollX = -moveDeltaX;
  const desiredScrollY = -moveDeltaY;
  let remainingY = desiredScrollY;

  if (scroller) {
    if (desiredScrollX !== 0) {
      scroller.scrollLeft += desiredScrollX;
    }
    const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (maxScrollTop > 1 && desiredScrollY !== 0) {
      const before = scroller.scrollTop;
      const target = Math.max(0, Math.min(maxScrollTop, before + desiredScrollY));
      scroller.scrollTop = target;
      const consumed = target - before;
      remainingY = desiredScrollY - consumed;
    }
  }

  if (Math.abs(remainingY) > 0.25 && typeof window !== 'undefined') {
    window.scrollBy({ top: remainingY, left: 0, behavior: 'auto' });
  }

  return { remainingY };
}
