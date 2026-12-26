import {
  createUuid,
  type BrushType,
  type LayerVisibility,
  type LineStyle,
  type RawStrokePoint,
  type ShapeOverride,
  type VectorStroke,
} from '../../../db/types';
import { bakeStroke, BRUSH_PRESETS } from './strokeEngine';

export interface BoundsRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function isPointInPolygon(
  x: number,
  y: number,
  polygon: Array<[number, number]>,
): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];
    const intersect =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi || 0.00001) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function selectStrokesByLasso(
  strokes: VectorStroke[],
  polygon: Array<[number, number]>,
  visibility: LayerVisibility,
): string[] {
  if (polygon.length < 3) return [];
  const hitIds: string[] = [];
  for (const stroke of strokes) {
    if (!visibility[stroke.layerId]) continue;
    if (stroke.points.length === 0) continue;
    let insideCount = 0;
    const step = Math.max(1, Math.floor(stroke.points.length / 20));
    let sampled = 0;
    for (let i = 0; i < stroke.points.length; i += step) {
      sampled += 1;
      const [px, py] = stroke.points[i];
      if (isPointInPolygon(px, py, polygon)) insideCount += 1;
    }
    if (insideCount > 0 && insideCount / Math.max(1, sampled) >= 0.35) {
      hitIds.push(stroke.id);
    }
  }
  return hitIds;
}

export interface StrokeRestylePatch {
  brush?: BrushType;
  color?: string;
  size?: number;
  lineStyle?: LineStyle;
  opacity?: number;
}

/**
 * 写完一键换笔触：
 * 严格保留每一笔的原始坐标与压感数组 points，绝不篡改字形！
 */
export function restyleSelectedStrokes(
  strokes: VectorStroke[],
  selectedIds: string[],
  patch: StrokeRestylePatch,
): VectorStroke[] {
  if (selectedIds.length === 0) return strokes;
  const idSet = new Set(selectedIds);
  return strokes.map((stroke) => {
    if (!idSet.has(stroke.id)) return stroke;
    const nextBrush = patch.brush ?? stroke.brush;
    const preset = BRUSH_PRESETS[nextBrush];
    const nextOpacity =
      patch.opacity ??
      (patch.brush ? preset.defaultOpacity : stroke.opacity);
    const nextSize =
      patch.size ??
      (patch.brush && nextBrush === 'highlighter' && stroke.brush !== 'highlighter'
        ? Math.max(14, stroke.size * 3.2)
        : patch.brush && nextBrush !== 'highlighter' && stroke.brush === 'highlighter'
          ? preset.defaultSize
          : stroke.size);

    return {
      ...stroke,
      brush: nextBrush,
      color: patch.color ?? stroke.color,
      size: nextSize,
      lineStyle: patch.lineStyle ?? stroke.lineStyle,
      opacity: nextOpacity,
      // points 引用直接保留，确保 [x, y, pressure] 字节级忠实不变
      points: stroke.points,
    };
  });
}

export function transformSelectedStrokes(
  strokes: VectorStroke[],
  selectedIds: string[],
  transform: { dx?: number; dy?: number; scale?: number; originX?: number; originY?: number },
): VectorStroke[] {
  if (selectedIds.length === 0) return strokes;
  const idSet = new Set(selectedIds);
  const dx = transform.dx ?? 0;
  const dy = transform.dy ?? 0;
  const scale = transform.scale ?? 1;
  const ox = transform.originX ?? 0;
  const oy = transform.originY ?? 0;

  return strokes.map((stroke) => {
    if (!idSet.has(stroke.id)) return stroke;
    return {
      ...stroke,
      size: Math.max(1, Number((stroke.size * (scale !== 1 ? scale : 1)).toFixed(2))),
      points: stroke.points.map(([x, y, p]) => [
        scale !== 1 ? ox + (x - ox) * scale + dx : x + dx,
        scale !== 1 ? oy + (y - oy) * scale + dy : y + dy,
        p,
      ]),
      shapeOverride: stroke.shapeOverride
        ? (() => {
            const so = stroke.shapeOverride;
            const tx = (val: number) => (scale !== 1 ? ox + (val - ox) * scale + dx : val + dx);
            const ty = (val: number) => (scale !== 1 ? oy + (val - oy) * scale + dy : val + dy);
            if (so.kind === 'triangle' && so.vertices && so.vertices.length >= 3) {
              const nextVerts = so.vertices.map(([vx, vy]) => [tx(vx), ty(vy)] as [number, number]);
              let minX = Infinity;
              let minY = Infinity;
              let maxX = -Infinity;
              let maxY = -Infinity;
              for (const [vx, vy] of nextVerts) {
                if (vx < minX) minX = vx;
                if (vy < minY) minY = vy;
                if (vx > maxX) maxX = vx;
                if (vy > maxY) maxY = vy;
              }
              return { ...so, vertices: nextVerts, x1: minX, y1: minY, x2: maxX, y2: maxY };
            }
            return {
              ...so,
              x1: tx(so.x1),
              y1: ty(so.y1),
              x2: tx(so.x2),
              y2: ty(so.y2),
            };
          })()
        : undefined,
    };
  });
}

export function getStrokesBounds(
  strokes: VectorStroke[],
  selectedIds: string[],
): BoundsRect | null {
  if (selectedIds.length === 0) return null;
  const idSet = new Set(selectedIds);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;

  for (const stroke of strokes) {
    if (!idSet.has(stroke.id)) continue;
    const pad = stroke.size / 2 + 4;
    if (stroke.shapeOverride) {
      const box = getStrokeAabb(stroke);
      if (box) {
        found = true;
        if (box.minX - 4 < minX) minX = box.minX - 4;
        if (box.minY - 4 < minY) minY = box.minY - 4;
        if (box.maxX + 4 > maxX) maxX = box.maxX + 4;
        if (box.maxY + 4 > maxY) maxY = box.maxY + 4;
      }
      continue;
    }
    for (const [x, y] of stroke.points) {
      found = true;
      if (x - pad < minX) minX = x - pad;
      if (y - pad < minY) minY = y - pad;
      if (x + pad > maxX) maxX = x + pad;
      if (y + pad > maxY) maxY = y + pad;
    }
  }

  return found ? { minX, minY, maxX, maxY } : null;
}

function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function segmentToSegmentDist(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  const cross = (ox: number, oy: number, px: number, py: number, qx: number, qy: number) =>
    (px - ox) * (qy - oy) - (py - oy) * (qx - ox);
  const d1 = cross(ax, ay, bx, by, cx, cy);
  const d2 = cross(ax, ay, bx, by, dx, dy);
  const d3 = cross(cx, cy, dx, dy, ax, ay);
  const d4 = cross(cx, cy, dx, dy, bx, by);
  if (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  ) {
    return 0;
  }
  return Math.min(
    distToSegment(ax, ay, cx, cy, dx, dy),
    distToSegment(bx, by, cx, cy, dx, dy),
    distToSegment(cx, cy, ax, ay, bx, by),
    distToSegment(dx, dy, ax, ay, bx, by),
  );
}

function eraseStrokesAlongCapsule(
  strokes: VectorStroke[],
  from: { x: number; y: number },
  to: { x: number; y: number },
  radius: number,
  mode: 'highlighter_only' | 'all',
  visibility: LayerVisibility,
): { nextStrokes: VectorStroke[]; removedCount: number } {
  let removedCount = 0;
  const nextStrokes = strokes.filter((stroke) => {
    if (!visibility[stroke.layerId]) return true;
    if (mode === 'highlighter_only' && stroke.brush !== 'highlighter') {
      return true;
    }
    const hitDist = radius + stroke.size / 2;
    const box = getStrokeAabb(stroke);
    if (
      !box ||
      Math.max(from.x, to.x) + hitDist < box.minX ||
      Math.min(from.x, to.x) - hitDist > box.maxX ||
      Math.max(from.y, to.y) + hitDist < box.minY ||
      Math.min(from.y, to.y) - hitDist > box.maxY
    ) {
      return true;
    }
    const pts = stroke.shapeOverride
      ? sampleShapeOverridePoints(stroke.shapeOverride, stroke.points[0]?.[2] ?? 0.5)
      : stroke.points;
    if (pts.length === 1) {
      if (distToSegment(pts[0][0], pts[0][1], from.x, from.y, to.x, to.y) <= hitDist) {
        removedCount += 1;
        return false;
      }
      return true;
    }
    for (let i = 1; i < pts.length; i += 1) {
      if (
        segmentToSegmentDist(
          from.x,
          from.y,
          to.x,
          to.y,
          pts[i - 1][0],
          pts[i - 1][1],
          pts[i][0],
          pts[i][1],
        ) <= hitDist
      ) {
        removedCount += 1;
        return false;
      }
    }
    return true;
  });

  return { nextStrokes, removedCount };
}

export function eraseStrokesAt(
  strokes: VectorStroke[],
  x: number,
  y: number,
  radius: number,
  mode: 'highlighter_only' | 'all',
  visibility: LayerVisibility,
): { nextStrokes: VectorStroke[]; removedCount: number } {
  return eraseStrokesAlongCapsule(strokes, { x, y }, { x, y }, radius, mode, visibility);
}

export type EraserKind = 'precise' | 'whole';

function getStrokeAabb(stroke: VectorStroke): BoundsRect | null {
  if (stroke.shapeOverride) {
    const s = stroke.shapeOverride;
    const pad = stroke.size / 2;
    if (s.kind === 'triangle' && s.vertices && s.vertices.length >= 3) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [vx, vy] of s.vertices) {
        if (vx < minX) minX = vx;
        if (vy < minY) minY = vy;
        if (vx > maxX) maxX = vx;
        if (vy > maxY) maxY = vy;
      }
      return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
    }
    return {
      minX: Math.min(s.x1, s.x2) - pad,
      minY: Math.min(s.y1, s.y2) - pad,
      maxX: Math.max(s.x1, s.x2) + pad,
      maxY: Math.max(s.y1, s.y2) + pad,
    };
  }
  const pts = stroke.points;
  if (pts.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const pad = stroke.size / 2;
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

function sampleShapeOverridePoints(shape: ShapeOverride, pressure = 0.5): RawStrokePoint[] {
  const pts: RawStrokePoint[] = [];
  if (shape.kind === 'line') {
    const steps = Math.max(8, Math.ceil(Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) / 4));
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      pts.push([shape.x1 + (shape.x2 - shape.x1) * t, shape.y1 + (shape.y2 - shape.y1) * t, pressure]);
    }
    return pts;
  }
  if (shape.kind === 'triangle' && shape.vertices && shape.vertices.length >= 3) {
    const verts = shape.vertices;
    for (let c = 0; c < verts.length; c += 1) {
      const [ax, ay] = verts[c];
      const [bx, by] = verts[(c + 1) % verts.length];
      const steps = Math.max(6, Math.ceil(Math.hypot(bx - ax, by - ay) / 5));
      for (let i = 0; i < steps; i += 1) {
        const t = i / steps;
        pts.push([ax + (bx - ax) * t, ay + (by - ay) * t, pressure]);
      }
    }
    pts.push([verts[0][0], verts[0][1], pressure]);
    return pts;
  }
  if (shape.kind === 'rect') {
    const corners: Array<[number, number]> = [
      [shape.x1, shape.y1],
      [shape.x2, shape.y1],
      [shape.x2, shape.y2],
      [shape.x1, shape.y2],
      [shape.x1, shape.y1],
    ];
    for (let c = 1; c < corners.length; c += 1) {
      const [ax, ay] = corners[c - 1];
      const [bx, by] = corners[c];
      const steps = Math.max(6, Math.ceil(Math.hypot(bx - ax, by - ay) / 5));
      for (let i = 0; i < steps; i += 1) {
        const t = i / steps;
        pts.push([ax + (bx - ax) * t, ay + (by - ay) * t, pressure]);
      }
    }
    pts.push([corners[0][0], corners[0][1], pressure]);
    return pts;
  }
  const cx = (shape.x1 + shape.x2) / 2;
  const cy = (shape.y1 + shape.y2) / 2;
  const rx = Math.max(1, Math.abs(shape.x2 - shape.x1) / 2);
  const ry = Math.max(1, Math.abs(shape.y2 - shape.y1) / 2);
  const segs = 64;
  for (let i = 0; i <= segs; i += 1) {
    const ang = (i / segs) * Math.PI * 2;
    pts.push([cx + Math.cos(ang) * rx, cy + Math.sin(ang) * ry, pressure]);
  }
  return pts;
}

/**
 * 求线段 A->B 落在圆 (cx, cy, r) 内部的精确参数区间 [tEnter, tExit] ⊆ [0, 1]。
 */
function segmentInsideCircleInterval(
  a: RawStrokePoint,
  b: RawStrokePoint,
  cx: number,
  cy: number,
  r: number,
): [number, number] | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const fx = a[0] - cx;
  const fy = a[1] - cy;
  const rSq = r * r;
  const A = dx * dx + dy * dy;

  if (A < 1e-10) {
    return fx * fx + fy * fy <= rSq ? [0, 1] : null;
  }

  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - rSq;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return null;

  const sqrtDisc = Math.sqrt(disc);
  const t1 = (-B - sqrtDisc) / (2 * A);
  const t2 = (-B + sqrtDisc) / (2 * A);
  const lo = Math.max(0, t1);
  const hi = Math.min(1, t2);
  return hi >= lo ? [lo, hi] : null;
}

/**
 * Liang-Barsky 4 半平面线性裁剪：求线段 A->B 落在扫掠胶囊中段矩形内的参数区间 [tEnter, tExit] ⊆ [0, 1]。
 */
function segmentInsideOrientedRectInterval(
  a: RawStrokePoint,
  b: RawStrokePoint,
  c0: { x: number; y: number },
  ux: number,
  uy: number,
  nx: number,
  ny: number,
  len: number,
  r: number,
): [number, number] | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const rx = a[0] - c0.x;
  const ry = a[1] - c0.y;

  // 局部坐标：u0 ∈ [0, len], v0 ∈ [-r, r]
  const u0 = rx * ux + ry * uy;
  const du = dx * ux + dy * uy;
  const v0 = rx * nx + ry * ny;
  const dv = dx * nx + dy * ny;

  let lo = 0;
  let hi = 1;

  const clipAxis = (p0: number, dp: number, minVal: number, maxVal: number): boolean => {
    if (Math.abs(dp) < 1e-10) {
      return p0 >= minVal && p0 <= maxVal;
    }
    let tMin = (minVal - p0) / dp;
    let tMax = (maxVal - p0) / dp;
    if (tMin > tMax) {
      const tmp = tMin;
      tMin = tMax;
      tMax = tmp;
    }
    if (tMin > lo) lo = tMin;
    if (tMax < hi) hi = tMax;
    return lo <= hi;
  };

  if (!clipAxis(u0, du, 0, len)) return null;
  if (!clipAxis(v0, dv, -r, r)) return null;
  return hi >= lo ? [lo, hi] : null;
}

/**
 * 求解线段 A->B 与扫掠胶囊体 Capsule(c0 -> c1, r) 交集在 [0, 1] 上的「位于胶囊外」有效区间。
 * 胶囊体是凸体，因此 Disk(c0) ∪ Disk(c1) ∪ Rect(c0, c1) 的交集必为单一连续区间 [tEnter, tExit]。
 */
export function clipSegmentOutsideCapsule(
  a: RawStrokePoint,
  b: RawStrokePoint,
  c0: { x: number; y: number },
  c1: { x: number; y: number },
  r: number,
): Array<[number, number]> {
  const vx = c1.x - c0.x;
  const vy = c1.y - c0.y;
  const segLen = Math.hypot(vx, vy);

  let enter = Infinity;
  let exit = -Infinity;
  const merge = (iv: [number, number] | null) => {
    if (!iv) return;
    if (iv[0] < enter) enter = iv[0];
    if (iv[1] > exit) exit = iv[1];
  };

  merge(segmentInsideCircleInterval(a, b, c0.x, c0.y, r));
  if (segLen > 1e-5) {
    merge(segmentInsideCircleInterval(a, b, c1.x, c1.y, r));
    const ux = vx / segLen;
    const uy = vy / segLen;
    merge(segmentInsideOrientedRectInterval(a, b, c0, ux, uy, -uy, ux, segLen, r));
  }

  if (enter === Infinity || exit < enter) {
    return [[0, 1]];
  }

  const outside: Array<[number, number]> = [];
  if (enter > 1e-5) outside.push([0, enter]);
  if (1 - exit > 1e-5) outside.push([exit, 1]);
  return outside;
}

function lerpPointExact(a: RawStrokePoint, b: RawStrokePoint, t: number): RawStrokePoint {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function hasUsableLength(pts: RawStrokePoint[]): boolean {
  if (pts.length < 2) return false;
  let len = 0;
  for (let i = 1; i < pts.length; i += 1) {
    len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (len >= 0.8) return true;
  }
  return false;
}

interface CutFragment {
  points: RawStrokePoint[];
  cutStart: boolean;
  cutEnd: boolean;
}

/**
 * 精准矢量橡皮擦（零形变版：扫掠胶囊体精确解析切割）：
 * - AABB 快速剔除不相交笔迹；
 * - 命中笔迹先烘焙锁定真实平滑中心线与有效压感（shapeOverride 则展开为烘焙点列）；
 * - 胶囊范围外的所有留存点逐点原封不动保留精确 [x, y, pressure]，严禁二次重采样或平滑；
 * - 仅在胶囊精确解析交点处线性插值压感，并准确标记 cutStart / cutEnd 关闭切口收尖。
 */
export function preciseEraseStrokesAlongCapsule(
  strokes: VectorStroke[],
  from: { x: number; y: number },
  to: { x: number; y: number },
  radius: number,
  eraserMode: 'highlighter_only' | 'all',
  visibility: LayerVisibility,
): { nextStrokes: VectorStroke[]; changed: boolean } {
  const nextStrokes: VectorStroke[] = [];
  let changed = false;
  const capMinX = Math.min(from.x, to.x);
  const capMaxX = Math.max(from.x, to.x);
  const capMinY = Math.min(from.y, to.y);
  const capMaxY = Math.max(from.y, to.y);

  for (const stroke of strokes) {
    if (!visibility[stroke.layerId]) {
      nextStrokes.push(stroke);
      continue;
    }
    if (eraserMode === 'highlighter_only' && stroke.brush !== 'highlighter') {
      nextStrokes.push(stroke);
      continue;
    }

    const hitRadius = radius + Math.min(2.5, stroke.size * 0.25);
    const box = getStrokeAabb(stroke);
    if (
      !box ||
      capMaxX + hitRadius < box.minX ||
      capMinX - hitRadius > box.maxX ||
      capMaxY + hitRadius < box.minY ||
      capMinY - hitRadius > box.maxY
    ) {
      nextStrokes.push(stroke);
      continue;
    }

    let prepared: VectorStroke;
    if (stroke.shapeOverride) {
      const sampled = sampleShapeOverridePoints(
        stroke.shapeOverride,
        stroke.points[0]?.[2] ?? 0.5,
      );
      prepared = {
        ...stroke,
        shapeOverride: undefined,
        points: sampled,
        smoothing: 0,
        isBaked: true,
      };
    } else if (!stroke.isBaked && stroke.lineStyle === 'solid') {
      prepared = bakeStroke(stroke);
    } else {
      prepared = stroke;
    }

    const pts = prepared.points;
    if (pts.length === 1) {
      if (distToSegment(pts[0][0], pts[0][1], from.x, from.y, to.x, to.y) <= hitRadius) {
        changed = true;
      } else {
        nextStrokes.push(stroke);
      }
      continue;
    }

    const fragments: CutFragment[] = [];
    let currentFrag: CutFragment | null = null;
    let strokeModified = false;

    for (let i = 1; i < pts.length; i += 1) {
      const a = pts[i - 1];
      const b = pts[i];
      const keepIntervals = clipSegmentOutsideCapsule(a, b, from, to, hitRadius);

      if (keepIntervals.length === 1 && keepIntervals[0][0] === 0 && keepIntervals[0][1] === 1) {
        if (!currentFrag) {
          currentFrag = {
            points: [[a[0], a[1], a[2]]],
            cutStart: i === 1 ? Boolean(prepared.cutStart) : true,
            cutEnd: false,
          };
        }
        currentFrag.points.push([b[0], b[1], b[2]]);
        continue;
      }

      strokeModified = true;
      if (keepIntervals.length === 0) {
        if (currentFrag) {
          currentFrag.cutEnd = true;
          fragments.push(currentFrag);
          currentFrag = null;
        }
        continue;
      }

      for (let k = 0; k < keepIntervals.length; k += 1) {
        const [tStart, tEnd] = keepIntervals[k];
        const pStart = tStart === 0 ? [a[0], a[1], a[2]] as RawStrokePoint : lerpPointExact(a, b, tStart);
        const pEnd = tEnd === 1 ? [b[0], b[1], b[2]] as RawStrokePoint : lerpPointExact(a, b, tEnd);

        if (tStart === 0 && currentFrag) {
          currentFrag.points.push(pEnd);
        } else {
          if (currentFrag) {
            currentFrag.cutEnd = true;
            fragments.push(currentFrag);
          }
          currentFrag = {
            points: [pStart, pEnd],
            cutStart: tStart > 0 ? true : i === 1 ? Boolean(prepared.cutStart) : true,
            cutEnd: false,
          };
        }

        if (tEnd < 1) {
          currentFrag.cutEnd = true;
          fragments.push(currentFrag);
          currentFrag = null;
        }
      }
    }

    if (currentFrag) {
      currentFrag.cutEnd = Boolean(prepared.cutEnd);
      fragments.push(currentFrag);
    }

    if (!strokeModified) {
      nextStrokes.push(stroke);
      continue;
    }

    changed = true;
    const validFragments = fragments.filter((f) => hasUsableLength(f.points));
    validFragments.forEach((frag, idx) => {
      nextStrokes.push({
        ...prepared,
        id: idx === 0 && validFragments.length === 1 ? stroke.id : createUuid(),
        shapeOverride: undefined,
        smoothing: 0,
        isBaked: prepared.lineStyle === 'solid' ? true : prepared.isBaked,
        cutStart: frag.cutStart,
        cutEnd: frag.cutEnd,
        points: frag.points,
      });
    });
  }

  return {
    nextStrokes: changed ? nextStrokes : strokes,
    changed,
  };
}

export function preciseEraseStrokesAt(
  strokes: VectorStroke[],
  cx: number,
  cy: number,
  radius: number,
  eraserMode: 'highlighter_only' | 'all',
  visibility: LayerVisibility,
): { nextStrokes: VectorStroke[]; changed: boolean } {
  return preciseEraseStrokesAlongCapsule(
    strokes,
    { x: cx, y: cy },
    { x: cx, y: cy },
    radius,
    eraserMode,
    visibility,
  );
}

/**
 * 沿擦除拖拽轨迹使用「扫掠胶囊体」精确解析切割/擦除，零漏擦断档。
 */
export function applyEraserSweep(
  strokes: VectorStroke[],
  from: { x: number; y: number },
  to: { x: number; y: number },
  radius: number,
  eraserKind: EraserKind,
  eraserMode: 'highlighter_only' | 'all',
  visibility: LayerVisibility,
): { nextStrokes: VectorStroke[]; changed: boolean } {
  if (eraserKind === 'precise') {
    return preciseEraseStrokesAlongCapsule(strokes, from, to, radius, eraserMode, visibility);
  }
  const res = eraseStrokesAlongCapsule(strokes, from, to, radius, eraserMode, visibility);
  return { nextStrokes: res.nextStrokes, changed: res.removedCount > 0 };
}
