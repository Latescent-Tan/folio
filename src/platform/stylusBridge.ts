export interface NativeStylusEventDetail {
  action: 'toggle_eraser' | 'eraser_down' | 'key';
  keyCode: number;
  source: string;
  timestamp: number;
}

declare global {
  interface Window {
    __onNativeStylusEvent?: (payload: Partial<NativeStylusEventDetail>) => void;
  }
}

export const STYLUS_EVENT_NAME = 'folio:stylus-action';

let initialized = false;

/**
 * 注册安卓原生手写笔按键桥接（OPPO Pencil 笔身键/双击/橡皮端）：
 * 由 MainActivity.java 通过 window.__onNativeStylusEvent(...) 派发。
 */
export function initNativeStylusBridge(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.__onNativeStylusEvent = (payload) => {
    const detail: NativeStylusEventDetail = {
      action:
        payload?.action === 'eraser_down' || payload?.action === 'key'
          ? payload.action
          : 'toggle_eraser',
      keyCode: typeof payload?.keyCode === 'number' ? payload.keyCode : 0,
      source: typeof payload?.source === 'string' ? payload.source : 'android',
      timestamp: typeof payload?.timestamp === 'number' ? payload.timestamp : Date.now(),
    };
    window.dispatchEvent(new CustomEvent<NativeStylusEventDetail>(STYLUS_EVENT_NAME, { detail }));
  };
}
