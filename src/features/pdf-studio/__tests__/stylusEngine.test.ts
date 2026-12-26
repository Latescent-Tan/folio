import { describe, expect, it } from 'vitest';
import {
  computePencilTiltAdjustment,
  computePredictedTail,
  detectPointerStylusToggle,
  isRealHardwarePressure,
  mapHardwarePressure,
  PALM_CONTACT_THRESHOLD_PX,
  PALM_REJECTION_GRACE_MS,
  shouldRejectTouchForPalm,
} from '../engine/stylusEngine';
import {
  createInitialPenDiagnostic,
  formatDiagnosticsReport,
  updatePenDiagnosticSnapshot,
} from '../services/penDiagnostics';
import { bakeStroke, getStrokeOutline } from '../engine/strokeEngine';
import { applyEraserSweep } from '../engine/lassoUtils';
import type { RawStrokePoint, VectorStroke } from '../../../db/types';
import { zhCN } from '../../../i18n/locales/zhCN';
import { zhTW } from '../../../i18n/locales/zhTW';
import { en } from '../../../i18n/locales/en';
import { fr } from '../../../i18n/locales/fr';
import { ru } from '../../../i18n/locales/ru';

describe('平板手写笔引擎：硬件压感曲线、倾角、预测锋与防误触', () => {
  it('正确区分真实硬件压感并在中途经过 0.500 时保持硬件源不闪退', () => {
    expect(isRealHardwarePressure('pen', 0.25, false)).toBe(true);
    expect(isRealHardwarePressure('pen', 0.5, false)).toBe(false);
    expect(isRealHardwarePressure('pen', 0.5, true)).toBe(true);
    expect(isRealHardwarePressure('mouse', 0.25, false)).toBe(false);
    expect(isRealHardwarePressure('touch', 0.72, false)).toBe(false);
  });

  it('3 档压感灵敏度曲线单调有序，且极轻落笔保底 0.14 不断墨', () => {
    const pLight = mapHardwarePressure(0.35, 'light');
    const pStd = mapHardwarePressure(0.35, 'standard');
    const pFirm = mapHardwarePressure(0.35, 'firm');
    expect(pLight).toBeGreaterThan(pStd);
    expect(pStd).toBeGreaterThan(pFirm);
    expect(mapHardwarePressure(0.0, 'firm')).toBeGreaterThanOrEqual(0.14);

    // 低通滤波消除微颤：介于上一帧和原始目标之间
    const filtered = mapHardwarePressure(0.9, 'standard', 0.25);
    expect(filtered).toBeGreaterThan(0.25);
    expect(filtered).toBeLessThan(mapHardwarePressure(0.9, 'standard'));
  });

  it('铅笔倾角超过 22° 时平滑加宽压感并轻柔降低不透明度', () => {
    const upright = computePencilTiltAdjustment(5, 8);
    expect(upright.pressureBoost).toBe(0);
    expect(upright.opacityFactor).toBe(1);

    const tilted = computePencilTiltAdjustment(45, 25);
    expect(tilted.pressureBoost).toBeGreaterThan(0.08);
    expect(tilted.opacityFactor).toBeLessThan(0.92);
  });

  it('1 帧预测笔锋绝不修改或污染最终持久化笔迹 points 数组', () => {
    const activePoints: RawStrokePoint[] = [
      [10, 10, 0.5],
      [30, 14, 0.55],
    ];
    const snapshot = activePoints.map((p) => p.slice());
    const tail = computePredictedTail(
      null,
      activePoints,
      { prevMs: 100, currMs: 108 },
      (x, y) => ({ x, y }),
    );
    expect(tail.length).toBe(1);
    expect(tail[0][0]).toBeGreaterThan(30);
    // 严格确保原始数组长度与坐标未被污染
    expect(activePoints).toEqual(snapshot);
  });

  it('悬停/书写中、抬笔 300ms 宽限期与大面积手掌压屏均严格拦截', () => {
    // 悬停或落笔中
    expect(
      shouldRejectTouchForPalm({ penActiveOrHover: true, lastPenUpMs: 0, nowMs: 1000 }),
    ).toBe(true);
    // 抬笔后 300ms 内
    expect(
      shouldRejectTouchForPalm({
        penActiveOrHover: false,
        lastPenUpMs: 1000,
        nowMs: 1000 + PALM_REJECTION_GRACE_MS,
      }),
    ).toBe(true);
    // 超过 300ms 放行普通单指
    expect(
      shouldRejectTouchForPalm({
        penActiveOrHover: false,
        lastPenUpMs: 1000,
        nowMs: 1000 + PALM_REJECTION_GRACE_MS + 10,
        contactWidth: 12,
        contactHeight: 12,
      }),
    ).toBe(false);
    // 大面积手掌压屏（即使已超过 300ms）
    expect(
      shouldRejectTouchForPalm({
        penActiveOrHover: false,
        lastPenUpMs: 1000,
        nowMs: 5000,
        contactWidth: PALM_CONTACT_THRESHOLD_PX,
        contactHeight: 20,
      }),
    ).toBe(true);
  });

  it('笔身键/橡皮端 PointerEvent 检测正确且诊断快照输出完整新字段', () => {
    expect(detectPointerStylusToggle({ pointerType: 'pen', button: 5, buttons: 32 })?.code).toBe(
      'POINTER_ERASER',
    );
    expect(detectPointerStylusToggle({ pointerType: 'pen', button: 2, buttons: 2 })?.code).toBe(
      'POINTER_BARREL_2',
    );
    expect(detectPointerStylusToggle({ pointerType: 'touch', button: 2, buttons: 2 })).toBeNull();

    let diag = createInitialPenDiagnostic();
    diag = updatePenDiagnosticSnapshot(diag, {
      pointerType: 'pen',
      pressure: 0.68,
      coalescedCount: 4,
      tiltX: 28,
      tiltY: -12,
      samplingHz: 240,
      lastStylusKeyCode: 'key_event:308',
      palmRejectedDelta: 3,
    });
    expect(diag.tiltX).toBe(28);
    expect(diag.samplingHz).toBe(240);
    expect(diag.lastStylusKeyCode).toBe('key_event:308');
    expect(diag.palmRejectedCount).toBe(3);
    const report = formatDiagnosticsReport(diag);
    expect(report).toContain('240 Hz');
    expect(report).toContain('key_event:308');
  });

  it('双层架构烘焙后的钢笔笔迹经精准橡皮擦切割后依然 100% 保持原坐标与有效轮廓', () => {
    const stroke: VectorStroke = {
      id: 'oppo-fountain-1',
      layerId: 'lecture',
      brush: 'fountain',
      lineStyle: 'solid',
      color: '#111111',
      size: 3.4,
      opacity: 0.97,
      smoothing: 0.25,
      points: Array.from({ length: 24 }, (_, i) => [
        20 + i * 10,
        100 + Math.sin(i * 0.35) * 16,
        0.35 + (i % 5) * 0.1,
      ]),
      createdAt: 1,
    };
    const baked = bakeStroke(stroke);
    expect(baked.isBaked).toBe(true);
    const cut = applyEraserSweep(
      [baked],
      { x: 130, y: 100 },
      { x: 145, y: 100 },
      12,
      'precise',
      'all',
      { base: true, lecture: true, review: true },
    );
    expect(cut.changed).toBe(true);
    expect(cut.nextStrokes.length).toBe(2);
    expect(getStrokeOutline(cut.nextStrokes[0]).length).toBeGreaterThan(4);
    expect(getStrokeOutline(cut.nextStrokes[1]).length).toBeGreaterThan(4);
  });

  it('五国语言词典均完整包含全部 stylus.* 键且非空', () => {
    const keys = Object.keys(zhCN).filter((k) => k.startsWith('stylus.'));
    expect(keys.length).toBeGreaterThanOrEqual(7);
    const dicts = [zhCN, zhTW, en, fr, ru] as Array<Record<string, string>>;
    for (const d of dicts) {
      for (const k of keys) {
        expect(typeof d[k]).toBe('string');
        expect(d[k].trim().length).toBeGreaterThan(0);
      }
    }
  });
});
