import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  createUuid,
  type AnnotationLayerId,
  type BrushType,
  type LayerVisibility,
  type LineStyle,
  type PageOverlayElement,
  type RawStrokePoint,
  type TapeMask,
  type VectorStroke,
} from '../../../db/types';
import {
  bakeStroke,
  BRUSH_PRESETS,
  detectGeometricShape,
  resolveStrokePressure,
} from '../engine/strokeEngine';
import {
  computePredictedTail,
  extractCoalescedPointerEvents,
  getLowLatency2dContext,
  isRealHardwarePressure,
  resolveStylusButtonOverride,
  safeReleasePointerCapture,
  safeSetPointerCapture,
  shouldRejectTouchForPalm,
  type PressureSensitivity,
  type StylusBarrelAction,
  type StylusTempTool,
} from '../engine/stylusEngine';
import {
  applyEraserSweep,
  getStrokesBounds,
  selectStrokesByLasso,
  transformSelectedStrokes,
  type EraserKind,
} from '../engine/lassoUtils';
import {
  renderAnnotationsToCanvas,
  renderLiveInkLayer,
} from '../engine/canvasRender';
import type { SnapGuide } from '../engine/snapUtils';
import {
  computeSafeCanvasDpr,
  shouldAllowWriting,
} from '../services/documentRegistry';
import {
  MULTI_TOUCH_CANCEL_WINDOW_MS,
  applyPanDelta,
  computeTwoFingerTransform,
  pruneStaleTouchPointers,
  shouldCancelPendingStrokeForMultiTouch,
  type TrackedTouchPointer,
  type TwoFingerState,
} from '../engine/gestureController';
import type { PdfToolMode } from './PdfToolbar';
import { bitmapScale } from '../services/pdfRenderer';
import { PdfElementsLayer } from './PdfElementsLayer';
import type { CropRectLogical } from './AiCropModal';

export interface DiagnosticSamplePayload {
  pointerType?: string;
  pressure?: number;
  coalescedCount?: number;
  tiltX?: number;
  tiltY?: number;
  samplingHz?: number;
  lastStylusKeyCode?: string;
  palmRejectedDelta?: number;
}

interface PdfCanvasStageProps {
  baseCanvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  scrollContainerRef: React.MutableRefObject<HTMLDivElement | null>;
  stageWrapperRef?: React.MutableRefObject<HTMLDivElement | null>;
  customBaseLayer?: React.ReactNode;
  /** In the continuous PDF reader the bitmap is retained independently of the ink surfaces. */
  overlayOnly?: boolean;
  baseWidth: number;
  baseHeight: number;
  scale: number;
  onScaleChange: (nextScale: number, clientX: number, clientY: number) => void;
  marginExpanded: boolean;
  marginRatio: number;
  tool: PdfToolMode;
  brush: BrushType;
  lineStyle: LineStyle;
  color: string;
  size: number;
  smoothing: number;
  pressureSensitivity: PressureSensitivity;
  stylusBarrelAction?: StylusBarrelAction;
  isSpacePanActive?: boolean;
  autoShapeEnabled: boolean;
  eraserKind: EraserKind;
  eraserSize: number;
  eraserMode: 'highlighter_only' | 'all';
  isActive?: boolean;
  softPaperDim?: boolean;
  stylusOnlyMode: boolean;
  hasDetectedStylus?: boolean;
  betaDiagnosticsEnabled?: boolean;
  onDiagnosticSample?: (sample: DiagnosticSamplePayload) => void;
  onStylusDetected?: () => void;
  onStylusAutoSwitchToPen?: () => void;
  onStylusQuickToggle?: (keyCodeLabel: string) => void;
  onStylusTempToolChange?: (tempTool: StylusTempTool | null, codeLabel?: string) => void;
  onCapacitiveTouchEvent?: (event: {
    pointerType: string;
    pressure: number;
    displacementPx: number;
    multiTouch: boolean;
  }) => void;
  activeLayer: AnnotationLayerId;
  layerVisibility: LayerVisibility;
  strokes: VectorStroke[];
  tapes: TapeMask[];
  elements: PageOverlayElement[];
  selectedStrokeIds: string[];
  onSelectedStrokeIdsChange: (ids: string[]) => void;
  onCommitStrokes: (next: VectorStroke[]) => void;
  onCommitTapes: (next: TapeMask[]) => void;
  onUpdateElement: (id: string, patch: Partial<PageOverlayElement>) => void;
  onCommitElements: (next: PageOverlayElement[]) => void;
  onAddTextBoxAt: (x: number, y: number) => void;
  onCropComplete: (rect: CropRectLogical) => void;
}

export function PdfCanvasStage(props: PdfCanvasStageProps) {
  // 底层静态固化画布：仅承载已写完笔迹/胶带/选中框/对齐线，落笔期间绝不重绘！
  const staticCanvasRef = useRef<HTMLCanvasElement>(null);
  // 顶层极速动态落笔层（优先 desynchronized: true）：仅画当前一笔 + 1 帧预测锋
  const liveCanvasRef = useRef<HTMLCanvasElement>(null);
  const liveCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  useLayoutEffect(() => {
    const layers = [staticCanvasRef.current, liveCanvasRef.current];
    return () => {
      liveCtxRef.current = null;
      for (const canvas of layers) {
        if (canvas) canvas.width = canvas.height = 0;
      }
    };
  }, []);
  const localStageWrapperRef = useRef<HTMLDivElement | null>(null);
  // 零重渲染 DOM 悬停光标 ref（直接更新 style.transform，绝不触发 React re-render）
  const hoverCursorElRef = useRef<HTMLDivElement | null>(null);

  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  const [isHandGrabbing, setIsHandGrabbing] = useState(false);

  const activeStrokeRef = useRef<VectorStroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const activeStrokeStartMsRef = useRef<number>(0);
  const strokeHadHwPressureRef = useRef<boolean>(false);
  const tiltSumRef = useRef<{ total: number; count: number }>({ total: 0, count: 0 });
  const predictedTailRef = useRef<RawStrokePoint[]>([]);
  const lastTwoTimesRef = useRef<{ prevMs: number; currMs: number } | null>(null);
  const liveRafRef = useRef<number | null>(null);
  const stylusTempToolRef = useRef<StylusTempTool | null>(null);
  const stylusTempCodeRef = useRef<string | null>(null);
  const middlePanRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);

  // 硬件级防误触状态跟踪
  const hasSeenStylusRef = useRef<boolean>(false);
  const penActiveOrHoverRef = useRef<boolean>(false);
  const penStrokeActiveRef = useRef<boolean>(false);
  const penLastEventMsRef = useRef<number>(0);
  const lastPenUpMsRef = useRef<number>(0);
  const lastDiagPushMsRef = useRef<number>(0);
  const hzWindowRef = useRef<{ startMs: number; count: number; hz: number }>({
    startMs: 0,
    count: 0,
    hz: 0,
  });

  const lassoPolyRef = useRef<Array<[number, number]>>([]);
  const cropStartRef = useRef<{ x: number; y: number } | null>(null);
  const cropRectRef = useRef<CropRectLogical | null>(null);
  const tapeStartRef = useRef<{ x: number; y: number } | null>(null);
  const prevTimeRef = useRef<number>(0);
  const prevPressureRef = useRef<number>(0.5);
  const holdTimerRef = useRef<number | null>(null);
  const lassoDragRef = useRef<{
    mode: 'move' | 'scale';
    startX: number;
    startY: number;
    origStrokes: VectorStroke[];
    originX: number;
    originY: number;
    origSpan: number;
  } | null>(null);
  const eraserDirtyRef = useRef<VectorStroke[] | null>(null);
  const eraserLastPtRef = useRef<{ x: number; y: number } | null>(null);
  const eraserCursorRef = useRef<{ x: number; y: number; radius: number } | null>(null);
  const eraserChangedRef = useRef<boolean>(false);

  const touchPointersRef = useRef<Map<number, TrackedTouchPointer>>(new Map());
  const singlePanLastRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const pinchStateRef = useRef<TwoFingerState | null>(null);
  const suppressUntilAllTouchUpRef = useRef<boolean>(false);
  const touchGestureStartRef = useRef<{
    x: number;
    y: number;
    pressure: number;
    multiTouch: boolean;
  } | null>(null);

  const marginPx = props.marginExpanded ? Math.round(props.baseWidth * props.marginRatio) : 0;
  const totalLogicalW = props.baseWidth + marginPx * 2;
  const displayW = Math.max(1, Math.round(totalLogicalW * props.scale));
  const displayH = Math.max(1, Math.round(props.baseHeight * props.scale));

  const ensureCanvasSize = (canvas: HTMLCanvasElement | null): boolean => {
    if (!canvas) return false;
    const rect = canvas.getBoundingClientRect();
    if (displayW <= 1 || displayH <= 1 || rect.width <= 1 || rect.height <= 1) return false;
    const safeDpr = computeSafeCanvasDpr(displayW, displayH);
    const dpr = props.overlayOnly ? bitmapScale(displayW, displayH, safeDpr) : safeDpr;
    const targetW = Math.max(1, Math.round(displayW * dpr));
    const targetH = Math.max(1, Math.round(displayH * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      liveCtxRef.current = null;
    }
    return true;
  };

  // 重绘底层静态固化画布（落笔移动热路径绝不调用！）
  const redrawStatic = () => {
    const canvas = staticCanvasRef.current;
    if (!ensureCanvasSize(canvas) || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const strokesForRender = eraserDirtyRef.current ?? props.strokes;
    renderAnnotationsToCanvas({
      ctx,
      width: displayW,
      height: displayH,
      offsetX: marginPx,
      scale: props.scale,
      strokes: strokesForRender,
      activeStroke: null,
      tapes: props.tapes,
      visibility: props.layerVisibility,
      selectedBounds: getStrokesBounds(strokesForRender, props.selectedStrokeIds),
      snapGuides,
    });
  };

  // 立即绘制顶层极速动态落笔层（零 React 重渲染）
  const flushLive = () => {
    liveRafRef.current = null;
    const canvas = liveCanvasRef.current;
    if (!ensureCanvasSize(canvas) || !canvas) return;
    if (!liveCtxRef.current) {
      liveCtxRef.current = getLowLatency2dContext(canvas);
    }
    const ctx = liveCtxRef.current;
    if (!ctx) return;
    renderLiveInkLayer({
      ctx,
      width: displayW,
      height: displayH,
      offsetX: marginPx,
      scale: props.scale,
      activeStroke: activeStrokeRef.current,
      predictedTail: predictedTailRef.current,
      hoverCursor: null,
      lassoPolygon: lassoPolyRef.current,
      cropRect: cropRectRef.current,
      eraserCursor:
        (props.isSpacePanActive ? 'hand' : (stylusTempToolRef.current ?? props.tool)) === 'eraser'
          ? eraserCursorRef.current
          : null,
    });
  };

  const scheduleLive = () => {
    if (liveRafRef.current !== null) return;
    liveRafRef.current = window.requestAnimationFrame(flushLive);
  };

  useEffect(() => {
    redrawStatic();
    flushLive();
  }, [
    displayW,
    displayH,
    marginPx,
    props.scale,
    props.strokes,
    props.tapes,
    props.layerVisibility.base,
    props.layerVisibility.lecture,
    props.layerVisibility.review,
    props.selectedStrokeIds,
    snapGuides,
    props.isActive,
    props.tool,
    props.eraserSize,
  ]);

  useEffect(
    () => () => {
      if (liveRafRef.current !== null) window.cancelAnimationFrame(liveRafRef.current);
      if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
    },
    [],
  );

  const toLogical = (clientX: number, clientY: number) => {
    const rect = liveCanvasRef.current!.getBoundingClientRect();
    return {
      x: (clientX - rect.left) / props.scale - marginPx,
      y: (clientY - rect.top) / props.scale,
    };
  };

  const hideDomHoverCursor = () => {
    const el = hoverCursorElRef.current;
    if (!el) return;
    el.style.opacity = '0';
  };

  const updateDomHoverCursor = (
    clientX: number,
    clientY: number,
    activeTool: PdfToolMode,
  ) => {
    const el = hoverCursorElRef.current;
    const canvas = liveCanvasRef.current;
    if (!el || !canvas) return;
    if (activeTool !== 'pen' && activeTool !== 'eraser') {
      el.style.opacity = '0';
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;

    if (activeTool === 'eraser') {
      const diameter = Math.max(8, props.eraserSize);
      el.style.width = `${diameter}px`;
      el.style.height = `${diameter}px`;
      el.style.backgroundColor = 'rgba(255, 255, 255, 0.25)';
      el.style.border = '1.5px dashed rgba(185, 28, 28, 0.85)';
      el.style.boxShadow = '0 0 0 1px rgba(255, 255, 255, 0.55)';
      el.style.opacity = '1';
      el.style.transform = `translate3d(${localX - diameter / 2}px, ${localY - diameter / 2}px, 0)`;
      return;
    }

    const diameter = Math.max(4, props.size * props.scale);
    el.style.width = `${diameter}px`;
    el.style.height = `${diameter}px`;
    el.style.backgroundColor = props.brush === 'highlighter' ? props.color : 'rgba(255, 255, 255, 0.14)';
    el.style.border = `1.5px solid ${props.color}`;
    el.style.boxShadow = '0 0 0 1px rgba(255, 255, 255, 0.78)';
    el.style.opacity = props.brush === 'highlighter' ? '0.45' : '0.9';
    el.style.transform = `translate3d(${localX - diameter / 2}px, ${localY - diameter / 2}px, 0)`;
  };

  const applyStylusTempTool = (
    next: StylusTempTool | null,
    codeLabel?: string,
  ) => {
    const prevTool = stylusTempToolRef.current;
    const prevCode = stylusTempCodeRef.current;
    if (prevTool === next && prevCode === (codeLabel ?? null)) return;
    stylusTempToolRef.current = next;
    stylusTempCodeRef.current = codeLabel ?? null;
    if (props.onStylusTempToolChange) {
      props.onStylusTempToolChange(next, codeLabel);
    } else if (next && codeLabel && props.onStylusQuickToggle) {
      props.onStylusQuickToggle(codeLabel);
    }
  };

  const clearHoldTimer = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const resetTransientInteractionState = (commitInProgress = false) => {
    clearHoldTimer();
    hideDomHoverCursor();
    const pendingStroke = activeStrokeRef.current;
    activeStrokeRef.current = null;
    activePointerIdRef.current = null;
    activeStrokeStartMsRef.current = 0;
    predictedTailRef.current = [];
    penActiveOrHoverRef.current = false;
    penStrokeActiveRef.current = false;
    middlePanRef.current = null;
    applyStylusTempTool(null);
    touchPointersRef.current.clear();
    pinchStateRef.current = null;
    singlePanLastRef.current = null;
    suppressUntilAllTouchUpRef.current = false;
    touchGestureStartRef.current = null;
    eraserDirtyRef.current = null;
    eraserLastPtRef.current = null;
    eraserCursorRef.current = null;
    eraserChangedRef.current = false;
    tapeStartRef.current = null;
    cropStartRef.current = null;
    cropRectRef.current = null;
    lassoPolyRef.current = [];
    lassoDragRef.current = null;
    setIsHandGrabbing(false);

    if (commitInProgress && pendingStroke && pendingStroke.points.length > 0) {
      commitActiveStroke(pendingStroke);
      return;
    }
    flushLive();
    redrawStatic();
  };

  const resetTransientInteractionRef = useRef(resetTransientInteractionState);
  resetTransientInteractionRef.current = resetTransientInteractionState;
  const redrawAllRef = useRef(() => {
    redrawStatic();
    flushLive();
  });
  redrawAllRef.current = () => {
    redrawStatic();
    flushLive();
  };

  // 切页保活隐藏 / 切工具 / 切换触控模式时清理瞬时手势锁，彻底杜绝状态残留导致写不出字
  useEffect(() => {
    if (props.isActive === false) {
      resetTransientInteractionRef.current(false);
    }
  }, [props.isActive]);

  useEffect(() => {
    if (!activeStrokeRef.current) {
      touchPointersRef.current.clear();
      pinchStateRef.current = null;
      singlePanLastRef.current = null;
      suppressUntilAllTouchUpRef.current = false;
    }
    if (!penStrokeActiveRef.current) {
      penActiveOrHoverRef.current = false;
    }
    if (props.isSpacePanActive || props.tool === 'hand') {
      hideDomHoverCursor();
    }
    setIsHandGrabbing(false);
  }, [props.tool, props.stylusOnlyMode, props.isSpacePanActive]);

  // 全局兜底监听（冒泡阶段，确保在 React 画布 onPointerUp 之后执行）：
  // 捕获划出画布的 pointerup/pointercancel 与切后台 blur/visibilitychange
  useEffect(() => {
    const onGlobalPointerEnd = (ev: PointerEvent) => {
      if (ev.pointerType === 'pen' && !penStrokeActiveRef.current) {
        penActiveOrHoverRef.current = false;
        lastPenUpMsRef.current = performance.now();
      }
      if (ev.pointerType === 'touch' && touchPointersRef.current.has(ev.pointerId)) {
        touchPointersRef.current.delete(ev.pointerId);
        if (touchPointersRef.current.size < 2) {
          pinchStateRef.current = null;
        }
        if (singlePanLastRef.current?.pointerId === ev.pointerId) {
          singlePanLastRef.current = null;
        }
        if (touchPointersRef.current.size === 0) {
          suppressUntilAllTouchUpRef.current = false;
        }
      }
      if (activePointerIdRef.current === ev.pointerId) {
        resetTransientInteractionRef.current(true);
      }
    };
    const onVisibilityOrBlur = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') return;
      resetTransientInteractionRef.current(true);
    };
    const onWindowBlur = () => {
      resetTransientInteractionRef.current(true);
    };

    window.addEventListener('pointerup', onGlobalPointerEnd, false);
    window.addEventListener('pointercancel', onGlobalPointerEnd, false);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityOrBlur);
    return () => {
      window.removeEventListener('pointerup', onGlobalPointerEnd, false);
      window.removeEventListener('pointercancel', onGlobalPointerEnd, false);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityOrBlur);
    };
  }, []);

  // 监听画布从隐藏（0×0）恢复可见尺寸，确保静态层与动态层及时同步尺寸与重绘
  useEffect(() => {
    const canvas = liveCanvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return undefined;
    let lastW = 0;
    let lastH = 0;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      const w = entry?.contentRect?.width ?? 0;
      const h = entry?.contentRect?.height ?? 0;
      if (w > 1 && h > 1 && (Math.abs(w - lastW) > 1 || Math.abs(h - lastH) > 1)) {
        lastW = w;
        lastH = h;
        redrawAllRef.current();
      }
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  const pushThrottledDiag = (
    pointerType: string,
    pressure: number,
    coalescedCount: number,
    tiltX: number,
    tiltY: number,
    nowMs: number,
  ) => {
    if (!props.betaDiagnosticsEnabled || !props.onDiagnosticSample) return;
    const hw = hzWindowRef.current;
    if (hw.startMs === 0) hw.startMs = nowMs;
    hw.count += Math.max(1, coalescedCount);
    const elapsed = nowMs - hw.startMs;
    if (elapsed >= 250) {
      hw.hz = Math.round((hw.count * 1000) / elapsed);
      hw.startMs = nowMs;
      hw.count = 0;
    }
    if (nowMs - lastDiagPushMsRef.current < 90) return;
    lastDiagPushMsRef.current = nowMs;
    props.onDiagnosticSample({
      pointerType,
      pressure,
      coalescedCount,
      tiltX,
      tiltY,
      samplingHz: hw.hz,
    });
  };

  const commitActiveStroke = (finished: VectorStroke) => {
    const avgTilt =
      tiltSumRef.current.count > 0
        ? Number((tiltSumRef.current.total / tiltSumRef.current.count).toFixed(1))
        : undefined;
    const withMeta: VectorStroke =
      finished.brush === 'pencil' && avgTilt !== undefined
        ? { ...finished, avgTilt }
        : finished;
    const finalStroke =
      !withMeta.shapeOverride && withMeta.lineStyle === 'solid'
        ? bakeStroke(withMeta)
        : withMeta;
    predictedTailRef.current = [];
    flushLive();
    props.onCommitStrokes([...props.strokes, finalStroke]);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const now = performance.now();
    hideDomHoverCursor();

    // 鼠标中键拖拽：直接平移画布（同时识别 button === 1 与 buttons & 4），不打断当前所选工具
    if (e.pointerType === 'mouse' && (e.button === 1 || (e.buttons & 4) !== 0)) {
      e.preventDefault();
      middlePanRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
      setIsHandGrabbing(true);
      safeSetPointerCapture(e.currentTarget, e.pointerId);
      return;
    }

    let effectiveTool: PdfToolMode = props.isSpacePanActive ? 'hand' : props.tool;

    if (e.pointerType === 'pen') {
      hasSeenStylusRef.current = true;
      props.onStylusDetected?.();
      penActiveOrHoverRef.current = true;
      penLastEventMsRef.current = now;
      const btnOverride = resolveStylusButtonOverride(
        e,
        props.stylusBarrelAction ?? 'eraser',
      );
      if (btnOverride) {
        applyStylusTempTool(btnOverride.tempTool, btnOverride.code);
        effectiveTool = btnOverride.tempTool;
      } else {
        if (stylusTempToolRef.current !== null) {
          applyStylusTempTool(null);
        }
        if (props.onCapacitiveTouchEvent) {
          props.onCapacitiveTouchEvent({
            pointerType: 'pen',
            pressure: e.pressure,
            displacementPx: 0,
            multiTouch: false,
          });
        }
        // 真实主动触控笔落屏时，若当前停留在抓手模式且非按住 Space 临时平移，自动切入书写笔立即落墨
        if (effectiveTool === 'hand' && !props.isSpacePanActive) {
          effectiveTool = 'pen';
          props.onStylusAutoSwitchToPen?.();
        }
      }
    }

    pushThrottledDiag(
      e.pointerType,
      e.pressure,
      extractCoalescedPointerEvents(e.nativeEvent).length,
      e.tiltX || 0,
      e.tiltY || 0,
      now,
    );

    if (e.pointerType === 'touch') {
      // 平板/手机智能防误触：笔落笔/有效悬浮中、抬笔 300ms 宽限期、以及有笔上下文且开启「手写笔优先」时的大面积掌压才拦截；
      // 手机端「触控均可写」模式或无笔场景绝不因指腹面积误杀正常书写！
      if (
        shouldRejectTouchForPalm({
          penActiveOrHover: penActiveOrHoverRef.current,
          lastPenUpMs: lastPenUpMsRef.current,
          nowMs: now,
          contactWidth: e.width,
          contactHeight: e.height,
          stylusOnlyMode: props.stylusOnlyMode,
          hasDetectedStylus: Boolean(props.hasDetectedStylus || hasSeenStylusRef.current),
          lastPenEventMs: penLastEventMsRef.current,
          isPenStrokeActive: penStrokeActiveRef.current,
        })
      ) {
        if (props.betaDiagnosticsEnabled && props.onDiagnosticSample) {
          props.onDiagnosticSample({ palmRejectedDelta: 1 });
        }
        return;
      }

      // 清理残留幽灵触控点（例如上一次双指/边缘划出漏发 pointerup），防止永久锁死在多指抑制态
      const pruned = pruneStaleTouchPointers(touchPointersRef.current, {
        pointerId: e.pointerId,
        isPrimary: e.isPrimary,
        nowMs: now,
      });
      if (pruned || touchPointersRef.current.size === 0) {
        if (touchPointersRef.current.size < 2) {
          pinchStateRef.current = null;
        }
        if (touchPointersRef.current.size === 0) {
          suppressUntilAllTouchUpRef.current = false;
        }
      }

      touchPointersRef.current.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        isPrimary: e.isPrimary,
        lastSeenMs: now,
      });
      if (touchPointersRef.current.size >= 2) {
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        if (touchGestureStartRef.current) touchGestureStartRef.current.multiTouch = true;
        clearHoldTimer();
        const cancelPending =
          effectiveTool === 'hand' ||
          shouldCancelPendingStrokeForMultiTouch(
            activeStrokeStartMsRef.current,
            now,
            MULTI_TOUCH_CANCEL_WINDOW_MS,
          );
        if (cancelPending) {
          activeStrokeRef.current = null;
          activePointerIdRef.current = null;
          predictedTailRef.current = [];
          eraserDirtyRef.current = null;
          eraserLastPtRef.current = null;
          eraserCursorRef.current = null;
          eraserChangedRef.current = false;
          tapeStartRef.current = null;
          cropStartRef.current = null;
          cropRectRef.current = null;
          lassoPolyRef.current = [];
          lassoDragRef.current = null;
          redrawStatic();
          flushLive();
        } else if (activeStrokeRef.current && activeStrokeRef.current.points.length > 0) {
          const finished = activeStrokeRef.current;
          activeStrokeRef.current = null;
          activePointerIdRef.current = null;
          commitActiveStroke(finished);
        }
        activeStrokeStartMsRef.current = 0;
        suppressUntilAllTouchUpRef.current = true;
        const pts = [...touchPointersRef.current.values()];
        const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        pinchStateRef.current = {
          dist,
          anchorDist: dist,
          baseScale: props.scale,
          midX: (pts[0].x + pts[1].x) / 2,
          midY: (pts[0].y + pts[1].y) / 2,
        };
        singlePanLastRef.current = null;
        return;
      }
      if (suppressUntilAllTouchUpRef.current) return;
      touchGestureStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        pressure: e.pressure,
        multiTouch: false,
      };
      if (effectiveTool === 'hand' || !shouldAllowWriting(e.pointerType, props.stylusOnlyMode)) {
        singlePanLastRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        return;
      }
    }

    if (effectiveTool === 'hand') {
      singlePanLastRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
      setIsHandGrabbing(true);
      safeSetPointerCapture(e.currentTarget, e.pointerId);
      return;
    }

    safeSetPointerCapture(e.currentTarget, e.pointerId);
    ensureCanvasSize(liveCanvasRef.current);
    const pt = toLogical(e.clientX, e.clientY);
    activePointerIdRef.current = e.pointerId;
    activeStrokeStartMsRef.current = now;
    if (e.pointerType === 'pen') {
      penStrokeActiveRef.current = true;
    }

    if (effectiveTool === 'text') {
      activePointerIdRef.current = null;
      props.onAddTextBoxAt(pt.x, pt.y);
      return;
    }

    if (effectiveTool === 'eraser') {
      const radiusLogical = props.eraserSize / 2 / props.scale;
      eraserDirtyRef.current = props.strokes;
      eraserLastPtRef.current = pt;
      eraserCursorRef.current = { x: pt.x, y: pt.y, radius: radiusLogical };
      const res = applyEraserSweep(
        eraserDirtyRef.current,
        pt,
        pt,
        radiusLogical,
        props.eraserKind,
        props.eraserMode,
        props.layerVisibility,
      );
      eraserChangedRef.current = res.changed;
      if (res.changed) {
        eraserDirtyRef.current = res.nextStrokes;
        redrawStatic();
      }
      scheduleLive();
      return;
    }

    if (effectiveTool === 'tape') {
      const hitIdx = props.tapes.findIndex(
        (t) =>
          props.layerVisibility[t.layerId] &&
          pt.x >= t.x &&
          pt.x <= t.x + t.width &&
          pt.y >= t.y &&
          pt.y <= t.y + t.height,
      );
      if (hitIdx >= 0) {
        activePointerIdRef.current = null;
        const next = props.tapes.map((t, idx) =>
          idx === hitIdx ? { ...t, revealed: !t.revealed } : t,
        );
        props.onCommitTapes(next);
        return;
      }
      tapeStartRef.current = pt;
      cropRectRef.current = { x: pt.x, y: pt.y, width: 1, height: 1 };
      return;
    }

    if (effectiveTool === 'ai_crop') {
      cropStartRef.current = pt;
      cropRectRef.current = { x: pt.x, y: pt.y, width: 1, height: 1 };
      scheduleLive();
      return;
    }

    if (effectiveTool === 'lasso') {
      const bounds = getStrokesBounds(props.strokes, props.selectedStrokeIds);
      if (bounds) {
        if (Math.hypot(pt.x - bounds.maxX, pt.y - bounds.maxY) <= 14 / props.scale) {
          lassoDragRef.current = {
            mode: 'scale',
            startX: pt.x,
            startY: pt.y,
            origStrokes: props.strokes,
            originX: bounds.minX,
            originY: bounds.minY,
            origSpan: Math.max(10, Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY)),
          };
          return;
        }
        if (
          pt.x >= bounds.minX &&
          pt.x <= bounds.maxX &&
          pt.y >= bounds.minY &&
          pt.y <= bounds.maxY
        ) {
          lassoDragRef.current = {
            mode: 'move',
            startX: pt.x,
            startY: pt.y,
            origStrokes: props.strokes,
            originX: bounds.minX,
            originY: bounds.minY,
            origSpan: 1,
          };
          return;
        }
      }
      props.onSelectedStrokeIdsChange([]);
      lassoPolyRef.current = [[pt.x, pt.y]];
      scheduleLive();
      return;
    }

    // 书写笔模式（仅写入顶层动态层，底层静态画布零重绘！）
    setSelectedElementId(null);
    const hasHw = isRealHardwarePressure(e.pointerType, e.pressure, false);
    strokeHadHwPressureRef.current = hasHw;
    const tiltDeg = Math.hypot(e.tiltX || 0, e.tiltY || 0);
    tiltSumRef.current = { total: tiltDeg, count: 1 };
    const p = resolveStrokePressure({
      pointerType: e.pointerType,
      rawPressure: e.pressure,
      x: pt.x,
      y: pt.y,
      now,
      sensitivity: props.pressureSensitivity,
      tiltX: e.tiltX,
      tiltY: e.tiltY,
      brush: props.brush,
      strokeHadHardwarePressure: hasHw,
    });
    prevTimeRef.current = now;
    lastTwoTimesRef.current = null;
    prevPressureRef.current = p;
    predictedTailRef.current = [];

    const preset = BRUSH_PRESETS[props.brush];
    activeStrokeRef.current = {
      id: createUuid(),
      layerId: props.activeLayer,
      brush: props.brush,
      lineStyle: props.lineStyle,
      color: props.color,
      size: props.size,
      opacity: preset.defaultOpacity,
      smoothing: props.smoothing,
      points: [[pt.x, pt.y, p]],
      createdAt: Date.now(),
    };
    scheduleLive();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const now = performance.now();

    // 切换到非 pen 输入时立即隐藏悬停光标
    if (e.pointerType !== 'pen') {
      hideDomHoverCursor();
    }

    // 鼠标中键拖拽平移画布
    if (middlePanRef.current && middlePanRef.current.pointerId === e.pointerId) {
      applyPanDelta(
        props.scrollContainerRef.current,
        e.clientX - middlePanRef.current.x,
        e.clientY - middlePanRef.current.y,
      );
      middlePanRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
      return;
    }

    // 手写笔悬浮笔尖预览（未按下 buttons === 0）：使用 ref 直接更新 transform，零 React 重渲染
    if (e.pointerType === 'pen' && e.buttons === 0 && !activeStrokeRef.current) {
      hasSeenStylusRef.current = true;
      props.onStylusDetected?.();
      penActiveOrHoverRef.current = true;
      penLastEventMsRef.current = now;
      if (stylusTempToolRef.current !== null && activePointerIdRef.current === null) {
        applyStylusTempTool(null);
      }
      const hoverTool: PdfToolMode = props.isSpacePanActive ? 'hand' : props.tool;
      updateDomHoverCursor(e.clientX, e.clientY, hoverTool);
      pushThrottledDiag(e.pointerType, e.pressure, 1, e.tiltX || 0, e.tiltY || 0, now);
      return;
    }

    // 部分数位笔在悬停同时按住笔身侧键（pressure === 0 && buttons !== 0）
    if (
      e.pointerType === 'pen' &&
      e.buttons !== 0 &&
      e.pressure === 0 &&
      activePointerIdRef.current === null &&
      !activeStrokeRef.current
    ) {
      hasSeenStylusRef.current = true;
      penActiveOrHoverRef.current = true;
      penLastEventMsRef.current = now;
      const btnOverride = resolveStylusButtonOverride(
        e,
        props.stylusBarrelAction ?? 'eraser',
      );
      if (btnOverride) {
        applyStylusTempTool(btnOverride.tempTool, btnOverride.code);
        updateDomHoverCursor(e.clientX, e.clientY, btnOverride.tempTool);
        return;
      }
    }

    const activeEffectiveTool: PdfToolMode = props.isSpacePanActive
      ? 'hand'
      : (stylusTempToolRef.current ?? props.tool);

    if (e.pointerType === 'pen') {
      penLastEventMsRef.current = now;
    }

    if (e.pointerType === 'touch' && touchPointersRef.current.has(e.pointerId)) {
      const prevTracked = touchPointersRef.current.get(e.pointerId);
      touchPointersRef.current.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        isPrimary: prevTracked?.isPrimary ?? e.isPrimary,
        lastSeenMs: now,
      });
      if (touchPointersRef.current.size >= 2 && pinchStateRef.current) {
        const pts = [...touchPointersRef.current.values()];
        const currDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const transform = computeTwoFingerTransform(pinchStateRef.current, {
          dist: currDist,
          midX,
          midY,
        });
        applyPanDelta(props.scrollContainerRef.current, transform.panDx, transform.panDy);
        if (transform.zoomChanged) props.onScaleChange(transform.nextScale, midX, midY);
        pinchStateRef.current.midX = midX;
        pinchStateRef.current.midY = midY;
        pinchStateRef.current.dist = currDist;
        return;
      }
      if (suppressUntilAllTouchUpRef.current) return;
      if (singlePanLastRef.current && singlePanLastRef.current.pointerId === e.pointerId) {
        applyPanDelta(
          props.scrollContainerRef.current,
          e.clientX - singlePanLastRef.current.x,
          e.clientY - singlePanLastRef.current.y,
        );
        singlePanLastRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
        return;
      }
    }

    if (activeEffectiveTool === 'hand' && !activeStrokeRef.current) {
      if (singlePanLastRef.current && singlePanLastRef.current.pointerId === e.pointerId) {
        applyPanDelta(
          props.scrollContainerRef.current,
          e.clientX - singlePanLastRef.current.x,
          e.clientY - singlePanLastRef.current.y,
        );
        singlePanLastRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
      }
      return;
    }

    // 多指针隔离：若已有活跃落笔/擦除/框选指针，忽略其他非本指针的 stray move
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }

    const pt = toLogical(e.clientX, e.clientY);

    if (activeEffectiveTool === 'eraser') {
      const radiusLogical = props.eraserSize / 2 / props.scale;
      eraserCursorRef.current = { x: pt.x, y: pt.y, radius: radiusLogical };
      if (eraserDirtyRef.current) {
        const fromPt = eraserLastPtRef.current ?? pt;
        const res = applyEraserSweep(
          eraserDirtyRef.current,
          fromPt,
          pt,
          radiusLogical,
          props.eraserKind,
          props.eraserMode,
          props.layerVisibility,
        );
        eraserLastPtRef.current = pt;
        if (res.changed) {
          eraserChangedRef.current = true;
          eraserDirtyRef.current = res.nextStrokes;
          redrawStatic();
        }
      }
      scheduleLive();
      return;
    }

    if (activeEffectiveTool === 'tape' && tapeStartRef.current) {
      const s = tapeStartRef.current;
      cropRectRef.current = {
        x: Math.min(s.x, pt.x),
        y: Math.min(s.y, pt.y),
        width: Math.abs(pt.x - s.x),
        height: Math.abs(pt.y - s.y),
      };
      scheduleLive();
      return;
    }

    if (activeEffectiveTool === 'ai_crop' && cropStartRef.current) {
      const s = cropStartRef.current;
      cropRectRef.current = {
        x: Math.min(s.x, pt.x),
        y: Math.min(s.y, pt.y),
        width: Math.abs(pt.x - s.x),
        height: Math.abs(pt.y - s.y),
      };
      scheduleLive();
      return;
    }

    if (activeEffectiveTool === 'lasso') {
      if (lassoDragRef.current) {
        const st = lassoDragRef.current;
        if (st.mode === 'move') {
          eraserDirtyRef.current = transformSelectedStrokes(
            st.origStrokes,
            props.selectedStrokeIds,
            { dx: pt.x - st.startX, dy: pt.y - st.startY },
          );
        } else {
          const newSpan = Math.max(10, Math.hypot(pt.x - st.originX, pt.y - st.originY));
          eraserDirtyRef.current = transformSelectedStrokes(
            st.origStrokes,
            props.selectedStrokeIds,
            {
              scale: Math.max(0.3, Math.min(3, newSpan / st.origSpan)),
              originX: st.originX,
              originY: st.originY,
            },
          );
        }
        redrawStatic();
        return;
      }
      if (lassoPolyRef.current.length > 0) {
        lassoPolyRef.current.push([pt.x, pt.y]);
        scheduleLive();
      }
      return;
    }

    const active = activeStrokeRef.current;
    if (!active) return;

    // 240Hz 高采样率 coalesced events（老内核判空或返回 [] 时安全回退单点）
    const events = extractCoalescedPointerEvents(e.nativeEvent);
    pushThrottledDiag(
      e.pointerType,
      e.pressure,
      events.length,
      e.tiltX || 0,
      e.tiltY || 0,
      now,
    );

    for (const ev of events) {
      const lp = toLogical(ev.clientX, ev.clientY);
      const evTime = performance.now();
      const prevPt = active.points[active.points.length - 1];
      if (!strokeHadHwPressureRef.current && isRealHardwarePressure(ev.pointerType, ev.pressure, false)) {
        strokeHadHwPressureRef.current = true;
      }
      const p = resolveStrokePressure({
        pointerType: ev.pointerType,
        rawPressure: ev.pressure,
        prevPoint: prevPt,
        prevTime: prevTimeRef.current,
        x: lp.x,
        y: lp.y,
        now: evTime,
        prevPressure: prevPressureRef.current,
        sensitivity: props.pressureSensitivity,
        tiltX: ev.tiltX,
        tiltY: ev.tiltY,
        brush: props.brush,
        strokeHadHardwarePressure: strokeHadHwPressureRef.current,
      });
      tiltSumRef.current.total += Math.hypot(ev.tiltX || 0, ev.tiltY || 0);
      tiltSumRef.current.count += 1;
      lastTwoTimesRef.current = { prevMs: prevTimeRef.current, currMs: evTime };
      prevTimeRef.current = evTime;
      prevPressureRef.current = p;
      active.points.push([lp.x, lp.y, p]);
    }

    // 1 帧预测尾：仅在动态层临时预览，绝不写入 active.points！
    predictedTailRef.current = computePredictedTail(
      e.nativeEvent,
      active.points,
      lastTwoTimesRef.current,
      toLogical,
    );

    clearHoldTimer();
    if (props.autoShapeEnabled && active.points.length >= 6) {
      holdTimerRef.current = window.setTimeout(() => {
        if (!activeStrokeRef.current) return;
        const shape = detectGeometricShape(activeStrokeRef.current.points);
        if (shape) {
          activeStrokeRef.current.shapeOverride = shape;
          predictedTailRef.current = [];
          scheduleLive();
        }
      }, 450);
    }

    scheduleLive();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    clearHoldTimer();
    const now = performance.now();
    safeReleasePointerCapture(e.currentTarget, e.pointerId);

    if (middlePanRef.current && middlePanRef.current.pointerId === e.pointerId) {
      middlePanRef.current = null;
      setIsHandGrabbing(false);
      return;
    }

    const activeEffectiveTool: PdfToolMode = props.isSpacePanActive
      ? 'hand'
      : (stylusTempToolRef.current ?? props.tool);
    const shouldRestoreStylusTool =
      e.pointerType === 'pen' && stylusTempToolRef.current !== null;

    if (e.pointerType === 'pen') {
      penActiveOrHoverRef.current = false;
      penStrokeActiveRef.current = false;
      lastPenUpMsRef.current = now;
    }

    const isMatchingActivePointer =
      activePointerIdRef.current === null || activePointerIdRef.current === e.pointerId;

    if (e.pointerType === 'touch') {
      touchPointersRef.current.delete(e.pointerId);
      const startGesture = touchGestureStartRef.current;
      if (
        touchPointersRef.current.size === 0 &&
        startGesture &&
        props.stylusOnlyMode &&
        props.onCapacitiveTouchEvent
      ) {
        props.onCapacitiveTouchEvent({
          pointerType: 'touch',
          pressure: startGesture.pressure || e.pressure,
          displacementPx: Math.hypot(e.clientX - startGesture.x, e.clientY - startGesture.y),
          multiTouch: startGesture.multiTouch,
        });
        touchGestureStartRef.current = null;
      }
      if (touchPointersRef.current.size < 2) pinchStateRef.current = null;
      if (singlePanLastRef.current?.pointerId === e.pointerId) {
        singlePanLastRef.current = null;
      }
      if (touchPointersRef.current.size === 0 && suppressUntilAllTouchUpRef.current) {
        suppressUntilAllTouchUpRef.current = false;
        activeStrokeStartMsRef.current = 0;
        if (!activeStrokeRef.current) return;
      }
      if (suppressUntilAllTouchUpRef.current && !activeStrokeRef.current) return;
      // 若本指针没有已开始的活动笔迹且处于抓手/手写笔优先，直接结束
      if ((activeEffectiveTool === 'hand' || props.stylusOnlyMode) && !activeStrokeRef.current) {
        activeStrokeStartMsRef.current = 0;
        return;
      }
    }

    if (!isMatchingActivePointer) {
      if (shouldRestoreStylusTool) applyStylusTempTool(null);
      return;
    }
    activePointerIdRef.current = null;

    if (activeEffectiveTool === 'hand' && !activeStrokeRef.current) {
      singlePanLastRef.current = null;
      setIsHandGrabbing(false);
      activeStrokeStartMsRef.current = 0;
      if (shouldRestoreStylusTool) applyStylusTempTool(null);
      return;
    }
    activeStrokeStartMsRef.current = 0;

    if (activeEffectiveTool === 'eraser' && eraserDirtyRef.current) {
      const committed = eraserDirtyRef.current;
      const didChange = eraserChangedRef.current;
      eraserDirtyRef.current = null;
      eraserLastPtRef.current = null;
      eraserChangedRef.current = false;
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') {
        eraserCursorRef.current = null;
      } else if (shouldRestoreStylusTool) {
        eraserCursorRef.current = null;
      }
      scheduleLive();
      if (didChange && committed !== props.strokes) {
        props.onCommitStrokes(committed);
      } else {
        redrawStatic();
      }
      if (shouldRestoreStylusTool) applyStylusTempTool(null);
      return;
    }

    if (activeEffectiveTool === 'tape' && tapeStartRef.current) {
      const rect = cropRectRef.current;
      tapeStartRef.current = null;
      cropRectRef.current = null;
      scheduleLive();
      if (rect && rect.width > 12 && rect.height > 8) {
        props.onCommitTapes([
          ...props.tapes,
          {
            id: createUuid(),
            layerId: props.activeLayer,
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            color: '#E7B98A',
            revealed: false,
            createdAt: Date.now(),
          },
        ]);
      }
      if (shouldRestoreStylusTool) applyStylusTempTool(null);
      return;
    }

    if (activeEffectiveTool === 'ai_crop' && cropStartRef.current) {
      const rect = cropRectRef.current;
      cropStartRef.current = null;
      cropRectRef.current = null;
      scheduleLive();
      if (rect && rect.width > 20 && rect.height > 20) {
        props.onCropComplete(rect);
      }
      if (shouldRestoreStylusTool) applyStylusTempTool(null);
      return;
    }

    if (activeEffectiveTool === 'lasso') {
      if (lassoDragRef.current) {
        const moved = eraserDirtyRef.current;
        eraserDirtyRef.current = null;
        lassoDragRef.current = null;
        if (moved) props.onCommitStrokes(moved);
        if (shouldRestoreStylusTool) applyStylusTempTool(null);
        return;
      }
      if (lassoPolyRef.current.length >= 3) {
        props.onSelectedStrokeIdsChange(
          selectStrokesByLasso(props.strokes, lassoPolyRef.current, props.layerVisibility),
        );
      }
      lassoPolyRef.current = [];
      scheduleLive();
      if (shouldRestoreStylusTool) applyStylusTempTool(null);
      return;
    }

    if (shouldRestoreStylusTool) applyStylusTempTool(null);

    const active = activeStrokeRef.current;
    if (!active) return;
    activeStrokeRef.current = null;
    if (active.points.length > 0) {
      commitActiveStroke(active);
    } else {
      predictedTailRef.current = [];
      flushLive();
    }
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLCanvasElement>) => {
    hideDomHoverCursor();
    if (e.pointerType === 'pen' && !penStrokeActiveRef.current) {
      penActiveOrHoverRef.current = false;
      if (stylusTempToolRef.current !== null && activePointerIdRef.current === null) {
        applyStylusTempTool(null);
      }
    }
    if (eraserCursorRef.current && !eraserDirtyRef.current) {
      eraserCursorRef.current = null;
    }
    scheduleLive();
  };

  const handleLostPointerCapture = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (middlePanRef.current && middlePanRef.current.pointerId === e.pointerId) {
      middlePanRef.current = null;
      setIsHandGrabbing(false);
    }
    if (e.pointerType === 'touch' && touchPointersRef.current.has(e.pointerId)) {
      touchPointersRef.current.delete(e.pointerId);
      if (touchPointersRef.current.size < 2) pinchStateRef.current = null;
      if (singlePanLastRef.current?.pointerId === e.pointerId) singlePanLastRef.current = null;
      if (touchPointersRef.current.size === 0) suppressUntilAllTouchUpRef.current = false;
    }
    if (activePointerIdRef.current === e.pointerId) {
      handlePointerUp(e);
    }
  };

  const displayTool: PdfToolMode = props.isSpacePanActive ? 'hand' : props.tool;
  const cursorClass =
    displayTool === 'hand' || isHandGrabbing
      ? isHandGrabbing
        ? 'cursor-grabbing'
        : 'cursor-grab'
      : displayTool === 'pen'
        ? 'cursor-crosshair'
        : displayTool === 'eraser'
          ? 'cursor-cell'
          : displayTool === 'ai_crop' || displayTool === 'tape'
            ? 'cursor-crosshair'
            : displayTool === 'text'
              ? 'cursor-text'
              : 'cursor-default';

  return (
    <div
      ref={(el) => {
        localStageWrapperRef.current = el;
        if (props.stageWrapperRef) props.stageWrapperRef.current = el;
      }}
      onContextMenu={(e) => {
        if (stylusTempToolRef.current !== null) e.preventDefault();
      }}
      className={props.overlayOnly ? 'absolute inset-0' :
        'light-paper-island relative mx-auto rounded-xl bg-[#FAF9F5] shadow-md ring-1 ring-black/10 transition-[filter] duration-200'}
      style={{
        width: displayW,
        height: displayH,
        filter: props.softPaperDim ? 'brightness(0.88) contrast(0.96)' : 'none',
      }}
    >
      {marginPx > 0 && (
        <>
          <div
            className="pointer-events-none absolute top-0 bottom-0 left-0 border-r border-dashed border-[#D6D2C4] bg-[#FCFBF7]"
            style={{ width: marginPx * props.scale }}
          />
          <div
            className="pointer-events-none absolute top-0 right-0 bottom-0 border-l border-dashed border-[#D6D2C4] bg-[#FCFBF7]"
            style={{ width: marginPx * props.scale }}
          />
        </>
      )}

      {props.overlayOnly ? null : props.customBaseLayer ? (
        <div className="pointer-events-none absolute top-0" style={{ left: marginPx * props.scale }}>
          {props.customBaseLayer}
        </div>
      ) : (
        <canvas
          ref={props.baseCanvasRef}
          className="pointer-events-none absolute top-0 rounded-sm bg-white shadow-xs"
          style={{
            left: marginPx * props.scale,
            opacity: props.layerVisibility.base ? 1 : 0.08,
          }}
        />
      )}

      {/* 底层静态固化画布：落笔期间完全静止零重绘 */}
      <canvas
        ref={staticCanvasRef}
        data-testid="static-ink-canvas"
        style={{ width: displayW, height: displayH }}
        className="pointer-events-none absolute top-0 left-0 z-10 block"
      />

      {/* 顶层极速动态落笔层 */}
      <canvas
        ref={liveCanvasRef}
        data-testid="live-ink-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onLostPointerCapture={handleLostPointerCapture}
        onPointerLeave={handlePointerLeave}
        onMouseDown={(e) => {
          if (e.button === 1) e.preventDefault();
        }}
        onAuxClick={(e) => {
          if (e.button === 1) e.preventDefault();
        }}
        onContextMenu={(e) => e.preventDefault()}
        style={{
          width: displayW,
          height: displayH,
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
          zIndex: 15,
        }}
        className={`relative block select-none ${cursorClass}`}
      />

      {/* 数位笔悬停光标（纯 DOM ref transform 更新，零 React 重渲染） */}
      <div
        ref={hoverCursorElRef}
        data-testid="stylus-hover-cursor"
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 z-30 rounded-full"
        style={{
          opacity: 0,
          willChange: 'transform',
          transform: 'translate3d(-9999px, -9999px, 0)',
        }}
      />

      <div className="pointer-events-none absolute top-0 right-0 bottom-0 left-0 z-20">
        <PdfElementsLayer
          elements={props.elements}
          visibility={props.layerVisibility}
          offsetX={marginPx}
          scale={props.scale}
          baseWidth={props.baseWidth}
          baseHeight={props.baseHeight}
          selectedId={selectedElementId}
          interactive={props.tool === 'text' || props.tool === 'lasso'}
          onSelect={setSelectedElementId}
          onUpdateElement={props.onUpdateElement}
          onCommitElements={props.onCommitElements}
          onDeleteElement={(id) =>
            props.onCommitElements(props.elements.filter((el) => el.id !== id))
          }
          onSnapGuidesChange={setSnapGuides}
        />
      </div>
    </div>
  );
}
