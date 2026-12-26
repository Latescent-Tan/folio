import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  THEME_BG_COLORS,
  THEME_STORAGE_KEY,
  isValidThemeMode,
  resolveTheme,
} from '../index';

describe('三档外观主题引擎（跟随系统 / 浅色 / 深色）', () => {
  it('校验合法主题值并拒绝非法值', () => {
    expect(isValidThemeMode('system')).toBe(true);
    expect(isValidThemeMode('light')).toBe(true);
    expect(isValidThemeMode('dark')).toBe(true);
    expect(isValidThemeMode('sepia')).toBe(false);
    expect(isValidThemeMode('')).toBe(false);
    expect(isValidThemeMode(null)).toBe(false);
  });

  it('resolveTheme 正确处理三档模式与系统偏好', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('冷启动防闪屏主题底色与存储键符合 Folio 规范', () => {
    expect(THEME_STORAGE_KEY).toBe('folio_theme');
    expect(THEME_BG_COLORS.light).toBe('#FFFFFF');
    expect(THEME_BG_COLORS.dark).toBe('#131314');
  });
});

describe('Folio 旗舰级 512×512 图标与 2.0s 开屏动画 ID 隔离', () => {
  it('index.html 与 FolioLogo.tsx / icon.svg 均使用 512×512 且 <defs> ID 严格隔离', () => {
    const root = process.cwd();
    const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf-8');
    const logoTsx = fs.readFileSync(path.join(root, 'src/components/FolioLogo.tsx'), 'utf-8');
    const faviconSvg = fs.readFileSync(path.join(root, 'public/icon.svg'), 'utf-8');

    expect(indexHtml).toContain('viewBox="0 0 512 512"');
    expect(indexHtml).toContain('shape-rendering="geometricPrecision"');
    expect(indexHtml).toContain('folio-logo-seq 2000ms');
    expect(indexHtml).toContain('id="folio-splash-front-base"');

    expect(logoTsx).toContain('viewBox="0 0 512 512"');
    expect(logoTsx).toContain("variant?: 'full' | 'compact'");
    expect(logoTsx).toContain('idPrefix?: string');
    expect(logoTsx).not.toContain('folio-splash-');

    expect(faviconSvg).toContain('viewBox="0 0 512 512"');
    expect(faviconSvg).toContain('id="folio-fav-front"');
    expect(faviconSvg).not.toContain('folio-splash-');
  });
});
