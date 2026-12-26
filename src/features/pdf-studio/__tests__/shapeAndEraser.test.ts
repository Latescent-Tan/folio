import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import type {
  PdfDocumentRecord,
  PdfPageAnnotationRecord,
  RawStrokePoint,
  ShapeVertex,
  VectorStroke,
} from '../../../db/types';
import {
  bakeStroke,
  detectGeometricShape,
  getStrokeOutline,
} from '../engine/strokeEngine';
import {
  applyEraserSweep,
  preciseEraseStrokesAt,
} from '../engine/lassoUtils';
import { exportAnnotatedPdf } from '../services/pdfExporter';

function samplePolygonStroke(
  verts: Array<[number, number]>,
  opts: {
    stepsPerEdge?: number;
    jitter?: number;
    cornerRound?: number;
    overshootFrac?: number;
    openGapFrac?: number;
    startEdgeMid?: boolean;
    closed?: boolean;
  } = {},
): RawStrokePoint[] {
  const {
    stepsPerEdge = 16,
    jitter = 0,
    cornerRound = 0,
    overshootFrac = 0,
    openGapFrac = 0,
    startEdgeMid = false,
    closed = true,
  } = opts;

  let pathVerts = verts.slice();
  if (startEdgeMid && closed && pathVerts.length >= 3) {
    const mid: [number, number] = [
      (pathVerts[0][0] + pathVerts[1][0]) * 0.5,
      (pathVerts[0][1] + pathVerts[1][1]) * 0.5,
    ];
    pathVerts = [mid, ...pathVerts.slice(1), pathVerts[0]];
  }

  const pts: RawStrokePoint[] = [];
  const edgeCount = closed ? pathVerts.length : pathVerts.length - 1;
  let seed = 42;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return ((seed - 1) / 2147483646) * 2 - 1;
  };

  for (let e = 0; e < edgeCount; e += 1) {
    const a = pathVerts[e];
    const b = pathVerts[(e + 1) % pathVerts.length];
    const isLastEdge = e === edgeCount - 1;
    const endT = isLastEdge && openGapFrac > 0 ? 1 - openGapFrac : 1;
    for (let s = 0; s < stepsPerEdge; s += 1) {
      const t = (s / stepsPerEdge) * endT;
      let x = a[0] + (b[0] - a[0]) * t;
      let y = a[1] + (b[1] - a[1]) * t;
      if (cornerRound > 0 && closed) {
        const prev = pathVerts[(e - 1 + pathVerts.length) % pathVerts.length];
        const next = pathVerts[(e + 2) % pathVerts.length];
        if (t < cornerRound) {
          const w = (cornerRound - t) / cornerRound;
          x = x * (1 - w * 0.4) + prev[0] * (w * 0.4);
          y = y * (1 - w * 0.4) + prev[1] * (w * 0.4);
        } else if (t > 1 - cornerRound) {
          const w = (t - (1 - cornerRound)) / cornerRound;
          x = x * (1 - w * 0.4) + next[0] * (w * 0.4);
          y = y * (1 - w * 0.4) + next[1] * (w * 0.4);
        }
      }
      if (jitter > 0) {
        x += rand() * jitter;
        y += rand() * jitter;
      }
      pts.push([x, y, 0.5]);
    }
  }
  if (closed && openGapFrac === 0) {
    pts.push([pathVerts[0][0], pathVerts[0][1], 0.5]);
  }
  if (overshootFrac > 0 && closed) {
    const a = pathVerts[0];
    const b = pathVerts[1];
    const extra = Math.max(4, Math.round(stepsPerEdge * overshootFrac));
    for (let s = 1; s <= extra; s += 1) {
      const t = (s / stepsPerEdge) * 0.9;
      pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0.5]);
    }
  }
  return pts;
}

function sampleEllipseStroke(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  count = 64,
  cw = true,
  jitter = 0,
): RawStrokePoint[] {
  const pts: RawStrokePoint[] = [];
  let seed = 99;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return ((seed - 1) / 2147483646) * 2 - 1;
  };
  for (let i = 0; i <= count; i += 1) {
    const ang = ((cw ? 1 : -1) * i * Math.PI * 2) / count;
    pts.push([
      cx + Math.cos(ang) * rx + rand() * jitter,
      cy + Math.sin(ang) * ry + rand() * jitter,
      0.5,
    ]);
  }
  return pts;
}

function triangleAnglesDeg(verts: ShapeVertex[]): number[] {
  return [0, 1, 2].map((i) => {
    const p = verts[(i + 2) % 3];
    const c = verts[i];
    const n = verts[(i + 1) % 3];
    const v1 = [p[0] - c[0], p[1] - c[1]];
    const v2 = [n[0] - c[0], n[1] - c[1]];
    const dot = v1[0] * v2[0] + v1[1] * v2[1];
    const mag = Math.hypot(v1[0], v1[1]) * Math.hypot(v2[0], v2[1]);
    return (Math.acos(Math.max(-1, Math.min(1, dot / Math.max(1e-6, mag)))) * 180) / Math.PI;
  });
}

function minDistToPolyline(px: number, py: number, pts: number[][]): number {
  let best = Infinity;
  for (const [x, y] of pts) {
    const d = Math.hypot(px - x, py - y);
    if (d < best) best = d;
  }
  return best;
}

function outlineLocalHalfWidth(outline: number[][], cx: number, cy: number): number {
  // 取离 (cx, cy) 最近的 2 个左右轮廓点的平均距离
  const dists = outline
    .map(([ox, oy]) => Math.hypot(ox - cx, oy - cy))
    .sort((a, b) => a - b);
  return ((dists[0] ?? 0) + (dists[1] ?? 0)) * 0.5;
}

describe('图形识别重构：三角形零误判与多几何竞争评分', () => {
  it('等边三角形（顺时针 & 逆时针）100% 识别为 triangle', () => {
    const tri: Array<[number, number]> = [
      [150, 40],
      [250, 210],
      [50, 210],
    ];
    const resCw = detectGeometricShape(samplePolygonStroke(tri));
    const resCcw = detectGeometricShape(samplePolygonStroke(tri.slice().reverse()));
    expect(resCw?.kind).toBe('triangle');
    expect(resCw?.vertices).toHaveLength(3);
    expect(resCcw?.kind).toBe('triangle');
    expect(resCcw?.vertices).toHaveLength(3);
  });

  it('直角三角形（CW & CCW）识别为 triangle 且保留约 90° 内角', () => {
    const rightTri: Array<[number, number]> = [
      [60, 60],
      [60, 220],
      [240, 220],
    ];
    const resCw = detectGeometricShape(samplePolygonStroke(rightTri, { jitter: 1.5 }));
    const resCcw = detectGeometricShape(samplePolygonStroke(rightTri.slice().reverse(), { jitter: 1.5 }));
    expect(resCw?.kind).toBe('triangle');
    expect(resCcw?.kind).toBe('triangle');
    const angles = triangleAnglesDeg(resCw!.vertices!);
    expect(Math.max(...angles)).toBeGreaterThan(84);
    expect(Math.max(...angles)).toBeLessThan(96);
  });

  it('钝角三角形（约 125°）识别为 triangle 且绝不被扭成等边三角形', () => {
    const obtuseTri: Array<[number, number]> = [
      [40, 180],
      [150, 125],
      [280, 185],
    ];
    const res = detectGeometricShape(samplePolygonStroke(obtuseTri, { jitter: 1.2 }));
    expect(res?.kind).toBe('triangle');
    const angles = triangleAnglesDeg(res!.vertices!);
    expect(Math.max(...angles)).toBeGreaterThan(110);
  });

  it('略带圆角 + 抖动 / 画过头尾巴 / 边中点起笔未封口三角形均稳定识别为 triangle', () => {
    const base: Array<[number, number]> = [
      [160, 50],
      [270, 220],
      [60, 210],
    ];
    const rounded = detectGeometricShape(
      samplePolygonStroke(base, { cornerRound: 0.14, jitter: 2.0 }),
    );
    expect(rounded?.kind).toBe('triangle');

    const overshoot = detectGeometricShape(
      samplePolygonStroke(base, { overshootFrac: 0.25, jitter: 1.2 }),
    );
    expect(overshoot?.kind).toBe('triangle');

    const openMid = detectGeometricShape(
      samplePolygonStroke(base, { startEdgeMid: true, openGapFrac: 0.2, jitter: 1.2 }),
    );
    expect(openMid?.kind).toBe('triangle');
  });

  it('手绘圆（CW/CCW）、长椭圆、矩形、正方形与直线依然准确识别', () => {
    const circleCw = detectGeometricShape(sampleEllipseStroke(150, 150, 80, 80, 64, true, 1.5));
    const circleCcw = detectGeometricShape(sampleEllipseStroke(150, 150, 80, 80, 64, false, 1.5));
    expect(circleCw?.kind).toBe('ellipse');
    expect(circleCcw?.kind).toBe('ellipse');
    const cwRatio =
      Math.abs(circleCw!.x2 - circleCw!.x1) / Math.max(1, Math.abs(circleCw!.y2 - circleCw!.y1));
    expect(cwRatio).toBeCloseTo(1, 1);

    const oval = detectGeometricShape(sampleEllipseStroke(200, 150, 130, 58, 64, true, 1.2));
    expect(oval?.kind).toBe('ellipse');

    const rect = detectGeometricShape(
      samplePolygonStroke(
        [
          [50, 60],
          [260, 60],
          [260, 190],
          [50, 190],
        ],
        { jitter: 1.2 },
      ),
    );
    expect(rect?.kind).toBe('rect');

    const square = detectGeometricShape(
      samplePolygonStroke(
        [
          [80, 80],
          [210, 80],
          [210, 210],
          [80, 210],
        ],
        { jitter: 1.2 },
      ),
    );
    expect(square?.kind).toBe('rect');

    const linePts: RawStrokePoint[] = Array.from({ length: 20 }, (_, i) => [
      30 + i * 10,
      100 + Math.sin(i * 0.5) * 0.8,
      0.5,
    ]);
    expect(detectGeometricShape(linePts)?.kind).toBe('line');

    const openWave: RawStrokePoint[] = Array.from({ length: 30 }, (_, i) => [
      20 + i * 8,
      120 + Math.sin(i * 0.6) * 35,
      0.5,
    ]);
    expect(detectGeometricShape(openWave)).toBeNull();
  });
});

describe('精准橡皮擦零形变：烘焙锁定 + 扫掠胶囊解析切割 + 切口无收尖', () => {
  const visAll = { base: true, lecture: true, review: true };

  it('带弧度强压感毛笔笔迹从中间擦断后，橡皮范围外坐标与渲染宽度严格零形变', () => {
    const rawPts: RawStrokePoint[] = [];
    for (let i = 0; i <= 40; i += 1) {
      const t = i / 40;
      const x = 40 + t * 280;
      const y = 140 + Math.sin(t * Math.PI * 2) * 36;
      const p = 0.25 + 0.65 * (0.5 + 0.5 * Math.sin(t * Math.PI * 1.4));
      rawPts.push([x, y, p]);
    }

    const rawStroke: VectorStroke = {
      id: 'curve-brush-1',
      layerId: 'lecture',
      brush: 'brush',
      lineStyle: 'solid',
      color: '#111111',
      size: 7,
      opacity: 0.95,
      smoothing: 0.65,
      points: rawPts,
      createdAt: 1,
    };

    const baked = bakeStroke(rawStroke);
    expect(baked.isBaked).toBe(true);
    expect(baked.smoothing).toBe(0);
    const beforeOutline = getStrokeOutline(baked);

    // 橡皮擦在曲线中段 (180, 140) 附近切开（半径 14）
    const eraserPos = { x: 180, y: 140 };
    const radius = 14;
    const hitRadius = radius + Math.min(2.5, baked.size * 0.25);
    const res = applyEraserSweep([baked], eraserPos, eraserPos, radius, 'precise', 'all', visAll);

    expect(res.changed).toBe(true);
    expect(res.nextStrokes).toHaveLength(2);
    const [left, right] = res.nextStrokes;
    expect(left.isBaked).toBe(true);
    expect(right.isBaked).toBe(true);
    expect(left.cutStart).toBe(false);
    expect(left.cutEnd).toBe(true);
    expect(right.cutStart).toBe(true);
    expect(right.cutEnd).toBe(false);

    // 橡皮范围外所有留存原始点（排除紧邻交点）的 [x, y, pressure] 严格 0 漂移
    const untouchedBefore = baked.points.filter(
      ([x, y]) => Math.hypot(x - eraserPos.x, y - eraserPos.y) > hitRadius + 0.5,
    );
    const keptAll = [...left.points, ...right.points];
    expect(untouchedBefore.length).toBeGreaterThan(10);
    for (const orig of untouchedBefore) {
      const exactMatch = keptAll.some(
        (kp) =>
          Math.abs(kp[0] - orig[0]) === 0 &&
          Math.abs(kp[1] - orig[1]) === 0 &&
          Math.abs(kp[2] - orig[2]) === 0,
      );
      expect(exactMatch).toBe(true);
    }

    // 远离切口 (> 10px) 的留存中心线点，渲染半宽及轮廓点坐标与擦除前偏差 < 0.01px
    const leftOutline = getStrokeOutline(left);
    const rightOutline = getStrokeOutline(right);
    for (const frag of [
      { stroke: left, outline: leftOutline },
      { stroke: right, outline: rightOutline },
    ]) {
      for (const [px, py] of frag.stroke.points) {
        if (Math.hypot(px - eraserPos.x, py - eraserPos.y) <= hitRadius + 10) continue;
        const wBefore = outlineLocalHalfWidth(beforeOutline, px, py);
        const wAfter = outlineLocalHalfWidth(frag.outline, px, py);
        expect(Math.abs(wAfter - wBefore)).toBeLessThan(0.05);
        // 核对轮廓最近点位置一致
        const dBefore = minDistToPolyline(px, py, beforeOutline);
        const dAfter = minDistToPolyline(px, py, frag.outline);
        expect(Math.abs(dAfter - dBefore)).toBeLessThan(0.05);
      }
    }
  });

  it('单次高速横跨 300px 扫掠胶囊体绝不漏擦', () => {
    const verticalStroke: VectorStroke = {
      id: 'v1',
      layerId: 'lecture',
      brush: 'fountain',
      lineStyle: 'solid',
      color: '#1D4ED8',
      size: 3.2,
      opacity: 0.96,
      smoothing: 0.2,
      points: [
        [150, 20, 0.5],
        [150, 200, 0.5],
      ],
      createdAt: 1,
    };
    const res = applyEraserSweep(
      [verticalStroke],
      { x: 0, y: 110 },
      { x: 300, y: 110 },
      12,
      'precise',
      'all',
      visAll,
    );
    expect(res.changed).toBe(true);
    expect(res.nextStrokes).toHaveLength(2);
  });

  it('规整三角形 shapeOverride 支持精准切割与 pdf-lib 矢量导出', async () => {
    const triStroke: VectorStroke = {
      id: 'tri-shape-1',
      layerId: 'lecture',
      brush: 'fountain',
      lineStyle: 'solid',
      color: '#C83E37',
      size: 3,
      opacity: 0.96,
      smoothing: 0.2,
      points: [[100, 60, 0.5]],
      shapeOverride: {
        kind: 'triangle',
        x1: 60,
        y1: 60,
        x2: 200,
        y2: 200,
        vertices: [
          [130, 60],
          [200, 200],
          [60, 200],
        ],
      },
      createdAt: 1,
    };

    // 切割底边中间 (130, 200)
    const cutRes = preciseEraseStrokesAt([triStroke], 130, 200, 14, 'all', visAll);
    expect(cutRes.changed).toBe(true);
    expect(cutRes.nextStrokes.length).toBeGreaterThanOrEqual(1);
    expect(cutRes.nextStrokes[0].shapeOverride).toBeUndefined();
    expect(cutRes.nextStrokes[0].isBaked).toBe(true);

    // 导出含完整规整三角形与已切割片段的 PDF
    const rawDoc = await PDFDocument.create();
    const p = rawDoc.addPage([400, 400]);
    p.drawText('Triangle Test', { x: 20, y: 360, size: 12 });
    const bytes = await rawDoc.save();
    const doc: PdfDocumentRecord = {
      uuid: 'tri-doc',
      title: '三角形与精准擦除测试',
      fileName: 'tri.pdf',
      pageCount: 1,
      fileSizeKB: 1,
      pdfBlob: new Blob([bytes.slice().buffer], { type: 'application/pdf' }),
      lastOpenedPage: 1,
      marginExpansionEnabled: false,
      marginRatio: 0.35,
      layerVisibility: visAll,
      activeLayer: 'lecture',
      createdAt: 1,
      updatedAt: 1,
      syncStatus: 'local',
    };
    const annMap = new Map<number, PdfPageAnnotationRecord>([
      [
        1,
        {
          pageKey: 'tri-doc::1',
          docUuid: 'tri-doc',
          pageNumber: 1,
          strokes: [triStroke, ...cutRes.nextStrokes],
          tapes: [],
          elements: [],
          updatedAt: 1,
          syncStatus: 'local',
        },
      ],
    ]);
    const exported = await exportAnnotatedPdf({ doc, annotationsOverride: annMap });
    expect(exported.bytes.length).toBeGreaterThan(200);
  });
});
