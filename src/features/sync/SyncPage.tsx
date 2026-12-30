import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudDownload,
  CloudUpload,
  Eye,
  EyeOff,
  Loader2,
  Puzzle,
  Save,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { db } from '../../db/database';
import type { SyncLocalConfig, SyncProviderId } from '../../db/types';
import {
  PLANNED_SYNC_EXTENSIONS,
  SYNC_PROVIDERS,
  SYNC_PROVIDER_LIST,
} from '../../services/sync/syncRegistry';
import {
  applyBundleToDatabase,
  collectParsedBundleFromDb,
  encodeBundleToZipBlob,
  estimateSyncPayloadSize,
  mergeBundlesInMemory,
  parseAndValidateZipBundle,
} from '../../services/sync/syncSerializer';
import {
  createDefaultSyncLocalConfig,
  type SyncEstimateStats,
} from '../../services/sync/types';
import {
  ANDROID_OAUTH_REDIRECT_URI,
  checkPkceEnvironment,
  startGoogleDriveOAuth,
} from '../../services/sync/providers/googleDriveProvider';
import { isNativeAndroid } from '../../platform/transport';
import { formatSizeLabel } from '../../services/backup/zipBackupService';
import { VaultBackupCard } from '../vault/VaultBackupCard';
import { S3SyncCard } from './S3SyncCard';
import { formatLocaleDate, useI18n, type TranslationKey } from '../../i18n';
import { OneDriveCard } from './OneDriveCard';

type PendingSyncAction =
  | 'merge_upload'
  | 'overwrite_remote'
  | 'smart_merge_pull'
  | 'overwrite_local_pull';

const ACTION_KEYS: Record<
  PendingSyncAction,
  { title: TranslationKey; detail: TranslationKey; btn: TranslationKey; danger?: boolean }
> = {
  merge_upload: {
    title: 'sync.action.merge_upload.title',
    detail: 'sync.action.merge_upload.detail',
    btn: 'sync.action.merge_upload.btn',
  },
  overwrite_remote: {
    title: 'sync.action.overwrite_remote.title',
    detail: 'sync.action.overwrite_remote.detail',
    btn: 'sync.action.overwrite_remote.btn',
    danger: true,
  },
  smart_merge_pull: {
    title: 'sync.action.smart_merge_pull.title',
    detail: 'sync.action.smart_merge_pull.detail',
    btn: 'sync.action.smart_merge_pull.btn',
  },
  overwrite_local_pull: {
    title: 'sync.action.overwrite_local_pull.title',
    detail: 'sync.action.overwrite_local_pull.detail',
    btn: 'sync.action.overwrite_local_pull.btn',
    danger: true,
  },
};

const PROVIDER_I18N_KEYS: Record<
  SyncProviderId,
  { name: TranslationKey; desc: TranslationKey }
> = {
  google_drive: {
    name: 'sync.provider.google_drive.name',
    desc: 'sync.provider.google_drive.desc',
  },
  webdav: {
    name: 'sync.provider.webdav.name',
    desc: 'sync.provider.webdav.desc',
  },
};

const EXT_I18N_KEYS: Record<
  string,
  { name: TranslationKey; desc: TranslationKey; hint: TranslationKey }
> = {
  onedrive: {
    name: 'sync.ext.onedrive.name',
    desc: 'sync.ext.onedrive.desc',
    hint: 'sync.ext.onedrive.hint',
  },
  s3_compatible: {
    name: 'sync.ext.s3_compatible.name',
    desc: 'sync.ext.s3_compatible.desc',
    hint: 'sync.ext.s3_compatible.hint',
  },
};

interface SyncPageProps {
  oauthFeedback?: { ok?: boolean; message?: string } | null;
  onDataChanged: () => void;
}

export function SyncPage({ oauthFeedback, onDataChanged }: SyncPageProps) {
  const { t, locale } = useI18n();
  const [config, setConfig] = useState<SyncLocalConfig>(createDefaultSyncLocalConfig());
  const [loaded, setLoaded] = useState(false);
  const [estimate, setEstimate] = useState<SyncEstimateStats | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [showWebDavPwd, setShowWebDavPwd] = useState(false);
  const [busyMsg, setBusyMsg] = useState('');
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [corsBlockedMsg, setCorsBlockedMsg] = useState('');
  const [pendingAction, setPendingAction] = useState<PendingSyncAction | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      const row = await db.appSettings.get('syncConfig');
      const cfg = (row?.value as SyncLocalConfig | undefined) ?? createDefaultSyncLocalConfig();
      if (!active) return;
      setConfig({
        ...createDefaultSyncLocalConfig(),
        ...cfg,
        googleDrive: { ...createDefaultSyncLocalConfig().googleDrive, ...cfg.googleDrive },
        webdav: { ...createDefaultSyncLocalConfig().webdav, ...cfg.webdav },
      });
      setLoaded(true);
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (oauthFeedback?.message) {
      if (oauthFeedback.ok) setNotice(oauthFeedback.message);
      else setErrorMsg(oauthFeedback.message);
    }
  }, [oauthFeedback]);

  const refreshEstimate = async (withOriginals: boolean) => {
    try {
      setEstimate(await estimateSyncPayloadSize(withOriginals));
    } catch {
      // 忽略
    }
  };

  useEffect(() => {
    if (loaded) void refreshEstimate(config.includeOriginalFiles);
  }, [loaded, config.includeOriginalFiles]);

  const persistConfig = async (next: SyncLocalConfig, silent = false) => {
    setConfig(next);
    await db.appSettings.put({ key: 'syncConfig', value: next });
    if (!silent) setNotice(t('sync.savedConfig'));
  };

  const handleTestConnection = async () => {
    setNotice('');
    setErrorMsg('');
    setCorsBlockedMsg('');
    await persistConfig(config, true);
    const provider = SYNC_PROVIDERS[config.activeProvider];
    const providerName = t(PROVIDER_I18N_KEYS[config.activeProvider].name);
    setBusyMsg(t('sync.testingConn', { name: providerName }));
    const res = await provider.testConnection(config);
    setBusyMsg('');
    if (res.ok) {
      setNotice(res.message);
    } else if (res.isCorsBlocked) {
      setCorsBlockedMsg(res.message);
    } else {
      setErrorMsg(res.message);
    }
  };

  const handleGoogleAuth = async () => {
    setNotice('');
    setErrorMsg('');
    const res = await startGoogleDriveOAuth(config);
    if (!res.ok) setErrorMsg(res.message);
  };

  const handleDisconnectGoogle = async () => {
    const next: SyncLocalConfig = {
      ...config,
      googleDrive: {
        ...config.googleDrive,
        accessToken: undefined,
        refreshToken: undefined,
        tokenExpiresAt: undefined,
      },
    };
    await persistConfig(next, true);
    setNotice(t('sync.gdDisconnected'));
  };

  const executeSyncAction = async (action: PendingSyncAction) => {
    setPendingAction(null);
    setNotice('');
    setErrorMsg('');
    setCorsBlockedMsg('');
    await persistConfig(config, true);
    const provider = SYNC_PROVIDERS[config.activeProvider];
    const providerName = t(PROVIDER_I18N_KEYS[config.activeProvider].name);

    try {
      if (action === 'merge_upload' || action === 'overwrite_remote') {
        setBusyMsg(t('sync.packing'));
        let uploadBundle = await collectParsedBundleFromDb({
          includeOriginalFiles: config.includeOriginalFiles,
          sourceKind: 'cloud_sync',
        });

        if (action === 'merge_upload') {
          setBusyMsg(t('sync.pullingMerge'));
          const pullRes = await provider.pullBundle(config);
          if (pullRes.ok && pullRes.data) {
            const parsed = await parseAndValidateZipBundle(pullRes.data.blob);
            if (parsed.valid && parsed.bundle) {
              uploadBundle = mergeBundlesInMemory(uploadBundle, parsed.bundle);
              await applyBundleToDatabase(uploadBundle, 'smart_merge');
              onDataChanged();
            }
          } else if (pullRes.isCorsBlocked) {
            setBusyMsg('');
            setCorsBlockedMsg(pullRes.message);
            return;
          } else if (pullRes.httpStatus && pullRes.httpStatus !== 404) {
            setBusyMsg('');
            setErrorMsg(pullRes.message);
            return;
          }
        }

        setBusyMsg(t('sync.uploading', { name: providerName }));
        const zipBlob = await encodeBundleToZipBlob(uploadBundle);
        const pushRes = await provider.pushBundle(config, zipBlob);
        setBusyMsg('');
        if (!pushRes.ok) {
          if (pushRes.isCorsBlocked) setCorsBlockedMsg(pushRes.message);
          else setErrorMsg(pushRes.message);
          return;
        }
        const sizeLabel = formatSizeLabel(pushRes.data?.sizeKB ?? 1);
        const summary =
          action === 'merge_upload'
            ? t('sync.summaryMergeUpload', { size: sizeLabel })
            : t('sync.summaryOverwriteUpload', { size: sizeLabel });
        await persistConfig({ ...config, lastSyncAt: Date.now(), lastSyncSummary: summary }, true);
        setNotice(t('sync.pushSuccess', { msg: pushRes.message }));
        await refreshEstimate(config.includeOriginalFiles);
        return;
      }

      // 拉取
      setBusyMsg(t('sync.pulling', { name: providerName }));
      const pullRes = await provider.pullBundle(config);
      if (!pullRes.ok || !pullRes.data) {
        setBusyMsg('');
        if (pullRes.isCorsBlocked) setCorsBlockedMsg(pullRes.message);
        else setErrorMsg(pullRes.message);
        return;
      }
      setBusyMsg(t('sync.validating'));
      const parsed = await parseAndValidateZipBundle(pullRes.data.blob);
      if (!parsed.valid || !parsed.bundle) {
        setBusyMsg('');
        setErrorMsg(parsed.reason ?? t('sync.bundleInvalid'));
        return;
      }
      const mode = action === 'smart_merge_pull' ? 'smart_merge' : 'overwrite_local';
      const report = await applyBundleToDatabase(parsed.bundle, mode);
      setBusyMsg('');
      const summary =
        mode === 'smart_merge'
          ? t('sync.summaryMergePull', {
              mistakes: report.mistakesApplied,
              notes: report.notesApplied,
              docs: report.documentsApplied,
            })
          : t('sync.summaryOverwritePull', {
              mistakes: report.mistakesApplied,
              notes: report.notesApplied,
              docs: report.documentsApplied,
            });
      await persistConfig({ ...config, lastSyncAt: Date.now(), lastSyncSummary: summary }, true);
      const missingTip =
        report.missingBlobDocs > 0
          ? t('sync.missingBlobTip', { n: report.missingBlobDocs })
          : '';
      setNotice(`${summary}${missingTip}${t('sync.keysPreserved')}`);
      onDataChanged();
      await refreshEstimate(config.includeOriginalFiles);
    } catch (err) {
      setBusyMsg('');
      setErrorMsg(err instanceof Error ? err.message : t('sync.execError'));
    }
  };

  const pkceEnv = checkPkceEnvironment();
  const gdAuthed = Boolean(config.googleDrive.accessToken?.trim());
  const gdExpiresText = config.googleDrive.tokenExpiresAt
    ? formatLocaleDate(config.googleDrive.tokenExpiresAt, locale)
    : '';

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-2xl">
          <Cloud className="h-6 w-6 text-[var(--accent-primary)]" />
          {t('sync.title')}
        </h1>
        <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
          {t('sync.subtitle')}
        </p>
      </div>

      {/* 隐私铁律承诺 */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
        <span>{t('sync.privacyNote')}</span>
      </div>

      {/* 网盘适配器切换 */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {SYNC_PROVIDER_LIST.map((p) => {
          const active = config.activeProvider === p.id;
          const pKeys = PROVIDER_I18N_KEYS[p.id as SyncProviderId];
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setCorsBlockedMsg('');
                setConfig((prev) => ({ ...prev, activeProvider: p.id as SyncProviderId }));
              }}
              className={`rounded-2xl border p-3.5 text-left transition ${
                active
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-container)] shadow-xs'
                  : 'border-[var(--divider)] bg-[var(--surface-container)] hover:bg-[var(--surface-hover)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[var(--text-primary)]">
                  {t(pKeys.name)}
                </span>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--surface-container)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]">
                  {active ? t('sync.badgeSelected') : t('sync.badgeBuiltIn')}
                </span>
              </div>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">{t(pKeys.desc)}</p>
            </button>
          );
        })}
      </div>

      {/* 当前适配器配置卡片 */}
      <div className="folio-card space-y-4 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs sm:p-5">
        {config.activeProvider === 'google_drive' ? (
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {t('sync.gdTitle')}
              </h2>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  gdAuthed ? 'bg-[var(--accent-container)] text-[var(--accent-on-container)]' : 'bg-[var(--surface-base)] text-[var(--text-secondary)]'
                }`}
              >
                {gdAuthed
                  ? t('sync.gdAuthed', { time: gdExpiresText || t('sync.gdApproxHour') })
                  : t('sync.gdNotAuthed')}
              </span>
            </div>

            {!pkceEnv.ok && (
              <div className="flex items-start gap-2 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-2 text-xs text-[var(--sem-warn-fg)]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{pkceEnv.message}</span>
              </div>
            )}

            <div className="space-y-1.5 rounded-xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              <p>{t('sync.gdHintMain')}</p>
              <p className={isNativeAndroid() ? 'rounded-lg bg-[var(--surface-container)]/80 px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent-on-container)]' : 'text-[11px] text-[var(--text-secondary)]'}>
                {t('sync.gdHintAndroid', { uri: ANDROID_OAUTH_REDIRECT_URI })}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  {t('sync.gdClientIdLabel')}
                </label>
                <input
                  type="text"
                  value={config.googleDrive.clientId}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      googleDrive: { ...p.googleDrive, clientId: e.target.value },
                    }))
                  }
                  placeholder={t('sync.gdClientIdPlaceholder')}
                  className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  {t('sync.gdSecretLabel')}
                </label>
                <div className="relative mt-1">
                  <input
                    type={showSecret ? 'text' : 'password'}
                    value={config.googleDrive.clientSecret ?? ''}
                    onChange={(e) =>
                      setConfig((p) => ({
                        ...p,
                        googleDrive: { ...p.googleDrive, clientSecret: e.target.value },
                      }))
                    }
                    placeholder={t('sync.gdSecretPlaceholder')}
                    autoComplete="off"
                    className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-2 pl-3 pr-9 font-mono text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]"
                    aria-label={showSecret ? t('sync.hidePwdAria') : t('sync.showPwdAria')}
                  >
                    {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1 text-[10px] text-[var(--text-tertiary)]">
                  {t('sync.gdSecretNote')}
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  {t('sync.gdFolderLabel')}
                </label>
                <input
                  type="text"
                  value={config.googleDrive.folderName}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      googleDrive: { ...p.googleDrive, folderName: e.target.value },
                    }))
                  }
                  placeholder="Folio_Sync"
                  className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void persistConfig(config)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[#EFECE2]"
              >
                <Save className="h-3.5 w-3.5" />
                {t('sync.saveLocalOnly')}
              </button>
              <button
                type="button"
                disabled={Boolean(busyMsg)}
                onClick={() => void handleGoogleAuth()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
              >
                {t('sync.gdAuthBtn')}
              </button>
              <button
                type="button"
                disabled={Boolean(busyMsg)}
                onClick={() => void handleTestConnection()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-container)] px-3.5 py-2 text-xs font-medium text-[var(--accent-on-container)] hover:bg-[var(--surface-hover-strong)] disabled:opacity-60"
              >
                <Wifi className="h-3.5 w-3.5" />
                {t('sync.testConnBtn')}
              </button>
              {gdAuthed && (
                <button
                  type="button"
                  onClick={() => void handleDisconnectGoogle()}
                  className="rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-2 text-xs text-[var(--sem-danger-fg)]"
                >
                  {t('sync.gdDisconnectBtn')}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3.5">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {t('sync.wdTitle')}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {t('sync.wdSubtitle')}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  {t('sync.wdServerLabel')}
                </label>
                <input
                  type="text"
                  value={config.webdav.serverUrl}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      webdav: { ...p.webdav, serverUrl: e.target.value },
                    }))
                  }
                  placeholder="https://dav.jianguoyun.com/dav/"
                  className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  {t('sync.wdPathLabel')}
                </label>
                <input
                  type="text"
                  value={config.webdav.remotePath}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      webdav: { ...p.webdav, remotePath: e.target.value },
                    }))
                  }
                  placeholder="/Folio"
                  className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  {t('sync.wdUserLabel')}
                </label>
                <input
                  type="text"
                  value={config.webdav.username}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      webdav: { ...p.webdav, username: e.target.value },
                    }))
                  }
                  placeholder={t('sync.wdUserPlaceholder')}
                  autoComplete="off"
                  className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  {t('sync.wdPwdLabel')}
                </label>
                <div className="relative mt-1">
                  <input
                    type={showWebDavPwd ? 'text' : 'password'}
                    value={config.webdav.password}
                    onChange={(e) =>
                      setConfig((p) => ({
                        ...p,
                        webdav: { ...p.webdav, password: e.target.value },
                      }))
                    }
                    placeholder={t('sync.wdPwdPlaceholder')}
                    autoComplete="off"
                    className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-2 pl-3 pr-9 font-mono text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowWebDavPwd((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]"
                    aria-label={showWebDavPwd ? t('sync.hidePwdAria') : t('sync.showPwdAria')}
                  >
                    {showWebDavPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void persistConfig(config)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
              >
                <Save className="h-3.5 w-3.5" />
                {t('sync.saveLocalBtn')}
              </button>
              <button
                type="button"
                disabled={Boolean(busyMsg)}
                onClick={() => void handleTestConnection()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-container)] px-3.5 py-2 text-xs font-medium text-[var(--accent-on-container)] hover:bg-[var(--surface-hover-strong)] disabled:opacity-60"
              >
                <Wifi className="h-3.5 w-3.5" />
                {t('sync.testConnBtn')}
              </button>
            </div>
          </div>
        )}

        {corsBlockedMsg && (
          <div className="rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] p-3.5 text-xs leading-relaxed text-[var(--sem-warn-fg)]">
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-4 w-4" />
              {t('sync.corsWarnTitle')}
            </div>
            <p className="mt-1">{corsBlockedMsg}</p>
          </div>
        )}

        {/* 同步开关与体积估算 */}
        <div className="border-t border-[var(--divider-subtle)] pt-4">
          <div className="flex flex-col gap-2 rounded-xl bg-[var(--surface-hover)] p-3 text-xs sm:flex-row sm:items-center sm:justify-between">
            <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={config.includeOriginalFiles}
                onChange={(e) => {
                  const next = { ...config, includeOriginalFiles: e.target.checked };
                  void persistConfig(next, true);
                }}
                className="rounded border-[var(--divider)] text-[var(--accent-primary)] accent-[var(--accent-primary)]"
              />
              <span>{t('sync.includeOriginals')}</span>
            </label>
            {estimate && (
              <span className="text-[11px] text-[var(--text-secondary)]">
                {t('sync.estimateLabel')}
                <strong className="text-[var(--text-primary)]">
                  {formatSizeLabel(estimate.totalEstimatedKB)}
                </strong>
                {t('sync.estimateBreakdown', {
                  textSize: formatSizeLabel(estimate.textAndAnnotationsKB),
                  origSize: formatSizeLabel(estimate.originalFilesKB),
                })}
              </span>
            )}
          </div>

          {estimate?.isLargeBundle && (
            <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-2 text-[11px] text-[var(--sem-warn-fg)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t('sync.largeWarn')}</span>
            </div>
          )}

          {/* 四大同步操作按钮（均带二次确认） */}
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <button
              type="button"
              disabled={Boolean(busyMsg)}
              onClick={() => setPendingAction('merge_upload')}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-3 py-2.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              <CloudUpload className="h-4 w-4" />
              {t('sync.btnMergeUpload')}
            </button>
            <button
              type="button"
              disabled={Boolean(busyMsg)}
              onClick={() => setPendingAction('overwrite_remote')}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-2.5 text-xs font-medium text-[var(--sem-warn-fg)] hover:bg-[var(--sem-warn-bg)] disabled:opacity-60"
            >
              <CloudUpload className="h-4 w-4" />
              {t('sync.btnOverwriteRemote')}
            </button>
            <button
              type="button"
              disabled={Boolean(busyMsg)}
              onClick={() => setPendingAction('smart_merge_pull')}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--accent-primary)]/35 bg-[var(--accent-container)] px-3 py-2.5 text-xs font-medium text-[var(--accent-on-container)] hover:bg-[var(--surface-hover-strong)] disabled:opacity-60"
            >
              <CloudDownload className="h-4 w-4" />
              {t('sync.btnMergePull')}
            </button>
            <button
              type="button"
              disabled={Boolean(busyMsg)}
              onClick={() => setPendingAction('overwrite_local_pull')}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-2.5 text-xs font-medium text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)] disabled:opacity-60"
            >
              <CloudDownload className="h-4 w-4" />
              {t('sync.btnOverwriteLocal')}
            </button>
          </div>

          {config.lastSyncAt && (
            <p className="mt-2.5 text-[11px] text-[var(--text-tertiary)]">
              {t('sync.lastSyncLabel', {
                time: formatLocaleDate(config.lastSyncAt, locale),
                summary: config.lastSyncSummary ?? '',
              })}
            </p>
          )}
        </div>

        {busyMsg && (
          <div className="flex items-center gap-2 rounded-xl bg-[var(--accent-container)] px-3.5 py-2.5 text-xs text-[var(--accent-on-container)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
            {busyMsg}
          </div>
        )}
        {notice && (
          <div className="flex items-start gap-2 rounded-xl bg-[var(--accent-container)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--accent-on-container)]">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
            <span>{notice}</span>
          </div>
        )}
        {errorMsg && (
          <div className="rounded-xl bg-[var(--sem-danger-bg)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--sem-danger-fg)]">
            {errorMsg}
          </div>
        )}
      </div>

      {/* 离线 .zip 快捷中转 */}
      <VaultBackupCard onBackupChanged={onDataChanged} />

      <S3SyncCard onDataChanged={onDataChanged} />

      {/* 可插拔扩展位说明卡片 */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {PLANNED_SYNC_EXTENSIONS.map((ext) => {
          if (ext.id === 'onedrive') return <OneDriveCard key={ext.id} onDataChanged={onDataChanged} />;
          const extKeys = EXT_I18N_KEYS[ext.id];
          return (
            <div
              key={ext.id}
              className="rounded-2xl border border-dashed border-[var(--divider)] bg-[var(--surface-hover)] p-4 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="inline-flex min-w-0 items-start gap-1.5 font-semibold leading-snug text-[var(--text-primary)]">
                  <Puzzle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                  <span className="min-w-0 break-words">
                    {extKeys ? t(extKeys.name) : ext.name}
                  </span>
                </span>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--surface-container)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] ring-1 ring-[var(--divider)]">
                  {t('sync.ext.stage')}
                </span>
              </div>
              <p className="mt-1.5 leading-relaxed text-[var(--text-secondary)]">
                {extKeys ? t(extKeys.desc) : ext.description}
              </p>
              <p className="mt-1.5 font-mono text-[10px] text-[var(--text-tertiary)]">
                {extKeys ? t(extKeys.hint) : ext.authHint}
              </p>
            </div>
          );
        })}
      </div>

      {/* 二次确认弹窗 */}
      {pendingAction && (
        <div
          className="folio-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setPendingAction(null)}
        >
          <div
            className="folio-glass w-full max-w-md rounded-2xl bg-[var(--surface-container)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              {t(ACTION_KEYS[pendingAction].title)}
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              {t(ACTION_KEYS[pendingAction].detail)}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="rounded-xl border border-[var(--divider)] px-3.5 py-2 text-xs text-[var(--text-primary)]"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void executeSyncAction(pendingAction)}
                className={`rounded-xl px-4 py-2 text-xs font-medium text-white ${
                  ACTION_KEYS[pendingAction].danger
                    ? 'bg-[var(--sem-danger-fg)] hover:bg-[#7F1D1D]'
                    : 'bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)]'
                }`}
              >
                {t(ACTION_KEYS[pendingAction].btn)}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
