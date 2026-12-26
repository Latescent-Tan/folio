export interface PenDiagnosticSnapshot {
  pointerType: string;
  pressure: number;
  pressureSource: 'hardware' | 'simulated_or_default';
  tiltX: number;
  tiltY: number;
  samplingHz: number;
  coalescedCount: number;
  maxCoalescedCount: number;
  lastStylusKeyCode: string;
  palmRejectedCount: number;
  totalEvents: number;
  timestamp: number;
}

export function createInitialPenDiagnostic(): PenDiagnosticSnapshot {
  return {
    pointerType: '待落笔',
    pressure: 0,
    pressureSource: 'simulated_or_default',
    tiltX: 0,
    tiltY: 0,
    samplingHz: 0,
    coalescedCount: 0,
    maxCoalescedCount: 0,
    lastStylusKeyCode: '—',
    palmRejectedCount: 0,
    totalEvents: 0,
    timestamp: 0,
  };
}

export function updatePenDiagnosticSnapshot(
  prev: PenDiagnosticSnapshot,
  sample: {
    pointerType?: string;
    pressure?: number;
    coalescedCount?: number;
    tiltX?: number;
    tiltY?: number;
    samplingHz?: number;
    lastStylusKeyCode?: string;
    palmRejectedDelta?: number;
  },
): PenDiagnosticSnapshot {
  const safePointerType = sample.pointerType ?? prev.pointerType;
  const safePressure =
    sample.pressure !== undefined && Number.isFinite(sample.pressure)
      ? sample.pressure
      : prev.pressure;
  const isHardware =
    sample.pointerType !== undefined
      ? safePointerType === 'pen' &&
        safePressure > 0 &&
        Math.abs(safePressure - 0.5) > 0.001
      : prev.pressureSource === 'hardware';
  const nextCoalesced =
    sample.coalescedCount !== undefined ? Math.max(1, sample.coalescedCount) : prev.coalescedCount;
  return {
    pointerType: safePointerType || 'unknown',
    pressure: Number(safePressure.toFixed(3)),
    pressureSource: isHardware ? 'hardware' : 'simulated_or_default',
    tiltX: sample.tiltX !== undefined && Number.isFinite(sample.tiltX) ? Math.round(sample.tiltX) : prev.tiltX,
    tiltY: sample.tiltY !== undefined && Number.isFinite(sample.tiltY) ? Math.round(sample.tiltY) : prev.tiltY,
    samplingHz:
      sample.samplingHz !== undefined && Number.isFinite(sample.samplingHz)
        ? Math.round(sample.samplingHz)
        : prev.samplingHz,
    coalescedCount: nextCoalesced,
    maxCoalescedCount: Math.max(prev.maxCoalescedCount, nextCoalesced),
    lastStylusKeyCode: sample.lastStylusKeyCode ?? prev.lastStylusKeyCode,
    palmRejectedCount: prev.palmRejectedCount + (sample.palmRejectedDelta ?? 0),
    totalEvents: sample.pointerType !== undefined ? prev.totalEvents + 1 : prev.totalEvents,
    timestamp: Date.now(),
  };
}

export interface CapacitiveDetectorState {
  shortTouchCount: number;
  shouldPromptSwitch: boolean;
  dismissedForSession: boolean;
  sawPenInput: boolean;
}

export const CAPACITIVE_PROMPT_THRESHOLD = 4;
export const CAPACITIVE_MAX_TAP_DISPLACEMENT_PX = 18;

export function createCapacitiveDetectorState(): CapacitiveDetectorState {
  return {
    shortTouchCount: 0,
    shouldPromptSwitch: false,
    dismissedForSession: false,
    sawPenInput: false,
  };
}

/**
 * 第三方电容笔温和提示判定（严格防误触发）：
 * - 仅在「手写笔优先」模式下生效；
 * - 收到任何 pen 信号立刻清零并收起提示；
 * - 明确排除双指捏合（multiTouch）与明显页面滑动滚动（displacement > 18px）；
 * - 仅统计单指无真实压感（0 或 0.5）的短促点触/落笔意图，连续 4 次才提示；
 * - 用户本会话手动关闭后不再反复打扰。
 */
export function feedCapacitiveTouchCheck(
  state: CapacitiveDetectorState,
  event: {
    pointerType: string;
    pressure: number;
    displacementPx: number;
    multiTouch: boolean;
    stylusOnlyMode: boolean;
  },
): CapacitiveDetectorState {
  if (!event.stylusOnlyMode) {
    return state;
  }

  if (event.pointerType === 'pen') {
    return {
      ...state,
      sawPenInput: true,
      shortTouchCount: 0,
      shouldPromptSwitch: false,
    };
  }

  // 普通鼠标正常可写，不参与电容笔提示
  if (event.pointerType !== 'touch' || state.dismissedForSession || state.sawPenInput) {
    return state;
  }

  // 排除双指捏合与明显滑动翻页手势
  if (event.multiTouch || event.displacementPx > CAPACITIVE_MAX_TAP_DISPLACEMENT_PX) {
    return state;
  }

  // 若触控点自带真实变化压感（非 0 / 0.5 默认值），视作支持压感的主动笔
  const p = Number.isFinite(event.pressure) ? event.pressure : 0;
  const hasRealPressure = p > 0 && Math.abs(p - 0.5) > 0.01 && p < 1;
  if (hasRealPressure) {
    return {
      ...state,
      sawPenInput: true,
      shortTouchCount: 0,
      shouldPromptSwitch: false,
    };
  }

  const nextCount = state.shortTouchCount + 1;
  return {
    ...state,
    shortTouchCount: nextCount,
    shouldPromptSwitch: nextCount >= CAPACITIVE_PROMPT_THRESHOLD,
  };
}

export function detectWebViewSummary(ua: string): string {
  if (/; wv\)/i.test(ua) || /Version\/\d+.*Chrome/i.test(ua)) return 'Android WebView';
  if (/VivoBrowser|vivo/i.test(ua)) return 'vivo 浏览器/内核';
  if (/Edg\//i.test(ua)) return 'Edge';
  if (/Chrome\//i.test(ua)) return 'Chrome/Chromium';
  if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) return 'Safari';
  if (/Firefox\//i.test(ua)) return 'Firefox';
  return '未知浏览器';
}

export function formatDiagnosticsReport(snapshot: PenDiagnosticSnapshot): string {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const ua = nav?.userAgent ?? 'N/A';
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  const screenText =
    typeof window !== 'undefined' ? `${window.innerWidth}×${window.innerHeight}` : 'N/A';

  return [
    '=== Folio · Beta 笔迹诊断报告 ===',
    `时间: ${new Date().toISOString()}`,
    `pointerType: ${snapshot.pointerType}`,
    `pressure: ${snapshot.pressure} (${snapshot.pressureSource})`,
    `tiltX / tiltY: ${snapshot.tiltX}° / ${snapshot.tiltY}°`,
    `采样率: ${snapshot.samplingHz} Hz`,
    `笔键 KeyCode: ${snapshot.lastStylusKeyCode}`,
    `防误触拦截次数: ${snapshot.palmRejectedCount}`,
    `单次采样点数 (getCoalescedEvents): ${snapshot.coalescedCount} (峰值 ${snapshot.maxCoalescedCount})`,
    `累计采样事件: ${snapshot.totalEvents}`,
    `maxTouchPoints: ${nav?.maxTouchPoints ?? 'N/A'}`,
    `视口 / DPR: ${screenText} @ ${dpr}x`,
    `内核摘要: ${detectWebViewSummary(ua)}`,
    `UserAgent: ${ua}`,
  ].join('\n');
}
