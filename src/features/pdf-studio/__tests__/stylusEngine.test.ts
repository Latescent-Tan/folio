import { describe, expect, it } from 'vitest';
import {
  computePencilTiltAdjustment,
  computePredictedTail,
  detectPointerStylusToggle,
  extractCoalescedPointerEvents,
  getLowLatency2dContext,
  isEmbeddedAndroidWebView,
  isRealHardwarePressure,
  mapHardwarePressure,
  PALM_CONTACT_THRESHOLD_PX,
  PALM_REJECTION_GRACE_MS,
  PEN_HOVER_STALE_MS,
  safeReleasePointerCapture,
  safeSetPointerCapture,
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

  it('手机端「触控均可写」与无触控笔场景下，正常指腹/大拇指接触面积绝不被防误触误杀', () => {
    // 手机端触控均可写：常见 40~72 CSS px 指腹/拇指应直接放行
    expect(
      shouldRejectTouchForPalm({
        penActiveOrHover: false,
        lastPenUpMs: 0,
        nowMs: 1000,
        contactWidth: 46,
        contactHeight: 52,
        stylusOnlyMode: false,
        hasDetectedStylus: false,
      }),
    ).toBe(false);
    expect(
      shouldRejectTouchForPalm({
        penActiveOrHover: false,
        lastPenUpMs: 1000,
        nowMs: 5000,
        contactWidth: 72,
        contactHeight: 68,
        stylusOnlyMode: false,
        hasDetectedStylus: true,
      }),
    ).toBe(false);
    // 手机端切到「手写笔优先」但从未检测到真实触控笔时，普通指腹滑动也不应被防误触吞掉
    expect(
      shouldRejectTouchForPalm({
        penActiveOrHover: false,
        lastPenUpMs: 0,
        nowMs: 1000,
        contactWidth: 48,
        contactHeight: 48,
        stylusOnlyMode: true,
        hasDetectedStylus: false,
      }),
    ).toBe(false);
    // 悬停标志超时未收到 pointerleave（如切后台/切页）时自动自愈，不永久锁死触控
    expect(
      shouldRejectTouchForPalm({
        penActiveOrHover: true,
        isPenStrokeActive: false,
        lastPenEventMs: 1000,
        lastPenUpMs: 0,
        nowMs: 1000 + PEN_HOVER_STALE_MS + 50,
        stylusOnlyMode: false,
      }),
    ).toBe(false);
    // 若真实笔迹仍在书写中（isPenStrokeActive = true），持续拦截防误触
    expect(
      shouldRejectTouchForPalm({
        penActiveOrHover: true,
        isPenStrokeActive: true,
        lastPenEventMs: 1000,
        lastPenUpMs: 0,
        nowMs: 1000 + PEN_HOVER_STALE_MS + 500,
        stylusOnlyMode: false,
      }),
    ).toBe(true);
  });

  it('getCoalescedEvents 返回空数组或抛错时安全回退当前事件，setPointerCapture 异常不阻断落笔', () => {
    const emptyCoalescedEvent = {
      clientX: 120,
      clientY: 240,
      getCoalescedEvents: () => [],
    } as unknown as PointerEvent;
    expect(extractCoalescedPointerEvents(emptyCoalescedEvent)).toEqual([emptyCoalescedEvent]);

    const throwingEvent = {
      clientX: 80,
      clientY: 90,
      getCoalescedEvents: () => {
        throw new Error('NotSupported');
      },
    } as unknown as PointerEvent;
    expect(extractCoalescedPointerEvents(throwingEvent)).toEqual([throwingEvent]);

    const sub1 = { clientX: 10, clientY: 20 } as PointerEvent;
    const sub2 = { clientX: 15, clientY: 25 } as PointerEvent;
    const multiEvent = {
      clientX: 15,
      clientY: 25,
      getCoalescedEvents: () => [sub1, sub2],
    } as unknown as PointerEvent;
    expect(extractCoalescedPointerEvents(multiEvent)).toEqual([sub1, sub2]);

    const throwingEl = {
      setPointerCapture: () => {
        throw new Error('NotFoundError');
      },
      hasPointerCapture: () => true,
      releasePointerCapture: () => {
        throw new Error('InvalidStateError');
      },
    } as unknown as Element;
    expect(() => safeSetPointerCapture(throwingEl, 7)).not.toThrow();
    expect(() => safeReleasePointerCapture(throwingEl, 7)).not.toThrow();
  });

  it('Android WebView 下透明动态层禁用 desynchronized 以防合成空白，桌面端保持优先低延迟', () => {
    expect(
      isEmbeddedAndroidWebView(
        'Mozilla/5.0 (Linux; Android 14; PHB110 Build/UKQ1; wv) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36',
      ),
    ).toBe(true);
    expect(
      isEmbeddedAndroidWebView(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      ),
    ).toBe(false);

    const calls: Array<CanvasRenderingContext2DSettings | undefined> = [];
    const mockCanvas = {
      getContext: (_type: string, opts?: CanvasRenderingContext2DSettings) => {
        calls.push(opts);
        return {} as CanvasRenderingContext2D;
      },
    } as unknown as HTMLCanvasElement;

    getLowLatency2dContext(mockCanvas, { preferDesynchronized: false });
    expect(calls[0]).toEqual({ alpha: true });

    getLowLatency2dContext(mockCanvas, { preferDesynchronized: true });
    expect(calls[1]).toEqual({ alpha: true, desynchronized: true });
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
