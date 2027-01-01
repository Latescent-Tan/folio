import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  FilePenLine,
  FilePlus2,
  Loader2,
  NotebookPen,
  Package,
  Search,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DocumentFormatCategory,
  PackAssetRecord,
  PaperTemplateType,
  PdfDocumentRecord,
} from '../../../db/types';
import type { PackPickerMode } from '../../packs/PackManagerModal';

const LazyPackManagerModal = lazy(() => import('../../packs/PackManagerModal'));
import { db, deletePdfDocumentCascade } from '../../../db/database';
import {
  FORMAT_FILTER_OPTIONS,
  SUPPORTED_DOCUMENT_ACCEPT,
  getFormatBadgeClass,
} from '../services/documentRegistry';
import { PAPER_TEMPLATE_OPTIONS } from '../services/paperTemplates';
import { PageHero } from '../../../components/PageHero';
import { useViewportLayout } from '../../../hooks/useViewportLayout';
import {
  LOCALE_DICTIONARIES,
  SUPPORTED_LOCALES,
  formatLocaleDate,
  useI18n,
  type TranslationKey,
} from '../../../i18n';

const FORMAT_KEY_MAP: Record<'all' | DocumentFormatCategory, TranslationKey> = {
  all: 'pdf.format.all',
  pdf: 'pdf.format.pdf',
  word: 'pdf.format.word',
  excel: 'pdf.format.excel',
  ppt: 'pdf.format.ppt',
  ebook: 'pdf.format.ebook',
  comic: 'pdf.format.comic',
  markdown: 'pdf.format.markdown',
  text: 'pdf.format.text',
  image: 'pdf.format.image',
  legacy_office: 'pdf.format.legacy_office',
};

const TEMPLATE_KEY_MAP: Record<PaperTemplateType, { label: TranslationKey; desc: TranslationKey }> = {
  lined: { label: 'pdf.tpl.lined', desc: 'pdf.tpl.linedDesc' },
  grid: { label: 'pdf.tpl.grid', desc: 'pdf.tpl.gridDesc' },
  dot: { label: 'pdf.tpl.dot', desc: 'pdf.tpl.dotDesc' },
  cornell: { label: 'pdf.tpl.cornell', desc: 'pdf.tpl.cornellDesc' },
};

export type SampleKind = 'pdf' | 'markdown' | 'csv' | 'image';

interface PdfDocLibraryProps {
  documents: PdfDocumentRecord[];
  onImportFile: (file: File) => Promise<void>;
  onGenerateSample: (kind: SampleKind) => Promise<void>;
  onCreateNotebook: (params: {
    title: string;
    subject: string;
    template: PaperTemplateType;
    initialPages: number;
    templateAsset?: PackAssetRecord | null;
    coverAsset?: PackAssetRecord | null;
  }) => Promise<void>;
  onOpenDocument: (doc: PdfDocumentRecord) => void;
}

type SortKey = 'recent_open' | 'recent_update' | 'title';

export function PdfDocLibrary({
  documents,
  onImportFile,
  onGenerateSample,
  onCreateNotebook,
  onOpenDocument,
}: PdfDocLibraryProps) {
  const { locale, t } = useI18n();
  const { layoutMode, isLandscapeWide, isTabletPortrait } = useViewportLayout();
  const [busyMsg, setBusyMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [confirmDeleteUuid, setConfirmDeleteUuid] = useState<string | null>(null);
  const [editingDoc, setEditingDoc] = useState<PdfDocumentRecord | null>(null);
  const [editSubject, setEditSubject] = useState('');
  const [editTagsText, setEditTagsText] = useState('');

  // 新建空白纸张模板笔记本弹窗
  const [notebookModalOpen, setNotebookModalOpen] = useState(false);
  const [nbTitle, setNbTitle] = useState('');
  const [nbSubject, setNbSubject] = useState(() => t('common.defaultMath'));
  const [nbTemplate, setNbTemplate] = useState<PaperTemplateType>('cornell');
  const [nbPages, setNbPages] = useState(2);
  const [nbTemplateAssetId, setNbTemplateAssetId] = useState('');
  const [nbCoverAssetId, setNbCoverAssetId] = useState('');
  const [packModalOpen, setPackModalOpen] = useState(false);
  const [packPickerMode, setPackPickerMode] = useState<PackPickerMode>('none');

  const packTemplates = useLiveQuery(
    () => db.packAssets.where('kind').equals('template').toArray().catch(() => []),
    [],
    [],
  );
  const packCovers = useLiveQuery(
    () => db.packAssets.where('kind').equals('cover').toArray().catch(() => []),
    [],
    [],
  );

  useEffect(() => {
    setNbSubject((prev) => {
      for (const loc of SUPPORTED_LOCALES) {
        if (prev === LOCALE_DICTIONARIES[loc.code]['common.defaultMath']) {
          return t('common.defaultMath');
        }
      }
      return prev;
    });
  }, [locale, t]);

  // 统一书架筛选与排序
  const [keyword, setKeyword] = useState('');
  const [formatFilter, setFormatFilter] = useState<'all' | DocumentFormatCategory>('all');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [tagFilter, setTagFilter] = useState('all');
  const [sortKey, setSortKey] = useState<SortKey>('recent_update');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const allSubjects = useMemo(() => {
    const set = new Set<string>();
    for (const d of documents) set.add(d.subject || t('common.uncategorized'));
    return ['all', ...Array.from(set)];
  }, [documents, t]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const d of documents) {
      for (const t of d.tags ?? []) {
        if (t.trim()) set.add(t.trim());
      }
    }
    return ['all', ...Array.from(set)];
  }, [documents]);

  const filteredDocs = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    const list = documents.filter((d) => {
      const docType = d.docType ?? 'pdf';
      if (formatFilter !== 'all' && docType !== formatFilter) return false;
      const subj = d.subject || t('common.uncategorized');
      if (subjectFilter !== 'all' && subj !== subjectFilter) return false;
      const tags = d.tags ?? [];
      if (tagFilter !== 'all' && !tags.includes(tagFilter)) return false;
      if (q) {
        const hit =
          d.title.toLowerCase().includes(q) ||
          d.fileName.toLowerCase().includes(q) ||
          subj.toLowerCase().includes(q) ||
          tags.some((t) => t.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortKey === 'title') return a.title.localeCompare(b.title, 'zh-CN');
      if (sortKey === 'recent_open') return (b.updatedAt || 0) - (a.updatedAt || 0);
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }, [documents, formatFilter, subjectFilter, tagFilter, keyword, sortKey]);

  const describeFailure = (err: unknown, fallback: string) => {
    if (err instanceof Error && err.name === 'NotReadableError') return t('pdf.readError');
    if (!navigator.onLine && err instanceof TypeError) return t('offline.needReaders');
    return err instanceof Error ? err.message : fallback;
  };

  const handleFileChange = async (file: File) => {
    setErrorMsg('');
    setBusyMsg(t('pdf.parsingFile', { name: file.name }));
    try {
      await onImportFile(file);
    } catch (err) {
      setErrorMsg(describeFailure(err, t('pdf.importFail')));
    } finally {
      setBusyMsg('');
    }
  };

  const handleGenerate = async (kind: SampleKind, label: string) => {
    setErrorMsg('');
    setBusyMsg(t('pdf.generatingSample', { label }));
    try {
      await onGenerateSample(kind);
    } catch (err) {
      setErrorMsg(describeFailure(err, t('pdf.generateFail', { label })));
    } finally {
      setBusyMsg('');
    }
  };

  const handleConfirmDelete = async (docUuid: string) => {
    await deletePdfDocumentCascade(docUuid);
    setConfirmDeleteUuid(null);
  };

  const openEditMeta = (doc: PdfDocumentRecord) => {
    setEditingDoc(doc);
    setEditSubject(doc.subject || t('common.uncategorized'));
    setEditTagsText((doc.tags ?? []).join(', '));
  };

  const saveEditMeta = async () => {
    if (!editingDoc || editingDoc.id === undefined) return;
    const cleanTags = editTagsText
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    await db.pdfDocuments.update(editingDoc.id, {
      subject: editSubject.trim() || t('common.uncategorized'),
      tags: Array.from(new Set(cleanTags)),
      updatedAt: Date.now(),
    });
    setEditingDoc(null);
  };

  const handleCreateNotebookSubmit = async () => {
    setErrorMsg('');
    const selectedTemplateAsset = nbTemplateAssetId
      ? packTemplates.find((a) => a.id === nbTemplateAssetId) ?? null
      : null;
    const selectedCoverAsset = nbCoverAssetId
      ? packCovers.find((a) => a.id === nbCoverAssetId) ?? null
      : null;
    const tplLabel = selectedTemplateAsset
      ? selectedTemplateAsset.builtinTemplate
        ? t(TEMPLATE_KEY_MAP[selectedTemplateAsset.builtinTemplate].label)
        : selectedTemplateAsset.name
      : t(TEMPLATE_KEY_MAP[nbTemplate].label);
    const title =
      nbTitle.trim() ||
      t('pdf.notebookDefaultTitle', {
        subject: nbSubject.trim() || t('pdf.notebookDefaultSubject'),
        tpl: tplLabel,
      });
    setBusyMsg(t('pdf.creatingNotebook', { title }));
    setNotebookModalOpen(false);
    try {
      await onCreateNotebook({
        title,
        subject: nbSubject.trim() || t('common.uncategorized'),
        template: nbTemplate,
        initialPages: Math.max(1, Math.min(20, nbPages)),
        templateAsset: selectedTemplateAsset,
        coverAsset: selectedCoverAsset,
      });
      setNbTitle('');
      setNbTemplateAssetId('');
      setNbCoverAssetId('');
    } catch (err) {
      setErrorMsg(describeFailure(err, t('pdf.createNotebookFail')));
    } finally {
      setBusyMsg('');
    }
  };

  return (
    <div
      className={`mx-auto min-w-0 space-y-4 ${
        isLandscapeWide ? 'max-w-7xl' : isTabletPortrait ? 'max-w-4xl' : 'max-w-6xl'
      }`}
    >
      <PageHero
        logoIdPrefix="folio-hero-pdf"
        prefix={t('pdf.heroPrefix')}
        highlight={t('pdf.heroHighlight')}
        subtitle={t('pdf.heroSubtitle')}
        actions={
          <>
              <button
                type="button"
                disabled={Boolean(busyMsg)}
                onClick={() => {
                  setPackPickerMode('none');
                  setPackModalOpen(true);
                }}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-[var(--surface-hover)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--surface-hover-strong)] active:scale-[0.97] disabled:opacity-60"
              >
                <Package className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                {t('pack.entryBtn')}
              </button>
            <button
              type="button"
              disabled={Boolean(busyMsg)}
              onClick={() => setNotebookModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-container)] px-4 py-2 text-xs font-medium text-[var(--accent-on-container)] transition hover:opacity-90 active:scale-[0.97] disabled:opacity-60"
            >
              <NotebookPen className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              {t('pdf.newNotebook')}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept={SUPPORTED_DOCUMENT_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFileChange(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={Boolean(busyMsg)}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-on-primary)] transition hover:bg-[var(--accent-hover)] active:scale-[0.97] disabled:opacity-60"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              {t('pdf.importDoc')}
            </button>
          </>
        }
      />

      {/* 零素材一键体验示例（深色模式提亮文字亮度与描边确保清晰易读） */}
      <div className="folio-card flex flex-wrap items-center justify-center gap-2 rounded-2xl bg-[var(--surface-container)] px-3.5 py-2.5 text-xs">
        <span className="inline-flex items-center gap-1 font-medium text-[var(--text-primary)]">
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
          {t('pdf.quickTryLabel')}
        </span>
        <button
          type="button"
          disabled={Boolean(busyMsg)}
          onClick={() => void handleGenerate('pdf', t('pdf.samplePdfName'))}
          className="rounded-full border border-[var(--accent-primary)]/30 bg-[var(--surface-base)] px-3 py-1 font-medium text-[var(--accent-primary)] transition hover:bg-[var(--accent-container)] active:scale-[0.97] disabled:opacity-60"
        >
          {t('pdf.samplePdf')}
        </button>
        <button
          type="button"
          disabled={Boolean(busyMsg)}
          onClick={() => void handleGenerate('markdown', t('pdf.sampleMarkdownName'))}
          className="rounded-full border border-[#0F766E]/30 bg-[var(--surface-base)] px-3 py-1 font-medium text-[#0F766E] transition hover:bg-[#F0FDFA] active:scale-[0.97] disabled:opacity-60 dark:border-[#5EEAD4]/40 dark:bg-[#1E1F20] dark:text-[#5EEAD4] dark:hover:bg-[#134E4A]/45"
        >
          {t('pdf.sampleMarkdown')}
        </button>
        <button
          type="button"
          disabled={Boolean(busyMsg)}
          onClick={() => void handleGenerate('csv', t('pdf.sampleCsvName'))}
          className="rounded-full border border-[#047857]/30 bg-[var(--surface-base)] px-3 py-1 font-medium text-[#047857] transition hover:bg-[#ECFDF5] active:scale-[0.97] disabled:opacity-60 dark:border-[#6EE7B7]/40 dark:bg-[#1E1F20] dark:text-[#6EE7B7] dark:hover:bg-[#064E3B]/45"
        >
          {t('pdf.sampleCsv')}
        </button>
        <button
          type="button"
          disabled={Boolean(busyMsg)}
          onClick={() => void handleGenerate('image', t('pdf.sampleImageName'))}
          className="rounded-full border border-[#BE185D]/30 bg-[var(--surface-base)] px-3 py-1 font-medium text-[#BE185D] transition hover:bg-[#FDF2F8] active:scale-[0.97] disabled:opacity-60 dark:border-[#F9A8D4]/40 dark:bg-[#1E1F20] dark:text-[#F9A8D4] dark:hover:bg-[#831843]/40"
        >
          {t('pdf.sampleImage')}
        </button>
      </div>

      {/* 筛选、搜索与排序栏 */}
      {documents.length > 0 && (
        <div className="folio-card flex flex-col gap-2.5 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-3 shadow-xs">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-tertiary)]" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder={t('pdf.searchPlaceholder')}
                className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-1.5 pl-8 pr-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>

            <select
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              aria-label={t('pdf.filterSubjectAria')}
            >
              {allSubjects.map((s) => (
                <option key={s} value={s}>
                  {s === 'all' ? t('pdf.allSubjects') : s}
                </option>
              ))}
            </select>

            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              aria-label={t('pdf.filterTagAria')}
            >
              {allTags.map((tag) => (
                <option key={tag} value={tag}>
                  {tag === 'all' ? t('pdf.allTags') : `#${tag}`}
                </option>
              ))}
            </select>

            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
              className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              aria-label={t('pdf.sortAria')}
            >
              <option value="recent_update">{t('pdf.sortRecentUpdate')}</option>
              <option value="recent_open">{t('pdf.sortRecentOpen')}</option>
              <option value="title">{t('pdf.sortTitle')}</option>
            </select>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {FORMAT_FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFormatFilter(opt.id)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  formatFilter === opt.id
                    ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                    : 'bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]'
                }`}
              >
                {t(FORMAT_KEY_MAP[opt.id])}
              </button>
            ))}
          </div>
        </div>
      )}

      {busyMsg && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 px-4 py-3 text-sm text-[var(--accent-on-container)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
          {busyMsg}
          <progress aria-label={busyMsg} className="h-1 w-full accent-[var(--accent-primary)]" />
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-4 py-3 text-xs leading-relaxed text-[var(--sem-danger-fg)]">
          {errorMsg}
        </div>
      )}

      {documents.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-[var(--divider)] bg-[var(--surface-container)] px-6 py-14 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-container)] text-[var(--accent-primary)]">
            <FilePenLine className="h-7 w-7" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-[var(--text-primary)]">{t('pdf.emptyTitle')}</h2>
          <p className="mx-auto mt-1.5 max-w-lg text-xs leading-relaxed text-[var(--text-secondary)]">
            {t('pdf.emptyDesc')}
          </p>
        </div>
      ) : filteredDocs.length === 0 ? (
        <div className="rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] px-6 py-10 text-center text-xs text-[var(--text-secondary)]">
          {t('pdf.noFilterResult')}
        </div>
      ) : (
        <div
          className={`grid gap-4 ${
            layoutMode === 'landscape-wide'
              ? 'grid-cols-3 xl:grid-cols-4'
              : layoutMode === 'tablet-portrait'
                ? 'grid-cols-2'
                : 'grid-cols-1'
          }`}
        >
          {filteredDocs.map((doc) => {
            const docType = doc.docType ?? 'pdf';
            const badgeLabel = t(FORMAT_KEY_MAP[docType]);
            const badgeCls = getFormatBadgeClass(docType);
            const extLabel = (doc.fileExtension || '').replace('.', '').toUpperCase();

            return (
              <article
                key={doc.uuid}
                className="folio-card flex flex-col rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs transition hover:border-[var(--accent-primary)]/40"
              >
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-container)] text-[var(--accent-primary)]">
                    <FilePenLine className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ring-1 ${badgeCls}`}
                      >
                        {badgeLabel}
                        {extLabel && docType !== 'pdf' ? ` · ${extLabel}` : ''}
                      </span>
                      {doc.isExperimental && (
                        <span className="rounded-md bg-[var(--sem-warn-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--sem-warn-fg)] ring-1 ring-[#F2D29B]">
                          {t('pdf.experimentalBadge')}
                        </span>
                      )}
                      {doc.notebookTemplateIsImage ? (
                        <span className="rounded-md bg-[var(--accent-container)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-on-container)] ring-1 ring-[#C7DBD4]">
                          {doc.notebookTemplateLabel || t('pack.kind.template')}
                        </span>
                      ) : doc.notebookTemplate ? (
                        <span className="rounded-md bg-[var(--accent-container)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-on-container)] ring-1 ring-[#C7DBD4]">
                          {t(TEMPLATE_KEY_MAP[doc.notebookTemplate].label)}
                        </span>
                      ) : null}
                      {Boolean(doc.missingOriginalBlob || !doc.pdfBlob || doc.pdfBlob.size === 0) && (
                        <span className="rounded-md bg-[var(--sem-warn-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--sem-warn-fg)] ring-1 ring-[#F2D29B]">
                          {t('pdf.missingBlobBadge')}
                        </span>
                      )}
                      <span className="rounded-md bg-[var(--surface-hover)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        {doc.subject || t('common.uncategorized')}
                      </span>
                    </div>
                    <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]" title={doc.title}>
                      {doc.title}
                    </h3>
                    <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                      {t('pdf.docStats', {
                        pages: doc.pageCount,
                        size: doc.fileSizeKB,
                        width: doc.lockedBaseWidth ?? 595,
                      })}
                    </p>
                    {(doc.tags ?? []).length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {(doc.tags ?? []).map((tag) => (
                          <span
                            key={tag}
                            className="rounded bg-[var(--surface-hover)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="mt-1 text-[10px] text-[var(--text-tertiary)]">
                      {t('pdf.lastOpened', {
                        page: doc.lastOpenedPage,
                        time: formatLocaleDate(doc.updatedAt, locale),
                      })}
                    </p>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--divider-subtle)] pt-3">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenDocument(doc)}
                      className="rounded-xl bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
                    >
                      {t('pdf.openAnnotate')}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditMeta(doc)}
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]"
                      title={t('pdf.editMetaTitle')}
                    >
                      <Tag className="h-3 w-3" />
                      {t('pdf.categorize')}
                    </button>
                  </div>

                  {confirmDeleteUuid === doc.uuid ? (
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className="text-[var(--sem-danger-fg)]">{t('pdf.confirmDeleteWithInk')}</span>
                      <button
                        type="button"
                        onClick={() => void handleConfirmDelete(doc.uuid)}
                        className="rounded-lg bg-[var(--sem-danger-fg)] px-2 py-1 font-medium text-[var(--surface-base)]"
                      >
                        {t('common.confirm')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteUuid(null)}
                        className="rounded-lg border border-[var(--divider)] px-2 py-1 text-[var(--text-secondary)]"
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteUuid(doc.uuid)}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t('common.delete')}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* 新建空白手写纸张模板笔记本弹窗 */}
      {notebookModalOpen && (
        <div
          className="folio-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
          onClick={() => setNotebookModalOpen(false)}
        >
          <div
            className="folio-glass w-full max-w-lg space-y-4 rounded-2xl bg-[var(--surface-container)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  {t('pdf.notebookModalTitle')}
                </h3>
                <p className="text-xs text-[var(--text-secondary)]">
                  {t('pdf.notebookModalDesc')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNotebookModalOpen(false)}
                className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--surface-base)]"
                aria-label={t('pdf.closeModalAria')}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {PAPER_TEMPLATE_OPTIONS.map((tpl) => {
                const active = nbTemplate === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setNbTemplate(tpl.id)}
                    className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                      active
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-container)] ring-1 ring-[var(--accent-primary)]/30'
                        : 'border-[var(--divider)] bg-[var(--surface-hover)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    {/* 迷你纯 CSS 纸张预览 */}
                    <div
                      className="mb-2 h-11 w-full rounded-md border border-[#DCD8C8] bg-[#FFFEFA]"
                      style={
                        tpl.id === 'lined'
                          ? {
                              backgroundImage:
                                'repeating-linear-gradient(to bottom, transparent 0, transparent 9px, #D6D3C6 9px, #D6D3C6 10px)',
                            }
                          : tpl.id === 'grid'
                            ? {
                                backgroundImage:
                                  'linear-gradient(to right, #DCDAD0 1px, transparent 1px), linear-gradient(to bottom, #DCDAD0 1px, transparent 1px)',
                                backgroundSize: '10px 10px',
                              }
                            : tpl.id === 'dot'
                              ? {
                                  backgroundImage:
                                    'radial-gradient(#B5B1A3 1px, transparent 1px)',
                                  backgroundSize: '9px 9px',
                                }
                              : {
                                  backgroundImage:
                                    'linear-gradient(to bottom, #EAF3F0 0 22%, transparent 22%), linear-gradient(to top, #FFF8EB 0 22%, transparent 22%), linear-gradient(to right, #F7F5EE 0 28%, transparent 28%)',
                                }
                      }
                    />
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {t(TEMPLATE_KEY_MAP[tpl.id].label)}
                    </span>
                    <span className="mt-0.5 text-[10px] leading-snug text-[var(--text-secondary)]">
                      {t(TEMPLATE_KEY_MAP[tpl.id].desc)}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <label className="block space-y-1 text-xs sm:col-span-2">
                <span className="font-medium text-[var(--text-primary)]">{t('pdf.notebookTitleLabel')}</span>
                <input
                  type="text"
                  value={nbTitle}
                  onChange={(e) => setNbTitle(e.target.value)}
                  placeholder={t('pdf.notebookTitlePlaceholder')}
                  className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[var(--text-primary)]">{t('snap.subjectLabel')}</span>
                <input
                  type="text"
                  value={nbSubject}
                  onChange={(e) => setNbSubject(e.target.value)}
                  placeholder={t('common.defaultMath')}
                  className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </label>
            </div>

            <label className="flex items-center gap-3 text-xs text-[var(--text-primary)]">
              <span className="font-medium">{t('pdf.initialPagesLabel')}</span>
              <input
                type="number"
                min={1}
                max={20}
                value={nbPages}
                onChange={(e) => setNbPages(Math.max(1, Math.min(20, Number(e.target.value) || 2)))}
                className="w-20 rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1 text-center text-xs"
              />
              <span className="text-[11px] text-[var(--text-tertiary)]">{t('pdf.initialPagesHint')}</span>
            </label>

            <div className="space-y-2 rounded-xl border border-[var(--divider-subtle)] bg-[var(--surface-base)]/75 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                  {t('pack.title')}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setPackPickerMode('template');
                    setPackModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-container)] px-2.5 py-1 text-[10px] font-medium text-[var(--accent-on-container)]"
                >
                  <Package className="h-3 w-3" />
                  {t('pack.manageTemplatesBtn')}
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="block space-y-1 text-[11px]">
                  <span className="font-medium text-[var(--text-secondary)]">
                    {t('pack.notebookTemplateLabel')}
                  </span>
                  <select
                    value={nbTemplateAssetId}
                    onChange={(e) => setNbTemplateAssetId(e.target.value)}
                    className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    <option value="">{t('pack.notebookNone')}</option>
                    {packTemplates.map((asset) => (
                      <option key={asset.id} value={asset.id}>
                        {asset.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-[11px]">
                  <span className="font-medium text-[var(--text-secondary)]">
                    {t('pack.notebookCoverLabel')}
                  </span>
                  <select
                    value={nbCoverAssetId}
                    onChange={(e) => setNbCoverAssetId(e.target.value)}
                    className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    <option value="">{t('pack.notebookNone')}</option>
                    {packCovers.map((asset) => (
                      <option key={asset.id} value={asset.id}>
                        {asset.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="text-[10px] leading-relaxed text-[var(--text-tertiary)]">
                {t('pack.notebookCoverHint')}
              </p>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNotebookModalOpen(false)}
                className="rounded-xl border border-[var(--divider)] px-3.5 py-1.5 text-xs text-[var(--text-secondary)]"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleCreateNotebookSubmit()}
                className="rounded-xl bg-[var(--accent-primary)] px-4 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
              >
                {t('pdf.createAndWrite')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 科目与标签编辑弹窗 */}
      {editingDoc && (
        <div
          className="folio-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
          onClick={() => setEditingDoc(null)}
        >
          <div
            className="folio-glass w-full max-w-sm space-y-3 rounded-2xl bg-[var(--surface-container)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">{t('pdf.editMetaTitle')}</h3>
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--surface-base)]"
                aria-label={t('pdf.closeEditAria')}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="truncate text-xs text-[var(--text-secondary)]">{editingDoc.title}</p>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-[var(--text-primary)]">{t('snap.subjectLabel')}</span>
              <input
                type="text"
                value={editSubject}
                onChange={(e) => setEditSubject(e.target.value)}
                placeholder={t('pdf.subjectPlaceholder')}
                className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-[var(--text-primary)]">{t('pdf.tagsInputLabel')}</span>
              <input
                type="text"
                value={editTagsText}
                onChange={(e) => setEditTagsText(e.target.value)}
                placeholder={t('pdf.tagsInputPlaceholder')}
                className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="rounded-xl border border-[var(--divider)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void saveEditMeta()}
                className="rounded-xl bg-[var(--accent-primary)] px-4 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
              >
                {t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}
      {packModalOpen && (
        <Suspense fallback={null}>
          <LazyPackManagerModal
            open={packModalOpen}
            initialFilter={packPickerMode === 'none' ? 'all' : packPickerMode}
            pickerMode={packPickerMode}
            onPickAsset={(asset) => {
              if (asset.kind === 'template') setNbTemplateAssetId(asset.id);
              if (asset.kind === 'cover') setNbCoverAssetId(asset.id);
            }}
            onClose={() => setPackModalOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
