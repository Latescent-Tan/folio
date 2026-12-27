export const GLASS_STORAGE_KEY = 'folio.ui.liquidGlass';
export const GLASS_DEFAULTS = { enabled: true, opacity: 0.78, blur: 12 };
export type GlassSettings = typeof GLASS_DEFAULTS;

function clamp(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
}

export function normalizeGlass(value: unknown): GlassSettings {
  const saved = (value || {}) as Partial<GlassSettings>;
  return {
    enabled: typeof saved.enabled === 'boolean' ? saved.enabled : GLASS_DEFAULTS.enabled,
    opacity: Math.round(clamp(saved.opacity, GLASS_DEFAULTS.opacity, 0.45, 0.95) * 100) / 100,
    blur: Math.round(clamp(saved.blur, GLASS_DEFAULTS.blur, 0, 20)),
  };
}

export function readGlass(): GlassSettings {
  try {
    return normalizeGlass(JSON.parse(localStorage.getItem(GLASS_STORAGE_KEY) || 'null'));
  } catch {
    return { ...GLASS_DEFAULTS };
  }
}

export const reducedTransparency = '(prefers-reduced-transparency: reduce)';

export function supportsGlassBlur() {
  return typeof CSS !== 'undefined' && (
    CSS.supports('backdrop-filter', 'blur(1px)') ||
    CSS.supports('-webkit-backdrop-filter', 'blur(1px)')
  );
}

export function applyGlass(settings: GlassSettings) {
  const root = document.documentElement;
  const on = settings.enabled && !window.matchMedia?.(reducedTransparency).matches;
  root.dataset.glass = on ? 'on' : 'off';
  root.style.setProperty('--glass-opacity', on ? String(settings.opacity) : '1');
  root.style.setProperty('--glass-blur', on ? settings.blur + 'px' : '0px');
  root.dataset.glassBlur = on && settings.blur > 0 && supportsGlassBlur() ? 'on' : 'off';
}

// Set the material before the splash exits. Sliders only update the root variables,
// so dragging them never re-renders the document workspace or its canvases.
let current: GlassSettings;
let scheduled: number | undefined;

function flush() {
  if (scheduled === undefined) return;
  window.clearTimeout(scheduled);
  scheduled = undefined;
  try {
    localStorage.setItem(GLASS_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Settings still work in memory with storage disabled.
  }
}

export function setGlass(settings: GlassSettings) {
  current = normalizeGlass(settings);
  applyGlass(current);
  window.clearTimeout(scheduled);
  scheduled = window.setTimeout(flush, 150);
}

export function currentGlass() {
  return current ?? readGlass();
}

export function initGlass() {
  current = readGlass();
  applyGlass(current);
  const media = window.matchMedia?.(reducedTransparency);
  const sync = () => applyGlass(current);
  if (media?.addEventListener) media.addEventListener('change', sync);
  else media?.addListener(sync);
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush();
  });
}
