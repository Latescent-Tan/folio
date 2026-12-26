import { db } from '../../../db/database';

export interface PresetColorItem {
  hex: string;
  name: string;
}

export interface PresetColorGroup {
  id: 'classic' | 'vivid' | 'morandi' | 'pastel';
  labelKey: 'color.groupClassic' | 'color.groupVivid' | 'color.groupMorandi' | 'color.groupPastel';
  colors: PresetColorItem[];
}

export const MAX_SAVED_COLORS = 10;

const STORAGE_SAVED_COLORS = 'folio_saved_colors_v1';
const STORAGE_LAST_PEN_COLOR = 'folio_last_pen_color_v1';
const STORAGE_LAST_HI_COLOR = 'folio_last_highlighter_color_v1';

const DB_KEY_SAVED_COLORS = 'customSavedColors';
const DB_KEY_LAST_PEN_COLOR = 'lastPenColor';
const DB_KEY_LAST_HI_COLOR = 'lastHighlighterColor';

/**
 * 精选 32 色常用色板（4 行 × 8 列，兼顾日常钢笔书写与荧光笔重点标注）
 */
export const PRESET_COLOR_GROUPS: PresetColorGroup[] = [
  {
    id: 'classic',
    labelKey: 'color.groupClassic',
    colors: [
      { hex: '#111111', name: '纯黑' },
      { hex: '#374151', name: '炭灰' },
      { hex: '#6B7280', name: '石墨灰' },
      { hex: '#D1D5DB', name: '浅银灰' },
      { hex: '#FFFFFF', name: '纯白' },
      { hex: '#1E3A5F', name: '藏青墨蓝' },
      { hex: '#1D4ED8', name: '经典钢笔蓝' },
      { hex: '#C83E37', name: '批改朱红' },
    ],
  },
  {
    id: 'vivid',
    labelKey: 'color.groupVivid',
    colors: [
      { hex: '#DC2626', name: '正红' },
      { hex: '#F97316', name: '活力橙' },
      { hex: '#F59E0B', name: '琥珀黄' },
      { hex: '#16A34A', name: '翠绿' },
      { hex: '#0D9488', name: '青碧' },
      { hex: '#0284C7', name: '天蓝' },
      { hex: '#6366F1', name: '靛紫' },
      { hex: '#DB2777', name: '玫红' },
    ],
  },
  {
    id: 'morandi',
    labelKey: 'color.groupMorandi',
    colors: [
      { hex: '#D48A92', name: '豆沙粉' },
      { hex: '#B57249', name: '焦糖棕' },
      { hex: '#C8A94B', name: '芥末黄' },
      { hex: '#7C9A82', name: '鼠尾草绿' },
      { hex: '#6C8EAD', name: '雾霾蓝' },
      { hex: '#9B86B8', name: '香芋紫' },
      { hex: '#6F5347', name: '可可褐' },
      { hex: '#9A8C82', name: '暖灰褐' },
    ],
  },
  {
    id: 'pastel',
    labelKey: 'color.groupPastel',
    colors: [
      { hex: '#F9A8D4', name: '樱花粉' },
      { hex: '#FDBA74', name: '蜜桃橙' },
      { hex: '#FDE047', name: '柠檬黄' },
      { hex: '#86EFAC', name: '薄荷绿' },
      { hex: '#93C5FD', name: '冰川蓝' },
      { hex: '#D8B4FE', name: '淡丁香' },
      { hex: '#FEF08A', name: '杏仁黄' },
      { hex: '#99F6E4', name: '水鸭浅青' },
    ],
  },
];

export const PRESET_32_COLORS: string[] = PRESET_COLOR_GROUPS.reduce<string[]>(
  (acc, group) => {
    for (const item of group.colors) acc.push(item.hex);
    return acc;
  },
  [],
);

export const QUICK_INK_COLORS: string[] = [
  '#111111',
  '#1D4ED8',
  '#C83E37',
  '#16A34A',
  '#6366F1',
];

export const QUICK_HIGHLIGHTER_COLORS: string[] = [
  '#FDE047',
  '#86EFAC',
  '#93C5FD',
  '#F9A8D4',
  '#FDBA74',
];

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface HsvColor {
  h: number; // 0..360
  s: number; // 0..100
  v: number; // 0..100
}

/**
 * 归一化 HEX 色值：兼容 #RGB / RGB / #RRGGBB / RRGGBB，统一返回大写 #RRGGBB。
 * 非法输入返回 null（绝不抛异常）。
 */
export function normalizeHex(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const r = cleaned[0];
    const g = cleaned[1];
    const b = cleaned[2];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`;
  }
  return null;
}

export function hexToRgb(hex: string): RgbColor {
  const norm = normalizeHex(hex) ?? '#111111';
  const num = parseInt(norm.slice(1), 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (n: number) =>
    Math.max(0, Math.min(255, Math.round(Number.isFinite(n) ? n : 0)))
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`.toUpperCase();
}

export function rgbToHsv(r: number, g: number, b: number): HsvColor {
  const rn = Math.max(0, Math.min(255, r)) / 255;
  const gn = Math.max(0, Math.min(255, g)) / 255;
  const bn = Math.max(0, Math.min(255, b)) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let h = 0;
  if (delta > 1e-6) {
    if (max === rn) {
      h = 60 * (((gn - bn) / delta) % 6);
    } else if (max === gn) {
      h = 60 * ((bn - rn) / delta + 2);
    } else {
      h = 60 * ((rn - gn) / delta + 4);
    }
    if (h < 0) h += 360;
  }
  const s = max < 1e-6 ? 0 : (delta / max) * 100;
  const v = max * 100;
  return {
    h: Math.round(h),
    s: Math.round(s),
    v: Math.round(v),
  };
}

export function hsvToRgb(h: number, s: number, v: number): RgbColor {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const vn = Math.max(0, Math.min(100, v)) / 100;
  const c = vn * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = vn - c;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hn < 60) {
    r1 = c;
    g1 = x;
  } else if (hn < 120) {
    r1 = x;
    g1 = c;
  } else if (hn < 180) {
    g1 = c;
    b1 = x;
  } else if (hn < 240) {
    g1 = x;
    b1 = c;
  } else if (hn < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }

  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

export function hexToHsv(hex: string): HsvColor {
  const { r, g, b } = hexToRgb(hex);
  return rgbToHsv(r, g, b);
}

export function hsvToHex(h: number, s: number, v: number): string {
  const { r, g, b } = hsvToRgb(h, s, v);
  return rgbToHex(r, g, b);
}

export function getColorLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

export function getSwatchCheckColor(hex: string): '#1F1F1F' | '#FFFFFF' {
  return getColorLuminance(hex) > 0.62 ? '#1F1F1F' : '#FFFFFF';
}

export function needsLightModeBorder(hex: string): boolean {
  return getColorLuminance(hex) > 0.84;
}

export function needsDarkModeBorder(hex: string): boolean {
  return getColorLuminance(hex) < 0.16;
}

function safeGetStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSetStorage(key: string, val: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, val);
  } catch {
    // 忽略无痕模式或配额异常
  }
}

export function loadSavedColors(): string[] {
  const raw = safeGetStorage(STORAGE_SAVED_COLORS);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique: string[] = [];
    for (const item of parsed) {
      const norm = normalizeHex(String(item));
      if (norm && !unique.includes(norm)) unique.push(norm);
      if (unique.length >= MAX_SAVED_COLORS) break;
    }
    return unique;
  } catch {
    return [];
  }
}

export function addSavedColor(list: string[], hex: string): string[] {
  const norm = normalizeHex(hex);
  if (!norm) return list;
  const next = [norm, ...list.filter((c) => normalizeHex(c) !== norm)];
  return next.slice(0, MAX_SAVED_COLORS);
}

export function removeSavedColor(list: string[], hex: string): string[] {
  const norm = normalizeHex(hex);
  if (!norm) return list;
  return list.filter((c) => normalizeHex(c) !== norm);
}

export function persistSavedColors(list: string[]): void {
  const clean = list
    .map((c) => normalizeHex(c))
    .filter((c): c is string => Boolean(c))
    .slice(0, MAX_SAVED_COLORS);
  safeSetStorage(STORAGE_SAVED_COLORS, JSON.stringify(clean));
  void db.appSettings
    .put({ key: DB_KEY_SAVED_COLORS, value: clean })
    .catch(() => {});
}

export async function hydrateSavedColorsFromDb(): Promise<string[]> {
  try {
    const row = await db.appSettings.get(DB_KEY_SAVED_COLORS);
    if (row && Array.isArray(row.value)) {
      const clean: string[] = [];
      for (const item of row.value) {
        const norm = normalizeHex(String(item));
        if (norm && !clean.includes(norm)) clean.push(norm);
        if (clean.length >= MAX_SAVED_COLORS) break;
      }
      safeSetStorage(STORAGE_SAVED_COLORS, JSON.stringify(clean));
      return clean;
    }
  } catch {
    // 忽略
  }
  return loadSavedColors();
}

export function loadLastBrushColor(kind: 'pen' | 'highlighter'): string {
  const key = kind === 'highlighter' ? STORAGE_LAST_HI_COLOR : STORAGE_LAST_PEN_COLOR;
  const fallback = kind === 'highlighter' ? '#FDE047' : '#111111';
  return normalizeHex(safeGetStorage(key) ?? '') ?? fallback;
}

export function persistLastBrushColor(kind: 'pen' | 'highlighter', hex: string): void {
  const norm = normalizeHex(hex);
  if (!norm) return;
  const lsKey = kind === 'highlighter' ? STORAGE_LAST_HI_COLOR : STORAGE_LAST_PEN_COLOR;
  const dbKey = kind === 'highlighter' ? DB_KEY_LAST_HI_COLOR : DB_KEY_LAST_PEN_COLOR;
  safeSetStorage(lsKey, norm);
  void db.appSettings.put({ key: dbKey, value: norm }).catch(() => {});
}
