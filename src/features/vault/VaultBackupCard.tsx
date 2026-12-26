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
        `已导出完整离线包 ${res.fileName}（约 ${formatSizeLabel(res.sizeKB)}）：含 ${res.manifest.counts.mistakes} 条错题记录、${res.manifest.counts.notes} 条笔记、${res.manifest.counts.pdfDocuments} 份文档/笔记本、${res.manifest.counts.voiceNotes} 条语音文字、${res.manifest.counts.overviewCards} 张速览图、${res.manifest.counts.insightCards} 条福至心灵洞察（不含 API Key 与网盘密码）。`,
      );
      await refreshEstimate(includeOriginalFiles);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导出 .zip 备份失败');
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
          setErrorMsg(res.reason ?? '.zip 备份包校验失败');
          return;
        }
        setPendingImport({ kind: 'zip', bundle: res.bundle });
        return;
      }

      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const checked = validateBackupPayload(parsed);
      if (!checked.valid || !checked.payload || !checked.summary) {
        setErrorMsg(checked.reason ?? '备份文件校验失败，请确认选择 .zip 或 V1 .json 备份文件。');
        return;
      }
      setPendingImport({
        kind: 'legacy_json',
        payload: checked.payload,
        summary: checked.summary,
      });
    } catch {
      setErrorMsg('无法读取该备份文件，请确认文件未损坏。');
    }
  };

  const confirmImport = async (mode: 'smart_merge' | 'overwrite_local') => {
    if (!pendingImport) return;
    setIsWorking(true);
    setErrorMsg('');
    try {
      if (pendingImport.kind === 'zip') {
        const report = await restoreFromZipBundle(pendingImport.bundle, mode);
        const missingTip =
          report.missingBlobDocs > 0
            ? `（其中 ${report.missingBlobDocs} 份文档未携带原文件，打开时可一键重新关联本地原文件）`
            : '';
        setNotice(
          `${mode === 'smart_merge' ? '智能合并' : '覆盖恢复'}完成：更新 ${report.mistakesApplied} 条错题、${report.notesApplied} 条笔记、${report.documentsApplied} 份文档、${report.annotationsApplied} 页批注、${report.voiceNotesApplied} 条语音文字、${report.overviewCardsApplied} 张速览图、${report.insightCardsApplied} 条洞察${missingTip}。已安全保留本机 API Key 与网盘配置！`,
        );
      } else {
        const res = await importBackupPayload(
          pendingImport.payload,
          mode === 'smart_merge' ? 'merge' : 'replace',
        );
        setNotice(
          `兼容导入 V1 JSON 完成（${mode === 'smart_merge' ? '智能合并' : '覆盖恢复'}）：导入 ${res.importedMistakes} 道错题、${res.importedNotes} 条笔记。已安全保留本机 API Key 与网盘配置！`,
        );
      }
      setPendingImport(null);
      onBackupChanged();
      await refreshEstimate(includeOriginalFiles);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导入恢复失败');
    } finally {
      setIsWorking(false);
    }
  };

  return (
    <div className="rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
            <Archive className="h-4 w-4 text-[var(--accent-primary)]" />
            完整离线备份与恢复（.zip 全量包 / 兼容旧 .json）
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            涵盖错题、笔记、文档批注、纸张笔记本、语音文字、信息速览图与福至心灵洞察。
          </p>
          <p className="mt-1 inline-flex items-center gap-1 rounded-lg bg-[var(--accent-container)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-on-container)]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
            默认严格排除 API Key 与网盘密码；覆盖恢复绝不清空本机密钥与网盘配置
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
            导出 .zip 备份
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
            导入 .zip / .json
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
          <span>同时打包原文档文件（PDF / PPT / Word / 笔记本等）</span>
        </label>
        {estimate && (
          <div className="text-[11px] text-[var(--text-secondary)]">
            预估体积：
            <strong className="text-[var(--text-primary)]">
              {formatSizeLabel(estimate.totalEstimatedKB)}
            </strong>
            <span className="ml-1 text-[var(--text-tertiary)]">
              （笔记与批注 {formatSizeLabel(estimate.textAndAnnotationsKB)} · 本机原文档 {estimate.docsWithLocalBlobCount} 份共 {formatSizeLabel(estimate.originalFilesKB)}）
            </span>
          </div>
        )}
      </div>

      {estimate?.isLargeBundle && (
        <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-2 text-[11px] text-[var(--sem-warn-fg)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            当前包含原文档后的预估备份包已超过 50 MB，在低内存手机/平板上压缩可能较慢，请耐心等待或取消勾选原文档单独备份笔记与批注。
          </span>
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
              已校验 .zip 备份包（导出时间：{pendingImport.bundle.manifest.exportedAt.slice(0, 19).replace('T', ' ')}）：
              含 {pendingImport.bundle.manifest.counts.mistakes} 条错题、
              {pendingImport.bundle.manifest.counts.notes} 条笔记、
              {pendingImport.bundle.manifest.counts.pdfDocuments} 份文档/笔记本（原文件 {pendingImport.bundle.manifest.counts.originalBlobs} 份）、
              {pendingImport.bundle.manifest.counts.pdfPageAnnotations} 页批注、
              {pendingImport.bundle.manifest.counts.voiceNotes} 条语音文字、
              {pendingImport.bundle.manifest.counts.overviewCards} 张速览图、
              {pendingImport.bundle.manifest.counts.insightCards} 条洞察。
            </p>
          ) : (
            <p className="font-medium">
              已校验旧版 V1 JSON（导出时间：{pendingImport.summary.exportedAt.slice(0, 19).replace('T', ' ')}）：
              含 {pendingImport.summary.mistakeCount} 道错题、{pendingImport.summary.noteCount} 条笔记。
            </p>
          )}
          <p className="mt-1 text-[11px] opacity-90">
            无论选哪种模式，都会<strong>保留你本机现有的 API Key 和网盘账号密码</strong>不被清空。
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isWorking}
              onClick={() => void confirmImport('smart_merge')}
              className="rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              智能合并（按时间保留最新）
            </button>
            <button
              type="button"
              disabled={isWorking}
              onClick={() => void confirmImport('overwrite_local')}
              className="rounded-lg bg-[var(--sem-danger-fg)] px-3 py-1.5 font-medium text-[var(--surface-base)] hover:bg-[#7F1D1D] disabled:opacity-60"
            >
              覆盖恢复（仅替换学习数据，保留本机密钥）
            </button>
            <button
              type="button"
              onClick={() => setPendingImport(null)}
              className="rounded-lg border border-[var(--sem-warn-fg)]/25 bg-[var(--surface-container)] px-3 py-1.5 text-[var(--sem-warn-fg)]"
            >
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
