import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  Database,
  Eye,
  EyeOff,
  Loader2,
  Save,
  ShieldCheck,
  Unplug,
  Wifi,
} from 'lucide-react';
import { db } from '../../db/database';
import {
  applyBundleToDatabase,
  buildZipBundleBlob,
  parseAndValidateZipBundle,
} from '../../services/sync/syncSerializer';
import { formatSizeLabel } from '../../services/backup/zipBackupService';
import { createCloudRestoreGuard } from '../../services/snapshots/restoreGuard';
import { notifyDataRestored } from '../../services/snapshots/snapshotService';
import { formatLocaleDate, useI18n, type TranslationKey } from '../../i18n';
import {
  KNOWN_S3_ERROR_CODES,
  S3_BACKUP_OBJECT_KEY,
  S3_CONFIG_SETTING_KEY,
  S3_PRESETS,
  createDefaultS3SyncConfig,
  normalizeS3Endpoint,
  normalizeS3Prefix,
  s3GetObject,
  s3HeadBucket,
  s3HeadObject,
  s3PutObject,
  type KnownS3ErrorCode,
  type S3PresetId,
  type S3SyncConfig,
  type S3TransportResult,
} from './s3SigV4';

interface S3SyncCardProps {
  onDataChanged: () => void;
}

const PRESET_LABEL_KEYS: Record<S3PresetId, TranslationKey> = {
  aliyun_oss: 'sync.s3.preset.aliyun_oss',
  tencent_cos: 'sync.s3.preset.tencent_cos',
  cloudflare_r2: 'sync.s3.preset.cloudflare_r2',
  minio: 'sync.s3.preset.minio',
  custom: 'sync.s3.preset.custom',
};

const ERROR_CODE_KEYS: Record<KnownS3ErrorCode, TranslationKey> = {
  NoSuchBucket: 'sync.s3.err.NoSuchBucket',
  NoSuchKey: 'sync.s3.err.NoSuchKey',
  InvalidAccessKeyId: 'sync.s3.err.InvalidAccessKeyId',
  SignatureDoesNotMatch: 'sync.s3.err.SignatureDoesNotMatch',
  AccessDenied: 'sync.s3.err.AccessDenied',
};

export function S3SyncCard({ onDataChanged }: S3SyncCardProps) {
  const { t, locale } = useI18n();
  const [config, setConfig] = useState<S3SyncConfig>(createDefaultS3SyncConfig);
  const [showSecret, setShowSecret] = useState(false);
  const [busyMsg, setBusyMsg] = useState('');
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [showCorsHelp, setShowCorsHelp] = useState(false);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [restoreMode, setRestoreMode] = useState<'smart_merge' | 'overwrite_local'>('smart_merge');

  const isElectronDirect =
    typeof window !== 'undefined' && typeof window.folioDesktop?.netRequest === 'function';

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const row = await db.appSettings.get(S3_CONFIG_SETTING_KEY);
        const saved = row?.value as Partial<S3SyncConfig> | undefined;
        if (!active || !saved) return;
        setConfig({ ...createDefaultS3SyncConfig(), ...saved });
      } catch {
        // 忽略读取异常
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const currentPreset = S3_PRESETS.find((p) => p.id === config.preset) ?? S3_PRESETS[0];

  const sanitizeConfig = (raw: S3SyncConfig): S3SyncConfig => ({
    ...raw,
    endpoint: normalizeS3Endpoint(raw.endpoint),
    region: raw.region.trim(),
    bucket: raw.bucket.trim(),
    accessKeyId: raw.accessKeyId.trim(),
    secretAccessKey: raw.secretAccessKey.trim(),
    prefix: normalizeS3Prefix(raw.prefix),
  });

  const persistConfig = async (next: S3SyncConfig, silent = false) => {
    const cleaned = sanitizeConfig(next);
    setConfig(cleaned);
    await db.appSettings.put({ key: S3_CONFIG_SETTING_KEY, value: cleaned });
    if (!silent) setNotice(t('sync.s3.saved'));
    return cleaned;
  };

  const handlePresetChange = (presetId: S3PresetId) => {
    const preset = S3_PRESETS.find((p) => p.id === presetId) ?? S3_PRESETS[0];
    setConfig((prev) => ({
      ...prev,
      preset: preset.id,
      region: preset.region,
      forcePathStyle: preset.forcePathStyle,
      // 仅更新预设默认项，绝不覆盖用户已输入的 AccessKey / SecretKey / Bucket
    }));
    setNotice('');
    setErrorMsg('');
    setShowCorsHelp(false);
  };

  const validateForRequest = (cfg: S3SyncConfig): string | null => {
    if (!cfg.endpoint || !cfg.region || !cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
      return t('sync.s3.missingFields');
    }
    if (/[\s/?#\\]/.test(cfg.bucket)) {
      return t('sync.s3.err.NoSuchBucket');
    }
    try {
      const parsed = new URL(cfg.endpoint);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return t('sync.s3.invalidEndpoint');
      }
    } catch {
      return t('sync.s3.invalidEndpoint');
    }
    return null;
  };

  const formatS3Error = (res: S3TransportResult<ArrayBuffer>): string => {
    const code = res.errorCode;
    if (code && (KNOWN_S3_ERROR_CODES as readonly string[]).includes(code)) {
      return t(ERROR_CODE_KEYS[code as KnownS3ErrorCode]);
    }
    if (!code && res.status === 403) {
      return t('sync.s3.err.AccessDenied');
    }
    return t('sync.s3.err.generic', {
      status: res.status || 'ERR',
      code: code ? ` · ${code}` : '',
      msg: res.errorMessage || res.rawError || 'Unknown error',
    });
  };

  const objectKeyLabel = (cfg: S3SyncConfig) =>
    `${normalizeS3Prefix(cfg.prefix)}${S3_BACKUP_OBJECT_KEY}`;

  const handleTestConnection = async () => {
    setNotice('');
    setErrorMsg('');
    setShowCorsHelp(false);
    try {
      const cleaned = await persistConfig(config, true);
      const invalid = validateForRequest(cleaned);
      if (invalid) {
        setErrorMsg(invalid);
        return;
      }

      setBusyMsg(t('sync.s3.busyTest'));
      const bucketRes = await s3HeadBucket(cleaned);
      if (bucketRes.isCorsBlocked) {
        setShowCorsHelp(true);
        return;
      }
      if (bucketRes.status === 404) {
        setErrorMsg(t('sync.s3.err.NoSuchBucket'));
        return;
      }
      if (!bucketRes.ok && bucketRes.status !== 403) {
        setErrorMsg(formatS3Error(bucketRes));
        return;
      }

      const objRes = await s3HeadObject(cleaned, S3_BACKUP_OBJECT_KEY);
      if (objRes.ok) {
        setNotice(t('sync.s3.testOkExists', { key: objectKeyLabel(cleaned) }));
        return;
      }
      if (
        objRes.status === 404 &&
        (!objRes.errorCode || objRes.errorCode === 'NoSuchKey' || objRes.errorCode === 'NotFound')
      ) {
        setNotice(t('sync.s3.testOkReady'));
        return;
      }
      if (objRes.isCorsBlocked) {
        setShowCorsHelp(true);
        return;
      }
      setErrorMsg(formatS3Error(objRes));
    } catch {
      setErrorMsg(t('sync.s3.err.unexpected'));
    } finally {
      setBusyMsg('');
    }
  };

  const handleUploadBackup = async () => {
    setNotice('');
    setErrorMsg('');
    setShowCorsHelp(false);
    try {
      const cleaned = await persistConfig(config, true);
      const invalid = validateForRequest(cleaned);
      if (invalid) {
        setErrorMsg(invalid);
        return;
      }

      const key = objectKeyLabel(cleaned);
      setBusyMsg(t('sync.s3.busyUpload', { key }));
      const { blob, sizeKB } = await buildZipBundleBlob({
        includeOriginalFiles: cleaned.includeOriginalFiles,
        sourceKind: 'cloud_sync',
      });
      const res = await s3PutObject(cleaned, blob, S3_BACKUP_OBJECT_KEY);
      if (!res.ok) {
        if (res.isCorsBlocked) setShowCorsHelp(true);
        else setErrorMsg(formatS3Error(res));
        return;
      }
      const sizeText = formatSizeLabel(sizeKB);
      const summary = t('sync.s3.uploadOk', { key, size: sizeText });
      await persistConfig({ ...cleaned, lastSyncAt: Date.now(), lastSyncSummary: summary }, true);
      setNotice(summary);
    } catch {
      setErrorMsg(t('sync.s3.err.unexpected'));
    } finally {
      setBusyMsg('');
    }
  };

  const executeRestore = async () => {
    setRestoreModalOpen(false);
    setNotice('');
    setErrorMsg('');
    setShowCorsHelp(false);
    try {
      const cleaned = await persistConfig(config, true);
      const invalid = validateForRequest(cleaned);
      if (invalid) {
        setErrorMsg(invalid);
        return;
      }

      setBusyMsg(t('sync.s3.busyRestore'));
      const res = await s3GetObject(cleaned, S3_BACKUP_OBJECT_KEY);
      if (!res.ok || !res.data) {
        if (res.isCorsBlocked) setShowCorsHelp(true);
        else setErrorMsg(formatS3Error(res));
        return;
      }
      const parsed = await parseAndValidateZipBundle(res.data);
      if (!parsed.valid || !parsed.bundle) {
        setErrorMsg(parsed.reason || t('sync.s3.restoreInvalid'));
        return;
      }
      const cloudGuard = createCloudRestoreGuard();
      try {
        await cloudGuard.ensureProtectedOnce();
      } catch {
        setErrorMsg(t('snapshot.errorPreRestore'));
        return;
      }
      const report = await applyBundleToDatabase(parsed.bundle, restoreMode);
      notifyDataRestored('cloud_sync');
      const summary = t('sync.s3.restoreOk', {
        mistakes: report.mistakesApplied,
        notes: report.notesApplied,
        docs: report.documentsApplied,
      });
      const missingTip =
        report.missingBlobDocs > 0
          ? t('sync.missingBlobTip', { n: report.missingBlobDocs })
          : '';
      await persistConfig({ ...cleaned, lastSyncAt: Date.now(), lastSyncSummary: summary }, true);
      setNotice(`${summary}${missingTip}`);
      onDataChanged();
    } catch {
      setErrorMsg(t('sync.s3.err.unexpected'));
    } finally {
      setBusyMsg('');
    }
  };

  const handleDisconnect = async () => {
    setNotice('');
    setErrorMsg('');
    try {
      await db.appSettings.delete(S3_CONFIG_SETTING_KEY);
      setConfig((prev) => ({
        ...prev,
        accessKeyId: '',
        secretAccessKey: '',
        lastSyncAt: undefined,
        lastSyncSummary: undefined,
      }));
      setShowCorsHelp(false);
      setNotice(t('sync.s3.disconnected'));
    } catch {
      setErrorMsg(t('sync.s3.err.unexpected'));
    }
  };

  const hasCredentials = Boolean(config.accessKeyId.trim() || config.secretAccessKey.trim());

  return (
    <div className="folio-card space-y-4 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Database className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
            <span>{t('sync.s3.title')}</span>
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{t('sync.s3.subtitle')}</p>
        </div>
        <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--accent-container)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--accent-on-container)]">
          {isElectronDirect ? t('sync.s3.badgeDesktop') : t('sync.s3.badgeWeb')}
        </span>
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/40 px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
        <span>{t('sync.s3.securityNote')}</span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            {t('sync.s3.presetLabel')}
          </label>
          <select
            value={config.preset}
            onChange={(e) => handlePresetChange(e.target.value as S3PresetId)}
            className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
          >
            {S3_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {t(PRESET_LABEL_KEYS[preset.id])}
              </option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-2">
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            {t('sync.s3.endpointLabel')}
          </label>
          <input
            type="text"
            value={config.endpoint}
            onChange={(e) => setConfig((p) => ({ ...p, endpoint: e.target.value }))}
            onBlur={(e) =>
              setConfig((p) => ({ ...p, endpoint: normalizeS3Endpoint(e.target.value) }))
            }
            placeholder={currentPreset.endpointExample}
            autoComplete="off"
            className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            {t('sync.s3.regionLabel')}
          </label>
          <input
            type="text"
            value={config.region}
            onChange={(e) => setConfig((p) => ({ ...p, region: e.target.value }))}
            placeholder={currentPreset.region}
            autoComplete="off"
            className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            {t('sync.s3.bucketLabel')}
          </label>
          <input
            type="text"
            value={config.bucket}
            onChange={(e) => setConfig((p) => ({ ...p, bucket: e.target.value }))}
            placeholder={t('sync.s3.bucketPlaceholder')}
            autoComplete="off"
            className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            {t('sync.s3.accessKeyLabel')}
          </label>
          <input
            type="text"
            value={config.accessKeyId}
            onChange={(e) => setConfig((p) => ({ ...p, accessKeyId: e.target.value }))}
            placeholder={t('sync.s3.accessKeyPlaceholder')}
            autoComplete="off"
            className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            {t('sync.s3.secretKeyLabel')}
          </label>
          <div className="relative mt-1">
            <input
              type={showSecret ? 'text' : 'password'}
              value={config.secretAccessKey}
              onChange={(e) => setConfig((p) => ({ ...p, secretAccessKey: e.target.value }))}
              placeholder={t('sync.s3.secretKeyPlaceholder')}
              autoComplete="off"
              className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-2 pl-3 pr-9 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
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
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            {t('sync.s3.prefixLabel')}
          </label>
          <input
            type="text"
            value={config.prefix}
            onChange={(e) => setConfig((p) => ({ ...p, prefix: e.target.value }))}
            placeholder="folio/"
            autoComplete="off"
            className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
          />
        </div>

        <div className="flex flex-col justify-end rounded-xl bg-[var(--surface-hover)] px-3 py-2">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
            <input
              type="checkbox"
              checked={config.forcePathStyle}
              onChange={(e) => setConfig((p) => ({ ...p, forcePathStyle: e.target.checked }))}
              className="rounded border-[var(--divider)] text-[var(--accent-primary)] accent-[var(--accent-primary)]"
            />
            <span>{t('sync.s3.forcePathStyleLabel')}</span>
          </label>
          <p className="mt-0.5 text-[10px] text-[var(--text-tertiary)]">
            {t('sync.s3.forcePathStyleHint')}
          </p>
        </div>
      </div>

      <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[var(--surface-hover)] px-3 py-2 text-xs text-[var(--text-primary)]">
        <input
          type="checkbox"
          checked={config.includeOriginalFiles}
          onChange={(e) =>
            setConfig((p) => ({ ...p, includeOriginalFiles: e.target.checked }))
          }
          className="rounded border-[var(--divider)] text-[var(--accent-primary)] accent-[var(--accent-primary)]"
        />
        <span>{t('sync.s3.includeOriginals')}</span>
      </label>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void persistConfig(config)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover-strong)]"
        >
          <Save className="h-3.5 w-3.5" />
          {t('sync.s3.saveBtn')}
        </button>
        <button
          type="button"
          disabled={Boolean(busyMsg)}
          onClick={() => void handleTestConnection()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-container)] px-3.5 py-2 text-xs font-medium text-[var(--accent-on-container)] hover:bg-[var(--surface-hover-strong)] disabled:opacity-60"
        >
          <Wifi className="h-3.5 w-3.5" />
          {t('sync.s3.testBtn')}
        </button>
        <button
          type="button"
          disabled={Boolean(busyMsg)}
          onClick={() => void handleUploadBackup()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
        >
          <CloudUpload className="h-3.5 w-3.5" />
          {t('sync.s3.uploadBtn')}
        </button>
        <button
          type="button"
          disabled={Boolean(busyMsg)}
          onClick={() => {
            const invalid = validateForRequest(sanitizeConfig(config));
            if (invalid) {
              setNotice('');
              setShowCorsHelp(false);
              setErrorMsg(invalid);
              return;
            }
            setRestoreMode('smart_merge');
            setRestoreModalOpen(true);
          }}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-primary)]/35 bg-[var(--surface-container)] px-3.5 py-2 text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--accent-container)] disabled:opacity-60"
        >
          <CloudDownload className="h-3.5 w-3.5" />
          {t('sync.s3.restoreBtn')}
        </button>
        {hasCredentials && (
          <button
            type="button"
            disabled={Boolean(busyMsg)}
            onClick={() => void handleDisconnect()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3 py-2 text-xs text-[var(--sem-danger-fg)] disabled:opacity-60"
          >
            <Unplug className="h-3.5 w-3.5" />
            {t('sync.s3.disconnectBtn')}
          </button>
        )}
      </div>

      {config.lastSyncAt && (
        <p className="text-[11px] text-[var(--text-tertiary)]">
          {t('sync.s3.lastSync', {
            time: formatLocaleDate(config.lastSyncAt, locale),
            summary: config.lastSyncSummary ?? '',
          })}
        </p>
      )}

      {showCorsHelp && (
        <div className="rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] p-3.5 text-xs leading-relaxed text-[var(--sem-warn-fg)]">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{t('sync.s3.corsTitle')}</span>
          </div>
          <p className="mt-1">{t('sync.s3.corsBody')}</p>
        </div>
      )}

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

      {restoreModalOpen && (
        <div
          className="folio-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setRestoreModalOpen(false)}
        >
          <div
            className="folio-glass w-full max-w-md rounded-2xl bg-[var(--surface-container)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              {t('sync.s3.restoreModal.title')}
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              {t('sync.s3.restoreModal.detail')}
            </p>
            <div className="mt-3 space-y-2 text-xs">
              <label className="flex cursor-pointer items-center gap-2 rounded-xl bg-[var(--surface-hover)] px-3 py-2">
                <input
                  type="radio"
                  name="s3-restore-mode"
                  checked={restoreMode === 'smart_merge'}
                  onChange={() => setRestoreMode('smart_merge')}
                  className="accent-[var(--accent-primary)]"
                />
                <span className="text-[var(--text-primary)]">
                  {t('sync.s3.restoreModal.modeMerge')}
                </span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 rounded-xl bg-[var(--surface-hover)] px-3 py-2">
                <input
                  type="radio"
                  name="s3-restore-mode"
                  checked={restoreMode === 'overwrite_local'}
                  onChange={() => setRestoreMode('overwrite_local')}
                  className="accent-[var(--sem-danger-fg)]"
                />
                <span className="text-[var(--sem-danger-fg)]">
                  {t('sync.s3.restoreModal.modeOverwrite')}
                </span>
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRestoreModalOpen(false)}
                className="rounded-xl border border-[var(--divider)] px-3.5 py-2 text-xs text-[var(--text-primary)]"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void executeRestore()}
                className={`rounded-xl px-4 py-2 text-xs font-medium text-white ${
                  restoreMode === 'overwrite_local'
                    ? 'bg-[var(--sem-danger-fg)] hover:bg-[#7F1D1D]'
                    : 'bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)]'
                }`}
              >
                {restoreMode === 'overwrite_local'
                  ? t('sync.s3.restoreModal.confirmOverwrite')
                  : t('sync.s3.restoreModal.confirmMerge')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
