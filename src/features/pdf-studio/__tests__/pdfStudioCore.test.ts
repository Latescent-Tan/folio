import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import type {
  PdfDocumentRecord,
  PdfPageAnnotationRecord,
  VectorStroke,
} from '../../../db/types';
import {
  BRUSH_LIST,
  getStrokeOutline,
  outlineToSvgPath,
  resolveStrokePressure,
} from '../engine/strokeEngine';
import {
  eraseStrokesAt,
  restyleSelectedStrokes,
  selectStrokesByLasso,
  transformSelectedStrokes,
} from '../engine/lassoUtils';
import { computeElementSnap } from '../engine/snapUtils';
import { exportAnnotatedPdf } from '../services/pdfExporter';

const sampleStroke: VectorStroke = {
  id: 's1',
  layerId: 'lecture',
  brush: 'ballpoint',
  lineStyle: 'solid',
  color: '#1D4ED8',
  size: 3,
  opacity: 0.96,
  smoothing: 0,
  points: [
    [10, 10, 0.3],
    [30, 15, 0.5],
    [50, 20, 0.7],
    [70, 25, 0.4],
  ],
  createdAt: 1,
};

describe('原笔迹引擎与 5 种笔刷预设', () => {
  it('5 种笔刷都能生成合法 SVG 路径，且平滑度 0% 正常出图', () => {
    expect(BRUSH_LIST).toHaveLength(5);
    for (const preset of BRUSH_LIST) {
      const outline = getStrokeOutline({
        ...sampleStroke,
        brush: preset.id,
        smoothing: 0,
      });
      const path = outlineToSvgPath(outline);
      expect(path.startsWith('M ')).toBe(true);
      expect(path.endsWith('Z')).toBe(true);
    }
  });

  it('触控笔无真实压感（恒为 0 或 0.5）时自动用落笔速度模拟柔和压感', () => {
    const fast = resolveStrokePressure({
      pointerType: 'mouse',
      rawPressure: 0.5,
      prevPoint: [0, 0, 0.5],
      prevTime: 100,
      x: 40,
      y: 0,
      now: 110,
      prevPressure: 0.5,
    });
    const slow = resolveStrokePressure({
      pointerType: 'mouse',
      rawPressure: 0,
      prevPoint: [0, 0, 0.5],
      prevTime: 100,
      x: 2,
      y: 0,
      now: 180,
      prevPressure: 0.5,
    });
    expect(slow).toBeGreaterThan(fast);
  });

  it('安卓触控笔返回真实变化压感时应用硬件非线性压感曲线与低通滤波（不退回速度模拟）', () => {
    const pFast = resolveStrokePressure({
      pointerType: 'pen',
      rawPressure: 0.83,
      prevPoint: [0, 0, 0.3],
      prevTime: 100,
      x: 80,
      y: 80,
      now: 105,
    });
    const pSlow = resolveStrokePressure({
      pointerType: 'pen',
      rawPressure: 0.83,
      prevPoint: [0, 0, 0.3],
      prevTime: 100,
      x: 1,
      y: 1,
      now: 180,
    });
    // 硬件压感模式下结果不受手速快慢影响，且处于滤波后的合理区间
    expect(pFast).toBeCloseTo(pSlow, 4);
    expect(pFast).toBeGreaterThan(0.7);
    expect(pFast).toBeLessThan(0.9);
  });
});

describe('套索一键换笔触与选择性橡皮擦', () => {
  it('圈选命中后一键换笔触，严格保留原始 [x, y, pressure] 点位数组不变', () => {
    const hits = selectStrokesByLasso(
      [sampleStroke],
      [
        [0, 0],
        [100, 0],
        [100, 50],
        [0, 50],
      ],
      { base: true, lecture: true, review: true },
    );
    expect(hits).toEqual(['s1']);

    const changed = restyleSelectedStrokes([sampleStroke], hits, {
      brush: 'brush',
      color: '#B91C1C',
      lineStyle: 'dashed',
    });
    expect(changed[0].brush).toBe('brush');
    expect(changed[0].color).toBe('#B91C1C');
    expect(changed[0].lineStyle).toBe('dashed');
    // 严格保持原笔迹坐标与压感完全一致
    expect(changed[0].points).toEqual(sampleStroke.points);
    expect(changed[0].points).toBe(sampleStroke.points);
  });

  it('整体移动与缩放保留压感值不变', () => {
    const moved = transformSelectedStrokes([sampleStroke], ['s1'], {
      dx: 10,
      dy: -5,
    });
    expect(moved[0].points[0]).toEqual([20, 5, 0.3]);
  });

  it('仅擦荧光笔模式绝不误擦普通笔迹', () => {
    const hi: VectorStroke = {
      ...sampleStroke,
      id: 'h1',
      brush: 'highlighter',
      size: 16,
    };
    const r1 = eraseStrokesAt(
      [sampleStroke, hi],
      30,
      15,
      10,
      'highlighter_only',
      { base: true, lecture: true, review: true },
    );
    expect(r1.removedCount).toBe(1);
    expect(r1.nextStrokes.map((s) => s.id)).toEqual(['s1']);

    const r2 = eraseStrokesAt(
      [sampleStroke, hi],
      30,
      15,
      10,
      'all',
      { base: true, lecture: true, review: true },
    );
    expect(r2.removedCount).toBe(2);
    expect(r2.nextStrokes).toHaveLength(0);
  });
});

describe('对齐辅助线吸附', () => {
  it('元素中心接近页面中线时自动吸附并返回辅助线', () => {
    const res = computeElementSnap(
      { x: 247, y: 100, width: 100, height: 50 },
      [],
      594,
      842,
      8,
    );
    expect(res.x).toBe(247);
    expect(res.guides.some((g) => g.axis === 'x' && g.pos === 297)).toBe(true);
  });
});

describe('pdf-lib 左右扩边平移导出与留白笔迹提示', () => {
  it('开启扩边时页面自动加宽且不跳过左留白负 X 坐标笔迹', async () => {
    const rawDoc = await PDFDocument.create();
    const p = rawDoc.addPage([400, 600]);
    p.drawText('Math Problem 1', { x: 40, y: 520, size: 16 });
    // 同时加一页纯空白页，验证容错不报 MissingPageContentsEmbeddingError
    rawDoc.addPage([400, 600]);
    const rawBytes = await rawDoc.save();
    const blob = new Blob([rawBytes.slice().buffer], { type: 'application/pdf' });

    const leftMarginStroke: VectorStroke = {
      ...sampleStroke,
      id: 'left-1',
      points: [
        [-60, 100, 0.5],
        [-20, 140, 0.6],
      ],
    };
    const rightMarginDashed: VectorStroke = {
      ...sampleStroke,
      id: 'right-1',
      lineStyle: 'dashed',
      points: [
        [420, 100, 0.5],
        [470, 120, 0.5],
      ],
    };
    const hiStroke: VectorStroke = {
      ...sampleStroke,
      id: 'hi-1',
      brush: 'highlighter',
      size: 16,
      opacity: 0.3,
    };

    const doc: PdfDocumentRecord = {
      uuid: 'doc-1',
      title: '测试扩边讲义',
      fileName: 'test.pdf',
      pageCount: 1,
      fileSizeKB: 1,
      pdfBlob: blob,
      lastOpenedPage: 1,
      marginExpansionEnabled: true,
      marginRatio: 0.35,
      layerVisibility: { base: true, lecture: true, review: true },
      activeLayer: 'lecture',
      createdAt: 1,
      updatedAt: 1,
      syncStatus: 'local',
    };

    const map = new Map<number, PdfPageAnnotationRecord>([
      [
        1,
        {
          pageKey: 'doc-1::1',
          docUuid: 'doc-1',
          pageNumber: 1,
          strokes: [leftMarginStroke, rightMarginDashed, hiStroke],
          tapes: [],
          elements: [],
          updatedAt: 1,
          syncStatus: 'local',
        },
      ],
    ]);

    const resExpanded = await exportAnnotatedPdf({ doc, annotationsOverride: map });
    expect(resExpanded.skippedMarginStrokes).toBe(false);
    const loadedExpanded = await PDFDocument.load(resExpanded.bytes);
    const expWidth = loadedExpanded.getPage(0).getSize().width;
    expect(expWidth).toBeGreaterThan(400);

    // 关闭扩边时忽略留白笔迹并温和标记 skippedMarginStrokes
    const resNormal = await exportAnnotatedPdf({
      doc: { ...doc, marginExpansionEnabled: false },
      annotationsOverride: map,
    });
    expect(resNormal.skippedMarginStrokes).toBe(true);
    const loadedNormal = await PDFDocument.load(resNormal.bytes);
    expect(loadedNormal.getPage(0).getSize().width).toBeCloseTo(400, 1);
  });
});
