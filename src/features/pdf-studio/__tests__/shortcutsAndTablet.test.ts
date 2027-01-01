import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  isEditableEventTarget,
  resolvePdfShortcutAction,
} from '../engine/shortcuts';
import {
  getPressureCurveGamma,
  loadStylusBarrelAction,
  mapHardwarePressure,
  persistStylusBarrelAction,
  PRESSURE_CURVE_GAMMA,
  resolveStylusButtonOverride,
} from '../engine/stylusEngine';
import {
  computeWheelZoomScale,
  computeZoomAnchor,
  computeZoomScrollDelta,
  evaluateWheelPageFlip,
  resolveShiftWheelHorizontalDelta,
} from '../engine/viewportInteraction';

describe('键盘快捷键解析与输入框防冲突', () => {
  it('识别 input / textarea / contenteditable / role=textbox 编辑态', () => {
    const input = { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget;
    const textarea = { tagName: 'TEXTAREA', isContentEditable: false } as unknown as EventTarget;
    const editableDiv = {
      tagName: 'DIV',
      isContentEditable: true,
    } as unknown as EventTarget;
    const childInEditable = {
      tagName: 'SPAN',
      isContentEditable: false,
      closest: () => editableDiv,
    } as unknown as EventTarget;
    const canvas = {
      tagName: 'CANVAS',
      isContentEditable: false,
      closest: () => null,
    } as unknown as EventTarget;

    expect(isEditableEventTarget(input)).toBe(true);
    expect(isEditableEventTarget(textarea)).toBe(true);
    expect(isEditableEventTarget(editableDiv)).toBe(true);
    expect(isEditableEventTarget(childInEditable)).toBe(true);
    expect(isEditableEventTarget(canvas)).toBe(false);
    expect(isEditableEventTarget(null, { fallbackActiveElement: textarea })).toBe(true);
  });

  it('编辑态禁用单键工具切换和 Space 平移，但放行 F1 帮助', () => {
    for (const key of ['p', 'e', 'h', 'v', 's', 't', '[', ']', ' ', 'ArrowDown', '?']) {
      expect(resolvePdfShortcutAction({ key }, { isEditable: true, helpOpen: false })).toBeNull();
    }
    expect(
      resolvePdfShortcutAction({ key: 'F1' }, { isEditable: true, helpOpen: false }),
    ).toEqual({ action: 'toggle_help', preventDefault: true });
    // IME 输入法组合态不触发任何快捷键
    expect(
      resolvePdfShortcutAction({ key: 'p', isComposing: true }, { isEditable: false, helpOpen: false }),
    ).toBeNull();
  });

  it('画布态正确映射所有默认单键与 Ctrl/Cmd 组合键', () => {
    expect(resolvePdfShortcutAction({ key: 'v' }, { isEditable: false, helpOpen: false })?.action).toBe('tool_lasso');
    expect(resolvePdfShortcutAction({ key: 'p' }, { isEditable: false, helpOpen: false })?.action).toBe('tool_pen');
    expect(resolvePdfShortcutAction({ key: 'h' }, { isEditable: false, helpOpen: false })?.action).toBe('tool_highlighter');
    expect(resolvePdfShortcutAction({ key: 'e' }, { isEditable: false, helpOpen: false })?.action).toBe('tool_eraser');
    expect(resolvePdfShortcutAction({ key: 's' }, { isEditable: false, helpOpen: false })?.action).toBe('tool_shape');
    expect(resolvePdfShortcutAction({ key: 't' }, { isEditable: false, helpOpen: false })?.action).toBe('tool_text');
    expect(resolvePdfShortcutAction({ key: ' ', code: 'Space' }, { isEditable: false, helpOpen: false })).toEqual({
      action: 'hand_pan_hold',
      preventDefault: true,
    });

    expect(resolvePdfShortcutAction({ key: 'z', ctrlKey: true }, { isEditable: false, helpOpen: false })?.action).toBe('undo');
    expect(resolvePdfShortcutAction({ key: 'Z', ctrlKey: true, shiftKey: true }, { isEditable: false, helpOpen: false })?.action).toBe('redo');
    expect(resolvePdfShortcutAction({ key: 'y', metaKey: true }, { isEditable: false, helpOpen: false })?.action).toBe('redo');
    expect(resolvePdfShortcutAction({ key: '=', ctrlKey: true }, { isEditable: false, helpOpen: false })?.action).toBe('zoom_in');
    expect(resolvePdfShortcutAction({ key: '-', metaKey: true }, { isEditable: false, helpOpen: false })?.action).toBe('zoom_out');
    expect(resolvePdfShortcutAction({ key: '0', ctrlKey: true }, { isEditable: false, helpOpen: false })?.action).toBe('zoom_fit');
    expect(resolvePdfShortcutAction({ key: 's', ctrlKey: true }, { isEditable: false, helpOpen: false })).toEqual({
      action: 'prevent_save',
      preventDefault: true,
    });

    expect(resolvePdfShortcutAction({ key: '[' }, { isEditable: false, helpOpen: false })?.action).toBe('size_decrease');
    expect(resolvePdfShortcutAction({ key: ']' }, { isEditable: false, helpOpen: false })?.action).toBe('size_increase');
    expect(resolvePdfShortcutAction({ key: 'PageUp' }, { isEditable: false, helpOpen: false })?.action).toBe('prev_page');
    expect(resolvePdfShortcutAction({ key: 'ArrowRight' }, { isEditable: false, helpOpen: false })?.action).toBe('next_page');
    expect(resolvePdfShortcutAction({ key: '?', shiftKey: true }, { isEditable: false, helpOpen: false })?.action).toBe('toggle_help');
    expect(resolvePdfShortcutAction({ key: 'Escape' }, { isEditable: false, helpOpen: true })?.action).toBe('close_help');
    expect(resolvePdfShortcutAction({ key: 'p' }, { isEditable: false, helpOpen: true })).toBeNull();
  });
});

describe('数位板侧键映射与压感 gamma 曲线', () => {
  it('笔身侧键偏好持久化到 localStorage 并正确映射位掩码', () => {
    const store = new Map<string, string>();
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    try {
      persistStylusBarrelAction('lasso');
      expect(loadStylusBarrelAction()).toBe('lasso');
      persistStylusBarrelAction('hand');
      expect(loadStylusBarrelAction()).toBe('hand');
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      });
    }

    // 尾端橡皮擦 (buttons & 32) 固定触发临时橡皮擦
    expect(resolveStylusButtonOverride({ pointerType: 'pen', buttons: 32 }, 'hand')).toEqual({
      kind: 'tail_eraser',
      tempTool: 'eraser',
      code: 'POINTER_ERASER',
    });
    // 笔身侧键 (buttons === 2 或接触+侧键 buttons === 3) 按设置映射
    expect(resolveStylusButtonOverride({ pointerType: 'pen', buttons: 2 }, 'hand')).toEqual({
      kind: 'barrel',
      tempTool: 'hand',
      code: 'POINTER_BARREL_2',
    });
    expect(resolveStylusButtonOverride({ pointerType: 'pen', buttons: 3 }, 'lasso')).toEqual({
      kind: 'barrel',
      tempTool: 'lasso',
      code: 'POINTER_BARREL_2',
    });
    // 鼠标/触控不受数位笔映射影响
    expect(resolveStylusButtonOverride({ pointerType: 'mouse', buttons: 2 }, 'eraser')).toBeNull();
  });

  it('柔和 / 标准 / 偏硬 gamma 曲线按幂函数单调分布', () => {
    expect(getPressureCurveGamma('light')).toBe(PRESSURE_CURVE_GAMMA.light);
    expect(getPressureCurveGamma('light')).toBeLessThan(getPressureCurveGamma('standard'));
    expect(getPressureCurveGamma('standard')).toBeLessThan(getPressureCurveGamma('firm'));
    expect(mapHardwarePressure(0.4, 'light')).toBeGreaterThan(mapHardwarePressure(0.4, 'standard'));
    expect(mapHardwarePressure(0.4, 'standard')).toBeGreaterThan(mapHardwarePressure(0.4, 'firm'));
  });
});

describe('鼠标与触控板指针中心缩放、横向滚动与边缘翻页', () => {
  it('Ctrl/Cmd + 滚轮缩放以鼠标指针为中心准确补偿且不漂移', () => {
    const nextScale = computeWheelZoomScale(1.0, -100);
    expect(nextScale).toBeGreaterThan(1.0);
    expect(computeWheelZoomScale(1.0, 100)).toBeLessThan(1.0);
    expect(computeWheelZoomScale(2.5, -1000)).toBe(2.6);
    expect(computeWheelZoomScale(0.45, 1000)).toBe(0.4);

    const scrollerRect = { left: 100, top: 80 };
    const stageBefore = { left: 180, top: 100, width: 600, height: 800 };
    const pointerX = 480;
    const pointerY = 340;
    const anchor = computeZoomAnchor(pointerX, pointerY, scrollerRect, stageBefore);

    const stageAfter = {
      left: 180,
      top: 100,
      width: stageBefore.width * nextScale,
      height: stageBefore.height * nextScale,
    };
    const { dx, dy } = computeZoomScrollDelta(anchor, scrollerRect, stageAfter);
    const shiftedLeft = stageAfter.left - dx;
    const shiftedTop = stageAfter.top - dy;
    const anchorScreenX = shiftedLeft + anchor.ratioX * stageAfter.width;
    const anchorScreenY = shiftedTop + anchor.ratioY * stageAfter.height;
    expect(anchorScreenX).toBeCloseTo(pointerX, 5);
    expect(anchorScreenY).toBeCloseTo(pointerY, 5);
  });

  it('Shift + 滚轮兼容 Windows deltaY 与 macOS deltaX 横向滚动', () => {
    expect(resolveShiftWheelHorizontalDelta(0, 120)).toBe(120);
    expect(resolveShiftWheelHorizontalDelta(-80, 0)).toBe(-80);
    expect(resolveShiftWheelHorizontalDelta(0, 3, 1)).toBe(96);
  });

  it('普通滚轮仅在顶/底边界且达阈值与冷却时间后翻页', () => {
    const init = { accDelta: 0, lastEventMs: 0, lastFlipMs: 0 };
    const mid = evaluateWheelPageFlip(init, {
      deltaY: 120,
      nowMs: 500,
      atTop: false,
      atBottom: false,
      pageNumber: 1,
      totalPages: 5,
    });
    expect(mid.direction).toBe(0);

    const next = evaluateWheelPageFlip(init, {
      deltaY: 60,
      nowMs: 500,
      atTop: false,
      atBottom: true,
      pageNumber: 1,
      totalPages: 5,
    });
    expect(next.direction).toBe(1);

    // 冷却期内防连翻
    const cooling = evaluateWheelPageFlip(next.nextState, {
      deltaY: 60,
      nowMs: 600,
      atTop: false,
      atBottom: true,
      pageNumber: 2,
      totalPages: 5,
    });
    expect(cooling.direction).toBe(0);

    // 顶部上滚翻回上一页
    const prev = evaluateWheelPageFlip(next.nextState, {
      deltaY: -60,
      nowMs: 1000,
      atTop: true,
      atBottom: false,
      pageNumber: 2,
      totalPages: 5,
    });
    expect(prev.direction).toBe(-1);
  });
});
