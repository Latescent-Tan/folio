import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { db } from '../db/database';

export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'folio_theme';
const LEGACY_THEME_STORAGE_KEY = 'studyworkbench_theme';

export const THEME_BG_COLORS: Record<ResolvedTheme, string> = {
  light: '#FFFFFF',
  dark: '#131314',
};

interface SystemBarsPlugin {
  setStyle(options: { dark: boolean; color: string }): Promise<void>;
}

const SystemBars = registerPlugin<SystemBarsPlugin>('SystemBars');

export function isValidThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return Boolean(window.matchMedia('(prefers-color-scheme: dark)').matches);
}

export function readInitialThemeMode(): ThemeMode {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw =
      window.localStorage.getItem(THEME_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
    if (isValidThemeMode(raw)) return raw;
  } catch {
    // 忽略无痕模式或受限存储异常
  }
  return 'system';
}

export function resolveTheme(mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return systemPrefersDark ? 'dark' : 'light';
}

export function applyThemeToDocument(mode: ThemeMode, resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  const isDark = resolved === 'dark';
  const bgColor = THEME_BG_COLORS[resolved];
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.dataset.themeMode = mode;
  root.style.colorScheme = resolved;
  root.style.backgroundColor = bgColor;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', bgColor);
}

export async function syncNativeSystemBars(resolved: ResolvedTheme): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await SystemBars.setStyle({
      dark: resolved === 'dark',
      color: THEME_BG_COLORS[resolved],
    });
  } catch {
    // 忽略非支持环境或插件未就绪
  }
}

interface ThemeContextValue {
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  isDark: boolean;
  setThemeMode: (next: ThemeMode) => void;
  toggleQuickTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  themeMode: 'system',
  resolvedTheme: 'light',
  isDark: false,
  setThemeMode: () => {},
  toggleQuickTheme: () => {},
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [themeMode, setThemeModeState] = useState<ThemeMode>(() => readInitialThemeMode());
  const [systemDark, setSystemDark] = useState<boolean>(() => getSystemPrefersDark());

  const resolvedTheme = resolveTheme(themeMode, systemDark);

  // 监听系统浅色/深色变化
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => {
      setSystemDark(Boolean(event.matches));
    };
    setSystemDark(Boolean(mq.matches));
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    if (typeof mq.addListener === 'function') {
      mq.addListener(onChange);
      return () => mq.removeListener(onChange);
    }
    return undefined;
  }, []);

  // 应用到 DOM 并同步安卓原生状态栏/导航栏
  useEffect(() => {
    applyThemeToDocument(themeMode, resolvedTheme);
    void syncNativeSystemBars(resolvedTheme);
  }, [themeMode, resolvedTheme]);

  // 异步从 IndexedDB 恢复（当 localStorage 被清理时兜底）
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const row = await db.appSettings.get('appTheme');
        if (!cancelled && isValidThemeMode(row?.value)) {
          setThemeModeState(row.value);
          try {
            window.localStorage.setItem(THEME_STORAGE_KEY, row.value);
          } catch {
            // 忽略
          }
        }
      } catch {
        // 测试或无 DB 环境跳过
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const setThemeMode = useCallback((next: ThemeMode) => {
    setThemeModeState(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // 忽略
    }
    void db.appSettings.put({ key: 'appTheme', value: next }).catch(() => {});
  }, []);

  const toggleQuickTheme = useCallback(() => {
    const next: ThemeMode = resolvedTheme === 'dark' ? 'light' : 'dark';
    setThemeMode(next);
  }, [resolvedTheme, setThemeMode]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      themeMode,
      resolvedTheme,
      isDark: resolvedTheme === 'dark',
      setThemeMode,
      toggleQuickTheme,
    }),
    [themeMode, resolvedTheme, setThemeMode, toggleQuickTheme],
  );

  return createElement(ThemeContext.Provider, { value }, children);
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
