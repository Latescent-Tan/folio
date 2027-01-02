import { Suspense, lazy, useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Cloud,
  Code2,
  ExternalLink,
  Globe,
  HardDrive,
  Info,
  KeyRound,
  Monitor,
  Moon,
  Package,
  ShieldCheck,
  Sun,
  UserRound,
} from 'lucide-react';
import { db } from '../../db/database';
import type { SlotConfig, SlotId } from '../../db/types';
import type { ClassifiedAiError } from '../../services/ai/errorGuard';
import type { BalanceBannerItem } from '../../components/BalanceWarningBanner';
import { FolioLogo } from '../../components/FolioLogo';
import { PageHero } from '../../components/PageHero';
import { APP_BUILD_INFO, CORE_OPEN_SOURCE_LICENSES } from '../../config/appInfo';
import {
  APP_AUTHOR_META,
  getAuthorAffiliation,
  getAuthorName,
  getGithubProfileUrl,
  getGithubRepoUrl,
  openExternalUrl,
} from '../../config/appMeta';
import { SUPPORTED_LOCALES, useI18n } from '../../i18n';
import { useTheme, type ThemeMode } from '../../theme';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { registerBackHandler } from '../../platform/backHandler';
import { SettingsPage } from '../settings/SettingsPage';
import { SyncPage } from '../sync/SyncPage';
import { OfflineSettings } from './OfflineSettings';
import { ThumbnailStorageCard } from './ThumbnailStorageCard';
import { SnapshotHistoryCard } from './SnapshotHistoryCard';
import { GlassSettingsCard } from './GlassSettingsCard';

const LazyPackManagerModal = lazy(() => import('../packs/PackManagerModal'));

export type MoreSubView = 'home' | 'api' | 'sync';
type MoreSectionId = 'appearance' | 'language' | 'api' | 'sync' | 'storage' | 'about';

interface MorePageProps {
  isActive: boolean;
  subView: MoreSubView;
  onSubViewChange: (next: MoreSubView) => void;
  slotConfigs: SlotConfig[];
  settingsTargetSlot: SlotId;
  oauthFeedback: { ok?: boolean; message?: string } | null;
  onConfigsChanged: () => void;
  onAiError: (error: ClassifiedAiError, simulated?: boolean) => void;
  onAddSimulatedBanner: (item: BalanceBannerItem) => void;
  onClearSimulations: () => void;
  onDataChanged: () => void;
}

export function MorePage({
  isActive,
  subView,
  onSubViewChange,
  slotConfigs,
  settingsTargetSlot,
  oauthFeedback,
  onConfigsChanged,
  onAiError,
  onAddSimulatedBanner,
  onClearSimulations,
  onDataChanged,
}: MorePageProps) {
  const { locale, setLocale, aiFollowLanguage, setAiFollowLanguage, t } = useI18n();
  const { themeMode, setThemeMode } = useTheme();
  const { isLandscapeWide } = useViewportLayout();
  const [licensesOpen, setLicensesOpen] = useState(false);
  const [packModalOpen, setPackModalOpen] = useState(false);
  const [mountedSubViews, setMountedSubViews] = useState<MoreSubView[]>(['home']);
  const [navDir, setNavDir] = useState<'forward' | 'back'>('forward');
  const [desktopSection, setDesktopSection] = useState<MoreSectionId>('appearance');

  useEffect(() => {
    if (subView === 'api') setDesktopSection('api');
    else if (subView === 'sync') setDesktopSection('sync');
    else if (desktopSection === 'api' || desktopSection === 'sync') {
      setDesktopSection('appearance');
    }
  }, [subView]);

  const betaDiagRow = useLiveQuery(
    () => db.appSettings.get('betaPenDiagnostics'),
    [],
    undefined,
  );
  const betaDiagnosticsEnabled = Boolean(betaDiagRow?.value);

  useEffect(() => {
    setMountedSubViews((prev) => (prev.includes(subView) ? prev : [...prev, subView]));
  }, [subView]);

  const navigateSub = (next: MoreSubView) => {
    setNavDir(next === 'home' ? 'back' : 'forward');
    if (next === 'api') setDesktopSection('api');
    else if (next === 'sync') setDesktopSection('sync');
    onSubViewChange(next);
  };

  const selectDesktopNav = (sec: MoreSectionId) => {
    setDesktopSection(sec);
    if (sec === 'api') navigateSub('api');
    else if (sec === 'sync') navigateSub('sync');
    else {
      setNavDir('back');
      onSubViewChange('home');
    }
  };

  const activeDesktopSection: MoreSectionId =
    subView === 'api' ? 'api' : subView === 'sync' ? 'sync' : desktopSection;

  const desktopNavItems: Array<{ id: MoreSectionId; label: string; icon: typeof Sun }> = [
    { id: 'appearance', label: t('more.navAppearance'), icon: Sun },
    { id: 'language', label: t('more.navLanguage'), icon: Globe },
    { id: 'api', label: t('more.navApi'), icon: KeyRound },
    { id: 'sync', label: t('more.navSync'), icon: Cloud },
    { id: 'storage', label: t('more.storage'), icon: HardDrive },
    { id: 'about', label: t('more.navAbout'), icon: Info },
  ];

  // 竖屏下展示全部主页卡片；横屏下右侧按选中分项聚焦展示（切屏绝不卸载 SettingsPage/SyncPage）
  const showHomeCard = (sec: 'appearance' | 'language' | 'storage' | 'about') =>
    !isLandscapeWide || activeDesktopSection === sec;

  // 安卓系统返回键：从「API 接入 / 云端接入」子页先退回「更多」首页，绝不直接退出 App
  useEffect(() => {
    if (!isActive || subView === 'home') return undefined;
    return registerBackHandler(() => {
      setNavDir('back');
      onSubViewChange('home');
      return true;
    });
  }, [isActive, subView, onSubViewChange]);

  const configuredSlotsCount = slotConfigs.filter(
    (c) => c.apiKey.trim().length > 0 && c.model.trim().length > 0,
  ).length;

  const githubId = APP_AUTHOR_META.githubId.trim().replace(/^@+/, '');
  const githubRepo = APP_AUTHOR_META.githubRepo.trim().replace(/^\/+|\/+$/g, '');
  const githubProfileUrl = getGithubProfileUrl(githubId);
  const githubRepoUrl = getGithubRepoUrl(githubId, githubRepo);

  const themeOptions: Array<{ id: ThemeMode; label: string; icon: typeof Sun }> = [
    { id: 'system', label: t('theme.system'), icon: Monitor },
    { id: 'light', label: t('theme.light'), icon: Sun },
    { id: 'dark', label: t('theme.dark'), icon: Moon },
  ];

  return (
    <div
      className={`folio-more mx-auto min-w-0 space-y-4 ${
        isLandscapeWide ? 'max-w-6xl' : 'max-w-3xl'
      }`}
    >
      {/* 统一 Hero（竖屏进入 API/云端二级子页时隐藏以留出操作空间） */}
      {(isLandscapeWide || subView === 'home') && (Capacitor.isNativePlatform() ? (
          <PageHero
            logoIdPrefix="folio-hero-more"
            prefix={t('more.heroPrefix')}
            highlight={t('more.heroHighlight')}
            suffix={t('more.heroSuffix')}
            subtitle={t('app.tagline')}
          />
        ) : (
          <div className="folio-settings-title">
            <h1>{t('more.title')}</h1>
            <FolioLogo variant="compact" idPrefix="folio-preferences-mark" className="h-11 w-11" />
          </div>
        ))}

      {/* 竖屏二级子页顶部返回栏（横屏通过左侧设置导航直切，无需来回跳） */}
      {!isLandscapeWide && subView !== 'home' && (
        <div className="flex flex-wrap items-center gap-2.5 rounded-full bg-[var(--surface-container)] px-3 py-2">
          <button
            type="button"
            onClick={() => navigateSub('home')}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--surface-elevated)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--surface-hover)] active:scale-[0.97]"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
            {t('more.backToMore')}
          </button>
          <span className="min-w-0 truncate text-xs font-semibold text-[var(--text-secondary)]">
            {subView === 'api' ? t('nav.api') : t('nav.sync')}
          </span>
        </div>
      )}

      {/* 横屏「左设置导航 + 右内容面板」双栏结构；竖屏自动转为纵向单栏（DOM 稳定零卸载） */}
      <div className={isLandscapeWide ? 'flex items-start gap-5' : 'space-y-4'}>
        <nav
          aria-label={t('more.title')}
          className={
            isLandscapeWide
              ? 'folio-card sticky top-0 flex w-56 shrink-0 flex-col gap-1 rounded-3xl bg-[var(--surface-container)] p-2.5'
              : 'hidden'
          }
        >
          {desktopNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeDesktopSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectDesktopNav(item.id)}
                className={`flex items-center gap-2.5 rounded-full px-3.5 py-2.5 text-left text-xs font-medium transition active:scale-[0.97] ${
                  active
                    ? 'bg-[var(--nav-pill-bg)] font-semibold text-[var(--nav-pill-fg)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" strokeWidth={active ? 2.2 : 1.75} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="min-w-0 flex-1 space-y-4">
          {/* 更多主页 */}
          <div
            className={
              subView === 'home'
                ? `${navDir === 'back' && !isLandscapeWide ? 'm3-slide-in-left' : ''} space-y-4`
                : 'hidden'
            }
          >

        {/* ① 外观主题（三段式：跟随系统 / 浅色 / 深色） */}
        <section
          className={
            showHomeCard('appearance')
              ? 'folio-appearance folio-card m3-card-stagger rounded-3xl bg-[var(--surface-container)] p-4 sm:p-5'
              : 'hidden'
          }
          style={{ '--stagger-i': 0 } as React.CSSProperties}
        >
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-container)] text-[var(--accent-on-container)]">
              <Sun className="h-[18px] w-[18px] dark:hidden" strokeWidth={1.75} />
              <Moon className="hidden h-[18px] w-[18px] dark:block" strokeWidth={1.75} />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {t('theme.sectionTitle')}
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                {t('theme.sectionDesc')}
              </p>
            </div>
          </div>

          <div
            className="folio-segment mt-3.5 grid grid-cols-3 gap-1 rounded-full bg-[var(--surface-hover)] p-1"
            style={{ '--choice': themeOptions.findIndex(o => o.id === themeMode) } as React.CSSProperties}
            role="radiogroup"
            aria-label={t('theme.sectionTitle')}
          >
            {themeOptions.map((opt) => {
              const Icon = opt.icon;
              const active = themeMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setThemeMode(opt.id)}
                  className={`inline-flex min-w-0 items-center justify-center gap-1.5 rounded-full px-2 py-2 text-xs font-medium transition active:scale-[0.97] ${
                    active
                      ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={active ? 2.2 : 1.75} />
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
          </div>
          <p className="mt-2.5 px-1 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
            {t('theme.paperNote')}
          </p>
        </section>

        {showHomeCard('appearance') && <GlassSettingsCard />}

        {/* ② 语言设置 */}
        <section
          className={
            showHomeCard('language')
              ? 'folio-language folio-card m3-card-stagger rounded-3xl bg-[var(--surface-container)] p-4 sm:p-5'
              : 'hidden'
          }
          style={{ '--stagger-i': 1 } as React.CSSProperties}
        >
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-container)] text-[var(--accent-on-container)]">
              <Globe className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {t('more.langCardTitle')}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {t('more.langCardDesc')}
              </p>
            </div>
          </div>

          <div className="mt-3.5 flex flex-wrap gap-2">
            {SUPPORTED_LOCALES.map((opt) => {
              const active = locale === opt.code;
              return (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => setLocale(opt.code)}
                  className={`rounded-full px-3.5 py-2 text-xs font-medium transition active:scale-[0.97] ${
                    active
                      ? 'bg-[var(--nav-pill-bg)] font-semibold text-[var(--nav-pill-fg)]'
                      : 'bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.nativeLabel}
                </button>
              );
            })}
          </div>

          <label className="mt-3.5 flex cursor-pointer items-start justify-between gap-3 rounded-2xl bg-[var(--surface-base)]/70 px-4 py-3 transition hover:bg-[var(--surface-hover)]">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                {t('more.aiFollowLang')}
              </div>
              <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                {t('more.aiFollowLangDesc')}
              </div>
            </div>
            <input
              type="checkbox"
              checked={aiFollowLanguage}
              onChange={(e) => setAiFollowLanguage(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 rounded accent-[var(--accent-primary)]"
            />
          </label>
        </section>

        {/* ③ 接入与诊断（竖屏显示入口卡片；横屏通过左侧设置导航直接切右栏） */}
        <section
          className={
            !isLandscapeWide || activeDesktopSection === 'appearance'
              ? 'folio-card m3-card-stagger space-y-3 rounded-3xl bg-[var(--surface-container)] p-4 sm:p-5'
              : 'hidden'
          }
          style={{ '--stagger-i': 2 } as React.CSSProperties}
        >
          <h2 className="px-1 text-sm font-semibold text-[var(--text-primary)]">
            {t('more.accessTitle')}
          </h2>

          <div className={isLandscapeWide ? 'hidden' : 'grid grid-cols-1 gap-2.5 md:grid-cols-2'}>
            <button
              type="button"
              onClick={() => navigateSub('api')}
              className="flex min-w-0 items-center justify-between gap-3 rounded-2xl bg-[var(--surface-base)]/80 p-4 text-left transition hover:bg-[var(--surface-hover)] active:scale-[0.98]"
            >
              <div className="flex min-w-0 items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-container)] text-[var(--accent-on-container)]">
                  <KeyRound className="h-[18px] w-[18px]" strokeWidth={1.75} />
                </div>
                <div className="min-w-0">
                  <div className="break-words text-sm font-semibold text-[var(--text-primary)]">
                    {t('more.apiCardTitle')}
                  </div>
                  <p className="mt-0.5 break-words text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {t('more.apiCardDesc')}
                  </p>
                  <span className="mt-2 inline-block rounded-full bg-[var(--accent-container)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--accent-on-container)]">
                    {t('more.apiConfigured', { n: configuredSlotsCount })}
                  </span>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-tertiary)]" strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={() => navigateSub('sync')}
              className="flex min-w-0 items-center justify-between gap-3 rounded-2xl bg-[var(--surface-base)]/80 p-4 text-left transition hover:bg-[var(--surface-hover)] active:scale-[0.98]"
            >
              <div className="flex min-w-0 items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-container)] text-[var(--accent-on-container)]">
                  <Cloud className="h-[18px] w-[18px]" strokeWidth={1.75} />
                </div>
                <div className="min-w-0">
                  <div className="break-words text-sm font-semibold text-[var(--text-primary)]">
                    {t('more.syncCardTitle')}
                  </div>
                  <p className="mt-0.5 break-words text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {t('more.syncCardDesc')}
                  </p>
                  <span className="mt-2 inline-block rounded-full bg-[var(--accent-container)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--accent-on-container)]">
                    {t('more.syncBadge')}
                  </span>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-tertiary)]" strokeWidth={1.75} />
            </button>
          </div>

          {/* Beta 笔迹诊断开关 */}
          <div className="flex flex-col gap-2.5 rounded-2xl bg-[var(--surface-base)]/80 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <Activity className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" strokeWidth={1.75} />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  {t('more.diagCardTitle')}
                </div>
                <p className="mt-0.5 break-words text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {t('more.diagCardDesc')}
                </p>
              </div>
            </div>
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 self-start rounded-full bg-[var(--surface-hover)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--surface-hover-strong)] sm:self-center">
              <input
                type="checkbox"
                checked={betaDiagnosticsEnabled}
                onChange={(e) =>
                  void db.appSettings.put({
                    key: 'betaPenDiagnostics',
                    value: e.target.checked,
                  })
                }
                className="rounded accent-[var(--accent-primary)]"
              />
              <span className="whitespace-nowrap">
                {betaDiagnosticsEnabled ? t('more.diagOn') : t('more.diagOff')}
              </span>
            </label>
          </div>
        </section>

        <div className={showHomeCard('storage') ? 'space-y-4' : 'hidden'}>
          {isActive && subView === 'home' && showHomeCard('storage') && <ThumbnailStorageCard />}
          {isActive && subView === 'home' && showHomeCard('storage') && (
            <SnapshotHistoryCard onDataChanged={onDataChanged} />
          )}
          {isActive && subView === 'home' && showHomeCard('storage') && (
            <section
              data-testid="pack-storage-entry"
              className="folio-card flex flex-col gap-3 rounded-3xl bg-[var(--surface-container)] p-4 text-xs text-[var(--text-secondary)] sm:flex-row sm:items-center sm:justify-between sm:p-5"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                  <Package size={17} className="shrink-0 text-[var(--accent-primary)]" />
                  <span>{t('pack.entryCardTitle')}</span>
                </h2>
                <p className="leading-relaxed">{t('pack.entryCardDesc')}</p>
              </div>
              <button
                type="button"
                onClick={() => setPackModalOpen(true)}
                className="inline-flex min-h-10 shrink-0 self-start items-center gap-1.5 rounded-full bg-[var(--accent-container)] px-4 font-medium text-[var(--accent-on-container)] transition hover:opacity-90 active:scale-[0.97] sm:self-auto"
              >
                <Package size={14} />
                <span>{t('pack.entryBtn')}</span>
              </button>
            </section>
          )}
          <OfflineSettings />
        </div>

        {/* ④ 版本与系统要求 */}
        <section
          className={
            showHomeCard('about')
              ? 'folio-card m3-card-stagger rounded-3xl bg-[var(--surface-container)] p-4 sm:p-5'
              : 'hidden'
          }
          style={{ '--stagger-i': 3 } as React.CSSProperties}
        >
          <div className="flex items-center gap-2.5 px-1">
            <Info className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" strokeWidth={1.75} />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {t('more.versionTitle')}
            </h2>
          </div>

          <dl className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
            <div className="rounded-2xl bg-[var(--surface-base)]/80 px-3.5 py-2.5 sm:col-span-2">
              <dt className="text-[11px] text-[var(--text-tertiary)]">iOS / iPadOS</dt>
              <dd className="mt-0.5 break-words font-medium text-[var(--text-primary)]">
                {t('more.iosWeb')}
              </dd>
            </div>
            <div className="rounded-2xl bg-[var(--surface-base)]/80 px-3.5 py-2.5">
              <dt className="text-[11px] text-[var(--text-tertiary)]">{t('more.appVersionLabel')}</dt>
              <dd className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                v{APP_BUILD_INFO.versionName}
              </dd>
            </div>
            <div className="rounded-2xl bg-[var(--surface-base)]/80 px-3.5 py-2.5">
              <dt className="text-[11px] text-[var(--text-tertiary)]">{t('more.buildCodeLabel')}</dt>
              <dd className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                {APP_BUILD_INFO.versionCode}
              </dd>
            </div>
            <div className="rounded-2xl bg-[var(--surface-base)]/80 px-3.5 py-2.5">
              <dt className="text-[11px] text-[var(--text-tertiary)]">{t('more.minAndroidLabel')}</dt>
              <dd className="mt-0.5 font-medium text-[var(--text-primary)]">
                {t('more.minAndroidValue', {
                  ver: APP_BUILD_INFO.androidMinVersion,
                  sdk: APP_BUILD_INFO.androidMinSdk,
                })}
              </dd>
            </div>
            <div className="rounded-2xl bg-[var(--surface-base)]/80 px-3.5 py-2.5">
              <dt className="text-[11px] text-[var(--text-tertiary)]">{t('more.webViewLabel')}</dt>
              <dd className="mt-0.5 break-words font-medium text-[var(--text-primary)]">
                {t('more.webViewValue')}
              </dd>
            </div>
            <div className="rounded-2xl bg-[var(--surface-base)]/80 px-3.5 py-2.5">
              <dt className="text-[11px] text-[var(--text-tertiary)]">{t('more.windowsLabel')}</dt>
              <dd className="mt-0.5 break-words font-medium text-[var(--text-primary)]">
                {t('more.windowsValue')}
              </dd>
            </div>
            <div className="rounded-2xl bg-[var(--surface-base)]/80 px-3.5 py-2.5">
              <dt className="text-[11px] text-[var(--text-tertiary)]">{t('more.offlineLabel')}</dt>
              <dd className="mt-0.5 break-words font-medium text-[var(--text-primary)]">
                {t('more.offlineValue')}
              </dd>
            </div>
          </dl>
        </section>

        {/* ⑤ 关于 Folio 与作者开源信息（顶部含品牌标识 + 4 行集中信息区） */}
        <section
          className={
            showHomeCard('about')
              ? 'folio-card m3-card-stagger space-y-3.5 rounded-3xl bg-[var(--surface-container)] p-4 sm:p-5'
              : 'hidden'
          }
          style={{ '--stagger-i': 4 } as React.CSSProperties}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 px-1">
            <div className="flex items-center gap-3">
              <FolioLogo variant="full" idPrefix="folio-about" className="h-11 w-11 shrink-0" />
              <div>
                <h2 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
                  {t('app.name')}
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">{t('app.tagline')}</p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-hover)] px-2.5 py-1 text-[10px] font-medium text-[var(--text-secondary)]">
              <Code2 className="h-3 w-3" strokeWidth={1.75} />
              {t('more.aboutTitle')}
            </span>
          </div>

          {/* 作者与开源信息 4 行集中展示区 */}
          <div className="rounded-2xl bg-[var(--surface-base)]/80 p-4">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-primary)]">
              <UserRound className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              {t('more.authorSectionTitle')}
            </div>
            <dl className="divide-y divide-[var(--divider-subtle)] text-xs">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2">
                <dt className="shrink-0 text-[var(--text-secondary)]">{t('more.authorNameLabel')}</dt>
                <dd className="min-w-0 break-words text-right font-semibold text-[var(--text-primary)]">
                  {getAuthorName(locale)}
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2">
                <dt className="shrink-0 text-[var(--text-secondary)]">{t('more.affiliationLabel')}</dt>
                <dd className="min-w-0 break-words text-right font-medium text-[var(--text-primary)]">
                  {getAuthorAffiliation(locale)}
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2">
                <dt className="shrink-0 text-[var(--text-secondary)]">{t('more.githubIdLabel')}</dt>
                <dd className="min-w-0 break-all text-right">
                  {githubProfileUrl ? (
                    <button
                      type="button"
                      onClick={() => void openExternalUrl(githubProfileUrl)}
                      className="inline-flex items-center gap-1 font-mono font-medium text-[var(--accent-primary)] underline underline-offset-2"
                    >
                      <span>@{githubId}</span>
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </button>
                  ) : (
                    <span className="text-[var(--text-tertiary)]">{t('more.placeholderTba')}</span>
                  )}
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2">
                <dt className="shrink-0 text-[var(--text-secondary)]">{t('more.githubRepoLabel')}</dt>
                <dd className="min-w-0 break-all text-right">
                  {githubRepoUrl ? (
                    <button
                      type="button"
                      onClick={() => void openExternalUrl(githubRepoUrl)}
                      className="inline-flex items-center gap-1 font-mono font-medium text-[var(--accent-primary)] underline underline-offset-2"
                    >
                      <span>{githubRepo}</span>
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </button>
                  ) : githubRepo ? (
                    <span className="font-mono font-medium text-[var(--text-primary)]">
                      {githubRepo}
                    </span>
                  ) : (
                    <span className="text-[var(--text-tertiary)]">
                      {t('more.placeholderComingSoon')}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
          </div>

          <p className="break-words px-1 text-xs leading-relaxed text-[var(--text-secondary)]">
            {t('more.aboutIntro')}
          </p>
          <div className="flex items-start gap-2 rounded-2xl bg-[var(--surface-base)]/75 px-3.5 py-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" strokeWidth={1.75} />
            <span>{t('more.aboutGuardrails')}</span>
          </div>

          <button
            type="button"
            onClick={() => setLicensesOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-hover)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--surface-hover-strong)] active:scale-[0.97]"
          >
            {licensesOpen ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
            <span>
              {licensesOpen ? t('more.licensesToggleHide') : t('more.licensesToggleShow')}
            </span>
          </button>

          {licensesOpen && (
            <div className="m3-page-enter space-y-2 rounded-2xl bg-[var(--surface-base)]/80 p-3.5">
              <div className="grid grid-cols-1 gap-1.5 text-[11px] sm:grid-cols-2">
                {CORE_OPEN_SOURCE_LICENSES.map((item) => (
                  <div
                    key={item.name}
                    className="flex min-w-0 items-center justify-between gap-2 rounded-xl bg-[var(--surface-container)] px-3 py-2"
                  >
                    <span className="truncate font-mono text-[var(--text-primary)]">{item.name}</span>
                    <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--accent-container)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-on-container)]">
                      {item.license}
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-[10px] leading-relaxed text-[var(--text-tertiary)]">
                {t('more.licensesNote')}
              </p>
            </div>
          )}
        </section>
      </div>

      {/* API 接入子页（懒挂载 + CSS 保活 + 原生横向滑入） */}
      {mountedSubViews.includes('api') && (
        <div
          className={
            subView === 'api'
              ? 'm3-slide-in-right block min-w-0 max-w-full'
              : 'hidden'
          }
        >
          <SettingsPage
            configs={slotConfigs}
            initialSlot={settingsTargetSlot}
            onConfigsChanged={onConfigsChanged}
            onAiError={onAiError}
            onAddSimulatedBanner={onAddSimulatedBanner}
            onClearSimulations={onClearSimulations}
          />
        </div>
      )}

      {/* 云端接入子页（懒挂载 + CSS 保活 + 原生横向滑入） */}
      {mountedSubViews.includes('sync') && (
        <div
          className={
            subView === 'sync'
              ? 'm3-slide-in-right block min-w-0 max-w-full'
              : 'hidden'
          }
        >
          <SyncPage oauthFeedback={oauthFeedback} onDataChanged={onDataChanged} />
        </div>
      )}
        </div>
      </div>

      {packModalOpen && (
        <Suspense fallback={null}>
          <LazyPackManagerModal
            open={packModalOpen}
            onClose={() => setPackModalOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
