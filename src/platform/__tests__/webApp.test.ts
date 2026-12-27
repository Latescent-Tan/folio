import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyPanDelta } from '../../features/pdf-studio/engine/gestureController';
import { dockPosition } from '../../hooks/useDockDrag';
import {
  GLASS_DEFAULTS, GLASS_STORAGE_KEY, applyGlass, normalizeGlass, readGlass, setGlass,
} from '../../theme/glass';
import { isAppleTouchDevice, supportsWebWorkerRegistration } from '../pwa';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('iPhone / iPad web app', () => {
  it('recognizes iPadOS desktop mode without treating ordinary Macs as iPads', () => {
    const mac = { platform: 'MacIntel', userAgent: 'Macintosh', maxTouchPoints: 0 };
    expect(isAppleTouchDevice(mac)).toBe(false);
    expect(isAppleTouchDevice({ ...mac, maxTouchPoints: 5 })).toBe(true);
    expect(isAppleTouchDevice({ ...mac, userAgent: 'iPhone OS' })).toBe(true);
    expect(isAppleTouchDevice({ ...mac, platform: 'Win32', maxTouchPoints: 10 })).toBe(false);
  });

  it('only registers a web worker over HTTPS or loopback HTTP in a browser', () => {
    const canUse = (url: string, native = false, ua = 'Safari') =>
      supportsWebWorkerRegistration(new URL(url), native, ua);
    expect(canUse('https://example.com/folio/')).toBe(true);
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      expect(canUse(`http://${host}:4173/`)).toBe(true);
    }
    expect(canUse('http://localhost.example/')).toBe(false);
    expect(canUse('file:///index.html')).toBe(false);
    expect(canUse('capacitor://localhost/')).toBe(false);
    expect(canUse('https://localhost/', true)).toBe(false);
    expect(canUse('https://example.com/', false, 'Chrome/120 Electron/28')).toBe(false);
  });

  it('passes only unconsumed vertical movement to the active document panel', () => {
    const panel = { scrollTop: 60 };
    const scroller = {
      scrollTop: 90, scrollHeight: 500, clientHeight: 400, scrollLeft: 0,
      closest: (selector: string) => selector === '[data-tab-panel]' ? panel : null,
    } as unknown as HTMLElement;
    applyPanDelta(scroller, -4, -26);
    expect([scroller.scrollLeft, scroller.scrollTop, panel.scrollTop]).toEqual([4, 100, 76]);
    applyPanDelta(scroller, 0, 12);
    expect([scroller.scrollTop, panel.scrollTop]).toEqual([88, 76]);
    applyPanDelta(scroller, 0, 99);
    expect([scroller.scrollTop, panel.scrollTop]).toEqual([0, 65]);
  });

  it('keeps the dock lens on the rail during a drag or resize', () => {
    expect(dockPosition(30, 10, 40, 6)).toBe(0);
    expect(dockPosition(90, 10, 40, 6)).toBe(1.5);
    expect(dockPosition(-20, 10, 40, 6)).toBe(0);
    expect(dockPosition(333, 10, 40, 6)).toBe(5);
    expect(dockPosition(0, 0, 0, 6)).toBe(0);
  });
});

function material(reduced = false, blur = true) {
  const dataset: Record<string, string> = {};
  const css: Record<string, string> = {};
  const style = { setProperty: (key: string, value: string) => { css[key] = value; } };
  vi.stubGlobal('document', { documentElement: { dataset, style } });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }), setTimeout, clearTimeout });
  vi.stubGlobal('CSS', { supports: (key: string) => blur && key === '-webkit-backdrop-filter' });
  return { dataset, css };
}

describe('Liquid Glass', () => {
  it('bounds persisted values and handles malformed or inaccessible storage', () => {
    expect(normalizeGlass({ enabled: false, opacity: 0.03, blur: 99 }))
      .toEqual({ enabled: false, opacity: 0.45, blur: 20 });
    expect(normalizeGlass({ enabled: 1, opacity: 1.5, blur: -1 }))
      .toEqual({ enabled: true, opacity: 0.95, blur: 0 });
    expect(normalizeGlass({ opacity: NaN, blur: '15px' })).toEqual(GLASS_DEFAULTS);
    vi.stubGlobal('localStorage', { getItem: () => '{' });
    expect(readGlass()).toEqual(GLASS_DEFAULTS);
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('disabled'); } });
    expect(readGlass()).toEqual(GLASS_DEFAULTS);
  });

  it('supports the WebKit prefix and disables blur when unavailable or set to zero', () => {
    const { dataset, css } = material();
    applyGlass(GLASS_DEFAULTS);
    expect(dataset).toEqual({ glass: 'on', glassBlur: 'on' });
    expect(css['--glass-blur']).toBe('12px');
    applyGlass({ ...GLASS_DEFAULTS, blur: 0 });
    expect(dataset.glassBlur).toBe('off');
    const fallback = material(false, false);
    applyGlass(GLASS_DEFAULTS);
    expect(fallback.dataset).toEqual({ glass: 'on', glassBlur: 'off' });
  });

  it('uses solid panels when reduced transparency is requested', () => {
    const { dataset, css } = material(true);
    applyGlass(GLASS_DEFAULTS);
    expect(dataset).toEqual({ glass: 'off', glassBlur: 'off' });
    expect(css).toEqual({ '--glass-opacity': '1', '--glass-blur': '0px' });
  });

  it('updates CSS immediately but batches slider writes', () => {
    vi.useFakeTimers();
    const { css } = material();
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { setItem });
    const last = { ...GLASS_DEFAULTS, opacity: 0.72 };
    setGlass(GLASS_DEFAULTS);
    setGlass(last);
    expect(css['--glass-opacity']).toBe('0.72');
    expect(setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(160);
    expect(setItem).toHaveBeenCalledOnce();
    expect(setItem).toHaveBeenCalledWith(GLASS_STORAGE_KEY, JSON.stringify(last));
  });
});
