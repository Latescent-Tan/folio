import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export type LayoutMode = 'phone' | 'tablet-portrait' | 'landscape-wide';

export interface ViewportLayoutState {
  width: number;
  height: number;
  layoutMode: LayoutMode;
  isLandscapeWide: boolean;
  isTabletPortrait: boolean;
  isPhone: boolean;
}

/**
 * 根据视口宽高实时计算三档形态：
 * - landscape-wide：横屏宽屏（width > height && width >= 900），启用左侧可收起侧边栏 + 双栏/分屏生产力布局
 * - tablet-portrait：平板竖屏（width >= 640 && height >= width），启用居中限宽底栏 + 单栏/2列舒展排版
 * - phone：手机竖屏或紧凑小窗
 */
export function computeLayoutMode(width: number, height: number): LayoutMode {
  if (width > height && width >= 900) return 'landscape-wide';
  if (width >= 640 && height >= width) return 'tablet-portrait';
  return 'phone';
}

function readViewportSize(): { width: number; height: number } {
  if (typeof window === 'undefined') {
    return { width: 1280, height: 800 };
  }
  return {
    width: window.innerWidth || document.documentElement.clientWidth || 390,
    height: window.innerHeight || document.documentElement.clientHeight || 844,
  };
}

const DEFAULT_STATE: ViewportLayoutState = {
  width: 1280,
  height: 800,
  layoutMode: 'landscape-wide',
  isLandscapeWide: true,
  isTabletPortrait: false,
  isPhone: false,
};

const ViewportLayoutContext = createContext<ViewportLayoutState>(DEFAULT_STATE);

export function ViewportLayoutProvider({ children }: { children: ReactNode }) {
  const [size, setSize] = useState<{ width: number; height: number }>(() => readViewportSize());

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    let rafId: number | null = null;
    const sync = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        const next = readViewportSize();
        setSize((prev) =>
          prev.width === next.width && prev.height === next.height ? prev : next,
        );
      });
    };
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', sync);
    return () => {
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', sync);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, []);

  const value = useMemo<ViewportLayoutState>(() => {
    const layoutMode = computeLayoutMode(size.width, size.height);
    return {
      width: size.width,
      height: size.height,
      layoutMode,
      isLandscapeWide: layoutMode === 'landscape-wide',
      isTabletPortrait: layoutMode === 'tablet-portrait',
      isPhone: layoutMode === 'phone',
    };
  }, [size.width, size.height]);

  return createElement(ViewportLayoutContext.Provider, { value }, children);
}

export function useViewportLayout(): ViewportLayoutState {
  return useContext(ViewportLayoutContext);
}
