import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Camera,
  Download,
  History,
  Loader2,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { db } from '../../db/database';
import type { LocalSnapshotReason, LocalSnapshotRecord } from '../../db/types';
import { formatLocaleDate, useI18n, type TranslationKey } from '../../i18n';
import { registerBackHandler } from '../../platform/backHandler';
import { saveOrShareExportFile } from '../../platform/fileExport';
import { formatSizeLabel } from '../../services/backup/zipBackupService';
import {
  SnapshotRestoreError,
  restoreLocalSnapshot,
} from '../../services/snapshots/restoreGuard';
import {
  DEFAULT_LOCAL_SNAPSHOT_CONFIG,
  SNAPSHOT_CONFIG_KEY,
  SNAPSHOT_STATE_KEY,
  createLocalSnapshot,
  deleteLocalSnapshot,
  formatSnapshotExportFileName,
  getLocalSnapshotConfig,
  getSnapshotPayloadBlob,
  listLocalSnapshots,
  runDailyAutoSnapshotIfDue,
  saveLocalSnapshotConfig,
  type LocalSnapshotConfig,
  type LocalSnapshotState,
  type SnapshotScheduleMode,
} from '../../services/snapshots/snapshotService';

interface SnapshotHistoryCardProps {
  onDataChanged: () => void;
}

const REASON_LABEL_KEYS: Record<LocalSnapshotReason, TranslationKey> = {
  manual: 'snapshot.reason.manual',
  auto: 'snapshot.reason.auto',
  'pre-restore': 'snapshot.reason.pre-restore',
};

export function SnapshotHistoryCard({ onDataChanged }: SnapshotHistoryCardProps) {
  const { t, locale } = useI18n();
  const snapshots = useLiveQuery(() => listLocalSnapshots(db).catch(() => null), []);
  const configRow = useLiveQuery(() => db.appSettings.get(SNAPSHOT_CONFIG_KEY), []);
  const stateRow = useLiveQuery(() => db.appSettings.get(SNAPSHOT_STATE_KEY), []);

  const config: LocalSnapshotConfig = (() => {
    const raw = configRow?.value as Partial<LocalSnapshotConfig> | undefined;
    if (!raw || typeof raw !== 'object') return DEFAULT_LOCAL_SNAPSHOT_CONFIG;
    return {
      enabled:
        typeof raw.enabled === 'boolean'
          ? raw.enabled
          : DEFAULT_LOCAL_SNAPSHOT_CONFIG.enabled,
      mode:
        raw.mode === 'before_cloud_restore' || raw.mode === 'daily'
          ? raw.mode
          : DEFAULT_LOCAL_SNAPSHOT_CONFIG.mode,
    };
  })();

  const state = (stateRow?.value as LocalSnapshotState | undefined) ?? {};

  const [busyMsg, setBusyMsg] = useState('');
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<LocalSnapshotRecord | null>(null);

  useEffect(() => {
    if (!pendingRestore) return undefined;
    return registerBackHandler(() => {
      setPendingRestore(null);
      return true;
    });
  }, [pendingRestore]);

  const updateConfig = async (patch: Partial<LocalSnapshotConfig>) => {
    setErrorMsg('');
    try {
      const latest = await getLocalSnapshotConfig(db);
      await saveLocalSnapshotConfig({ ...latest, ...patch }, db);
    } catch {
      setErrorMsg(t('snapshot.errorGeneric'));
    }
  };

  const handleCreateManual = async () => {
    setBusyMsg(t('snapshot.creating'));
    setNotice('');
    setErrorMsg('');
    try {
      const res = await createLocalSnapshot({ reason: 'manual' });
      setNotice(
        t('snapshot.created', {
          size: formatSizeLabel(res.snapshot.sizeBytes / 1024),
        }),
      );
    } catch {
      setErrorMsg(t('snapshot.errorGeneric'));
    } finally {
      setBusyMsg('');
    }
  };

  const handleRetryAuto = async () => {
    setBusyMsg(t('snapshot.creating'));
    setNotice('');
    setErrorMsg('');
    try {
      const res = await runDailyAutoSnapshotIfDue();
      if (res.created && res.snapshot) {
        setNotice(
          t('snapshot.autoCreated', {
            size: formatSizeLabel(res.snapshot.sizeBytes / 1024),
          }),
        );
      } else if (res.skippedReason === 'error') {
        setErrorMsg(t('snapshot.lastAutoFailed'));
      }
    } catch {
      setErrorMsg(t('snapshot.lastAutoFailed'));
    } finally {
      setBusyMsg('');
    }
  };

  const handleExport = async (meta: LocalSnapshotRecord) => {
    setBusyMsg(t('snapshot.exporting'));
    setNotice('');
    setErrorMsg('');
    try {
      const loaded = await getSnapshotPayloadBlob(meta.id);
      if (!loaded) {
        setErrorMsg(t('snapshot.errorNotFound'));
        return;
      }
      const fileName = formatSnapshotExportFileName(loaded.meta);
      await saveOrShareExportFile({
        blob: loaded.blob,
        fileName,
        mimeType: 'application/zip',
        shareTitle: fileName,
      });
      setNotice(t('snapshot.exported', { name: fileName }));
    } catch {
      setErrorMsg(t('snapshot.errorGeneric'));
    } finally {
      setBusyMsg('');
    }
  };

  const handleConfirmDelete = async (id: string) => {
    setConfirmDeleteId(null);
    setNotice('');
    setErrorMsg('');
    try {
      await deleteLocalSnapshot(id);
      setNotice(t('snapshot.deleted'));
    } catch {
      setErrorMsg(t('snapshot.errorGeneric'));
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore) return;
    const target = pendingRestore;
    setPendingRestore(null);
    setBusyMsg(t('snapshot.restoring'));
    setNotice('');
    setErrorMsg('');
    try {
      await restoreLocalSnapshot(target.id);
      setNotice(t('snapshot.restored'));
      onDataChanged();
    } catch (err) {
      if (err instanceof SnapshotRestoreError) {
        if (err.code === 'not_found') setErrorMsg(t('snapshot.errorNotFound'));
        else if (err.code === 'invalid') setErrorMsg(t('snapshot.errorInvalid'));
        else if (err.code === 'pre_restore_failed') setErrorMsg(t('snapshot.errorPreRestore'));
        else setErrorMsg(t('snapshot.errorGeneric'));
      } else {
        setErrorMsg(t('snapshot.errorGeneric'));
      }
    } finally {
      setBusyMsg('');
    }
  };

  const isBusy = Boolean(busyMsg);

  return (
    <section
      data-testid="snapshot-history"
      className="folio-card space-y-4 rounded-3xl bg-[var(--surface-container)] p-4 text-xs text-[var(--text-secondary)] sm:p-5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <History size={17} className="shrink-0 text-[var(--accent-primary)]" />
            <span>{t('snapshot.title')}</span>
          </h2>
          <p className="leading-relaxed">{t('snapshot.desc')}</p>
        </div>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void handleCreateManual()}
          className="inline-flex min-h-10 shrink-0 self-start items-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-4 font-medium text-[var(--accent-on-primary)] transition hover:bg-[var(--accent-hover)] disabled:opacity-50 sm:self-auto"
        >
          {isBusy ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <Camera size={14} />
          )}
          <span>{t('snapshot.createNow')}</span>
        </button>
      </div>

      <div className="space-y-3 rounded-2xl bg-[var(--surface-base)]/80 p-3.5">
        <label className="flex cursor-pointer items-center justify-between gap-3">
          <span className="font-medium text-[var(--text-primary)]">
            {t('snapshot.enableLabel')}
          </span>
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(e) => void updateConfig({ enabled: e.target.checked })}
            className="h-4 w-4 shrink-0 rounded accent-[var(--accent-primary)]"
          />
        </label>

        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
          <label
            htmlFor="snapshot-schedule-mode"
            className="font-medium text-[var(--text-secondary)]"
          >
            {t('snapshot.modeLabel')}
          </label>
          <select
            id="snapshot-schedule-mode"
            value={config.mode}
            disabled={!config.enabled}
            onChange={(e) =>
              void updateConfig({ mode: e.target.value as SnapshotScheduleMode })
            }
            className="min-h-10 w-full min-w-0 rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-3 py-1.5 text-xs text-[var(--text-primary)] disabled:opacity-50 sm:w-auto sm:max-w-[260px]"
          >
            <option value="daily">{t('snapshot.modeDaily')}</option>
            <option value="before_cloud_restore">{t('snapshot.modeBeforeCloud')}</option>
          </select>
        </div>

        <p className="text-[11px] leading-relaxed text-[var(--text-tertiary)]">
          {t('snapshot.retentionHint')}
        </p>
      </div>

      {state.lastAutoError && config.enabled && config.mode === 'daily' && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--sem-warn-bg)] px-3.5 py-2.5 text-[var(--sem-warn-fg)]"
        >
          <span className="min-w-0 flex-1 leading-relaxed">
            {t('snapshot.lastAutoFailed')}
          </span>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleRetryAuto()}
            className="min-h-9 shrink-0 rounded-full bg-[var(--surface-container)] px-3 font-medium text-[var(--sem-warn-fg)] disabled:opacity-50"
          >
            {t('snapshot.retryBtn')}
          </button>
        </div>
      )}

      <div aria-live="polite" className="space-y-2">
        {busyMsg && (
          <div className="flex items-center gap-2 rounded-2xl bg-[var(--accent-container)] px-3.5 py-2 text-[var(--accent-on-container)]">
            <Loader2 size={14} className="shrink-0 animate-spin" />
            <span>{busyMsg}</span>
          </div>
        )}
        {notice && (
          <p
            role="status"
            className="rounded-2xl bg-[var(--accent-container)] px-3.5 py-2 text-[var(--accent-on-container)]"
          >
            {notice}
          </p>
        )}
        {errorMsg && (
          <p
            role="alert"
            className="rounded-2xl bg-[var(--sem-danger-bg)] px-3.5 py-2 text-[var(--sem-danger-fg)]"
          >
            {errorMsg}
          </p>
        )}
      </div>

      {snapshots === null ? (
        <p role="alert" className="text-[var(--sem-danger-fg)]">
          {t('snapshot.errorGeneric')}
        </p>
      ) : !snapshots || snapshots.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-base)]/60 px-4 py-5 text-center text-[var(--text-tertiary)]">
          {t('snapshot.empty')}
        </p>
      ) : (
        <ul className="space-y-2">
          {snapshots.map((snap) => (
            <li
              key={snap.id}
              className="flex flex-col gap-2.5 rounded-2xl bg-[var(--surface-base)]/80 p-3.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium tabular-nums text-[var(--text-primary)]">
                    {formatLocaleDate(snap.createdAt, locale)}
                  </span>
                  <span
                    className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      snap.reason === 'manual'
                        ? 'bg-[var(--accent-container)] text-[var(--accent-on-container)]'
                        : snap.reason === 'pre-restore'
                          ? 'bg-[var(--sem-warn-bg)] text-[var(--sem-warn-fg)]'
                          : 'bg-[var(--surface-hover-strong)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {t(REASON_LABEL_KEYS[snap.reason])}
                  </span>
                  <span className="tabular-nums text-[11px] text-[var(--text-tertiary)]">
                    {formatSizeLabel(snap.sizeBytes / 1024)}
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  {t('snapshot.summary', {
                    docs: snap.summary.docCount,
                    notes: snap.summary.noteCount,
                    mistakes: snap.summary.mistakeCount,
                  })}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {confirmDeleteId === snap.id ? (
                  <>
                    <span className="mr-1 text-[11px] text-[var(--sem-danger-fg)]">
                      {t('snapshot.confirmDeleteText')}
                    </span>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleConfirmDelete(snap.id)}
                      className="min-h-9 rounded-full bg-[var(--sem-danger-bg)] px-3 font-semibold text-[var(--sem-danger-fg)]"
                    >
                      {t('common.confirm')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="min-h-9 rounded-full bg-[var(--surface-hover)] px-3 text-[var(--text-primary)]"
                    >
                      {t('common.cancel')}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setPendingRestore(snap)}
                      className="inline-flex min-h-9 items-center gap-1 rounded-full bg-[var(--accent-container)] px-3 font-medium text-[var(--accent-on-container)] disabled:opacity-50"
                    >
                      <RotateCcw size={13} />
                      <span>{t('snapshot.restoreBtn')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleExport(snap)}
                      className="inline-flex min-h-9 items-center gap-1 rounded-full bg-[var(--surface-hover)] px-3 font-medium text-[var(--text-primary)] disabled:opacity-50"
                    >
                      <Download size={13} />
                      <span>{t('snapshot.exportBtn')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setConfirmDeleteId(snap.id)}
                      aria-label={t('snapshot.deleteBtn')}
                      className="inline-flex min-h-9 items-center gap-1 rounded-full bg-[var(--surface-hover)] px-2.5 text-[var(--sem-danger-fg)] disabled:opacity-50"
                    >
                      <Trash2 size={13} />
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {pendingRestore && (
        <div
          className="folio-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setPendingRestore(null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setPendingRestore(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="folio-glass w-full max-w-md rounded-2xl bg-[var(--surface-container)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              {t('snapshot.confirmRestoreTitle')}
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              {t('snapshot.confirmRestoreDesc')}
            </p>
            <p className="mt-2 rounded-xl bg-[var(--surface-hover)] px-3 py-2 text-[11px] tabular-nums text-[var(--text-primary)]">
              {formatLocaleDate(pendingRestore.createdAt, locale)} ·{' '}
              {t(REASON_LABEL_KEYS[pendingRestore.reason])} ·{' '}
              {formatSizeLabel(pendingRestore.sizeBytes / 1024)}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingRestore(null)}
                className="min-h-10 rounded-full border border-[var(--divider)] px-4 text-xs text-[var(--text-primary)]"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmRestore()}
                className="min-h-10 rounded-full bg-[var(--accent-primary)] px-4 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
              >
                {t('snapshot.confirmRestoreBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
