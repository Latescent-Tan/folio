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

type PendingSyncAction =
  | 'merge_upload'
  | 'overwrite_remote'
  | 'smart_merge_pull'
  | 'overwrite_local_pull';

const ACTION_META: Record<
  PendingSyncAction,
  { title: string; detail: string; buttonText: string; danger?: boolean }
> = {
  merge_upload: {
    title: '确认「智能合并上传」？',
    detail:
      '将先尝试拉取云端同步包，按时间戳与软删除标记和本机合并后再回写本地并推上云端，防止覆盖另一台设备的新笔记。',
    buttonText: '确认合并并上传',
  },
  overwrite_remote: {
    title: '确认「覆盖云端」？',
    detail:
      '将直接用本机当前数据替换云端同步包（不含 API Key 与网盘密码）。如另一台设备有未拉取的新笔记，将被覆盖。',
    buttonText: '确认覆盖云端',
    danger: true,
  },
  smart_merge_pull: {
    title: '确认「从云端拉取并智能合并」？',
    detail:
      '将拉取云端同步包并与本机按 updatedAt 时间戳合并（软删除标记防复活），本机已有但云端未带的原文档文件不会被删除。',
    buttonText: '确认拉取并合并',
  },
  overwrite_local_pull: {
    title: '确认「以云端覆盖本地」？',
    detail:
      '仅清空并替换本机学习数据（错题/笔记/文档/批注/语音/速览图/洞察），绝对保留本机原有的 API Key、网盘账号密码与诊断开关。',
    buttonText: '确认覆盖本地（保留密钥）',
    danger: true,
  },
};

interface SyncPageProps {
  oauthFeedback?: { ok?: boolean; message?: string } | null;
  onDataChanged: () => void;
}

export function SyncPage({ oauthFeedback, onDataChanged }: SyncPageProps) {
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
    if (!silent) setNotice('云同步配置已仅保存到本机浏览器 IndexedDB（绝不随同步包上传）。');
  };

  const handleTestConnection = async () => {
    setNotice('');
    setErrorMsg('');
    setCorsBlockedMsg('');
    await persistConfig(config, true);
    const provider = SYNC_PROVIDERS[config.activeProvider];
    setBusyMsg(`正在测试 ${provider.shortName} 连接…`);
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
    setNotice('已清除本机 Google Drive 授权令牌。');
  };

  const executeSyncAction = async (action: PendingSyncAction) => {
    setPendingAction(null);
    setNotice('');
    setErrorMsg('');
    setCorsBlockedMsg('');
    await persistConfig(config, true);
    const provider = SYNC_PROVIDERS[config.activeProvider];

    try {
      if (action === 'merge_upload' || action === 'overwrite_remote') {
        setBusyMsg('正在打包本地数据（自动剔除 API Key 与网盘密码）…');
        let uploadBundle = await collectParsedBundleFromDb({
          includeOriginalFiles: config.includeOriginalFiles,
          sourceKind: 'cloud_sync',
        });

        if (action === 'merge_upload') {
          setBusyMsg('正在拉取云端版本进行智能合并…');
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

        setBusyMsg(`正在压缩并上传到 ${provider.shortName}…`);
        const zipBlob = await encodeBundleToZipBlob(uploadBundle);
        const pushRes = await provider.pushBundle(config, zipBlob);
        setBusyMsg('');
        if (!pushRes.ok) {
          if (pushRes.isCorsBlocked) setCorsBlockedMsg(pushRes.message);
          else setErrorMsg(pushRes.message);
          return;
        }
        const summary = `${action === 'merge_upload' ? '合并上传' : '覆盖上传'}成功（${formatSizeLabel(pushRes.data?.sizeKB ?? 1)}）`;
        await persistConfig({ ...config, lastSyncAt: Date.now(), lastSyncSummary: summary }, true);
        setNotice(`${pushRes.message}（本次上传严格排除所有 API Key 与网盘凭证）`);
        await refreshEstimate(config.includeOriginalFiles);
        return;
      }

      // 拉取
      setBusyMsg(`正在从 ${provider.shortName} 拉取同步包…`);
      const pullRes = await provider.pullBundle(config);
      if (!pullRes.ok || !pullRes.data) {
        setBusyMsg('');
        if (pullRes.isCorsBlocked) setCorsBlockedMsg(pullRes.message);
        else setErrorMsg(pullRes.message);
        return;
      }
      setBusyMsg('正在校验压缩包结构并写入本地数据库…');
      const parsed = await parseAndValidateZipBundle(pullRes.data.blob);
      if (!parsed.valid || !parsed.bundle) {
        setBusyMsg('');
        setErrorMsg(parsed.reason ?? '云端同步包校验失败');
        return;
      }
      const mode = action === 'smart_merge_pull' ? 'smart_merge' : 'overwrite_local';
      const report = await applyBundleToDatabase(parsed.bundle, mode);
      setBusyMsg('');
      const summary = `${mode === 'smart_merge' ? '拉取合并' : '云端覆盖本地'}完成（错题 ${report.mistakesApplied} / 笔记 ${report.notesApplied} / 文档 ${report.documentsApplied}）`;
      await persistConfig({ ...config, lastSyncAt: Date.now(), lastSyncSummary: summary }, true);
      const missingTip =
        report.missingBlobDocs > 0
          ? `；有 ${report.missingBlobDocs} 份文档未携带原文件，打开时可一键重新关联本地原文件`
          : '';
      setNotice(`${summary}${missingTip}。已安全保留本机 API Key 与网盘配置！`);
      onDataChanged();
      await refreshEstimate(config.includeOriginalFiles);
    } catch (err) {
      setBusyMsg('');
      setErrorMsg(err instanceof Error ? err.message : '同步执行异常');
    }
  };

  const pkceEnv = checkPkceEnvironment();
  const gdAuthed = Boolean(config.googleDrive.accessToken?.trim());
  const gdExpiresText = config.googleDrive.tokenExpiresAt
    ? new Date(config.googleDrive.tokenExpiresAt).toLocaleString('zh-CN')
    : '';

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-2xl">
          <Cloud className="h-6 w-6 text-[var(--accent-primary)]" />
          多端云同步（BYOS 自带网盘）
        </h1>
        <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
          采用可插拔 `SyncProvider` 架构，直连你自己的网盘或 NAS；同步包采用标准 `.zip` 格式，与离线备份完全互通。
        </p>
      </div>

      {/* 隐私铁律承诺 */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
        <span>
          <strong>安全与隐私铁律：</strong>云端同步包<strong>绝不包含</strong>任何 API Key、模型密钥或网盘账号密码/Token；所有凭证仅保存在本机 IndexedDB。执行「覆盖本地」时也会完整保留本机密钥与网盘配置。
        </span>
      </div>

      {/* 网盘适配器切换 */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {SYNC_PROVIDER_LIST.map((p) => {
          const active = config.activeProvider === p.id;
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
                <span className="text-sm font-semibold text-[var(--text-primary)]">{p.name}</span>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--surface-container)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]">
                  {active ? '当前选中' : '已内置'}
                </span>
              </div>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">{p.description}</p>
            </button>
          );
        })}
      </div>

      {/* 当前适配器配置卡片 */}
      <div className="space-y-4 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs sm:p-5">
        {config.activeProvider === 'google_drive' ? (
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Google Drive 官方 API（OAuth 2.0 PKCE）
              </h2>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  gdAuthed ? 'bg-[var(--accent-container)] text-[var(--accent-on-container)]' : 'bg-[var(--surface-base)] text-[var(--text-secondary)]'
                }`}
              >
                {gdAuthed ? `已授权（到期：${gdExpiresText || '约1小时'}）` : '未授权'}
              </span>
            </div>

            {!pkceEnv.ok && (
              <div className="flex items-start gap-2 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-2 text-xs text-[var(--sem-warn-fg)]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{pkceEnv.message}</span>
              </div>
            )}

            <div className="space-y-1.5 rounded-xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              <p>
                <strong>大白话提醒：</strong>本应用不内置私钥，需填入你自己在 Google Cloud Console 创建的 OAuth Client ID，仅申请最小 <code>drive.file</code> 权限（只读写专属目录）。
                如果 Google Cloud 项目停留在<strong>「测试模式（Testing）」</strong>，授权每 <strong>7 天</strong>会过期一次，个人自用可切换为「生产模式（Production）」免去频繁重登。
              </p>
              <p className={isNativeAndroid() ? 'rounded-lg bg-[var(--surface-container)]/80 px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent-on-container)]' : 'text-[11px] text-[var(--text-secondary)]'}>
                <strong>安卓 APK 配置指引：</strong>请在 Google Cloud 后台创建 <strong>Android 类型</strong>的 OAuth Client ID（包名填 <code>com.latescent.folio</code>，SHA-1 填本版固定测试签名指纹，高级设置勾选「启用自定义 URI 架构 / Enable custom URI scheme」）。使用纯 PKCE <strong>无需填写 Client Secret</strong>，回调协议为 <code>{ANDROID_OAUTH_REDIRECT_URI}</code>。
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  Google OAuth Client ID（必填）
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
                  placeholder="例如：1234567890-xxxx.apps.googleusercontent.com"
                  className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  Client Secret（可选，仅存本机）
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
                    placeholder="部分 Web/桌面客户端需填写，纯 PKCE 可留空"
                    autoComplete="off"
                    className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-2 pl-3 pr-9 font-mono text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]"
                    aria-label={showSecret ? '隐藏 Client Secret' : '显示 Client Secret'}
                  >
                    {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1 text-[10px] text-[var(--text-tertiary)]">
                  说明：部分 Google Web/桌面端 OAuth 客户端换取 Token 时仍要求携带 secret，如遇报错可按需填入（绝不上传）。
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  专属同步目录名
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
                仅保存本地
              </button>
              <button
                type="button"
                disabled={Boolean(busyMsg)}
                onClick={() => void handleGoogleAuth()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
              >
                授权连接 Google Drive
              </button>
              <button
                type="button"
                disabled={Boolean(busyMsg)}
                onClick={() => void handleTestConnection()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-container)] px-3.5 py-2 text-xs font-medium text-[var(--accent-on-container)] hover:bg-[var(--surface-hover-strong)] disabled:opacity-60"
              >
                <Wifi className="h-3.5 w-3.5" />
                测试连接
              </button>
              {gdAuthed && (
                <button
                  type="button"
                  onClick={() => void handleDisconnectGoogle()}
                  className="rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-2 text-xs text-[var(--sem-danger-fg)]"
                >
                  清除授权令牌
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3.5">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                通用 WebDAV 配置（坚果云 / 群晖·绿联 NAS / Nextcloud / 第三方桥接）
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                全部请求统一走 <code>src/platform/transport.ts</code>；不硬编码任何百度/夸克私有接口。
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">服务器地址</label>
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
                <label className="block text-xs font-medium text-[var(--text-secondary)]">同步文件夹路径</label>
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
                <label className="block text-xs font-medium text-[var(--text-secondary)]">用户名</label>
                <input
                  type="text"
                  value={config.webdav.username}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      webdav: { ...p.webdav, username: e.target.value },
                    }))
                  }
                  placeholder="邮箱或 NAS 账号"
                  autoComplete="off"
                  className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  应用密码（坚果云请填第三方应用专用密码）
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
                    placeholder="仅存本机，绝不上传"
                    autoComplete="off"
                    className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-2 pl-3 pr-9 font-mono text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowWebDavPwd((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]"
                    aria-label={showWebDavPwd ? '隐藏密码' : '显示密码'}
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
                保存本地配置
              </button>
              <button
                type="button"
                disabled={Boolean(busyMsg)}
                onClick={() => void handleTestConnection()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-container)] px-3.5 py-2 text-xs font-medium text-[var(--accent-on-container)] hover:bg-[var(--surface-hover-strong)] disabled:opacity-60"
              >
                <Wifi className="h-3.5 w-3.5" />
                测试连接
              </button>
            </div>
          </div>
        )}

        {corsBlockedMsg && (
          <div className="rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] p-3.5 text-xs leading-relaxed text-[var(--sem-warn-fg)]">
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-4 w-4" />
              浏览器安全限制（CORS）提醒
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
              <span>同步原文档文件（PDF / PPT / Word 等，默认关闭）</span>
            </label>
            {estimate && (
              <span className="text-[11px] text-[var(--text-secondary)]">
                预估同步体积：<strong className="text-[var(--text-primary)]">{formatSizeLabel(estimate.totalEstimatedKB)}</strong>
                （仅笔记与批注 {formatSizeLabel(estimate.textAndAnnotationsKB)} · 原文档 {formatSizeLabel(estimate.originalFilesKB)}）
              </span>
            )}
          </div>

          {estimate?.isLargeBundle && (
            <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-2 text-[11px] text-[var(--sem-warn-fg)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                估算同步包已超过 <strong>50 MB</strong>，大体积单包可能受部分网盘速度或设备内存限制；建议关闭原文档开关（只同步批注与笔记），大教材走下方离线 <code>.zip</code> 手动拷贝。
              </span>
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
              上传（智能合并）
            </button>
            <button
              type="button"
              disabled={Boolean(busyMsg)}
              onClick={() => setPendingAction('overwrite_remote')}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-2.5 text-xs font-medium text-[var(--sem-warn-fg)] hover:bg-[var(--sem-warn-bg)] disabled:opacity-60"
            >
              <CloudUpload className="h-4 w-4" />
              上传（覆盖云端）
            </button>
            <button
              type="button"
              disabled={Boolean(busyMsg)}
              onClick={() => setPendingAction('smart_merge_pull')}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--accent-primary)]/35 bg-[var(--accent-container)] px-3 py-2.5 text-xs font-medium text-[var(--accent-on-container)] hover:bg-[var(--surface-hover-strong)] disabled:opacity-60"
            >
              <CloudDownload className="h-4 w-4" />
              拉取（智能合并）
            </button>
            <button
              type="button"
              disabled={Boolean(busyMsg)}
              onClick={() => setPendingAction('overwrite_local_pull')}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-2.5 text-xs font-medium text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)] disabled:opacity-60"
            >
              <CloudDownload className="h-4 w-4" />
              拉取（覆盖本地）
            </button>
          </div>

          {config.lastSyncAt && (
            <p className="mt-2.5 text-[11px] text-[var(--text-tertiary)]">
              最近同步记录：{new Date(config.lastSyncAt).toLocaleString('zh-CN')} · {config.lastSyncSummary}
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

      {/* 可插拔扩展位说明卡片 */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {PLANNED_SYNC_EXTENSIONS.map((ext) => (
          <div
            key={ext.id}
            className="rounded-2xl border border-dashed border-[var(--divider)] bg-[var(--surface-hover)] p-4 text-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="inline-flex min-w-0 items-start gap-1.5 font-semibold leading-snug text-[var(--text-primary)]">
                <Puzzle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                <span className="min-w-0 break-words">{ext.name}</span>
              </span>
              <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--surface-container)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] ring-1 ring-[var(--divider)]">
                {ext.stage}
              </span>
            </div>
            <p className="mt-1.5 leading-relaxed text-[var(--text-secondary)]">{ext.description}</p>
            <p className="mt-1.5 font-mono text-[10px] text-[var(--text-tertiary)]">{ext.authHint}</p>
          </div>
        ))}
      </div>

      {/* 二次确认弹窗 */}
      {pendingAction && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setPendingAction(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-[var(--surface-container)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              {ACTION_META[pendingAction].title}
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              {ACTION_META[pendingAction].detail}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="rounded-xl border border-[var(--divider)] px-3.5 py-2 text-xs text-[var(--text-primary)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void executeSyncAction(pendingAction)}
                className={`rounded-xl px-4 py-2 text-xs font-medium text-white ${
                  ACTION_META[pendingAction].danger
                    ? 'bg-[var(--sem-danger-fg)] hover:bg-[#7F1D1D]'
                    : 'bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)]'
                }`}
              >
                {ACTION_META[pendingAction].buttonText}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
