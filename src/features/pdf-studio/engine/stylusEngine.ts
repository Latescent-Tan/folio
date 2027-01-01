import { db } from '../../../db/database';
import type { RawStrokePoint } from '../../../db/types';

export type PressureSensitivity = 'light' | 'standard' | 'firm';
export type PressureCurvePreset = 'soft' | 'standard' | 'firm';

export const PRESSURE_SENSITIVITY_LIST: PressureSensitivity[] = [
  'light',
  'standard',
  'firm',
];

export const PRESSURE_CURVE_GAMMA: Record<PressureCurvePreset, number> = {
  soft: 0.65,
  standard: 1.0,
  firm: 1.45,
};

export function toPressureCurvePreset(
  sensitivity: PressureSensitivity | PressureCurvePreset,
): PressureCurvePreset {
  if (sensitivity === 'light' || sensitivity === 'soft') return 'soft';
  if (sensitivity === 'firm') return 'firm';
  return 'standard';
}

export function getPressureCurveGamma(
  sensitivity: PressureSensitivity | PressureCurvePreset,
): number {
  return PRESSURE_CURVE_GAMMA[toPressureCurvePreset(sensitivity)];
}

/**
 * 压感灵敏度曲线映射纯函数（单调递增，输出严格处于 [0, 1]）：
 * - soft (gamma = 0.65)：轻手更易出饱满笔锋
 * - standard (gamma = 1.0)：线性原值映射
 * - firm (gamma = 1.45)：重手更易控制细锋
 * - NaN / 非法值安全回退为 0.5
 */
export function applyPressureCurve(
  rawPressure: number,
  preset: PressureCurvePreset | PressureSensitivity = 'standard',
): number {
  const safe = Number.isFinite(rawPressure) ? rawPressure : 0.5;
  const clamped = Math.max(0, Math.min(1, safe));
  const gamma = getPressureCurveGamma(preset);
  const out = Math.pow(clamped, gamma);
  return Math.max(0, Math.min(1, Number(out.toFixed(4))));
}

export type StylusBarrelAction = 'eraser' | 'pan' | 'lasso' | 'none';
export type StylusTempTool = 'eraser' | 'hand' | 'lasso';

export const STYLUS_BARREL_ACTION_LIST: StylusBarrelAction[] = [
  'eraser',
  'pan',
  'lasso',
  'none',
];

const LS_PRESSURE_SENSITIVITY = 'folio_pressure_sensitivity_v1';
const DB_PRESSURE_SENSITIVITY = 'pressureSensitivity';
const LS_STYLUS_BARREL_ACTION = 'folio_stylus_barrel_action_v1';
const DB_STYLUS_BARREL_ACTION = 'stylusBarrelAction';

export const PALM_REJECTION_GRACE_MS = 300;
export const PALM_CONTACT_THRESHOLD_PX = 56;
export const PEN_HOVER_STALE_MS = 800;

export function loadPressureSensitivity(): PressureSensitivity {
  try {
    const raw =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem(LS_PRESSURE_SENSITIVITY)
        : null;
    if (raw === 'light' || raw === 'standard' || raw === 'firm') return raw;
  } catch {
    // 忽略
  }
  return 'standard';
}

export function persistPressureSensitivity(mode: PressureSensitivity): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LS_PRESSURE_SENSITIVITY, mode);
    }
  } catch {
    // 忽略
  }
  void db.appSettings.put({ key: DB_PRESSURE_SENSITIVITY, value: mode }).catch(() => {});
}

export async function hydratePressureSensitivityFromDb(): Promise<PressureSensitivity> {
  try {
    const row = await db.appSettings.get(DB_PRESSURE_SENSITIVITY);
    if (row?.value === 'light' || row?.value === 'standard' || row?.value === 'firm') {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(LS_PRESSURE_SENSITIVITY, row.value);
        }
      } catch {
        // 忽略
      }
      return row.value;
    }
  } catch {
    // 忽略
  }
  return loadPressureSensitivity();
}

export function loadStylusBarrelAction(): StylusBarrelAction {
  try {
    const raw =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem(LS_STYLUS_BARREL_ACTION)
        : null;
    if (raw === 'eraser' || raw === 'pan' || raw === 'lasso' || raw === 'none') return raw;
    if (raw === 'hand') return 'pan';
  } catch {
    // 忽略
  }
  return 'eraser';
}

export function persistStylusBarrelAction(action: StylusBarrelAction): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LS_STYLUS_BARREL_ACTION, action);
    }
  } catch {
    // 忽略
  }
  void db.appSettings.put({ key: DB_STYLUS_BARREL_ACTION, value: action }).catch(() => {});
}

export async function hydrateStylusBarrelActionFromDb(): Promise<StylusBarrelAction> {
  try {
    const row = await db.appSettings.get(DB_STYLUS_BARREL_ACTION);
    const val = row?.value === 'hand' ? 'pan' : row?.value;
    if (val === 'eraser' || val === 'pan' || val === 'lasso' || val === 'none') {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(LS_STYLUS_BARREL_ACTION, val);
        }
      } catch {
        // 忽略
      }
      return val;
    }
  } catch {
    // 忽略
  }
  return loadStylusBarrelAction();
}

/**
 * 识别当前事件是否来自真实硬件压感：
 * 若本笔此前已确认过硬件压感，则即使中途短暂经过 0.500 也绝不闪退回速度模拟压感。
 */
export function isRealHardwarePressure(
  pointerType: string,
  rawPressure: number,
  strokeAlreadyHadHardware = false,
): boolean {
  if (pointerType !== 'pen') return false;
  if (!Number.isFinite(rawPressure) || rawPressure <= 0) return false;
  if (strokeAlreadyHadHardware) return true;
  return Math.abs(rawPressure - 0.5) > 0.002;
}

/**
 * 真实硬件压感曲线映射 + 轻量低通滤波：
 * - 偏轻（light）：exponent 0.68，轻搭即出饱满线条；
 * - 标准（standard）：exponent 0.88，贴近 OPPO 原装笔记自然顺滑压感；
 * - 偏硬（firm）：exponent 1.18，重按粗细对比更分明；
 * - 保底 0.14 防止极轻起笔/收尾断墨。
 */
export function mapHardwarePressure(
  rawPressure: number,
  sensitivity: PressureSensitivity = 'standard',
  prevFiltered?: number,
): number {
  const shaped = applyPressureCurve(rawPressure, sensitivity);
  const curved = Math.max(0.14, Math.min(1, 0.14 + 0.86 * shaped));
  if (prevFiltered === undefined || !Number.isFinite(prevFiltered)) {
    return Number(curved.toFixed(4));
  }
  // 轻量低通滤波（保留 72% 当前实时感，滤除 28% 笔尖微颤）
  const filtered = prevFiltered * 0.28 + curved * 0.72;
  return Number(Math.max(0.14, Math.min(1, filtered)).toFixed(4));
}

/**
 * 铅笔/素描笔倾角支持（OPPO Pencil tiltX / tiltY）：
 * 笔身倾斜超过 22° 时轻微加宽笔触并呈现柔和石墨浅淡质感，绝不改写坐标或字形。
 */
export function computePencilTiltAdjustment(
  tiltX?: number,
  tiltY?: number,
): { tiltDeg: number; pressureBoost: number; opacityFactor: number } {
  const tx = Number.isFinite(tiltX) ? (tiltX as number) : 0;
  const ty = Number.isFinite(tiltY) ? (tiltY as number) : 0;
  const tiltDeg = Math.min(85, Math.hypot(tx, ty));
  if (tiltDeg <= 22) {
    return { tiltDeg, pressureBoost: 0, opacityFactor: 1 };
  }
  const ratio = Math.min(1, (tiltDeg - 22) / 48);
  return {
    tiltDeg: Number(tiltDeg.toFixed(1)),
    pressureBoost: Number((ratio * 0.22).toFixed(3)),
    opacityFactor: Number((1 - ratio * 0.26).toFixed(3)),
  };
}

/**
 * 计算 1 帧临时预测笔锋（仅用于动态层低延迟预览，绝不写入最终持久化笔迹 points！）：
 * - 优先使用内核原生 getPredictedEvents()（最多取 2 点，单步上限 22px）；
 * - 不支持的老 WebView 自动回退至保守的 1 帧（6.5ms）速度外推（上限 14px）。
 */
export function computePredictedTail(
  nativeEvent: PointerEvent | null,
  activePoints: RawStrokePoint[],
  lastTwoTimestamps: { prevMs: number; currMs: number } | null,
  toLogical: (clientX: number, clientY: number) => { x: number; y: number },
): RawStrokePoint[] {
  if (activePoints.length < 2) return [];
  const lastPt = activePoints[activePoints.length - 1];

  const maybeGetPredicted = (
    nativeEvent as (PointerEvent & { getPredictedEvents?: () => PointerEvent[] }) | null
  )?.getPredictedEvents;

  if (typeof maybeGetPredicted === 'function' && nativeEvent) {
    try {
      const predicted = maybeGetPredicted.call(nativeEvent);
      if (predicted && predicted.length > 0) {
        const out: RawStrokePoint[] = [];
        let anchorX = lastPt[0];
        let anchorY = lastPt[1];
        for (let i = 0; i < Math.min(2, predicted.length); i += 1) {
          const ev = predicted[i];
          const lp = toLogical(ev.clientX, ev.clientY);
          const dx = lp.x - anchorX;
          const dy = lp.y - anchorY;
          const d = Math.hypot(dx, dy);
          if (d < 0.8) continue;
          const maxStep = 22;
          const ratio = d > maxStep ? maxStep / d : 1;
          const nx = anchorX + dx * ratio;
          const ny = anchorY + dy * ratio;
          out.push([nx, ny, lastPt[2]]);
          anchorX = nx;
          anchorY = ny;
        }
        if (out.length > 0) return out;
      }
    } catch {
      // 老内核异常时静默降级为保守外推
    }
  }

  // 保守 1 帧（约 6.5ms）速度外推
  if (!lastTwoTimestamps) return [];
  const dt = lastTwoTimestamps.currMs - lastTwoTimestamps.prevMs;
  if (dt < 1 || dt > 36) return [];
  const prevPt = activePoints[activePoints.length - 2];
  const vx = (lastPt[0] - prevPt[0]) / dt;
  const vy = (lastPt[1] - prevPt[1]) / dt;
  const leadMs = 6.5;
  let extX = vx * leadMs;
  let extY = vy * leadMs;
  const extLen = Math.hypot(extX, extY);
  if (extLen < 0.8) return [];
  if (extLen > 14) {
    const ratio = 14 / extLen;
    extX *= ratio;
    extY *= ratio;
  }
  return [[lastPt[0] + extX, lastPt[1] + extY, lastPt[2]]];
}

/**
 * 平板/手机硬件级智能防误触判断：
 * - 笔尖正在书写或仍在有效悬浮期内：严格拦截一切非笔触控（悬浮超时自动自愈，防漏发 pointerleave 永久锁死）；
 * - 抬笔后的 300ms 宽限期内：拦截手指误触与掌压；
 * - 大面积手掌压屏（contactWidth 或 contactHeight >= 56px）：仅在「手写笔优先」模式且存在真实触控笔上下文时拦截，
 *   避免在手机端「触控均可写」模式或无笔场景下因普通指腹接触面积（Android 手机常达 34~60 CSS px）误杀书写！
 */
export function shouldRejectTouchForPalm(params: {
  penActiveOrHover: boolean;
  lastPenUpMs: number;
  nowMs: number;
  contactWidth?: number;
  contactHeight?: number;
  stylusOnlyMode?: boolean;
  hasDetectedStylus?: boolean;
  lastPenEventMs?: number;
  isPenStrokeActive?: boolean;
}): boolean {
  const {
    penActiveOrHover,
    lastPenUpMs,
    nowMs,
    contactWidth = 0,
    contactHeight = 0,
    stylusOnlyMode = true,
    hasDetectedStylus,
    lastPenEventMs,
    isPenStrokeActive = false,
  } = params;

  const effectivePenActive =
    penActiveOrHover &&
    (isPenStrokeActive ||
      lastPenEventMs === undefined ||
      lastPenEventMs <= 0 ||
      nowMs - lastPenEventMs <= PEN_HOVER_STALE_MS);
  if (effectivePenActive) return true;

  if (lastPenUpMs > 0 && nowMs >= lastPenUpMs && nowMs - lastPenUpMs <= PALM_REJECTION_GRACE_MS) {
    return true;
  }

  const inStylusContext = hasDetectedStylus ?? lastPenUpMs > 0;
  if (
    stylusOnlyMode &&
    inStylusContext &&
    (contactWidth >= PALM_CONTACT_THRESHOLD_PX ||
      contactHeight >= PALM_CONTACT_THRESHOLD_PX)
  ) {
    return true;
  }
  return false;
}

/**
 * 安全提取高采样率 coalesced events：
 * 部分 Android WebView / 合成事件下 getCoalescedEvents() 可能返回空数组 [] 或抛错，
 * 此时必须回退为 [nativeEvent]，防止整段 move 采样点全部丢失。
 */
export function extractCoalescedPointerEvents<T extends PointerEvent>(nativeEvent: T): T[] {
  try {
    const fn = (nativeEvent as T & { getCoalescedEvents?: () => T[] }).getCoalescedEvents;
    if (typeof fn === 'function') {
      const list = fn.call(nativeEvent);
      if (Array.isArray(list) && list.length > 0) {
        return list;
      }
    }
  } catch {
    // 老 WebView 或合成事件异常时静默回退
  }
  return [nativeEvent];
}

/**
 * 安全调用 setPointerCapture / releasePointerCapture：
 * Android WebView 在快速切换或瞬时取消手势下可能抛出 NotFoundError / InvalidStateError，
 * 绝不能让其打断 handlePointerDown 创建笔迹！
 */
export function safeSetPointerCapture(
  el: Element | null | undefined,
  pointerId: number,
): void {
  if (!el || typeof el.setPointerCapture !== 'function') return;
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // 忽略 WebView 瞬时 pointerId 失效异常
  }
}

export function safeReleasePointerCapture(
  el: Element | null | undefined,
  pointerId: number,
): void {
  if (!el || typeof el.releasePointerCapture !== 'function') return;
  try {
    if (typeof el.hasPointerCapture === 'function' && !el.hasPointerCapture(pointerId)) {
      return;
    }
    el.releasePointerCapture(pointerId);
  } catch {
    // 忽略已释放异常
  }
}

/**
 * 判断当前是否处于嵌入式 Android WebView 环境（Capacitor APK 等）。
 */
export function isEmbeddedAndroidWebView(
  ua = typeof navigator !== 'undefined' ? navigator.userAgent : '',
): boolean {
  return /;\s*wv\)/i.test(ua) || /\bVersion\/\d+\.\d+\s+Chrome\//i.test(ua);
}

/**
 * 识别 PointerEvent 携带的手写笔橡皮端/笔身侧键切换事件。
 */
export function detectPointerStylusToggle(e: {
  pointerType: string;
  button: number;
  buttons: number;
}): { toggled: boolean; code: string } | null {
  if (e.pointerType !== 'pen') return null;
  if (e.button === 5 || (e.buttons & 32) !== 0) {
    return { toggled: true, code: 'POINTER_ERASER' };
  }
  if (e.button === 2 || (e.buttons & 2) !== 0) {
    return { toggled: true, code: 'POINTER_BARREL_2' };
  }
  return null;
}

export interface StylusButtonOverride {
  kind: 'tail_eraser' | 'barrel';
  tempTool: StylusTempTool;
  code: string;
}

/**
 * 解析数位笔尾部橡皮端与笔身侧键的临时工具覆盖（松开自动切回原工具）：
 * - 尾端橡皮擦：buttons & 32 或 button === 5 -> 固定临时橡皮擦
 * - 笔身侧键：buttons & 2 或 button === 2 -> 按用户偏好映射（橡皮擦/抓手/套索/禁用）
 */
export function resolveStylusButtonOverride(
  e: { pointerType: string; button?: number; buttons: number },
  barrelAction: StylusBarrelAction,
): StylusButtonOverride | null {
  if (e.pointerType !== 'pen') return null;
  if ((e.buttons & 32) !== 0 || e.button === 5) {
    return { kind: 'tail_eraser', tempTool: 'eraser', code: 'POINTER_ERASER' };
  }
  if ((e.buttons & 2) !== 0 || e.button === 2) {
    if (barrelAction === 'none') return null;
    const tempTool: StylusTempTool = barrelAction === 'pan' ? 'hand' : barrelAction;
    return { kind: 'barrel', tempTool, code: 'POINTER_BARREL_2' };
  }
  return null;
}

/**
 * 按能力探测获取低延迟动态落笔层 2D 上下文：
 * - 嵌入式 Android WebView 中透明叠加层（alpha: true）开启 desynchronized: true
 *   在部分手机 GPU 合成器上会出现前景帧丢弃/空白问题，因此改用稳定标准 2D 透明上下文
 *   （仍享受双层画布零静态重绘 + 240Hz coalesced + 1 帧预测锋）；
 * - 桌面与标准浏览器继续优先尝试 desynchronized: true，老内核不支持时自动回退。
 */
export function getLowLatency2dContext(
  canvas: HTMLCanvasElement,
  options?: { preferDesynchronized?: boolean },
): CanvasRenderingContext2D | null {
  const allowDesync = options?.preferDesynchronized ?? !isEmbeddedAndroidWebView();
  if (allowDesync) {
    try {
      const lowLatency = canvas.getContext('2d', {
        alpha: true,
        desynchronized: true,
      } as CanvasRenderingContext2DSettings);
      if (lowLatency) return lowLatency;
    } catch {
      // 老内核不支持 desynchronized 参数时回退
    }
  }
  return canvas.getContext('2d', { alpha: true });
}
