import { Capacitor, registerPlugin } from '@capacitor/core';

export type NavBarMode = 'gesture' | 'buttons';

export interface NativeInsetsPayload {
  top: number;
  bottom: number;
  left: number;
  right: number;
  imeBottom?: number;
  navMode: NavBarMode;
}

interface SystemBarsPlugin {
  getInsets?: () => Promise<NativeInsetsPayload>;
  setStyle(options: { dark: boolean; color: string }): Promise<void>;
}

export const SystemBars = registerPlugin<SystemBarsPlugin>('SystemBars');

declare global {
  interface Window {
    __applyNativeInsets?: (payload: Partial<NativeInsetsPayload>) => void;
  }
}

function toSafeDp(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

/**
 * 将原生 WindowInsets（systemBars + displayCutout + IME）写入 :root CSS 变量与 data-nav-mode，
 * 确保老 Android WebView（env(safe-area-inset-*) 常返回 0）与新机型均精准避让三按键/手势/挖孔屏。
 */
export function applyNativeInsetsToDocument(
  payload: Partial<NativeInsetsPayload>,
  targetDoc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): void {
  if (!targetDoc) return;
  const root = targetDoc.documentElement;
  if (!root) return;

  const top = toSafeDp(payload.top);
  const bottom = toSafeDp(payload.bottom);
  const left = toSafeDp(payload.left);
  const right = toSafeDp(payload.right);
  const imeBottom = toSafeDp(payload.imeBottom);
  const navMode: NavBarMode =
    payload.navMode === 'buttons' || bottom >= 36 || left >= 36 || right >= 36
      ? 'buttons'
      : 'gesture';

  root.style.setProperty('--native-safe-top', `${top}px`);
  root.style.setProperty('--native-safe-bottom', `${bottom}px`);
  root.style.setProperty('--native-safe-left', `${left}px`);
  root.style.setProperty('--native-safe-right', `${right}px`);
  root.style.setProperty('--native-ime-bottom', `${imeBottom}px`);
  root.dataset.navMode = navMode;
}

let initialized = false;

export function initNativeWindowInsets(): void {
  if (typeof window === 'undefined' || initialized) return;
  initialized = true;

  window.__applyNativeInsets = (payload) => {
    applyNativeInsetsToDocument(payload ?? {});
  };

  if (Capacitor.isNativePlatform()) {
    void (async () => {
      try {
        if (typeof SystemBars.getInsets === 'function') {
          const insets = await SystemBars.getInsets();
          if (insets) applyNativeInsetsToDocument(insets);
        }
      } catch {
        // 原生监听仍会持续推送，此处仅作首帧竞态兜底
      }
    })();
  }
}
