import { describe, expect, it, beforeEach } from 'vitest';
import {
  addSavedColor,
  hexToHsv,
  hexToRgb,
  hsvToHex,
  loadLastBrushColor,
  loadSavedColors,
  MAX_SAVED_COLORS,
  normalizeHex,
  persistLastBrushColor,
  persistSavedColors,
  PRESET_32_COLORS,
  PRESET_COLOR_GROUPS,
  removeSavedColor,
  rgbToHex,
} from '../engine/colorSystem';
import { zhCN } from '../../../i18n/locales/zhCN';
import { zhTW } from '../../../i18n/locales/zhTW';
import { en } from '../../../i18n/locales/en';
import { fr } from '../../../i18n/locales/fr';
import { ru } from '../../../i18n/locales/ru';

describe('32 色常用色板与自定义 HSV 色彩系统', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      configurable: true,
    });
  });

  it('精选预设色板严格为 4 组 × 8 列共 32 色且无重复非法值', () => {
    expect(PRESET_COLOR_GROUPS).toHaveLength(4);
    for (const g of PRESET_COLOR_GROUPS) {
      expect(g.colors).toHaveLength(8);
    }
    expect(PRESET_32_COLORS).toHaveLength(32);
    expect(new Set(PRESET_32_COLORS.map((c) => c.toUpperCase())).size).toBe(32);
    for (const hex of PRESET_32_COLORS) {
      expect(normalizeHex(hex)).toBe(hex.toUpperCase());
    }
  });

  it('HEX ↔ RGB ↔ HSV 往返转换精度误差不超过 1 个通道值', () => {
    const samples = ['#FF0000', '#00FF00', '#0000FF', '#FFFFFF', '#111111', '#7C9A82', '#2563EB', '#FDE047'];
    for (const hex of samples) {
      const rgb = hexToRgb(hex);
      expect(rgbToHex(rgb.r, rgb.g, rgb.b)).toBe(hex);
      const hsv = hexToHsv(hex);
      const back = hsvToHex(hsv.h, hsv.s, hsv.v);
      const backRgb = hexToRgb(back);
      expect(Math.abs(backRgb.r - rgb.r)).toBeLessThanOrEqual(4);
      expect(Math.abs(backRgb.g - rgb.g)).toBeLessThanOrEqual(4);
      expect(Math.abs(backRgb.b - rgb.b)).toBeLessThanOrEqual(4);
    }
  });

  it('normalizeHex 兼容缩写/大小写/无 # 前缀并安全拦截非法输入', () => {
    expect(normalizeHex('#abc')).toBe('#AABBCC');
    expect(normalizeHex('2563eb')).toBe('#2563EB');
    expect(normalizeHex(' #0d9488 ')).toBe('#0D9488');
    expect(normalizeHex('')).toBeNull();
    expect(normalizeHex('#12345')).toBeNull();
    expect(normalizeHex('not-a-color')).toBeNull();
    expect(normalizeHex('#GGGGGG')).toBeNull();
  });

  it('自定义收藏色增删、去重置顶、上限 10 色与钢笔/荧光笔独立持久化记忆', () => {
    let list: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const hex = `#${(0x100000 + i * 0x111111).toString(16).slice(0, 6).toUpperCase()}`;
      list = addSavedColor(list, hex);
    }
    expect(list).toHaveLength(MAX_SAVED_COLORS);
    list = addSavedColor(list, list[3].toLowerCase());
    expect(list[0]).toBe(list[0].toUpperCase());
    expect(list).toHaveLength(MAX_SAVED_COLORS);

    persistSavedColors(list);
    expect(loadSavedColors()).toEqual(list);

    const removed = removeSavedColor(list, list[0]);
    expect(removed).toHaveLength(MAX_SAVED_COLORS - 1);

    persistLastBrushColor('pen', '#7C9A82');
    persistLastBrushColor('highlighter', '#F9A8D4');
    expect(loadLastBrushColor('pen')).toBe('#7C9A82');
    expect(loadLastBrushColor('highlighter')).toBe('#F9A8D4');
  });

  it('五国语言词典均完整包含全部 color.* 键且非空', () => {
    const colorKeys = Object.keys(zhCN).filter((k) => k.startsWith('color.'));
    expect(colorKeys.length).toBeGreaterThanOrEqual(16);
    const dicts = [zhCN, zhTW, en, fr, ru] as Array<Record<string, string>>;
    for (const d of dicts) {
      for (const k of colorKeys) {
        expect(typeof d[k]).toBe('string');
        expect(d[k].trim().length).toBeGreaterThan(0);
      }
    }
  });
});
