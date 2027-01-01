import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  formatShortcutCombo,
  isEditableEventTarget,
  isMacPlatform,
  resolvePdfShortcutAction,
} from '../engine/shortcuts';
import {
  applyPressureCurve,
  getPressureCurveGamma,
  loadStylusBarrelAction,
  mapHardwarePressure,
  persistStylusBarrelAction,
  PRESSURE_CURVE_GAMMA,
  resolveStylusButtonOverride,
} from '../engine/stylusEngine';
import {
  computeLogicalZoomScroll,
  computeWheelZoomScale,
  computeZoomAnchor,
  computeZoomScrollDelta,
  evaluateWheelPageFlip,
  resolveShiftWheelHorizontalDelta,
} from '../engine/viewportInteraction';

describe('键盘快捷键解析、平台展示与防冲突', () => {
  it('按操作系统准确格式化 ⌘ 与 Ctrl 组合键文案', () => {
    expect(isMacPlatform('MacIntel')).toBe(true);
    expect(isMacPlatform('Win32')).toBe(false);
    expect(formatShortcutCombo(['Mod', 'Z'], true)).toBe('⌘Z');
    expect(formatShortcutCombo(['Mod', 'Shift', 'Z'], true)).toBe('⇧⌘Z');
    expect(formatShortcutCombo(['Mod', 'Wheel'], true)).toBe('⌘ + Wheel');
    expect(formatShortcutCombo(['Mod', 'Z'], false)).toBe('Ctrl+Z');
    expect(formatShortcutCombo(['Mod', 'Shift', 'Z'], false)).toBe('Ctrl+Shift+Z');
    expect(formatShortcutCombo(['Mod', 'Wheel'], false)).toBe('Ctrl+Wheel');
  });

  it('识别 input / textarea / select / contenteditable / role=textbox 编辑态', () => {
    const input = { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget;
    const textarea = { tagName: 'TEXTAREA', isContentEditable: false } as unknown as EventTarget;
    const select = { tagName: 'SELECT', isContentEditable: false } as unknown as EventTarget;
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
    expect(isEditableEventTarget(select)).toBe(true);
    expect(isEditableEventTarget(editableDiv)).toBe(true);
    expect(isEditableEventTarget(childInEditable)).toBe(true);
    expect(isEditableEventTarget(canvas)).toBe(false);
    expect(isEditableEventTarget(canvas, { fallbackActiveElement: textarea })).toBe(true);
    expect(isEditableEventTarget(null, { fallbackActiveElement: textarea })).toBe(true);
  });

  it('编辑态仅放行 Escape 退出编辑，IME 组合态与弹窗态拦截全部画布快捷键', () => {
    for (const key of ['p', 'e', 'h', 'v', 's', 't', '[', ']', ' ', 'ArrowLeft', '?', 'F1']) {
      expect(resolvePdfShortcutAction({ key }, { isEditable: true, helpOpen: false })).toBeNull();
    }
    expect(
      resolvePdfShortcutAction({ key: 'Escape' }, { isEditable: true, helpOpen: false }),
    ).toEqual({ action: 'exit_edit', preventDefault: false });
    expect(
      resolvePdfShortcutAction({ key: 'z', ctrlKey: true }, { isEditable: true, helpOpen: false }),
    ).toBeNull();
    expect(
      resolvePdfShortcutAction({ key: 'p', isComposing: true }, { isEditable: false, helpOpen: false }),
    ).toBeNull();
    expect(
      resolvePdfShortcutAction({ key: 'p', keyCode: 229 }, { isEditable: false, helpOpen: false }),
    ).toBeNull();
    expect(
      resolvePdfShortcutAction({ key: 'p' }, { isEditable: false, helpOpen: false, otherModalOpen: true }),
    ).toBeNull();
  });

  it('画布态映射默认键位、限制工具 repeat 并尊重选中对象左右键', () => {
    expect(resolvePdfShortcutAction({ key: 'v' }, { isEditable: false, helpOpen: false })?.action).toBe('tool_lasso');
    expect(resolvePdfShortcutAction({ key: 'p' }, { isEditable: false, helpOpen: false })?.action).toBe('tool_pen');
    expect(resolvePdfShortcutAction({ key: 'p', repeat: true }, { isEditable: false, helpOpen: false })).toBeNull();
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

    // 允许 [ / ] 按住连续微调
    expect(resolvePdfShortcutAction({ key: '[', repeat: true }, { isEditable: false, helpOpen: false })?.action).toBe('size_decrease');
    expect(resolvePdfShortcutAction({ key: ']', repeat: true }, { isEditable: false, helpOpen: false })?.action).toBe('size_increase');
    expect(resolvePdfShortcutAction({ key: 'PageUp' }, { isEditable: false, helpOpen: false })?.action).toBe('prev_page');
    expect(resolvePdfShortcutAction({ key: 'ArrowRight' }, { isEditable: false, helpOpen: false, hasSelection: false })?.action).toBe('next_page');
    expect(resolvePdfShortcutAction({ key: 'ArrowRight' }, { isEditable: false, helpOpen: false, hasSelection: true })).toBeNull();
    expect(resolvePdfShortcutAction({ key: '?', shiftKey: true }, { isEditable: false, helpOpen: false })?.action).toBe('toggle_help');
    expect(resolvePdfShortcutAction({ key: 'Escape' }, { isEditable: false, helpOpen: true })?.action).toBe('close_help');
    expect(resolvePdfShortcutAction({ key: 'p' }, { isEditable: false, helpOpen: true })).toBeNull();
  });
});

describe('数位板侧键映射与压感曲线 applyPressureCurve', () => {
  it('笔身侧键偏好持久化支持 eraser / pan / lasso / none 并正确兼容历史值', () => {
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
      persistStylusBarrelAction('pan');
      expect(loadStylusBarrelAction()).toBe('pan');
      persistStylusBarrelAction('none');
      expect(loadStylusBarrelAction()).toBe('none');
      store.set('folio_stylus_barrel_action_v1', 'hand');
      expect(loadStylusBarrelAction()).toBe('pan');
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      });
    }

    // 尾端橡皮擦 (buttons & 32 或 button === 5) 固定触发临时橡皮擦，即使侧键禁用也不影响
    expect(resolveStylusButtonOverride({ pointerType: 'pen', buttons: 32 }, 'none')).toEqual({
      kind: 'tail_eraser',
      tempTool: 'eraser',
      code: 'POINTER_ERASER',
    });
    expect(resolveStylusButtonOverride({ pointerType: 'pen', button: 5, buttons: 0 }, 'none')?.tempTool).toBe('eraser');
    // 笔身侧键映射
    expect(resolveStylusButtonOverride({ pointerType: 'pen', buttons: 2 }, 'none')).toBeNull();
    expect(resolveStylusButtonOverride({ pointerType: 'pen', buttons: 2 }, 'pan')).toEqual({
      kind: 'barrel',
      tempTool: 'hand',
      code: 'POINTER_BARREL_2',
    });
    expect(resolveStylusButtonOverride({ pointerType: 'pen', buttons: 3 }, 'lasso')).toEqual({
      kind: 'barrel',
      tempTool: 'lasso',
      code: 'POINTER_BARREL_2',
    });
    expect(resolveStylusButtonOverride({ pointerType: 'mouse', buttons: 2 }, 'eraser')).toBeNull();
  });

  it('applyPressureCurve 覆盖 soft/standard/firm 及边界值（0, 0.5, 1, 负数, >1, NaN）', () => {
    expect(PRESSURE_CURVE_GAMMA).toEqual({ soft: 0.65, standard: 1.0, firm: 1.45 });
    expect(getPressureCurveGamma('light')).toBe(0.65);
    expect(getPressureCurveGamma('standard')).toBe(1.0);
    expect(getPressureCurveGamma('firm')).toBe(1.45);

    expect(applyPressureCurve(0, 'soft')).toBe(0);
    expect(applyPressureCurve(1, 'firm')).toBe(1);
    expect(applyPressureCurve(-0.3, 'standard')).toBe(0);
    expect(applyPressureCurve(2.5, 'standard')).toBe(1);
    expect(applyPressureCurve(Number.NaN, 'standard')).toBe(0.5);
    expect(applyPressureCurve(0.5, 'standard')).toBe(0.5);

    expect(applyPressureCurve(0.5, 'soft')).toBeGreaterThan(0.5);
    expect(applyPressureCurve(0.5, 'firm')).toBeLessThan(0.5);
    expect(mapHardwarePressure(0.4, 'light')).toBeGreaterThan(mapHardwarePressure(0.4, 'standard'));
    expect(mapHardwarePressure(0.4, 'standard')).toBeGreaterThan(mapHardwarePressure(0.4, 'firm'));
  });
});

describe('鼠标与触控板指针中心缩放、横向滚动与边缘翻页', () => {
  it('computeLogicalZoomScroll 验证缩放前后光标下逻辑坐标完全一致', () => {
    const oldZoom = 1.0;
    const newZoom = 1.4;
    const scrollLeft = 120;
    const scrollTop = 260;
    const pointerX = 320;
    const pointerY = 200;

    const res = computeLogicalZoomScroll({
      scrollLeft,
      scrollTop,
      pointerX,
      pointerY,
      oldZoom,
      newZoom,
    });
    expect((res.scrollLeft + pointerX) / newZoom).toBeCloseTo(
      (scrollLeft + pointerX) / oldZoom,
      5,
    );
    expect((res.scrollTop + pointerY) / newZoom).toBeCloseTo(
      (scrollTop + pointerY) / oldZoom,
      5,
    );
  });

  it('Ctrl/Cmd + 滚轮缩放与锚点补偿不漂移', () => {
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
    expect(stageAfter.left - dx + anchor.ratioX * stageAfter.width).toBeCloseTo(pointerX, 5);
    expect(stageAfter.top - dy + anchor.ratioY * stageAfter.height).toBeCloseTo(pointerY, 5);
  });

  it('Shift + 滚轮与普通滚轮边缘翻页阈值/冷却正常', () => {
    expect(resolveShiftWheelHorizontalDelta(0, 120)).toBe(120);
    expect(resolveShiftWheelHorizontalDelta(-80, 0)).toBe(-80);
    expect(resolveShiftWheelHorizontalDelta(0, 3, 1)).toBe(96);

    const init = { accDelta: 0, lastEventMs: 0, lastFlipMs: 0 };
    expect(
      evaluateWheelPageFlip(init, {
        deltaY: 120,
        nowMs: 500,
        atTop: false,
        atBottom: false,
        pageNumber: 1,
        totalPages: 5,
      }).direction,
    ).toBe(0);

    const next = evaluateWheelPageFlip(init, {
      deltaY: 60,
      nowMs: 500,
      atTop: false,
      atBottom: true,
      pageNumber: 1,
      totalPages: 5,
    });
    expect(next.direction).toBe(1);
    expect(
      evaluateWheelPageFlip(next.nextState, {
        deltaY: 60,
        nowMs: 600,
        atTop: false,
        atBottom: true,
        pageNumber: 2,
        totalPages: 5,
      }).direction,
    ).toBe(0);
    expect(
      evaluateWheelPageFlip(next.nextState, {
        deltaY: -60,
        nowMs: 1000,
        atTop: true,
        atBottom: false,
        pageNumber: 2,
        totalPages: 5,
      }).direction,
    ).toBe(-1);
  });
});
