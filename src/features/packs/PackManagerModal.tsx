import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Check,
  Download,
  ImagePlus,
  Loader2,
  Package,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { db } from '../../db/database';
import type { PackAssetKind, PackAssetRecord, PaperTemplateType } from '../../db/types';
import { useI18n, type TranslationKey } from '../../i18n';
import { registerBackHandler } from '../../platform/backHandler';
import { saveOrShareExportFile } from '../../platform/fileExport';
import { formatSizeLabel } from '../../services/backup/zipBackupService';
import {
  BUILTIN_PAPER_TEMPLATES,
  PACK_FILE_EXTENSION,
  PackError,
  commitPackImport,
  createLocalPackAsset,
  deletePackAsset,
  exportPackFromDbIds,
  inspectPackFile,
  listPackAssets,
  type PackConflictStrategy,
  type PackErrorCode,
  type PackPreview,
} from '../../services/packs';

export type PackPickerMode = 'none' | 'elements' | 'template' | 'cover';

export interface PackManagerModalProps {
  open: boolean;
  onClose: () => void;
  initialFilter?: 'all' | PackAssetKind;
  pickerMode?: PackPickerMode;
  onPickAsset?: (asset: PackAssetRecord) => void;
}

const KIND_LABEL_KEYS: Record<PackAssetKind, TranslationKey> = {
  template: 'pack.kind.template',
  elements: 'pack.kind.elements',
  cover: 'pack.kind.cover',
};

const TEMPLATE_LABEL_KEYS: Record<PaperTemplateType, TranslationKey> = {
  lined: 'pdf.tpl.lined',
  grid: 'pdf.tpl.grid',
  dot: 'pdf.tpl.dot',
  cornell: 'pdf.tpl.cornell',
};

const PACK_ERR_KEYS: Record<PackErrorCode, TranslationKey> = {
  invalid_zip: 'pack.err.invalid_zip',
  too_large: 'pack.err.too_large',
  too_many_assets: 'pack.err.too_many_assets',
  unsupported_zip_feature: 'pack.err.unsupported_zip_feature',
  unsafe_zip_entry: 'pack.err.unsafe_zip_entry',
  unsafe_path: 'pack.err.unsafe_path',
  duplicate_entry: 'pack.err.duplicate_entry',
  missing_manifest: 'pack.err.missing_manifest',
  invalid_manifest: 'pack.err.invalid_manifest',
  manifest_mismatch: 'pack.err.manifest_mismatch',
  ambiguous_kind: 'pack.err.ambiguous_kind',
  unsupported_asset_type: 'pack.err.unsupported_asset_type',
  invalid_signature: 'pack.err.invalid_signature',
  image_too_large: 'pack.err.image_too_large',
  invalid_json_template: 'pack.err.invalid_json_template',
  unsafe_svg: 'pack.err.unsafe_svg',
  svg_requires_dom: 'pack.err.svg_requires_dom',
  prototype_pollution: 'pack.err.prototype_pollution',
  empty_selection: 'pack.err.empty_selection',
  name_conflict: 'pack.err.name_conflict',
  storage_error: 'pack.err.storage_error',
};

function BuiltinPaperMiniPreview({ template }: { template: PaperTemplateType }) {
  const style =
    template === 'lined'
      ? {
          backgroundImage:
            'repeating-linear-gradient(to bottom, transparent 0, transparent 9px, #D6D3C6 9px, #D6D3C6 10px)',
        }
      : template === 'grid'
        ? {
            backgroundImage:
              'linear-gradient(to right, #DCDAD0 1px, transparent 1px), linear-gradient(to bottom, #DCDAD0 1px, transparent 1px)',
            backgroundSize: '10px 10px',
          }
        : template === 'dot'
          ? {
              backgroundImage: 'radial-gradient(#B5B1A3 1px, transparent 1px)',
              backgroundSize: '9px 9px',
            }
          : {
              backgroundImage:
                'linear-gradient(to bottom, #EAF3F0 0 22%, transparent 22%), linear-gradient(to top, #FFF8EB 0 22%, transparent 22%), linear-gradient(to right, #F7F5EE 0 28%, transparent 28%)',
            };
  return (
    <div
      className="h-full w-full rounded-lg border border-[#DCD8C8] bg-[#FFFEFA]"
      style={style}
      aria-hidden="true"
    />
  );
}

function SafeBlobPreview({
  blob,
  alt,
  builtinTemplate,
}: {
  blob: Blob;
  alt: string;
  builtinTemplate?: PaperTemplateType;
}) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (builtinTemplate) {
      setUrl(null);
      return undefined;
    }
    const nextUrl = URL.createObjectURL(blob);
    setUrl(nextUrl);
    return () => {
      try {
        URL.revokeObjectURL(nextUrl);
      } catch {
        // Ignore revoke errors
      }
    };
  }, [blob, builtinTemplate]);

  if (builtinTemplate) {
    return <BuiltinPaperMiniPreview template={builtinTemplate} />;
  }
  if (!url) {
    return <div className="h-full w-full rounded-lg bg-[var(--surface-hover)]" />;
  }
  // Display validated assets strictly inside <img> context (never inline SVG or dangerouslySetInnerHTML)
  return (
    <img
      src={url}
      alt={alt}
      draggable={false}
      className="h-full w-full rounded-lg bg-[#FFFEFA] object-contain"
    />
  );
}

export function PackManagerModal({
  open,
  onClose,
  initialFilter = 'all',
  pickerMode = 'none',
  onPickAsset,
}: PackManagerModalProps) {
  const { t } = useI18n();
  const assets = useLiveQuery(() => listPackAssets(undefined, db).catch(() => []), [], []);

  const [filter, setFilter] = useState<'all' | PackAssetKind>(initialFilter);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Import preview state
  const [preview, setPreview] = useState<PackPreview | null>(null);
  const [conflictStrategy, setConflictStrategy] = useState<PackConflictStrategy>('keep_both');

  // Create from local image state
  const [createOpen, setCreateOpen] = useState(false);
  const [createKind, setCreateKind] = useState<PackAssetKind>(
    pickerMode === 'template' ? 'template' : pickerMode === 'cover' ? 'cover' : 'elements',
  );
  const [createName, setCreateName] = useState('');
  const [createFile, setCreateFile] = useState<File | null>(null);

  // Export panel state
  const [exportOpen, setExportOpen] = useState(false);
  const [exportName, setExportName] = useState('');
  const [exportAuthor, setExportAuthor] = useState('');
  const [exportDesc, setExportDesc] = useState('');
  const [exportBuiltins, setExportBuiltins] = useState<PaperTemplateType[]>([]);

  const packFileInputRef = useRef<HTMLInputElement>(null);
  const createFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setFilter(initialFilter);
      setCreateKind(
        pickerMode === 'template' ? 'template' : pickerMode === 'cover' ? 'cover' : 'elements',
      );
      setErrorMsg('');
      setNotice('');
      setConfirmDeleteId(null);
    } else {
      setPreview(null);
      setCreateOpen(false);
      setExportOpen(false);
    }
  }, [open, initialFilter, pickerMode]);

  useEffect(() => {
    if (!open) return undefined;
    return registerBackHandler(() => {
      if (preview) {
        setPreview(null);
        return true;
      }
      if (exportOpen) {
        setExportOpen(false);
        return true;
      }
      if (createOpen) {
        setCreateOpen(false);
        return true;
      }
      onClose();
      return true;
    });
  }, [open, preview, exportOpen, createOpen, onClose]);

  const filteredAssets = useMemo(() => {
    if (filter === 'all') return assets;
    return assets.filter((a) => a.kind === filter);
  }, [assets, filter]);

  const translatePackError = (err: unknown): string => {
    if (err instanceof PackError) {
      return t(PACK_ERR_KEYS[err.code] ?? 'pack.err.invalid_zip');
    }
    return t('pack.err.storage_error');
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSelectPackFile = async (file: File) => {
    setBusy(true);
    setErrorMsg('');
    setNotice('');
    setCreateOpen(false);
    setExportOpen(false);
    try {
      const inspected = await inspectPackFile(file, db);
      setPreview(inspected);
    } catch (err) {
      setPreview(null);
      setErrorMsg(translatePackError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview) return;
    setBusy(true);
    setErrorMsg('');
    setNotice('');
    try {
      const result = await commitPackImport(preview, conflictStrategy, db);
      setNotice(
        t('pack.importResult', {
          imported: result.imported,
          renamed: result.renamed,
          skipped: result.skipped,
        }),
      );
      setPreview(null);
    } catch (err) {
      setErrorMsg(translatePackError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSubmit = async () => {
    if (!createFile) {
      setErrorMsg(t('pack.err.empty_selection'));
      return;
    }
    const displayName = createName.trim() || createFile.name;
    setBusy(true);
    setErrorMsg('');
    setNotice('');
    try {
      const { asset } = await createLocalPackAsset({
        kind: createKind,
        name: displayName,
        file: createFile,
        strategy: 'keep_both',
        targetDb: db,
      });
      setNotice(t('pack.createSuccess', { name: asset.name }));
      setCreateName('');
      setCreateFile(null);
      setCreateOpen(false);
    } catch (err) {
      setErrorMsg(translatePackError(err));
    } finally {
      setBusy(false);
    }
  };

  const openExportPanel = (presetBuiltins = false) => {
    setErrorMsg('');
    setNotice('');
    setPreview(null);
    setCreateOpen(false);
    if (presetBuiltins) {
      setExportBuiltins([...BUILTIN_PAPER_TEMPLATES]);
      setExportName((prev) => prev.trim() || t('pack.builtinDefaultName'));
    }
    setExportOpen(true);
  };

  const handleExportSubmit = async () => {
    const cleanName = exportName.trim();
    if (!cleanName) {
      setErrorMsg(t('pack.err.invalid_manifest'));
      return;
    }
    const builtinInputs = exportBuiltins.map((tpl) => ({
      template: tpl,
      name: `${t('pack.builtinPrefix')}-${t(TEMPLATE_LABEL_KEYS[tpl])}`,
    }));
    if (selectedIds.length === 0 && builtinInputs.length === 0) {
      setErrorMsg(t('pack.err.empty_selection'));
      return;
    }
    setBusy(true);
    setErrorMsg('');
    setNotice('');
    try {
      const res = await exportPackFromDbIds({
        name: cleanName,
        author: exportAuthor.trim(),
        description: exportDesc.trim(),
        assetIds: selectedIds,
        builtinTemplates: builtinInputs,
        targetDb: db,
      });
      await saveOrShareExportFile({
        blob: res.blob,
        fileName: res.fileName,
        mimeType: 'application/zip',
        shareTitle: res.fileName,
      });
      setNotice(
        t('pack.exportSuccess', {
          name: res.fileName,
          count: res.assetCount,
        }),
      );
      setExportOpen(false);
      setSelectedIds([]);
      setExportBuiltins([]);
    } catch (err) {
      setErrorMsg(translatePackError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setConfirmDeleteId(null);
    setErrorMsg('');
    try {
      await deletePackAsset(id, db);
      setSelectedIds((prev) => prev.filter((item) => item !== id));
      setNotice(t('pack.deletedNotice'));
    } catch {
      setErrorMsg(t('pack.err.storage_error'));
    }
  };

  const toggleBuiltin = (tpl: PaperTemplateType) => {
    setExportBuiltins((prev) =>
      prev.includes(tpl) ? prev.filter((item) => item !== tpl) : [...prev, tpl],
    );
  };

  if (!open) return null;

  return (
    <div
      className="folio-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 sm:p-4"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-testid="pack-manager-modal"
        className="folio-glass flex max-h-[90dvh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl bg-[var(--surface-container)] text-xs text-[var(--text-secondary)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--divider-subtle)] px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--text-primary)]">
              <Package size={18} className="shrink-0 text-[var(--accent-primary)]" />
              <span className="truncate">{t('pack.title')}</span>
            </h2>
            <p className="mt-0.5 leading-relaxed text-[var(--text-secondary)]">
              {t('pack.subtitle')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="shrink-0 rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
          >
            <X size={18} />
          </button>
        </div>

        {/* Hidden file inputs */}
        <input
          ref={packFileInputRef}
          type="file"
          accept={`${PACK_FILE_EXTENSION},application/zip,.zip`}
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleSelectPackFile(f);
            e.target.value = '';
          }}
        />
        <input
          ref={createFileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            setCreateFile(f);
            if (f && !createName.trim()) {
              setCreateName(f.name);
            }
            e.target.value = '';
          }}
        />

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-4 sm:px-5">
          {/* Action bar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 'template', 'elements', 'cover'] as const).map((k) => {
                const active = filter === k;
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setFilter(k)}
                    className={`rounded-full px-3 py-1.5 text-[11px] font-medium transition ${
                      active
                        ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                        : 'bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]'
                    }`}
                  >
                    {k === 'all' ? t('pack.filterAll') : t(KIND_LABEL_KEYS[k])}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => packFileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <Upload size={13} />
                <span>{t('pack.importBtn')}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setPreview(null);
                  setExportOpen(false);
                  setCreateOpen((v) => !v);
                }}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-container)] px-3 py-1.5 font-medium text-[var(--accent-on-container)] disabled:opacity-50"
              >
                <Plus size={13} />
                <span>{t('pack.createBtn')}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => openExportPanel(selectedIds.length === 0)}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-hover)] px-3 py-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover-strong)] disabled:opacity-50"
              >
                <Download size={13} />
                <span>
                  {selectedIds.length > 0
                    ? t('pack.exportSelectedBtn', { n: selectedIds.length })
                    : t('pack.exportBuiltinsBtn')}
                </span>
              </button>
            </div>
          </div>

          {/* Feedback */}
          <div aria-live="polite" className="space-y-2">
            {busy && (
              <div className="flex items-center gap-2 rounded-2xl bg-[var(--accent-container)] px-3.5 py-2 text-[var(--accent-on-container)]">
                <Loader2 size={14} className="shrink-0 animate-spin" />
                <span>{t('common.loading')}</span>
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

          {/* Import preview panel */}
          {preview && (
            <section
              data-testid="pack-import-preview"
              className="space-y-3 rounded-2xl border border-[var(--accent-primary)]/30 bg-[var(--surface-base)] p-3.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    {t('pack.previewTitle')} · {preview.manifest.name}
                  </h3>
                  <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                    {t('pack.previewMeta', {
                      type:
                        preview.manifest.type === 'mixed'
                          ? t('pack.type.mixed')
                          : t(KIND_LABEL_KEYS[preview.manifest.type]),
                      count: preview.items.length,
                      zip: formatSizeLabel(preview.compressedBytes / 1024),
                      raw: formatSizeLabel(preview.totalUncompressedBytes / 1024),
                    })}
                  </p>
                  {preview.manifest.author && (
                    <p className="text-[11px] text-[var(--text-tertiary)]">
                      {t('pack.authorLabel', { author: preview.manifest.author })}
                    </p>
                  )}
                  {preview.manifest.description && (
                    <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                      {preview.manifest.description}
                    </p>
                  )}
                </div>

                <label className="flex shrink-0 items-center gap-2 text-[11px] font-medium text-[var(--text-primary)]">
                  <span>{t('pack.conflictStrategy')}</span>
                  <select
                    value={conflictStrategy}
                    onChange={(e) => setConflictStrategy(e.target.value as PackConflictStrategy)}
                    className="rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-2 py-1 text-[11px]"
                  >
                    <option value="keep_both">{t('pack.conflictKeepBoth')}</option>
                    <option value="skip">{t('pack.conflictSkip')}</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                {preview.items.map((item) => (
                  <div
                    key={item.tempId}
                    className="flex flex-col gap-1.5 rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] p-2"
                  >
                    <div className="aspect-square w-full overflow-hidden rounded-lg">
                      <SafeBlobPreview
                        blob={item.blob}
                        alt={item.name}
                        builtinTemplate={item.builtinTemplate}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="rounded bg-[var(--accent-container)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-on-container)]">
                        {t(KIND_LABEL_KEYS[item.kind])}
                      </span>
                      {item.conflict === 'db' && (
                        <span className="rounded bg-[var(--sem-warn-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--sem-warn-fg)]">
                          {t('pack.conflictBadgeDb')}
                        </span>
                      )}
                      {item.conflict === 'pack' && (
                        <span className="rounded bg-[var(--sem-danger-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--sem-danger-fg)]">
                          {t('pack.conflictBadgePack')}
                        </span>
                      )}
                    </div>
                    <p className="truncate text-[11px] font-medium text-[var(--text-primary)]" title={item.name}>
                      {item.name}
                    </p>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPreview(null)}
                  className="rounded-full border border-[var(--divider)] px-3.5 py-1.5 text-[var(--text-primary)]"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConfirmImport()}
                  className="rounded-full bg-[var(--accent-primary)] px-4 py-1.5 font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {t('pack.confirmImport', { n: preview.items.length })}
                </button>
              </div>
            </section>
          )}

          {/* Create from local image panel */}
          {createOpen && (
            <section className="space-y-2.5 rounded-2xl border border-[var(--divider)] bg-[var(--surface-base)] p-3.5">
              <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                {t('pack.createModalTitle')}
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[var(--text-primary)]">
                    {t('pack.createKindLabel')}
                  </span>
                  <select
                    value={createKind}
                    onChange={(e) => setCreateKind(e.target.value as PackAssetKind)}
                    className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
                  >
                    <option value="elements">{t('pack.kind.elements')}</option>
                    <option value="template">{t('pack.kind.template')}</option>
                    <option value="cover">{t('pack.kind.cover')}</option>
                  </select>
                </label>
                <label className="space-y-1 sm:col-span-2">
                  <span className="text-[11px] font-medium text-[var(--text-primary)]">
                    {t('pack.createNameLabel')}
                  </span>
                  <input
                    type="text"
                    value={createName}
                    onChange={(e) => setCreateName(e.target.value)}
                    placeholder={t('pack.createNamePlaceholder')}
                    className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => createFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-3 py-1.5 text-[var(--text-primary)]"
                >
                  <ImagePlus size={14} />
                  <span>{createFile ? createFile.name : t('pack.createFileLabel')}</span>
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    className="rounded-full border border-[var(--divider)] px-3 py-1.5 text-[var(--text-primary)]"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !createFile}
                    onClick={() => void handleCreateSubmit()}
                    className="rounded-full bg-[var(--accent-primary)] px-3.5 py-1.5 font-medium text-[var(--accent-on-primary)] disabled:opacity-50"
                  >
                    {t('pack.createSubmit')}
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Export panel */}
          {exportOpen && (
            <section className="space-y-2.5 rounded-2xl border border-[var(--divider)] bg-[var(--surface-base)] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                  {t('pack.exportModalTitle')}
                </h3>
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  {t('pack.selectedCount', { n: selectedIds.length + exportBuiltins.length })}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[var(--text-primary)]">
                    {t('pack.exportNameLabel')}
                  </span>
                  <input
                    type="text"
                    value={exportName}
                    onChange={(e) => setExportName(e.target.value)}
                    placeholder={t('pack.exportNamePlaceholder')}
                    className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[var(--text-primary)]">
                    {t('pack.exportAuthorLabel')}
                  </span>
                  <input
                    type="text"
                    value={exportAuthor}
                    onChange={(e) => setExportAuthor(e.target.value)}
                    className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[var(--text-primary)]">
                  {t('pack.exportDescLabel')}
                </span>
                <input
                  type="text"
                  value={exportDesc}
                  onChange={(e) => setExportDesc(e.target.value)}
                  className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
              </label>

              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-[var(--text-primary)]">
                  {t('pack.exportBuiltinsTitle')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {BUILTIN_PAPER_TEMPLATES.map((tpl) => {
                    const checked = exportBuiltins.includes(tpl);
                    return (
                      <button
                        key={tpl}
                        type="button"
                        onClick={() => toggleBuiltin(tpl)}
                        className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium transition ${
                          checked
                            ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                            : 'bg-[var(--surface-container)] text-[var(--text-secondary)] ring-1 ring-[var(--divider)]'
                        }`}
                      >
                        {checked && <Check size={12} />}
                        <span>{t(TEMPLATE_LABEL_KEYS[tpl])}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <p className="text-[11px] leading-relaxed text-[var(--text-tertiary)]">
                {t('pack.exportPrivacyNote')} {t('pack.exportLimitsNote')}
              </p>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setExportOpen(false)}
                  className="rounded-full border border-[var(--divider)] px-3.5 py-1.5 text-[var(--text-primary)]"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleExportSubmit()}
                  className="rounded-full bg-[var(--accent-primary)] px-4 py-1.5 font-medium text-[var(--accent-on-primary)] disabled:opacity-50"
                >
                  {t('pack.exportConfirm')}
                </button>
              </div>
            </section>
          )}

          {/* Local asset grid */}
          {filteredAssets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[var(--divider)] bg-[var(--surface-base)]/60 px-5 py-10 text-center">
              <Package className="mx-auto h-9 w-9 text-[var(--text-tertiary)]" />
              <h3 className="mt-2.5 text-sm font-semibold text-[var(--text-primary)]">
                {t('pack.emptyTitle')}
              </h3>
              <p className="mx-auto mt-1 max-w-md text-[11px] leading-relaxed text-[var(--text-secondary)]">
                {t('pack.emptyDesc')}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => openExportPanel(true)}
                  className="rounded-full bg-[var(--accent-container)] px-3.5 py-1.5 font-medium text-[var(--accent-on-container)]"
                >
                  {t('pack.exportBuiltinsBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  className="rounded-full bg-[var(--surface-hover)] px-3.5 py-1.5 font-medium text-[var(--text-primary)]"
                >
                  {t('pack.createBtn')}
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
              {filteredAssets.map((asset) => {
                const selected = selectedIds.includes(asset.id);
                const canPick =
                  pickerMode !== 'none' && onPickAsset && asset.kind === pickerMode;
                return (
                  <article
                    key={asset.id}
                    className={`flex flex-col gap-2 rounded-2xl border p-2.5 transition ${
                      selected
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-container)]/35'
                        : 'border-[var(--divider)] bg-[var(--surface-base)]/80'
                    }`}
                  >
                    <div className="relative aspect-square w-full overflow-hidden rounded-xl">
                      <SafeBlobPreview
                        blob={asset.blob}
                        alt={asset.name}
                        builtinTemplate={asset.builtinTemplate}
                      />
                      <button
                        type="button"
                        onClick={() => toggleSelect(asset.id)}
                        aria-label={asset.name}
                        aria-pressed={selected}
                        className={`absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full shadow-sm transition ${
                          selected
                            ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                            : 'bg-white/90 text-slate-600 ring-1 ring-slate-300'
                        }`}
                      >
                        {selected && <Check size={13} />}
                      </button>
                    </div>

                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="rounded bg-[var(--accent-container)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-on-container)]">
                          {t(KIND_LABEL_KEYS[asset.kind])}
                        </span>
                        <span className="text-[10px] tabular-nums text-[var(--text-tertiary)]">
                          {formatSizeLabel(asset.blob.size / 1024)}
                        </span>
                      </div>
                      <p
                        className="truncate text-[11px] font-medium text-[var(--text-primary)]"
                        title={asset.name}
                      >
                        {asset.name}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1 pt-0.5">
                      {canPick ? (
                        <button
                          type="button"
                          onClick={() => {
                            onPickAsset(asset);
                            onClose();
                          }}
                          className="rounded-full bg-[var(--accent-primary)] px-2.5 py-1 text-[10px] font-medium text-[var(--accent-on-primary)]"
                        >
                          {pickerMode === 'elements'
                            ? t('pack.useSticker')
                            : pickerMode === 'template'
                              ? t('pack.useTemplate')
                              : t('pack.useCover')}
                        </button>
                      ) : (
                        <span />
                      )}

                      {confirmDeleteId === asset.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleDelete(asset.id)}
                            className="rounded-full bg-[var(--sem-danger-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--sem-danger-fg)]"
                          >
                            {t('common.confirm')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-full bg-[var(--surface-hover)] px-2 py-0.5 text-[10px]"
                          >
                            {t('common.cancel')}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(asset.id)}
                          aria-label={t('pack.deleteBtn')}
                          className="rounded-full p-1 text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default PackManagerModal;
