import { useEffect, useRef, useState } from 'react';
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
  detectPointerStylusToggle,
  getLowLatency2dContext,
  isRealHardwarePressure,
  shouldRejectTouchForPalm,
  type PressureSensitivity,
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
  shouldCancelPendingStrokeForMultiTouch,
  type TwoFingerState,
} from '../engine/gestureController';
import type { PdfToolMode } from './PdfToolbar';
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
  customBaseLayer?: React.ReactNode;
  baseWidth: number;
  baseHeight: number;
  scale: number;
  onScaleChange: (nextScale: number) => void;
  marginExpanded: boolean;
  marginRatio: number;
  tool: PdfToolMode;
  brush: BrushType;
  lineStyle: LineStyle;
  color: string;
  size: number;
  smoothing: number;
  pressureSensitivity: PressureSensitivity;
  autoShapeEnabled: boolean;
  eraserKind: EraserKind;
  eraserSize: number;
  eraserMode: 'highlighter_only' | 'all';
  isActive?: boolean;
  softPaperDim?: boolean;
  stylusOnlyMode: boolean;
  betaDiagnosticsEnabled?: boolean;
  onDiagnosticSample?: (sample: DiagnosticSamplePayload) => void;
  onStylusDetected?: () => void;
  onStylusQuickToggle?: (keyCodeLabel: string) => void;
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
  // 顶层极速动态落笔层（优先 desynchronized: true）：仅画当前一笔 + 1 帧预测锋 + 悬浮笔尖
  const liveCanvasRef = useRef<HTMLCanvasElement>(null);
  const liveCtxRef = useRef<CanvasRenderingContext2D | null>(null);

  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  const [isHandGrabbing, setIsHandGrabbing] = useState(false);

  const activeStrokeRef = useRef<VectorStroke | null>(null);
  const activeStrokeStartMsRef = useRef<number>(0);
  const strokeHadHwPressureRef = useRef<boolean>(false);
  const tiltSumRef = useRef<{ total: number; count: number }>({ total: 0, count: 0 });
  const predictedTailRef = useRef<RawStrokePoint[]>([]);
  const hoverCursorRef = useRef<{
    x: number;
    y: number;
    color: string;
    size: number;
    isHighlighter: boolean;
  } | null>(null);
  const lastTwoTimesRef = useRef<{ prevMs: number; currMs: number } | null>(null);
  const liveRafRef = useRef<number | null>(null);

  // 硬件级防误触状态跟踪
  const penActiveOrHoverRef = useRef<boolean>(false);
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

  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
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
    const dpr = computeSafeCanvasDpr(displayW, displayH);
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
      hoverCursor: props.tool === 'pen' ? hoverCursorRef.current : null,
      lassoPolygon: lassoPolyRef.current,
      cropRect: cropRectRef.current,
      eraserCursor: props.tool === 'eraser' ? eraserCursorRef.current : null,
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
    props.layerVisibility,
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

  const clearHoldTimer = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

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

    if (e.pointerType === 'pen') {
      props.onStylusDetected?.();
      penActiveOrHoverRef.current = true;
      hoverCursorRef.current = null;
      const btnToggle = detectPointerStylusToggle(e);
      if (btnToggle && props.onStylusQuickToggle) {
        props.onStylusQuickToggle(btnToggle.code);
        return;
      }
      if (props.onCapacitiveTouchEvent) {
        props.onCapacitiveTouchEvent({
          pointerType: 'pen',
          pressure: e.pressure,
          displacementPx: 0,
          multiTouch: false,
        });
      }
    }

    pushThrottledDiag(
      e.pointerType,
      e.pressure,
      e.nativeEvent.getCoalescedEvents?.()?.length ?? 1,
      e.tiltX || 0,
      e.tiltY || 0,
      now,
    );

    if (e.pointerType === 'touch') {
      // 平板硬件级防误触：笔悬停/落笔中、抬笔 300ms 宽限期、大面积掌压 >= 34px 一律直接丢弃！
      if (
        shouldRejectTouchForPalm({
          penActiveOrHover: penActiveOrHoverRef.current,
          lastPenUpMs: lastPenUpMsRef.current,
          nowMs: now,
          contactWidth: e.width,
          contactHeight: e.height,
        })
      ) {
        if (props.betaDiagnosticsEnabled && props.onDiagnosticSample) {
          props.onDiagnosticSample({ palmRejectedDelta: 1 });
        }
        return;
      }

      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointersRef.current.size >= 2) {
        if (touchGestureStartRef.current) touchGestureStartRef.current.multiTouch = true;
        clearHoldTimer();
        const cancelPending =
          props.tool === 'hand' ||
          shouldCancelPendingStrokeForMultiTouch(
            activeStrokeStartMsRef.current,
            now,
            MULTI_TOUCH_CANCEL_WINDOW_MS,
          );
        if (cancelPending) {
          activeStrokeRef.current = null;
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
      if (props.tool === 'hand' || !shouldAllowWriting(e.pointerType, props.stylusOnlyMode)) {
        singlePanLastRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }

    if (props.tool === 'hand') {
      singlePanLastRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
      setIsHandGrabbing(true);
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toLogical(e.clientX, e.clientY);
    activeStrokeStartMsRef.current = now;

    if (props.tool === 'text') {
      props.onAddTextBoxAt(pt.x, pt.y);
      return;
    }

    if (props.tool === 'eraser') {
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

    if (props.tool === 'tape') {
      const hitIdx = props.tapes.findIndex(
        (t) =>
          props.layerVisibility[t.layerId] &&
          pt.x >= t.x &&
          pt.x <= t.x + t.width &&
          pt.y >= t.y &&
          pt.y <= t.y + t.height,
      );
      if (hitIdx >= 0) {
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

    if (props.tool === 'ai_crop') {
      cropStartRef.current = pt;
      cropRectRef.current = { x: pt.x, y: pt.y, width: 1, height: 1 };
      scheduleLive();
      return;
    }

    if (props.tool === 'lasso') {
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

    // 手写笔悬浮笔尖预览（未按下 buttons === 0）
    if (e.pointerType === 'pen' && e.buttons === 0 && !activeStrokeRef.current) {
      props.onStylusDetected?.();
      penActiveOrHoverRef.current = true;
      const lp = toLogical(e.clientX, e.clientY);
      if (props.tool === 'eraser') {
        eraserCursorRef.current = { x: lp.x, y: lp.y, radius: props.eraserSize / 2 / props.scale };
        hoverCursorRef.current = null;
      } else if (props.tool === 'pen') {
        hoverCursorRef.current = {
          x: lp.x,
          y: lp.y,
          color: props.color,
          size: props.size,
          isHighlighter: props.brush === 'highlighter',
        };
      }
      pushThrottledDiag(e.pointerType, e.pressure, 1, e.tiltX || 0, e.tiltY || 0, now);
      scheduleLive();
      return;
    }

    if (e.pointerType === 'touch' && touchPointersRef.current.has(e.pointerId)) {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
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
        if (transform.zoomChanged) props.onScaleChange(transform.nextScale);
        applyPanDelta(props.scrollContainerRef.current, transform.panDx, transform.panDy);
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

    if (props.tool === 'hand') {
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

    const pt = toLogical(e.clientX, e.clientY);

    if (props.tool === 'eraser') {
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

    if (props.tool === 'tape' && tapeStartRef.current) {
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

    if (props.tool === 'ai_crop' && cropStartRef.current) {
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

    if (props.tool === 'lasso') {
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

    // 240Hz 高采样率 coalesced events（老内核判空回退单点）
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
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

    if (e.pointerType === 'pen') {
      penActiveOrHoverRef.current = false;
      lastPenUpMsRef.current = now;
    }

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
        return;
      }
      if (suppressUntilAllTouchUpRef.current) return;
      if (props.tool === 'hand' || props.stylusOnlyMode) {
        activeStrokeStartMsRef.current = 0;
        return;
      }
    }

    if (props.tool === 'hand') {
      singlePanLastRef.current = null;
      setIsHandGrabbing(false);
      activeStrokeStartMsRef.current = 0;
      return;
    }
    activeStrokeStartMsRef.current = 0;

    if (props.tool === 'eraser' && eraserDirtyRef.current) {
      const committed = eraserDirtyRef.current;
      const didChange = eraserChangedRef.current;
      eraserDirtyRef.current = null;
      eraserLastPtRef.current = null;
      eraserChangedRef.current = false;
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') {
        eraserCursorRef.current = null;
      }
      scheduleLive();
      if (didChange && committed !== props.strokes) {
        props.onCommitStrokes(committed);
      } else {
        redrawStatic();
      }
      return;
    }

    if (props.tool === 'tape' && tapeStartRef.current) {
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
      return;
    }

    if (props.tool === 'ai_crop' && cropStartRef.current) {
      const rect = cropRectRef.current;
      cropStartRef.current = null;
      cropRectRef.current = null;
      scheduleLive();
      if (rect && rect.width > 20 && rect.height > 20) {
        props.onCropComplete(rect);
      }
      return;
    }

    if (props.tool === 'lasso') {
      if (lassoDragRef.current) {
        const moved = eraserDirtyRef.current;
        eraserDirtyRef.current = null;
        lassoDragRef.current = null;
        if (moved) props.onCommitStrokes(moved);
        return;
      }
      if (lassoPolyRef.current.length >= 3) {
        props.onSelectedStrokeIdsChange(
          selectStrokesByLasso(props.strokes, lassoPolyRef.current, props.layerVisibility),
        );
      }
      lassoPolyRef.current = [];
      scheduleLive();
      return;
    }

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
    if (e.pointerType === 'pen') {
      penActiveOrHoverRef.current = false;
      hoverCursorRef.current = null;
    }
    if (eraserCursorRef.current && !eraserDirtyRef.current) {
      eraserCursorRef.current = null;
    }
    scheduleLive();
  };

  const cursorClass =
    props.tool === 'hand'
      ? isHandGrabbing
        ? 'cursor-grabbing'
        : 'cursor-grab'
      : props.tool === 'pen'
        ? 'cursor-crosshair'
        : props.tool === 'eraser'
          ? 'cursor-cell'
          : props.tool === 'ai_crop' || props.tool === 'tape'
            ? 'cursor-crosshair'
            : props.tool === 'text'
              ? 'cursor-text'
              : 'cursor-default';

  return (
    <div
      className="light-paper-island relative mx-auto rounded-xl bg-[#FAF9F5] shadow-md ring-1 ring-black/10 transition-[filter] duration-200"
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

      {props.customBaseLayer ? (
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

      {/* 顶层极速动态落笔层（优先 desynchronized: true） */}
      <canvas
        ref={liveCanvasRef}
        data-testid="live-ink-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        style={{ width: displayW, height: displayH, touchAction: 'none', zIndex: 15 }}
        className={`relative block ${cursorClass}`}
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
