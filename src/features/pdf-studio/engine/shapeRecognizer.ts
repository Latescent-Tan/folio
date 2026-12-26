import type { RawStrokePoint, ShapeOverride, ShapeVertex } from '../../../db/types';

type Vec2 = [number, number];

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function pointToSegmentDist(p: Vec2, a: Vec2, b: Vec2): number {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-8) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / lenSq));
  return Math.hypot(p[0] - (a[0] + t * vx), p[1] - (a[1] + t * vy));
}

function polylineLength(pts: Vec2[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i += 1) {
    len += dist(pts[i - 1], pts[i]);
  }
  return len;
}

function getBounds(pts: Vec2[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    const [x, y] = pts[i];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const width = maxX - minX;
  const height = maxY - minY;
  return { minX, minY, maxX, maxY, width, height, diag: Math.hypot(width, height) };
}

function polygonSignedArea(pts: Vec2[]): number {
  let area = 0;
  const n = pts.length;
  for (let i = 0; i < n; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

function resamplePolyline(pts: Vec2[], count: number, closed: boolean): Vec2[] {
  const src = closed ? [...pts, pts[0]] : pts;
  if (src.length < 2 || count < 2) return pts.slice();
  const cumLen: number[] = [0];
  let total = 0;
  for (let i = 1; i < src.length; i += 1) {
    total += dist(src[i - 1], src[i]);
    cumLen.push(total);
  }
  if (total < 1e-6) return Array.from({ length: count }, () => [src[0][0], src[0][1]] as Vec2);

  const out: Vec2[] = [];
  const denom = closed ? count : count - 1;
  let segIdx = 0;
  for (let k = 0; k < count; k += 1) {
    const target = (k / denom) * total;
    while (segIdx < cumLen.length - 2 && cumLen[segIdx + 1] < target) {
      segIdx += 1;
    }
    const segStart = cumLen[segIdx];
    const segLen = Math.max(1e-8, cumLen[segIdx + 1] - segStart);
    const t = Math.max(0, Math.min(1, (target - segStart) / segLen));
    const a = src[segIdx];
    const b = src[segIdx + 1];
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const cross = (o: Vec2, p: Vec2, q: Vec2) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * 裁切首尾画过头的小尾巴（overshoot）。
 */
function trimOvershoot(resampled: Vec2[], diag: number): Vec2[] {
  const n = resampled.length;
  const rawGap = dist(resampled[0], resampled[n - 1]);
  const headEnd = Math.floor(n * 0.18);
  const tailStart = Math.ceil(n * 0.82);
  const minSpan = Math.floor((n - 1) * 0.72);

  // 优先查找真实线段自交
  let crossPair: { i: number; j: number } | null = null;
  for (let i = 0; i < headEnd; i += 1) {
    for (let j = n - 2; j >= tailStart; j -= 1) {
      if (j - i < minSpan) continue;
      if (segmentsIntersect(resampled[i], resampled[i + 1], resampled[j], resampled[j + 1])) {
        crossPair = { i, j: j + 1 };
        break;
      }
    }
    if (crossPair) break;
  }
  if (crossPair) {
    return resampled.slice(crossPair.i, crossPair.j + 1);
  }

  let bestI = 0;
  let bestJ = n - 1;
  let bestDist = rawGap;
  for (let i = 0; i <= headEnd; i += 1) {
    for (let j = tailStart; j < n; j += 1) {
      if (j - i < minSpan) continue;
      const d = dist(resampled[i], resampled[j]);
      if (d < bestDist) {
        bestDist = d;
        bestI = i;
        bestJ = j;
      }
    }
  }
  if (bestDist < rawGap * 0.78 && bestDist <= Math.max(24, diag * 0.22)) {
    return resampled.slice(bestI, bestJ + 1);
  }
  return resampled;
}

function rdpSimplify(pts: Vec2[], eps: number): Vec2[] {
  if (pts.length <= 2) return pts.slice();
  const start = pts[0];
  const end = pts[pts.length - 1];
  let maxDist = -1;
  let maxIdx = 0;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const d = pointToSegmentDist(pts[i], start, end);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }
  if (maxDist > eps) {
    const left = rdpSimplify(pts.slice(0, maxIdx + 1), eps);
    const right = rdpSimplify(pts.slice(maxIdx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [start, end];
}

function ringDistance(i: number, j: number, m: number): number {
  const diff = Math.abs(i - j);
  return Math.min(diff, m - diff);
}

function vectorAngle(a: Vec2, b: Vec2): number {
  const ma = Math.hypot(a[0], a[1]);
  const mb = Math.hypot(b[0], b[1]);
  if (ma < 1e-6 || mb < 1e-6) return 0;
  const cos = Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / (ma * mb)));
  return Math.acos(cos);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) * 0.5 : sorted[mid];
}

/**
 * 环形滑动窗口转角峰值检测 + 非极大值抑制（NMS）
 */
function detectRingCorners(ring: Vec2[], windowHalf = 6, minSep = 9) {
  const m = ring.length;
  const rawTurn: number[] = new Array(m);
  for (let i = 0; i < m; i += 1) {
    const prev = ring[(i - windowHalf + m) % m];
    const curr = ring[i];
    const next = ring[(i + windowHalf) % m];
    const vIn: Vec2 = [curr[0] - prev[0], curr[1] - prev[1]];
    const vOut: Vec2 = [next[0] - curr[0], next[1] - curr[1]];
    rawTurn[i] = vectorAngle(vIn, vOut);
  }
  const turn: number[] = new Array(m);
  for (let i = 0; i < m; i += 1) {
    turn[i] =
      0.25 * rawTurn[(i - 1 + m) % m] +
      0.5 * rawTurn[i] +
      0.25 * rawTurn[(i + 1) % m];
  }
  const medianTurn = median(turn);

  const peaks: Array<{ idx: number; score: number }> = [];
  for (let i = 0; i < m; i += 1) {
    const prev = turn[(i - 1 + m) % m];
    const curr = turn[i];
    const next = turn[(i + 1) % m];
    if (curr >= prev && curr >= next && curr > Math.min(prev, next)) {
      peaks.push({ idx: i, score: curr });
    }
  }
  peaks.sort((a, b) => b.score - a.score);

  const nmsPeaks: Array<{ idx: number; score: number }> = [];
  for (const p of peaks) {
    if (nmsPeaks.every((kept) => ringDistance(kept.idx, p.idx, m) >= minSep)) {
      nmsPeaks.push(p);
    }
  }

  const sharpCorners = nmsPeaks.filter(
    (p) => p.score >= 0.6 && (p.score - medianTurn >= 0.3 || p.score >= 0.9),
  );

  return { turn, medianTurn, nmsPeaks, sharpCorners };
}

function closedRdpSimplify(ring: Vec2[], anchorIdx: number, eps: number): Vec2[] {
  const m = ring.length;
  const a0 = ring[anchorIdx];
  let farIdx = anchorIdx;
  let farDist = -1;
  for (let i = 0; i < m; i += 1) {
    const d = dist(a0, ring[i]);
    if (d > farDist) {
      farDist = d;
      farIdx = i;
    }
  }
  const arc1: Vec2[] = [];
  for (let idx = anchorIdx; idx !== farIdx; idx = (idx + 1) % m) {
    arc1.push(ring[idx]);
  }
  arc1.push(ring[farIdx]);

  const arc2: Vec2[] = [];
  for (let idx = farIdx; idx !== anchorIdx; idx = (idx + 1) % m) {
    arc2.push(ring[idx]);
  }
  arc2.push(ring[anchorIdx]);

  const s1 = rdpSimplify(arc1, eps);
  const s2 = rdpSimplify(arc2, eps);
  const merged = [...s1.slice(0, -1), ...s2.slice(0, -1)];

  // 剔除冗余顶点（例如起终点恰落在某条边中间）
  const pruned = merged.slice();
  let changed = true;
  while (changed && pruned.length > 3) {
    changed = false;
    for (let i = 0; i < pruned.length; i += 1) {
      const prev = pruned[(i - 1 + pruned.length) % pruned.length];
      const curr = pruned[i];
      const next = pruned[(i + 1) % pruned.length];
      if (pointToSegmentDist(curr, prev, next) < eps) {
        pruned.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return pruned;
}

function reduceToThreeVertices(verts: Vec2[]): Vec2[] {
  const out = verts.slice();
  while (out.length > 3) {
    let minDropIdx = 0;
    let minDrop = Infinity;
    for (let i = 0; i < out.length; i += 1) {
      const prev = out[(i - 1 + out.length) % out.length];
      const curr = out[i];
      const next = out[(i + 1) % out.length];
      const drop = pointToSegmentDist(curr, prev, next);
      if (drop < minDrop) {
        minDrop = drop;
        minDropIdx = i;
      }
    }
    out.splice(minDropIdx, 1);
  }
  return out;
}

function maxAreaInscribedTriangle(ring: Vec2[]): Vec2[] {
  const m = ring.length;
  let cx = 0;
  let cy = 0;
  for (const p of ring) {
    cx += p[0];
    cy += p[1];
  }
  cx /= m;
  cy /= m;

  let i0 = 0;
  let best = -1;
  for (let i = 0; i < m; i += 1) {
    const d = dist(ring[i], [cx, cy]);
    if (d > best) {
      best = d;
      i0 = i;
    }
  }

  let i1 = i0;
  best = -1;
  for (let i = 0; i < m; i += 1) {
    const d = dist(ring[i], ring[i0]);
    if (d > best) {
      best = d;
      i1 = i;
    }
  }

  const triArea = (a: Vec2, b: Vec2, c: Vec2) =>
    Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * 0.5;

  let i2 = i0;
  best = -1;
  for (let i = 0; i < m; i += 1) {
    const a = triArea(ring[i0], ring[i1], ring[i]);
    if (a > best) {
      best = a;
      i2 = i;
    }
  }

  // 1 轮贪心迭代优化最大面积三角形
  const idx = [i0, i1, i2];
  for (let slot = 0; slot < 3; slot += 1) {
    const o1 = ring[idx[(slot + 1) % 3]];
    const o2 = ring[idx[(slot + 2) % 3]];
    let localBest = triArea(o1, o2, ring[idx[slot]]);
    let localIdx = idx[slot];
    for (let i = 0; i < m; i += 1) {
      const a = triArea(o1, o2, ring[i]);
      if (a > localBest) {
        localBest = a;
        localIdx = i;
      }
    }
    idx[slot] = localIdx;
  }

  idx.sort((a, b) => a - b);
  return idx.map((k) => [ring[k][0], ring[k][1]] as Vec2);
}

function fitLinePca(pts: Vec2[]): { px: number; py: number; dx: number; dy: number } | null {
  if (pts.length < 2) return null;
  let mx = 0;
  let my = 0;
  for (const [x, y] of pts) {
    mx += x;
    my += y;
  }
  mx /= pts.length;
  my /= pts.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const [x, y] of pts) {
    const dx = x - mx;
    const dy = y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { px: mx, py: my, dx: Math.cos(angle), dy: Math.sin(angle) };
}

function intersectLines(
  l1: { px: number; py: number; dx: number; dy: number },
  l2: { px: number; py: number; dx: number; dy: number },
): Vec2 | null {
  const det = l1.dx * l2.dy - l1.dy * l2.dx;
  if (Math.abs(det) < 1e-4) return null;
  const rx = l2.px - l1.px;
  const ry = l2.py - l1.py;
  const t = (rx * l2.dy - ry * l2.dx) / det;
  return [l1.px + l1.dx * t, l1.py + l1.dy * t];
}

function nearestRingIndex(ring: Vec2[], p: Vec2): number {
  let best = Infinity;
  let idx = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const d = dist(ring[i], p);
    if (d < best) {
      best = d;
      idx = i;
    }
  }
  return idx;
}

/**
 * 用每条边中间 55% 的环上点拟合直线求交点，精修略圆角三角形的尖锐顶点。
 */
function refineTriangleVertices(ring: Vec2[], rawVerts: Vec2[], diag: number): Vec2[] {
  const m = ring.length;
  const indices = rawVerts.map((v) => nearestRingIndex(ring, v)).sort((a, b) => a - b);
  const lines: Array<{ px: number; py: number; dx: number; dy: number } | null> = [];

  for (let e = 0; e < 3; e += 1) {
    const startIdx = indices[e];
    const endIdx = indices[(e + 1) % 3];
    const span = (endIdx - startIdx + m) % m;
    if (span < 6) {
      lines.push(null);
      continue;
    }
    const skip = Math.floor(span * 0.225);
    const segPts: Vec2[] = [];
    for (let step = skip; step <= span - skip; step += 1) {
      segPts.push(ring[(startIdx + step) % m]);
    }
    lines.push(fitLinePca(segPts));
  }

  const orderedRaw = indices.map((k) => ring[k]);
  const refined: Vec2[] = orderedRaw.map((orig, k) => {
    const lPrev = lines[(k + 2) % 3];
    const lCurr = lines[k];
    if (!lPrev || !lCurr) return [orig[0], orig[1]] as Vec2;
    const hit = intersectLines(lPrev, lCurr);
    if (!hit || dist(hit, orig) > 0.14 * diag) return [orig[0], orig[1]] as Vec2;
    return hit;
  });
  return refined;
}

function polygonErrorMetrics(ring: Vec2[], verts: Vec2[]): { rmse: number; maxErr: number } {
  let sumSq = 0;
  let maxErr = 0;
  const vc = verts.length;
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[i];
    let best = Infinity;
    for (let e = 0; e < vc; e += 1) {
      const d = pointToSegmentDist(p, verts[e], verts[(e + 1) % vc]);
      if (d < best) best = d;
    }
    sumSq += best * best;
    if (best > maxErr) maxErr = best;
  }
  return { rmse: Math.sqrt(sumSq / ring.length), maxErr };
}

/**
 * 2 步牛顿法求点到轴对齐椭圆的最短欧氏像素距离（与多边形 RMSE 同尺度）。
 */
function distToAxisAlignedEllipse(p: Vec2, cx: number, cy: number, rx: number, ry: number): number {
  const px = Math.abs(p[0] - cx);
  const py = Math.abs(p[1] - cy);
  if (px < 1e-6 && py < 1e-6) return Math.min(rx, ry);

  let t = Math.atan2(py * rx, px * ry);
  for (let iter = 0; iter < 3; iter += 1) {
    const ct = Math.cos(t);
    const st = Math.sin(t);
    const ex = rx * ct;
    const ey = ry * st;
    const f = (ex - px) * (-rx * st) + (ey - py) * (ry * ct);
    const df =
      rx * rx * st * st -
      rx * ct * (ex - px) +
      ry * ry * ct * ct -
      ry * st * (ey - py);
    if (Math.abs(df) < 1e-6) break;
    t -= f / df;
    t = Math.max(0, Math.min(Math.PI * 0.5, t));
  }
  const qx = rx * Math.cos(t);
  const qy = ry * Math.sin(t);
  return Math.hypot(px - qx, py - qy);
}

function ellipseErrorMetrics(
  ring: Vec2[],
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): { rmse: number; maxErr: number } {
  let sumSq = 0;
  let maxErr = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const d = distToAxisAlignedEllipse(ring[i], cx, cy, rx, ry);
    sumSq += d * d;
    if (d > maxErr) maxErr = d;
  }
  return { rmse: Math.sqrt(sumSq / ring.length), maxErr };
}

function triangleEdgeAndAngleValidity(verts: Vec2[], diag: number): boolean {
  const sideLens = [0, 1, 2].map((i) => dist(verts[i], verts[(i + 1) % 3]));
  if (sideLens.some((len) => len < 0.14 * diag)) return false;
  for (let i = 0; i < 3; i += 1) {
    const prev = verts[(i + 2) % 3];
    const curr = verts[i];
    const next = verts[(i + 1) % 3];
    const angDeg =
      (vectorAngle([prev[0] - curr[0], prev[1] - curr[1]], [next[0] - curr[0], next[1] - curr[1]]) *
        180) /
      Math.PI;
    if (angDeg < 14 || angDeg > 158) return false;
  }
  return true;
}

/**
 * 温和微整三角形：仅对极接近水平/垂直的边或极接近 90° 的直角轻微吸附，
 * 绝不把直角/钝角三角形强行扭成等边三角形。
 */
function gentlyRegularizeTriangle(verts: Vec2[], diag: number): ShapeVertex[] {
  const out: Vec2[] = verts.map((v) => [v[0], v[1]] as Vec2);
  const snapEdgeRad = (4 * Math.PI) / 180;

  for (let i = 0; i < 3; i += 1) {
    const a = out[i];
    const b = out[(i + 1) % 3];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) continue;
    const angH = Math.atan2(Math.abs(dy), Math.abs(dx));
    const angV = Math.atan2(Math.abs(dx), Math.abs(dy));
    if (angH <= snapEdgeRad) {
      const avgY = (a[1] + b[1]) * 0.5;
      a[1] = avgY;
      b[1] = avgY;
    } else if (angV <= snapEdgeRad) {
      const avgX = (a[0] + b[0]) * 0.5;
      a[0] = avgX;
      b[0] = avgX;
    }
  }

  // 若某个角非常接近 90°（85.5°..94.5°），微调较短邻边端点至精确直角
  for (let i = 0; i < 3; i += 1) {
    const prevIdx = (i + 2) % 3;
    const nextIdx = (i + 1) % 3;
    const curr = out[i];
    const v1: Vec2 = [out[prevIdx][0] - curr[0], out[prevIdx][1] - curr[1]];
    const v2: Vec2 = [out[nextIdx][0] - curr[0], out[nextIdx][1] - curr[1]];
    const deg = (vectorAngle(v1, v2) * 180) / Math.PI;
    if (deg >= 85.5 && deg <= 94.5) {
      const len1 = Math.hypot(v1[0], v1[1]);
      const len2 = Math.hypot(v2[0], v2[1]);
      const movePrev = len1 <= len2;
      const fixed = movePrev ? v2 : v1;
      const moving = movePrev ? v1 : v2;
      const moveIdx = movePrev ? prevIdx : nextIdx;
      const fLen = Math.hypot(fixed[0], fixed[1]);
      const mLen = Math.hypot(moving[0], moving[1]);
      if (fLen < 1e-3 || mLen < 1e-3) continue;
      // 垂直于 fixed 的两个单位向量，取与 moving 点积为正的方向
      let px = -fixed[1] / fLen;
      let py = fixed[0] / fLen;
      if (px * moving[0] + py * moving[1] < 0) {
        px = -px;
        py = -py;
      }
      const cand: Vec2 = [curr[0] + px * mLen, curr[1] + py * mLen];
      if (dist(cand, out[moveIdx]) <= 0.045 * diag) {
        out[moveIdx] = cand;
      }
      break;
    }
  }

  return out.map(([x, y]) => [Number(x.toFixed(2)), Number(y.toFixed(2))] as ShapeVertex);
}

/**
 * 几何图形自动规整识别引擎（默认关闭！仅用户手动开启且停顿后触发）：
 * 采用「等弧长重采样 + 尾巴裁切 + 拐角峰值 NMS + 闭合 RDP + 统一像素 RMSE 模型竞争」，
 * 彻底杜绝椭圆逻辑抢占带 3 个尖锐拐角的三角形，并保留直角/钝角/锐角真实形态。
 */
export function detectGeometricShape(points: RawStrokePoint[]): ShapeOverride | null {
  if (points.length < 6) return null;

  // 1. 预处理与相邻重复点剔除
  const clean: Vec2[] = [[points[0][0], points[0][1]]];
  for (let i = 1; i < points.length; i += 1) {
    const p: Vec2 = [points[i][0], points[i][1]];
    if (dist(clean[clean.length - 1], p) >= 0.5) {
      clean.push(p);
    }
  }
  if (clean.length < 4) return null;

  const rawLen = polylineLength(clean);
  const rawBounds = getBounds(clean);
  if (rawBounds.diag < 20 || rawLen < 24) return null;

  // 2. 开放直线优先检测
  const start = clean[0];
  const end = clean[clean.length - 1];
  const directDist = dist(start, end);
  if (directDist > 24 && rawLen / Math.max(1, directDist) < 1.13) {
    let sumSq = 0;
    let maxPerp = 0;
    for (let i = 0; i < clean.length; i += 1) {
      const d = pointToSegmentDist(clean[i], start, end);
      sumSq += d * d;
      if (d > maxPerp) maxPerp = d;
    }
    const lineRmse = Math.sqrt(sumSq / clean.length);
    if (lineRmse / directDist < 0.045 && maxPerp / directDist < 0.09) {
      let x1 = start[0];
      let y1 = start[1];
      let x2 = end[0];
      let y2 = end[1];
      const angH = Math.atan2(Math.abs(y2 - y1), Math.abs(x2 - x1));
      const angV = Math.atan2(Math.abs(x2 - x1), Math.abs(y2 - y1));
      const snapRad = (4 * Math.PI) / 180;
      if (angH <= snapRad) {
        const my = (y1 + y2) * 0.5;
        y1 = my;
        y2 = my;
      } else if (angV <= snapRad) {
        const mx = (x1 + x2) * 0.5;
        x1 = mx;
        x2 = mx;
      }
      return { kind: 'line', x1, y1, x2, y2 };
    }
  }

  // 3. 等弧长重采样 + 画过头尾巴裁切 + 闭合判定
  const resampled = resamplePolyline(clean, 96, false);
  const trimmed = trimOvershoot(resampled, rawBounds.diag);
  if (trimmed.length < 8) return null;

  const trimmedLen = polylineLength(trimmed);
  const tb = getBounds(trimmed);
  const closeGap = dist(trimmed[0], trimmed[trimmed.length - 1]);
  const isClosed =
    tb.diag > 28 && (closeGap <= trimmedLen * 0.22 || closeGap <= tb.diag * 0.3);
  if (!isClosed) return null;

  const ring = resamplePolyline(trimmed, 96, true);
  const absArea = Math.abs(polygonSignedArea(ring));
  if (absArea < 0.02 * tb.diag * tb.diag) return null;

  const D = tb.diag;

  // 4. 双信号拐角检测：环形滑动窗口峰值 NMS + 无接缝闭合 RDP
  const { turn, medianTurn, sharpCorners } = detectRingCorners(ring, 6, 9);

  let anchorIdx = 0;
  if (sharpCorners.length > 0) {
    anchorIdx = sharpCorners[0].idx;
  } else {
    const cx = (tb.minX + tb.maxX) * 0.5;
    const cy = (tb.minY + tb.maxY) * 0.5;
    let bestD = -1;
    for (let i = 0; i < ring.length; i += 1) {
      const d = dist(ring[i], [cx, cy]);
      if (d > bestD) {
        bestD = d;
        anchorIdx = i;
      }
    }
  }

  const rdpVerts = closedRdpSimplify(ring, anchorIdx, 0.065 * D);
  const rdpCount = rdpVerts.length;

  // 5. 三类闭合候选模型统一归一化像素 RMSE 竞争
  // 5a. 三角形候选（综合 3 组策略择优）
  const triCandidates: Vec2[][] = [];
  if (sharpCorners.length >= 3) {
    const top3Idx = sharpCorners
      .slice(0, 3)
      .map((c) => c.idx)
      .sort((a, b) => a - b);
    triCandidates.push(top3Idx.map((k) => [ring[k][0], ring[k][1]] as Vec2));
  }
  if (rdpVerts.length >= 3) {
    triCandidates.push(reduceToThreeVertices(rdpVerts));
  }
  triCandidates.push(maxAreaInscribedTriangle(ring));

  let bestTriVerts = triCandidates[0];
  let bestTriMetrics = { rmse: Infinity, maxErr: Infinity };
  for (const cand of triCandidates) {
    const refined = refineTriangleVertices(ring, cand, D);
    const m1 = polygonErrorMetrics(ring, refined);
    const m0 = polygonErrorMetrics(ring, cand);
    const chosenVerts = m1.rmse <= m0.rmse * 1.08 ? refined : cand;
    const chosenMetrics = m1.rmse <= m0.rmse * 1.08 ? m1 : m0;
    if (chosenMetrics.rmse < bestTriMetrics.rmse) {
      bestTriMetrics = chosenMetrics;
      bestTriVerts = chosenVerts;
    }
  }

  const triRmse = bestTriMetrics.rmse / D;
  const triMaxErr = bestTriMetrics.maxErr / D;
  const isValidTriangle = triangleEdgeAndAngleValidity(bestTriVerts, D);

  let triCornerSupport = 0;
  for (const v of bestTriVerts) {
    const vi = nearestRingIndex(ring, v);
    let peakHere = 0;
    for (let off = -5; off <= 5; off += 1) {
      const s = turn[(vi + off + ring.length) % ring.length];
      if (s > peakHere) peakHere = s;
    }
    if (peakHere >= 0.5 && peakHere - medianTurn >= 0.22) {
      triCornerSupport += 1;
    }
  }

  // 5b. 矩形候选（裁切后轴对齐包围盒）
  const rectVerts: Vec2[] = [
    [tb.minX, tb.minY],
    [tb.maxX, tb.minY],
    [tb.maxX, tb.maxY],
    [tb.minX, tb.maxY],
  ];
  const rectMetrics = polygonErrorMetrics(ring, rectVerts);
  const rectRmse = rectMetrics.rmse / D;
  const rectMaxErr = rectMetrics.maxErr / D;

  // 5c. 圆/椭圆候选（精确最短像素距离）
  const cx = (tb.minX + tb.maxX) * 0.5;
  const cy = (tb.minY + tb.maxY) * 0.5;
  let rx = Math.max(1, tb.width * 0.5);
  let ry = Math.max(1, tb.height * 0.5);
  const ellipseMetrics = ellipseErrorMetrics(ring, cx, cy, rx, ry);
  const ellipseRmse = ellipseMetrics.rmse / D;
  const ellipseMaxErr = ellipseMetrics.maxErr / D;

  // 6. 强约束竞争判定（三角形最高优先级，严防椭圆抢占）
  const triWins =
    isValidTriangle &&
    triRmse <= 0.072 &&
    triMaxErr <= 0.17 &&
    (((sharpCorners.length === 3 || rdpCount === 3) &&
      triRmse <= rectRmse * 1.05 &&
      (triRmse <= ellipseRmse * 1.18 || triCornerSupport >= 2)) ||
      (triCornerSupport >= 2 && triRmse < ellipseRmse * 0.94 && triRmse < rectRmse * 0.94) ||
      (triCornerSupport === 3 && triRmse <= rectRmse * 1.02 && triRmse <= ellipseRmse * 1.25));

  if (triWins) {
    const finalVerts = gentlyRegularizeTriangle(bestTriVerts, D);
    const fb = getBounds(finalVerts);
    return {
      kind: 'triangle',
      vertices: finalVerts,
      x1: fb.minX,
      y1: fb.minY,
      x2: fb.maxX,
      y2: fb.maxY,
    };
  }

  // 矩形判定
  if (
    tb.width > 18 &&
    tb.height > 18 &&
    rectRmse <= 0.065 &&
    rectMaxErr <= 0.17 &&
    (sharpCorners.length === 4 || rdpCount === 4 || rectRmse < ellipseRmse * 0.88) &&
    rectRmse <= triRmse * 0.95 &&
    rectRmse <= ellipseRmse * 1.08
  ) {
    let x1 = tb.minX;
    let y1 = tb.minY;
    let x2 = tb.maxX;
    let y2 = tb.maxY;
    const minDim = Math.min(tb.width, tb.height);
    const maxDim = Math.max(tb.width, tb.height);
    if (minDim / Math.max(1, maxDim) >= 0.92) {
      const half = (tb.width + tb.height) * 0.25;
      x1 = cx - half;
      x2 = cx + half;
      y1 = cy - half;
      y2 = cy + half;
    }
    return { kind: 'rect', x1, y1, x2, y2 };
  }

  // 圆/椭圆判定（平滑曲率防线：多尖锐拐角不得轻易被判为椭圆）
  if (
    tb.width > 18 &&
    tb.height > 18 &&
    ellipseRmse <= 0.068 &&
    ellipseMaxErr <= 0.18 &&
    (sharpCorners.length <= 2 || ellipseRmse < Math.min(triRmse, rectRmse) * 0.72)
  ) {
    const minR = Math.min(rx, ry);
    const maxR = Math.max(rx, ry);
    if (minR / Math.max(1, maxR) >= 0.88) {
      const r = (rx + ry) * 0.5;
      rx = r;
      ry = r;
    }
    return {
      kind: 'ellipse',
      x1: cx - rx,
      y1: cy - ry,
      x2: cx + rx,
      y2: cy + ry,
    };
  }

  return null;
}
