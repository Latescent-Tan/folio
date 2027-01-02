import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import {
  BookOpen,
  Camera,
  FilePenLine,
  LayoutGrid,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
} from 'lucide-react';
import { db, ensureDefaultConfigs } from './db/database';
import type { NavTabId, SlotId, VaultJumpTarget } from './db/types';
import {
  formatCurrency,
  getSlotCycleUsage,
  supportsActiveBalanceQuery,
} from './services/ai/balance';
import type { ClassifiedAiError } from './services/ai/errorGuard';
import {
  BalanceWarningBanner,
  type BalanceBannerItem,
} from './components/BalanceWarningBanner';
import { BillingAlertModal } from './components/BillingAlertModal';
import { FolioLogo } from './components/FolioLogo';
import { ImageLightbox } from './components/ImageLightbox';
import { OfflineUpdateNotice } from './components/OfflineUpdateNotice';
import { SnapSolvePage } from './features/snap-solve/SnapSolvePage';
import { VaultPage } from './features/vault/VaultPage';
import { PdfStudioPage } from './features/pdf-studio/PdfStudioPage';
import { VoiceStudioPage } from './features/voice-studio/VoiceStudioPage';
import { InsightsPage } from './features/insights/InsightsPage';
import { MorePage, type MoreSubView } from './features/more/MorePage';
import {
  consumeGoogleOAuthCallbackIfPresent,
  handleGoogleOAuthCallbackUrl,
} from './services/sync/providers/googleDriveProvider';
import { migrateLegacyWebDavPasswordIfPresent } from './services/sync/webdavCredentialStore';
import { dispatchBackHandlers, registerBackHandler } from './platform/backHandler';
import { useViewportLayout } from './hooks/useViewportLayout';
import { useDockDrag } from './hooks/useDockDrag';
import { useDailySnapshotScheduler } from './hooks/useDailySnapshotScheduler';
import { LiquidOptics } from './components/LiquidOptics';
import { DockSymbol } from './components/DockSymbol';
import { useI18n, type TranslationKey } from './i18n';

const SIDEBAR_COLLAPSED_KEY = 'folio_sidebar_collapsed';

function illuminateGlass(event: PointerEvent<HTMLDivElement>) {
  if (!event.isPrimary || event.target instanceof HTMLCanvasElement ||
    document.documentElement.dataset.glass !== 'on') return;
  const surface = (event.target as Element).closest<HTMLElement>('.folio-interactive-glass');
  if (!surface) return;
  const bounds = surface.getBoundingClientRect();
  surface.style.setProperty('--touch-x', event.clientX - bounds.left + 'px');
  surface.style.setProperty('--touch-y', event.clientY - bounds.top + 'px');
}

function readInitialSidebarCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

type PrimaryTabId = 'snap' | 'pdf' | 'insights' | 'voice' | 'vault' | 'more';

interface NavItem {
  id: PrimaryTabId;
  labelKey: TranslationKey;
  shortLabelKey: TranslationKey;
  icon: typeof Camera;
}

/**
 * 统一导航顺序（手机底部 6 格 & 桌面/平板左侧栏完全对齐）：
 * 拍题 | 文档 | 福至心灵 | 语音 | 错题库 | 更多
 */
const CORE_NAV_ITEMS: NavItem[] = [
  { id: 'snap', labelKey: 'nav.snap', shortLabelKey: 'nav.snap.short', icon: Camera },
  { id: 'pdf', labelKey: 'nav.pdf', shortLabelKey: 'nav.pdf.short', icon: FilePenLine },
  { id: 'insights', labelKey: 'nav.insights', shortLabelKey: 'nav.insights.short', icon: Sparkles },
  { id: 'voice', labelKey: 'nav.voice', shortLabelKey: 'nav.voice.short', icon: Mic },
  { id: 'vault', labelKey: 'nav.vault', shortLabelKey: 'nav.vault.short', icon: BookOpen },
];

const MORE_NAV_ITEM: NavItem = {
  id: 'more',
  labelKey: 'nav.more',
  shortLabelKey: 'nav.more.short',
  icon: LayoutGrid,
};

const SLOT_TITLE_KEYS: Record<SlotId, TranslationKey> = {
  vision: 'settings.slot.vision.title',
  review: 'settings.slot.review.title',
  transcribe: 'settings.slot.transcribe.title',
  fallback: 'settings.slot.fallback.title',
};

const ALL_BOTTOM_NAV_ITEMS: NavItem[] = [...CORE_NAV_ITEMS, MORE_NAV_ITEM];

export function App() {
  const { t } = useI18n();
  const { layoutMode, isLandscapeWide, isTabletPortrait } = useViewportLayout();
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<PrimaryTabId>('snap');
  const [moreSubView, setMoreSubView] = useState<MoreSubView>('home');
  // 全站页面切页保活：首次访问懒加载挂载，切走后通过 CSS hidden 保持存活不卸载
  const [mountedTabs, setMountedTabs] = useState<PrimaryTabId[]>(['snap']);
  const tabScrollMapRef = useRef<Partial<Record<PrimaryTabId, number>>>({});
  const tabScrollContainerRefs = useRef<Partial<Record<PrimaryTabId, HTMLDivElement | null>>>({});
  const [settingsTargetSlot, setSettingsTargetSlot] = useState<SlotId>('vision');
  const [usingFallbackForSolve, setUsingFallbackForSolve] = useState(false);
  // 横屏侧边栏收起偏好（持久化到 localStorage）+ 打开文档沉浸自动收起联动
  const [userSidebarCollapsed, setUserSidebarCollapsed] = useState<boolean>(() =>
    readInitialSidebarCollapsed(),
  );
  const [isDocOpened, setIsDocOpened] = useState(false);
  const [docSidebarOverride, setDocSidebarOverride] = useState<boolean | null>(null);

  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [billingAlert, setBillingAlert] = useState<{
    error: ClassifiedAiError;
    simulated: boolean;
  } | null>(null);
  const [simulatedBanners, setSimulatedBanners] = useState<BalanceBannerItem[]>([]);
  const [realBanners, setRealBanners] = useState<BalanceBannerItem[]>([]);
  const [usageRefreshTick, setUsageRefreshTick] = useState(0);
  const [vaultJumpTarget, setVaultJumpTarget] = useState<VaultJumpTarget | null>(null);
  const [oauthFeedback, setOauthFeedback] = useState<{ ok?: boolean; message?: string } | null>(null);
  const [exitToast, setExitToast] = useState(false);
  const lastBackPressRef = useRef(0);
  const activeTabRef = useRef<PrimaryTabId>('snap');
  const {
    autoSnapshotFailed,
    retry: retryDailySnapshot,
    dismissError: dismissSnapshotError,
  } = useDailySnapshotScheduler(ready);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  const navigateTo = useCallback((tab: NavTabId) => {
    let targetPrimary: PrimaryTabId;
    if (tab === 'settings') {
      targetPrimary = 'more';
      setMoreSubView('api');
    } else if (tab === 'sync') {
      targetPrimary = 'more';
      setMoreSubView('sync');
    } else {
      targetPrimary = tab;
      if (tab === 'more') setMoreSubView('home');
    }

    const prevTab = activeTabRef.current;
    if (prevTab !== targetPrimary) {
      const prevEl = tabScrollContainerRefs.current[prevTab];
      if (prevEl) {
        tabScrollMapRef.current[prevTab] = prevEl.scrollTop;
      }
    }
    setMountedTabs((prev) => (prev.includes(targetPrimary) ? prev : [...prev, targetPrimary]));
    setActiveTab(targetPrimary);
  }, []);

  // 切页后恢复各保活页面独立的纵向滚动位置（display:none 切换会重置浏览器内部 scrollTop）
  useEffect(() => {
    const el = tabScrollContainerRefs.current[activeTab];
    if (!el) return undefined;
    const savedTop = tabScrollMapRef.current[activeTab] ?? 0;
    const rafId = window.requestAnimationFrame(() => {
      el.scrollTop = savedTop;
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [activeTab]);

  useEffect(() => {
    void ensureDefaultConfigs().then(async () => {
      // 应用启动即幂等迁移旧版明文 WebDAV 密码（原子事务仅清除 webdav.password，不覆盖并发 OAuth）
      await migrateLegacyWebDavPasswordIfPresent();
      const cb = await consumeGoogleOAuthCallbackIfPresent();
      if (cb.handled) {
        setOauthFeedback({ ok: cb.ok, message: cb.message });
        setMountedTabs((prev) => (prev.includes('more') ? prev : [...prev, 'more']));
        setMoreSubView('sync');
        setActiveTab('more');
      }
      setReady(true);
      (window as { __signalFolioAppReady?: () => void }).__signalFolioAppReady?.();
    });
  }, []);

  useEffect(() => {
    if (!lightboxSrc) return undefined;
    return registerBackHandler(() => {
      setLightboxSrc(null);
      return true;
    });
  }, [lightboxSrc]);

  useEffect(() => {
    if (!billingAlert) return undefined;
    return registerBackHandler(() => {
      setBillingAlert(null);
      return true;
    });
  }, [billingAlert]);

  // 安卓原生：Custom URL Scheme OAuth 回跳 + 系统返回键/侧滑手势优化
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return undefined;
    const urlHandlePromise = CapApp.addListener('appUrlOpen', (event) => {
      if (!event.url) return;
      void (async () => {
        const res = await handleGoogleOAuthCallbackUrl(event.url);
        if (res.handled) {
          try {
            await Browser.close();
          } catch {
            // 忽略浏览器已关闭
          }
          setOauthFeedback({ ok: res.ok, message: res.message });
          setMountedTabs((prev) => (prev.includes('more') ? prev : [...prev, 'more']));
          setMoreSubView('sync');
          setActiveTab('more');
        }
      })();
    });

    const backHandlePromise = CapApp.addListener('backButton', () => {
      if (dispatchBackHandlers()) return;
      if (activeTabRef.current !== 'snap') {
        navigateTo('snap');
        return;
      }
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        void CapApp.exitApp();
      } else {
        lastBackPressRef.current = now;
        setExitToast(true);
        window.setTimeout(() => setExitToast(false), 2000);
      }
    });

    return () => {
      void urlHandlePromise.then((h) => h.remove());
      void backHandlePromise.then((h) => h.remove());
    };
  }, [navigateTo]);

  const mistakes = useLiveQuery(
    async () => {
      const all = await db.mistakes.orderBy('createdAt').reverse().toArray();
      return all.filter((m) => !m.deletedAt);
    },
    [],
    [],
  );
  const notes = useLiveQuery(
    async () => {
      const all = await db.notes.orderBy('updatedAt').reverse().toArray();
      return all.filter((n) => !n.deletedAt);
    },
    [],
    [],
  );
  const slotConfigs = useLiveQuery(() => db.slotConfigs.toArray(), [], []);

  const visionConfig = useMemo(
    () => slotConfigs.find((c) => c.slotId === 'vision'),
    [slotConfigs],
  );
  const reviewConfig = useMemo(
    () => slotConfigs.find((c) => c.slotId === 'review'),
    [slotConfigs],
  );
  const fallbackConfig = useMemo(
    () => slotConfigs.find((c) => c.slotId === 'fallback'),
    [slotConfigs],
  );

  const hasFallbackConfigured = Boolean(
    fallbackConfig?.apiKey.trim() && fallbackConfig?.model.trim(),
  );

  useEffect(() => {
    let cancelled = false;
    const compute = async () => {
      const next: BalanceBannerItem[] = [];
      for (const cfg of slotConfigs) {
        const title = SLOT_TITLE_KEYS[cfg.slotId] ? t(SLOT_TITLE_KEYS[cfg.slotId]) : cfg.slotId;
        if (supportsActiveBalanceQuery(cfg.presetId)) {
          if (cfg.lastKnownBalance && cfg.lastKnownBalance.amount < cfg.lowBalanceThreshold) {
            next.push({
              id: `real-low-${cfg.slotId}`,
              tier: 'active_low',
              slotTitle: title,
              text: t('common.bannerActiveLow', {
                balance: formatCurrency(cfg.lastKnownBalance.amount, cfg.lastKnownBalance.currency),
                threshold: formatCurrency(cfg.lowBalanceThreshold, cfg.lastKnownBalance.currency),
              }),
            });
          }
        } else {
          const summary = await getSlotCycleUsage(cfg);
          if (summary.reached80Percent) {
            const pct = Math.round(summary.ratio * 100);
            next.push({
              id: `real-80-${cfg.slotId}`,
              tier: 'estimate_80',
              slotTitle: title,
              text: t('common.bannerEstimate80', {
                spent: formatCurrency(summary.spent, summary.currency),
                limit: formatCurrency(summary.budgetLimit, summary.currency),
                pct,
              }),
            });
          }
        }
      }
      if (!cancelled) setRealBanners(next);
    };
    if (slotConfigs.length > 0) void compute();
    return () => {
      cancelled = true;
    };
  }, [slotConfigs, usageRefreshTick, t]);

  const combinedBanners = [...realBanners, ...simulatedBanners];

  const handleAiError = useCallback((error: ClassifiedAiError, simulated = false) => {
    if (error.kind === 'billing_exhausted') {
      setBillingAlert({ error, simulated });
    }
  }, []);

  const handleSwitchToFallback = () => {
    setBillingAlert(null);
    if (hasFallbackConfigured) {
      setUsingFallbackForSolve(true);
      navigateTo('snap');
    } else {
      setSettingsTargetSlot('fallback');
      navigateTo('settings');
    }
  };

  // 离开文档批注或关闭文档后，恢复用户原有的侧边栏收起偏好（必须在所有早返回之前调用 Hooks）
  useEffect(() => {
    if (!isDocOpened || activeTab !== 'pdf') {
      setDocSidebarOverride(null);
    }
  }, [isDocOpened, activeTab]);

  const inDocImmersiveLandscape = isLandscapeWide && activeTab === 'pdf' && isDocOpened;
  const effectiveSidebarCollapsed = inDocImmersiveLandscape
    ? (docSidebarOverride ?? true)
    : userSidebarCollapsed;

  const handleToggleSidebar = useCallback(() => {
    if (inDocImmersiveLandscape) {
      setDocSidebarOverride(!(docSidebarOverride ?? true));
      return;
    }
    setUserSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        // 忽略受限存储
      }
      return next;
    });
  }, [inDocImmersiveLandscape, docSidebarOverride]);

  const activeIndex = ALL_BOTTOM_NAV_ITEMS.findIndex(item => item.id === activeTab);
  const dockDrag = useDockDrag(activeIndex, ALL_BOTTOM_NAV_ITEMS.length,
    index => navigateTo(ALL_BOTTOM_NAV_ITEMS[index].id));

  if (!ready) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-[var(--surface-base)] text-sm text-[var(--text-secondary)]">
        <FolioLogo variant="full" idPrefix="folio-loading" className="h-12 w-12" />
        <span>{t('app.loading')}</span>
      </div>
    );
  }

  const renderSidebarNav = () => (
    <div className="flex h-full flex-col gap-3">
      <div className="min-w-0">
        <div
          className={`px-3 text-[11px] font-medium tracking-wide text-[var(--text-tertiary)] transition-opacity ${
            effectiveSidebarCollapsed ? 'h-0 overflow-hidden opacity-0' : 'mb-2 h-4 opacity-100'
          }`}
        >
          <span className="whitespace-nowrap">{t('nav.groupCore')}</span>
        </div>
        <nav className="space-y-1.5">
          {CORE_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const labelText = t(item.labelKey);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTo(item.id)}
                title={labelText}
                aria-label={labelText}
                aria-current={active ? 'page' : undefined}
                className={`flex h-11 w-full items-center overflow-hidden rounded-full text-left text-sm transition-colors active:scale-[0.97] ${
                  active
                    ? 'bg-[var(--nav-pill-bg)] font-semibold text-[var(--nav-pill-fg)]'
                    : 'font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span className="flex h-11 w-12 shrink-0 items-center justify-center">
                  <Icon
                    className="h-[19px] w-[19px] shrink-0"
                    strokeWidth={active ? 2.2 : 1.75}
                  />
                </span>
                <span
                  className={`folio-sidebar-label min-w-0 flex-1 pr-3 ${
                    effectiveSidebarCollapsed
                      ? 'folio-sidebar-label-closed'
                      : 'folio-sidebar-label-open'
                  }`}
                >
                  {labelText}
                </span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="mt-auto min-w-0">
        <div
          className={`px-3 text-[11px] font-medium tracking-wide text-[var(--text-tertiary)] transition-opacity ${
            effectiveSidebarCollapsed ? 'h-0 overflow-hidden opacity-0' : 'mb-2 h-4 opacity-100'
          }`}
        >
          <span className="whitespace-nowrap">{t('nav.groupMore')}</span>
        </div>
        <nav className="space-y-1">
          <button
            type="button"
            onClick={() => navigateTo('more')}
            title={t('nav.more')}
            aria-label={t('nav.more')}
            aria-current={activeTab === 'more' ? 'page' : undefined}
            className={`flex h-11 w-full items-center overflow-hidden rounded-full text-left text-sm transition-colors active:scale-[0.97] ${
              activeTab === 'more'
                ? 'bg-[var(--nav-pill-bg)] font-semibold text-[var(--nav-pill-fg)]'
                : 'font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span className="flex h-11 w-12 shrink-0 items-center justify-center">
              <LayoutGrid
                className="h-[19px] w-[19px] shrink-0"
                strokeWidth={activeTab === 'more' ? 2.2 : 1.75}
              />
            </span>
            <span
              className={`folio-sidebar-label min-w-0 flex-1 pr-3 ${
                effectiveSidebarCollapsed
                  ? 'folio-sidebar-label-closed'
                  : 'folio-sidebar-label-open'
              }`}
            >
              {t('nav.more')}
            </span>
          </button>
        </nav>
      </div>
    </div>
  );

  const pagePanelStyle: React.CSSProperties = {
    paddingTop:
      combinedBanners.length > 0 ? '14px' : 'calc(var(--safe-top) + 18px)',
    paddingBottom: isLandscapeWide ? 'calc(2rem + var(--safe-bottom))' : 'calc(2rem + var(--dock-overlap))',
    paddingLeft: isLandscapeWide ? undefined : 'calc(0.75rem + var(--safe-left))',
    paddingRight: isLandscapeWide ? 'calc(1.5rem + var(--safe-right))' : 'calc(0.75rem + var(--safe-right))',
  };

  return (
    <div
      data-layout={layoutMode}
      data-paper={(activeTab === 'pdf' && isDocOpened) || undefined}
      onPointerDownCapture={illuminateGlass}
      className={`folio-viewport-shell flex w-full max-w-full bg-[var(--surface-base)] text-[var(--text-primary)] ${
        isLandscapeWide ? 'flex-row' : 'flex-col'
      }`}
    >
      {/* 横屏宽屏（平板横屏 / 桌面）：Gemini 风格可丝滑收起/展开侧边栏（严格避让左/顶/底安全区） */}
      <aside
        data-testid="sidebar-rail"
        data-collapsed={effectiveSidebarCollapsed ? 'true' : 'false'}
        onTransitionEnd={(e) => {
          if (e.propertyName === 'width') {
            window.dispatchEvent(new CustomEvent('folio:sidebar-settled'));
          }
        }}
        style={{
          width: effectiveSidebarCollapsed
            ? 'calc(72px + var(--safe-left))'
            : 'calc(236px + var(--safe-left))',
          paddingTop: 'calc(14px + var(--safe-top))',
          paddingBottom: 'calc(14px + var(--safe-bottom))',
          paddingLeft: 'calc(12px + var(--safe-left))',
          paddingRight: '12px',
        }}
        className={
          isLandscapeWide
            ? 'folio-glass folio-interactive-glass folio-sidebar-rail z-30 flex h-full shrink-0 flex-col overflow-hidden border-r border-[var(--divider-subtle)] bg-[var(--surface-alt)] dark:bg-[#1E1F20]'
            : 'hidden'
        }
      >
        <div className="mb-5 flex h-11 shrink-0 items-center overflow-hidden">
          <button
            type="button"
            data-testid="sidebar-toggle"
            onClick={handleToggleSidebar}
            title={
              effectiveSidebarCollapsed
                ? t('nav.expandSidebar')
                : t('nav.collapseSidebar')
            }
            aria-label={
              effectiveSidebarCollapsed
                ? t('nav.expandSidebar')
                : t('nav.collapseSidebar')
            }
            className="flex h-11 w-12 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] active:scale-[0.94]"
          >
            {effectiveSidebarCollapsed ? (
              <PanelLeftOpen className="h-[19px] w-[19px] shrink-0" strokeWidth={1.85} />
            ) : (
              <PanelLeftClose className="h-[19px] w-[19px] shrink-0" strokeWidth={1.85} />
            )}
          </button>

          <div
            className={`folio-sidebar-label flex min-w-0 items-center gap-2 pl-1 ${
              effectiveSidebarCollapsed
                ? 'folio-sidebar-label-closed'
                : 'folio-sidebar-label-open'
            }`}
          >
            <FolioLogo variant="compact" idPrefix="folio-nav" className="h-7 w-7 shrink-0" />
            <div className="min-w-0">
              <div className="truncate whitespace-nowrap text-[15px] font-semibold leading-tight tracking-tight text-[var(--text-primary)]">
                {t('app.name')}
              </div>
              <div className="truncate whitespace-nowrap text-[10px] text-[var(--text-tertiary)]">
                {t('app.subtitle')}
              </div>
            </div>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          {renderSidebarNav()}
        </div>

        <div
          className={`overflow-hidden rounded-2xl bg-[var(--surface-container)] text-[11px] leading-relaxed text-[var(--text-secondary)] transition-opacity dark:bg-[#282A2C] ${
            effectiveSidebarCollapsed
              ? 'pointer-events-none mt-0 max-h-0 p-0 opacity-0'
              : 'mt-3 max-h-24 p-3 opacity-100'
          }`}
        >
          <div className="whitespace-nowrap truncate">{t('app.localOnlyNote')}</div>
          <div className="whitespace-nowrap truncate">{t('app.localOnlyNote2')}</div>
        </div>
      </aside>

      {/* 主内容区域（同一稳定挂载树，横竖屏切换绝不卸载任何一级页面！） */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {combinedBanners.length > 0 && (
          <div
            className="shrink-0"
            style={{
              paddingTop: 'var(--safe-top)',
              paddingLeft: isLandscapeWide ? undefined : 'var(--safe-left)',
              paddingRight: 'var(--safe-right)',
            }}
          >
            <BalanceWarningBanner
              items={combinedBanners}
              onOpenSettings={() => navigateTo('settings')}
              onDismissSimulated={(id) =>
                setSimulatedBanners((prev) => prev.filter((item) => item.id !== id))
              }
            />
          </div>
        )}

        <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          {mountedTabs.includes('snap') && (
            <div
              ref={(el) => {
                tabScrollContainerRefs.current.snap = el;
              }}
              data-tab-panel="snap"
              className={
                activeTab === 'snap'
                  ? 'h-full w-full overflow-y-auto overflow-x-hidden overscroll-y-contain'
                  : 'hidden'
              }
            >
              <div
                className="m3-page-enter min-w-0 max-w-full sm:px-6 lg:px-7"
                style={pagePanelStyle}
              >
                <SnapSolvePage
                  isActive={activeTab === 'snap'}
                  visionConfig={visionConfig}
                  activeSolveSlot={usingFallbackForSolve ? fallbackConfig : visionConfig}
                  usingFallbackForSolve={usingFallbackForSolve}
                  onResetSolveSlot={() => setUsingFallbackForSolve(false)}
                  onOpenSettings={() => {
                    setSettingsTargetSlot('vision');
                    navigateTo('settings');
                  }}
                  onOpenLightbox={setLightboxSrc}
                  onAiError={(err) => handleAiError(err, false)}
                  onUsageUpdated={() => setUsageRefreshTick((n) => n + 1)}
                  onSavedMistake={() => setUsageRefreshTick((n) => n + 1)}
                />
              </div>
            </div>
          )}

          {mountedTabs.includes('pdf') && (
            <div
              ref={(el) => {
                tabScrollContainerRefs.current.pdf = el;
              }}
              data-tab-panel="pdf"
              className={
                activeTab === 'pdf'
                  ? 'h-full w-full overflow-y-auto overflow-x-hidden overscroll-y-contain'
                  : 'hidden'
              }
            >
              <div
                className="m3-page-enter-flat min-w-0 max-w-full sm:px-6 lg:px-7"
                style={pagePanelStyle}
              >
                <PdfStudioPage
                  isActive={activeTab === 'pdf'}
                  visionConfig={visionConfig}
                  activeSolveSlot={usingFallbackForSolve ? fallbackConfig : visionConfig}
                  onAiError={(err) => handleAiError(err, false)}
                  onUsageUpdated={() => setUsageRefreshTick((n) => n + 1)}
                  onActiveDocChange={setIsDocOpened}
                />
              </div>
            </div>
          )}

          {mountedTabs.includes('insights') && (
            <div
              ref={(el) => {
                tabScrollContainerRefs.current.insights = el;
              }}
              data-tab-panel="insights"
              className={
                activeTab === 'insights'
                  ? 'h-full w-full overflow-y-auto overflow-x-hidden overscroll-y-contain'
                  : 'hidden'
              }
            >
              <div
                className="m3-page-enter min-w-0 max-w-full sm:px-6 lg:px-7"
                style={pagePanelStyle}
              >
                <InsightsPage
                  mistakes={mistakes}
                  notes={notes}
                  slotConfigs={slotConfigs}
                  onJumpToTarget={(target) => {
                    setVaultJumpTarget({ ...target, nonce: Date.now() });
                    navigateTo('vault');
                  }}
                  onOpenSettings={() => {
                    setSettingsTargetSlot('review');
                    navigateTo('settings');
                  }}
                  onAiError={(err) => handleAiError(err, false)}
                  onUsageUpdated={() => setUsageRefreshTick((n) => n + 1)}
                />
              </div>
            </div>
          )}

          {mountedTabs.includes('voice') && (
            <div
              ref={(el) => {
                tabScrollContainerRefs.current.voice = el;
              }}
              data-tab-panel="voice"
              className={
                activeTab === 'voice'
                  ? 'h-full w-full overflow-y-auto overflow-x-hidden overscroll-y-contain'
                  : 'hidden'
              }
            >
              <div
                className="m3-page-enter min-w-0 max-w-full sm:px-6 lg:px-7"
                style={pagePanelStyle}
              >
                <VoiceStudioPage
                  slotConfigs={slotConfigs}
                  onOpenSettings={() => {
                    setSettingsTargetSlot('transcribe');
                    navigateTo('settings');
                  }}
                  onAiError={(err) => handleAiError(err, false)}
                  onUsageUpdated={() => setUsageRefreshTick((n) => n + 1)}
                />
              </div>
            </div>
          )}

          {mountedTabs.includes('vault') && (
            <div
              ref={(el) => {
                tabScrollContainerRefs.current.vault = el;
              }}
              data-tab-panel="vault"
              className={
                activeTab === 'vault'
                  ? 'h-full w-full overflow-y-auto overflow-x-hidden overscroll-y-contain'
                  : 'hidden'
              }
            >
              <div
                className="m3-page-enter min-w-0 max-w-full sm:px-6 lg:px-7"
                style={pagePanelStyle}
              >
                <VaultPage
                  mistakes={mistakes}
                  notes={notes}
                  reviewConfig={reviewConfig}
                  slotConfigs={slotConfigs}
                  jumpTarget={vaultJumpTarget}
                  onJumpConsumed={() => setVaultJumpTarget(null)}
                  onOpenLightbox={setLightboxSrc}
                  onAiError={(err) => handleAiError(err, false)}
                  onChanged={() => setUsageRefreshTick((n) => n + 1)}
                />
              </div>
            </div>
          )}

          {mountedTabs.includes('more') && (
            <div
              ref={(el) => {
                tabScrollContainerRefs.current.more = el;
              }}
              data-tab-panel="more"
              className={
                activeTab === 'more'
                  ? 'h-full w-full overflow-y-auto overflow-x-hidden overscroll-y-contain'
                  : 'hidden'
              }
            >
              <div
                className="m3-page-enter min-w-0 max-w-full sm:px-6 lg:px-7"
                style={pagePanelStyle}
              >
                <MorePage
                  isActive={activeTab === 'more'}
                  subView={moreSubView}
                  onSubViewChange={setMoreSubView}
                  slotConfigs={slotConfigs}
                  settingsTargetSlot={settingsTargetSlot}
                  oauthFeedback={oauthFeedback}
                  onConfigsChanged={() => setUsageRefreshTick((n) => n + 1)}
                  onAiError={handleAiError}
                  onAddSimulatedBanner={(item) =>
                    setSimulatedBanners((prev) => [
                      ...prev.filter((p) => p.id !== item.id),
                      item,
                    ])
                  }
                  onClearSimulations={() => {
                    setSimulatedBanners([]);
                    setBillingAlert(null);
                  }}
                  onDataChanged={() => setUsageRefreshTick((n) => n + 1)}
                />
              </div>
            </div>
          )}
        </main>
      </div>

      {/* 手机竖屏 & 平板竖屏：底部绝对固定 6 格导航栏（平板竖屏居中限宽，严格避让手势/三按键安全区） */}
      <LiquidOptics />
      <nav
        data-testid="bottom-nav"
        style={{
          paddingBottom: 'var(--safe-bottom)',
          paddingLeft: 'var(--safe-left)',
          paddingRight: 'var(--safe-right)',
        }}
        className={
          isLandscapeWide
            ? 'hidden'
            : 'folio-bottom-nav z-30 shrink-0 border-t border-[var(--divider-subtle)] bg-[var(--surface-container)]'
        }
        aria-label={t('nav.drawerTitle')}
      >
        <div
          className={`folio-dock w-full py-1.5 ${isTabletPortrait ? 'mx-auto max-w-xl' : ''}`}
          {...dockDrag.events}
          style={{ '--tab-position': (activeIndex + 0.5) * 100 / ALL_BOTTOM_NAV_ITEMS.length + '%' } as React.CSSProperties}
        >
          <div className="folio-dock-items grid h-full grid-cols-6">
            {ALL_BOTTOM_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTo(item.id)}
                  aria-label={t(item.labelKey)}
                  aria-current={active ? 'page' : undefined}
                  className="dock-item flex min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 py-0.5 transition active:scale-[0.94]"
                >
                  <span
                    className={`flex h-7 w-12 max-w-[92%] items-center justify-center rounded-full transition-colors ${
                      active
                        ? 'm3-pill-pop bg-[var(--nav-pill-bg)] text-[var(--nav-pill-fg)]'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <DockSymbol tab={item.id} />
                    <Icon
                      className="h-[18px] w-[18px] shrink-0"
                      strokeWidth={active ? 2.2 : 1.75}
                    />
                  </span>
                  <span
                    className={`max-w-full truncate text-[10px] leading-tight ${
                      active
                        ? 'font-semibold text-[var(--text-primary)]'
                        : 'font-medium text-[var(--text-secondary)]'
                    }`}
                  >
                    {t(item.shortLabelKey)}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="dock-surface folio-glass" aria-hidden="true" />
          {/* The optical copy has no controls, focus stops or accessible names. */}
          <div className="dock-lens-plane" aria-hidden="true">
            <div className="dock-loupe">
              <canvas className="dock-prism" aria-hidden="true" />
              <div className="dock-refraction">
                <div className="dock-projection grid grid-cols-6">
                  {ALL_BOTTOM_NAV_ITEMS.map(item => (
                    <div key={item.id} className="dock-item flex min-w-0 flex-col items-center justify-center px-0.5 py-0.5">
                      <span className="flex items-center justify-center"><DockSymbol tab={item.id} /></span>
                      <span className="max-w-full truncate leading-tight">{t(item.shortLabelKey)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </nav>

      <BillingAlertModal
        alert={billingAlert?.error ?? null}
        isSimulated={billingAlert?.simulated}
        hasFallbackConfigured={hasFallbackConfigured}
        onClose={() => setBillingAlert(null)}
        onSwitchToFallback={handleSwitchToFallback}
      />

      {autoSnapshotFailed && (
        <div
          role="alert"
          style={{
            bottom: isLandscapeWide
              ? 'calc(1.25rem + var(--safe-bottom))'
              : 'calc(5rem + var(--safe-bottom))',
          }}
          className="folio-glass fixed left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-2xl bg-[var(--sem-warn-bg)] px-4 py-2.5 text-xs text-[var(--sem-warn-fg)] shadow-lg"
        >
          <span>{t('snapshot.lastAutoFailed')}</span>
          <button
            type="button"
            onClick={() => void retryDailySnapshot()}
            className="min-h-8 shrink-0 rounded-full bg-[var(--surface-container)] px-3 font-medium text-[var(--sem-warn-fg)]"
          >
            {t('snapshot.retryBtn')}
          </button>
          <button
            type="button"
            onClick={dismissSnapshotError}
            className="min-h-8 shrink-0 rounded-full px-2 text-[var(--sem-warn-fg)]/80"
            aria-label={t('common.close')}
          >
            {t('common.close')}
          </button>
        </div>
      )}

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
      <OfflineUpdateNotice />

      {exitToast && (
        <div
          style={{
            bottom: isLandscapeWide
              ? 'calc(1.5rem + var(--safe-bottom))'
              : 'calc(5.2rem + var(--safe-bottom))',
          }}
          className="m3-modal-enter pointer-events-none fixed left-1/2 z-50 -translate-x-1/2 rounded-full bg-[var(--text-primary)] px-4 py-2 text-xs font-medium text-[var(--surface-base)] shadow-lg"
        >
          {t('app.exitToast')}
        </div>
      )}
    </div>
  );
}

export default App;
