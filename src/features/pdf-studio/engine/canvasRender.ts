import type {
  LayerVisibility,
  RawStrokePoint,
  TapeMask,
  VectorStroke,
} from '../../../db/types';
import { getStrokeOutline, outlineToSvgPath } from './strokeEngine';
import { computePencilTiltAdjustment } from './stylusEngine';
import type { SnapGuide } from './snapUtils';
import type { BoundsRect } from './lassoUtils';

let pencilPatternCache: CanvasPattern | null = null;

function getPencilGrainPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (pencilPatternCache) return pencilPatternCache;
  if (typeof document === 'undefined') return null;
  const tile = document.createElement('canvas');
  tile.width = 48;
  tile.height = 48;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;

  // 轻量确定性颗粒纹理，模拟真实铅笔在纸面上的沙沙质感
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 360; i += 1) {
    const px = Math.floor(rand() * 48);
    const py = Math.floor(rand() * 48);
    const alpha = 0.08 + rand() * 0.24;
    tctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(2)})`;
    tctx.fillRect(px, py, 1.5, 1.5);
  }
  pencilPatternCache = ctx.createPattern(tile, 'repeat');
  return pencilPatternCache;
}

function drawLinePathFromPoints(ctx: CanvasRenderingContext2D, stroke: VectorStroke) {
  const pts = stroke.points;
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const mx = (prev[0] + curr[0]) / 2;
    const my = (prev[1] + curr[1]) / 2;
    ctx.quadraticCurveTo(prev[0], prev[1], mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last[0], last[1]);
}

function drawShapeOverride(ctx: CanvasRenderingContext2D, stroke: VectorStroke) {
  const s = stroke.shapeOverride;
  if (!s) return;
  ctx.beginPath();
  if (s.kind === 'line') {
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
  } else if (s.kind === 'triangle' && s.vertices && s.vertices.length >= 3) {
    ctx.moveTo(s.vertices[0][0], s.vertices[0][1]);
    ctx.lineTo(s.vertices[1][0], s.vertices[1][1]);
    ctx.lineTo(s.vertices[2][0], s.vertices[2][1]);
    ctx.closePath();
  } else if (s.kind === 'rect') {
    ctx.rect(s.x1, s.y1, s.x2 - s.x1, s.y2 - s.y1);
  } else {
    const cx = (s.x1 + s.x2) / 2;
    const cy = (s.y1 + s.y2) / 2;
    ctx.ellipse(
      cx,
      cy,
      Math.max(1, Math.abs(s.x2 - s.x1) / 2),
      Math.max(1, Math.abs(s.y2 - s.y1) / 2),
      0,
      0,
      Math.PI * 2,
    );
  }
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = stroke.size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (stroke.lineStyle === 'dashed') ctx.setLineDash([stroke.size * 3, stroke.size * 2]);
  if (stroke.lineStyle === 'dotted') ctx.setLineDash([0.5, stroke.size * 2]);
  ctx.stroke();
}

export function renderStrokeToCanvas(
  ctx: CanvasRenderingContext2D,
  stroke: VectorStroke,
) {
  if (stroke.points.length === 0) return;

  ctx.save();
  let effectiveAlpha =
    stroke.brush === 'highlighter' ? Math.min(0.36, stroke.opacity) : stroke.opacity;
  if (stroke.brush === 'pencil' && stroke.avgTilt && stroke.avgTilt > 22) {
    effectiveAlpha *= computePencilTiltAdjustment(stroke.avgTilt, 0).opacityFactor;
  }
  ctx.globalAlpha = effectiveAlpha;
  if (stroke.brush === 'highlighter') {
    ctx.globalCompositeOperation = 'multiply';
  }

  if (stroke.shapeOverride) {
    drawShapeOverride(ctx, stroke);
    ctx.restore();
    return;
  }

  // 虚线 / 点线：沿原始轨迹中心线绘制
  if (stroke.lineStyle !== 'solid') {
    drawLinePathFromPoints(ctx, stroke);
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(1.2, stroke.size);
    ctx.lineCap = stroke.brush === 'highlighter' ? 'butt' : 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash(
      stroke.lineStyle === 'dashed'
        ? [Math.max(4, stroke.size * 2.8), Math.max(3, stroke.size * 1.9)]
        : [0.6, Math.max(3.5, stroke.size * 2.1)],
    );
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 实线：使用 perfect-freehand 矢量多边形轮廓
  const outline = getStrokeOutline(stroke);
  const svgPath = outlineToSvgPath(outline);
  if (!svgPath) {
    ctx.restore();
    return;
  }

  const path2d = new Path2D(svgPath);
  ctx.fillStyle = stroke.color;
  ctx.fill(path2d);

  // 铅笔叠加柔和颗粒质感
  if (stroke.brush === 'pencil') {
    const grain = getPencilGrainPattern(ctx);
    if (grain) {
      ctx.globalCompositeOperation = 'source-atop';
      ctx.globalAlpha = 0.72;
      ctx.fillStyle = grain;
      ctx.fill(path2d);
    }
  }

  ctx.restore();
}

export function renderTapesToCanvas(
  ctx: CanvasRenderingContext2D,
  tapes: TapeMask[],
  visibility: LayerVisibility,
  skipCoveredTapes = false,
) {
  for (const tape of tapes) {
    if (!visibility[tape.layerId]) continue;
    if (skipCoveredTapes && !tape.revealed) continue;

    ctx.save();
    if (tape.revealed) {
      // 已揭开：半透明虚线框提示曾经遮挡过这里
      ctx.fillStyle = 'rgba(46, 111, 94, 0.08)';
      ctx.strokeStyle = 'rgba(46, 111, 94, 0.55)';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.4;
      ctx.fillRect(tape.x, tape.y, tape.width, tape.height);
      ctx.strokeRect(tape.x, tape.y, tape.width, tape.height);
    } else {
      // 盖住状态：不透明柔和纸胶带遮罩
      ctx.fillStyle = tape.color;
      ctx.fillRect(tape.x, tape.y, tape.width, tape.height);
      ctx.strokeStyle = 'rgba(31, 41, 55, 0.18)';
      ctx.lineWidth = 1;
      ctx.strokeRect(tape.x, tape.y, tape.width, tape.height);
      // 轻量斜纹装饰提示是胶带遮罩
      ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
      for (let sx = tape.x + 6; sx < tape.x + tape.width - 4; sx += 14) {
        ctx.fillRect(sx, tape.y, 4, tape.height);
      }
      ctx.fillStyle = 'rgba(31, 41, 55, 0.55)';
      ctx.font = '500 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (tape.width > 54 && tape.height > 18) {
        ctx.fillText('点此揭开', tape.x + tape.width / 2, tape.y + tape.height / 2);
      }
    }
    ctx.restore();
  }
}

export interface OverlayRenderOptions {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  offsetX: number;
  scale: number;
  strokes: VectorStroke[];
  activeStroke?: VectorStroke | null;
  tapes: TapeMask[];
  visibility: LayerVisibility;
  lassoPolygon?: Array<[number, number]>;
  selectedBounds?: BoundsRect | null;
  cropRect?: { x: number; y: number; width: number; height: number } | null;
  snapGuides?: SnapGuide[];
  eraserCursor?: { x: number; y: number; radius: number } | null;
  skipCoveredTapes?: boolean;
}

export function renderAnnotationsToCanvas(options: OverlayRenderOptions) {
  const {
    ctx,
    width,
    height,
    offsetX,
    scale,
    strokes,
    activeStroke,
    tapes,
    visibility,
    lassoPolygon,
    selectedBounds,
    cropRect,
    snapGuides,
    eraserCursor,
    skipCoveredTapes = false,
  } = options;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  const dpr = ctx.canvas.width / Math.max(1, width);
  ctx.scale(dpr * scale, dpr * scale);
  ctx.translate(offsetX, 0);

  // 先画荧光笔（不遮字），再画普通墨迹
  const visible = strokes.filter((s) => visibility[s.layerId]);
  for (const s of visible) {
    if (s.brush === 'highlighter') renderStrokeToCanvas(ctx, s);
  }
  for (const s of visible) {
    if (s.brush !== 'highlighter') renderStrokeToCanvas(ctx, s);
  }

  if (activeStroke) {
    renderStrokeToCanvas(ctx, activeStroke);
  }

  renderTapesToCanvas(ctx, tapes, visibility, skipCoveredTapes);

  // 套索圈选路径
  if (lassoPolygon && lassoPolygon.length > 1) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(lassoPolygon[0][0], lassoPolygon[0][1]);
    for (let i = 1; i < lassoPolygon.length; i += 1) {
      ctx.lineTo(lassoPolygon[i][0], lassoPolygon[i][1]);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(46, 111, 94, 0.1)';
    ctx.strokeStyle = '#2E6F5E';
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.6 / scale;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 套索选中边界框
  if (selectedBounds) {
    ctx.save();
    const w = selectedBounds.maxX - selectedBounds.minX;
    const h = selectedBounds.maxY - selectedBounds.minY;
    ctx.strokeStyle = '#2E6F5E';
    ctx.setLineDash([5, 3]);
    ctx.lineWidth = 1.5 / scale;
    ctx.fillStyle = 'rgba(46, 111, 94, 0.06)';
    ctx.fillRect(selectedBounds.minX, selectedBounds.minY, w, h);
    ctx.strokeRect(selectedBounds.minX, selectedBounds.minY, w, h);
    // 右下角缩放角点
    ctx.setLineDash([]);
    ctx.fillStyle = '#2E6F5E';
    const hs = 9 / scale;
    ctx.fillRect(selectedBounds.maxX - hs / 2, selectedBounds.maxY - hs / 2, hs, hs);
    ctx.restore();
  }

  // 对齐辅助线
  if (snapGuides && snapGuides.length > 0) {
    ctx.save();
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 1.3 / scale;
    ctx.setLineDash([4, 3]);
    for (const g of snapGuides) {
      ctx.beginPath();
      if (g.axis === 'x') {
        ctx.moveTo(g.pos, 0);
        ctx.lineTo(g.pos, height / scale);
      } else {
        ctx.moveTo(-offsetX, g.pos);
        ctx.lineTo(width / scale - offsetX, g.pos);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // AI 框选解读矩形
  if (cropRect) {
    ctx.save();
    ctx.fillStyle = 'rgba(46, 111, 94, 0.12)';
    ctx.strokeStyle = '#2E6F5E';
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2 / scale;
    ctx.fillRect(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
    ctx.strokeRect(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
    ctx.restore();
  }

  // 橡皮擦实时半透明范围圆圈光环
  if (eraserCursor && eraserCursor.radius > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(eraserCursor.x, eraserCursor.y, eraserCursor.radius, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(153, 27, 27, 0.78)';
    ctx.lineWidth = 1.6 / scale;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

export interface LiveInkRenderOptions {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  offsetX: number;
  scale: number;
  activeStroke?: VectorStroke | null;
  predictedTail?: RawStrokePoint[];
  hoverCursor?: { x: number; y: number; color: string; size: number; isHighlighter: boolean } | null;
  lassoPolygon?: Array<[number, number]>;
  cropRect?: { x: number; y: number; width: number; height: number } | null;
  eraserCursor?: { x: number; y: number; radius: number } | null;
}

/**
 * 极速动态落笔层（Live Ink Canvas）专用渲染器：
 * 仅清绘当前正在书写的单笔 + 临时预测笔锋（不入库）+ 悬浮笔尖圆点/橡皮圆环 + 框选预览，
 * 绝不重绘整页历史笔迹或 PDF 底图！
 */
export function renderLiveInkLayer(options: LiveInkRenderOptions) {
  const {
    ctx,
    width,
    offsetX,
    scale,
    activeStroke,
    predictedTail,
    hoverCursor,
    lassoPolygon,
    cropRect,
    eraserCursor,
  } = options;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  if (
    !activeStroke &&
    !hoverCursor &&
    !eraserCursor &&
    !cropRect &&
    (!lassoPolygon || lassoPolygon.length < 2)
  ) {
    ctx.restore();
    return;
  }

  const dpr = ctx.canvas.width / Math.max(1, width);
  ctx.scale(dpr * scale, dpr * scale);
  ctx.translate(offsetX, 0);

  if (activeStroke) {
    if (predictedTail && predictedTail.length > 0 && !activeStroke.shapeOverride) {
      renderStrokeToCanvas(ctx, {
        ...activeStroke,
        points: [...activeStroke.points, ...predictedTail],
      });
    } else {
      renderStrokeToCanvas(ctx, activeStroke);
    }
  }

  // 套索圈选路径
  if (lassoPolygon && lassoPolygon.length > 1) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(lassoPolygon[0][0], lassoPolygon[0][1]);
    for (let i = 1; i < lassoPolygon.length; i += 1) {
      ctx.lineTo(lassoPolygon[i][0], lassoPolygon[i][1]);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(11, 87, 208, 0.1)';
    ctx.strokeStyle = '#0B57D0';
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.6 / scale;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // AI 框选 / 胶带拖拽矩形
  if (cropRect) {
    ctx.save();
    ctx.fillStyle = 'rgba(11, 87, 208, 0.1)';
    ctx.strokeStyle = '#0B57D0';
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2 / scale;
    ctx.fillRect(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
    ctx.strokeRect(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
    ctx.restore();
  }

  // 橡皮擦实时半透明范围圆圈光环
  if (eraserCursor && eraserCursor.radius > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(eraserCursor.x, eraserCursor.y, eraserCursor.radius, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(185, 28, 28, 0.82)';
    ctx.lineWidth = 1.6 / scale;
    ctx.stroke();
    ctx.restore();
  }

  // 手写笔悬浮笔尖预览圆点（悬停且未落笔时显示）
  if (hoverCursor && !activeStroke && !eraserCursor) {
    ctx.save();
    const r = Math.max(2, hoverCursor.size / 2);
    ctx.beginPath();
    ctx.arc(hoverCursor.x, hoverCursor.y, r, 0, Math.PI * 2);
    ctx.globalAlpha = hoverCursor.isHighlighter ? 0.35 : 0.45;
    ctx.fillStyle = hoverCursor.color;
    ctx.fill();
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.2 / scale;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}
