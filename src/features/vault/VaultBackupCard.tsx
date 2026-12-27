import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Archive, Download, Loader2, ShieldCheck, Upload } from 'lucide-react';
import {
  importBackupPayload,
  validateBackupPayload,
  type WorkbenchBackupPayload,
} from '../../services/backup/backupService';
import {
  estimateSyncPayloadSize,
  exportFullZipBackup,
  formatSizeLabel,
  parseAndValidateZipBundle,
  restoreFromZipBundle,
  type ParsedSyncBundle,
  type SyncEstimateStats,
} from '../../services/backup/zipBackupService';
import { useI18n } from '../../i18n';

interface VaultBackupCardProps {
  onBackupChanged: () => void;
}

type PendingImport =
  | { kind: 'zip'; bundle: ParsedSyncBundle }
  | {
      kind: 'legacy_json';
      payload: WorkbenchBackupPayload;
      summary: {
        exportedAt: string;
        mistakeCount: number;
        noteCount: number;
        includesApiKeys: boolean;
      };
    };

export function VaultBackupCard({ onBackupChanged }: VaultBackupCardProps) {
  const { t } = useI18n();
  const [includeOriginalFiles, setIncludeOriginalFiles] = useState(false);
  const [estimate, setEstimate] = useState<SyncEstimateStats | null>(null);
  const [isWorking, setIsWorking] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refreshEstimate = async (withOriginals: boolean) => {
    try {
      const stats = await estimateSyncPayloadSize(withOriginals);
      setEstimate(stats);
    } catch {
      // 忽略首次读取异常
    }
  };

  useEffect(() => {
    void refreshEstimate(includeOriginalFiles);
  }, [includeOriginalFiles]);

  const handleExportZip = async () => {
    setErrorMsg('');
    setNotice('');
    setIsWorking(true);
    try {
      const res = await exportFullZipBackup({ includeOriginalFiles });
      setNotice(
        t('backup.exportDone', {
          name: res.fileName,
          size: formatSizeLabel(res.sizeKB),
          mistakes: res.manifest.counts.mistakes,
          notes: res.manifest.counts.notes,
          docs: res.manifest.counts.pdfDocuments,
          voice: res.manifest.counts.voiceNotes,
          cards: res.manifest.counts.overviewCards,
          insights: res.manifest.counts.insightCards,
        }),
      );
      await refreshEstimate(includeOriginalFiles);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('backup.exportFail'));
    } finally {
      setIsWorking(false);
    }
  };

  const handleSelectImport = async (file: File) => {
    setNotice('');
    setErrorMsg('');
    setPendingImport(null);
    const lower = file.name.toLowerCase();

    try {
      if (lower.endsWith('.zip') || file.type === 'application/zip') {
        const res = await parseAndValidateZipBundle(file);
        if (!res.valid || !res.bundle) {
          setErrorMsg(res.reason ?? t('backup.zipInvalid'));
          return;
        }
        setPendingImport({ kind: 'zip', bundle: res.bundle });
        return;
      }

      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const checked = validateBackupPayload(parsed);
      if (!checked.valid || !checked.payload || !checked.summary) {
        setErrorMsg(checked.reason ?? t('backup.jsonInvalid'));
        return;
      }
      setPendingImport({
        kind: 'legacy_json',
        payload: checked.payload,
        summary: checked.summary,
      });
    } catch {
      setErrorMsg(t('backup.readFail'));
    }
  };

  const confirmImport = async (mode: 'smart_merge' | 'overwrite_local') => {
    if (!pendingImport) return;
    setIsWorking(true);
    setErrorMsg('');
    try {
      const modeLabel = mode === 'smart_merge' ? t('backup.modeMerge') : t('backup.modeOverwrite');
      if (pendingImport.kind === 'zip') {
        const report = await restoreFromZipBundle(pendingImport.bundle, mode);
        const missingTip =
          report.missingBlobDocs > 0
            ? t('backup.missingBlobTip', { n: report.missingBlobDocs })
            : '';
        setNotice(
          t('backup.zipRestored', {
            mode: modeLabel,
            mistakes: report.mistakesApplied,
            notes: report.notesApplied,
            docs: report.documentsApplied,
            annos: report.annotationsApplied,
            voice: report.voiceNotesApplied,
            cards: report.overviewCardsApplied,
            insights: report.insightCardsApplied,
            missing: missingTip,
          }),
        );
      } else {
        const res = await importBackupPayload(
          pendingImport.payload,
          mode === 'smart_merge' ? 'merge' : 'replace',
        );
        setNotice(
          t('backup.jsonRestored', {
            mode: modeLabel,
            mistakes: res.importedMistakes,
            notes: res.importedNotes,
          }),
        );
      }
      setPendingImport(null);
      onBackupChanged();
      await refreshEstimate(includeOriginalFiles);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('backup.importFail'));
    } finally {
      setIsWorking(false);
    }
  };

  return (
    <div className="folio-card rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
            <Archive className="h-4 w-4 text-[var(--accent-primary)]" />
            {t('backup.title')}
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {t('backup.desc')}
          </p>
          <p className="mt-1 inline-flex items-center gap-1 rounded-lg bg-[var(--accent-container)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-on-container)]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
            {t('backup.privacyBadge')}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={isWorking}
            onClick={() => void handleExportZip()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-3.5 py-2 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            {isWorking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            {t('backup.exportZip')}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip,.json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleSelectImport(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={isWorking}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[#EFECE2] disabled:opacity-60"
          >
            <Upload className="h-3.5 w-3.5" />
            {t('backup.importBtn')}
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-col gap-2 rounded-xl bg-[var(--surface-hover)] p-3 text-xs sm:flex-row sm:items-center sm:justify-between">
        <label className="inline-flex cursor-pointer items-center gap-2 text-[var(--text-primary)]">
          <input
            type="checkbox"
            checked={includeOriginalFiles}
            onChange={(e) => setIncludeOriginalFiles(e.target.checked)}
            className="rounded border-[var(--divider)] text-[var(--accent-primary)] accent-[var(--accent-primary)]"
          />
          <span>{t('backup.includeOriginals')}</span>
        </label>
        {estimate && (
          <div className="text-[11px] text-[var(--text-secondary)]">
            {t('backup.estimateLabel')}
            <strong className="text-[var(--text-primary)]">
              {formatSizeLabel(estimate.totalEstimatedKB)}
            </strong>
            <span className="ml-1 text-[var(--text-tertiary)]">
              {t('backup.estimateBreakdown', {
                textSize: formatSizeLabel(estimate.textAndAnnotationsKB),
                count: estimate.docsWithLocalBlobCount,
                origSize: formatSizeLabel(estimate.originalFilesKB),
              })}
            </span>
          </div>
        )}
      </div>

      {estimate?.isLargeBundle && (
        <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-2 text-[11px] text-[var(--sem-warn-fg)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t('backup.largeWarn')}</span>
        </div>
      )}

      {notice && (
        <div className="mt-2.5 rounded-xl bg-[var(--accent-container)] px-3 py-2 text-xs leading-relaxed text-[var(--accent-on-container)]">
          {notice}
        </div>
      )}
      {errorMsg && (
        <div className="mt-2.5 rounded-xl bg-[var(--sem-danger-bg)] px-3 py-2 text-xs text-[var(--sem-danger-fg)]">
          {errorMsg}
        </div>
      )}

      {pendingImport && (
        <div className="mt-3 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] p-3.5 text-xs text-[var(--sem-warn-fg)]">
          {pendingImport.kind === 'zip' ? (
            <p className="font-medium leading-relaxed">
              {t('backup.pendingZip', {
                time: pendingImport.bundle.manifest.exportedAt.slice(0, 19).replace('T', ' '),
                mistakes: pendingImport.bundle.manifest.counts.mistakes,
                notes: pendingImport.bundle.manifest.counts.notes,
                docs: pendingImport.bundle.manifest.counts.pdfDocuments,
                blobs: pendingImport.bundle.manifest.counts.originalBlobs,
                annos: pendingImport.bundle.manifest.counts.pdfPageAnnotations,
                voice: pendingImport.bundle.manifest.counts.voiceNotes,
                cards: pendingImport.bundle.manifest.counts.overviewCards,
                insights: pendingImport.bundle.manifest.counts.insightCards,
              })}
            </p>
          ) : (
            <p className="font-medium">
              {t('backup.pendingJson', {
                time: pendingImport.summary.exportedAt.slice(0, 19).replace('T', ' '),
                mistakes: pendingImport.summary.mistakeCount,
                notes: pendingImport.summary.noteCount,
              })}
            </p>
          )}
          <p className="mt-1 text-[11px] opacity-90">{t('backup.pendingKeepKeys')}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isWorking}
              onClick={() => void confirmImport('smart_merge')}
              className="rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              {t('backup.btnMerge')}
            </button>
            <button
              type="button"
              disabled={isWorking}
              onClick={() => void confirmImport('overwrite_local')}
              className="rounded-lg bg-[var(--sem-danger-fg)] px-3 py-1.5 font-medium text-[var(--surface-base)] hover:bg-[#7F1D1D] disabled:opacity-60"
            >
              {t('backup.btnOverwrite')}
            </button>
            <button
              type="button"
              onClick={() => setPendingImport(null)}
              className="rounded-lg border border-[var(--sem-warn-fg)]/25 bg-[var(--surface-container)] px-3 py-1.5 text-[var(--sem-warn-fg)]"
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
