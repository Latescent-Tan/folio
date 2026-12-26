import { useMemo, useRef, useState } from 'react';
import {
  FilePenLine,
  FilePlus2,
  Loader2,
  NotebookPen,
  Search,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DocumentFormatCategory,
  PaperTemplateType,
  PdfDocumentRecord,
} from '../../../db/types';
import { db, deletePdfDocumentCascade } from '../../../db/database';
import {
  FORMAT_FILTER_OPTIONS,
  SUPPORTED_DOCUMENT_ACCEPT,
  getFormatBadgeClass,
  getFormatLabel,
} from '../services/documentRegistry';
import {
  PAPER_TEMPLATE_OPTIONS,
  getPaperTemplateLabel,
} from '../services/notebookGenerator';
import { PageHero } from '../../../components/PageHero';
import { useViewportLayout } from '../../../hooks/useViewportLayout';
import { useI18n } from '../../../i18n';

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
  const { t } = useI18n();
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
  const [nbSubject, setNbSubject] = useState('高等数学');
  const [nbTemplate, setNbTemplate] = useState<PaperTemplateType>('cornell');
  const [nbPages, setNbPages] = useState(2);

  // 统一书架筛选与排序
  const [keyword, setKeyword] = useState('');
  const [formatFilter, setFormatFilter] = useState<'all' | DocumentFormatCategory>('all');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [tagFilter, setTagFilter] = useState('all');
  const [sortKey, setSortKey] = useState<SortKey>('recent_update');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const allSubjects = useMemo(() => {
    const set = new Set<string>();
    for (const d of documents) set.add(d.subject || '未分类');
    return ['all', ...Array.from(set)];
  }, [documents]);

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
      const subj = d.subject || '未分类';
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

  const handleFileChange = async (file: File) => {
    setErrorMsg('');
    setBusyMsg(`正在本地安全解析「${file.name}」…`);
    try {
      await onImportFile(file);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : '导入文档失败，请确认文件未损坏或未加密。',
      );
    } finally {
      setBusyMsg('');
    }
  };

  const handleGenerate = async (kind: SampleKind, label: string) => {
    setErrorMsg('');
    setBusyMsg(`正在生成${label}…`);
    try {
      await onGenerateSample(kind);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `生成${label}失败。`);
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
    setEditSubject(doc.subject || '未分类');
    setEditTagsText((doc.tags ?? []).join(', '));
  };

  const saveEditMeta = async () => {
    if (!editingDoc || editingDoc.id === undefined) return;
    const cleanTags = editTagsText
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    await db.pdfDocuments.update(editingDoc.id, {
      subject: editSubject.trim() || '未分类',
      tags: Array.from(new Set(cleanTags)),
      updatedAt: Date.now(),
    });
    setEditingDoc(null);
  };

  const handleCreateNotebookSubmit = async () => {
    setErrorMsg('');
    const tplLabel = getPaperTemplateLabel(nbTemplate);
    const title = nbTitle.trim() || `${nbSubject.trim() || '课堂'}笔记（${tplLabel}）`;
    setBusyMsg(`正在生成「${title}」…`);
    setNotebookModalOpen(false);
    try {
      await onCreateNotebook({
        title,
        subject: nbSubject.trim() || '未分类',
        template: nbTemplate,
        initialPages: Math.max(1, Math.min(20, nbPages)),
      });
      setNbTitle('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '新建空白笔记本失败。');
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
              onClick={() => setNotebookModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-container)] px-4 py-2 text-xs font-medium text-[var(--accent-on-container)] transition hover:opacity-90 active:scale-[0.97] disabled:opacity-60"
            >
              <NotebookPen className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              新建空白笔记本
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
              导入本地文档
            </button>
          </>
        }
      />

      {/* 零素材一键体验示例（深色模式提亮文字亮度与描边确保清晰易读） */}
      <div className="flex flex-wrap items-center justify-center gap-2 rounded-2xl bg-[var(--surface-container)] px-3.5 py-2.5 text-xs">
        <span className="inline-flex items-center gap-1 font-medium text-[var(--text-primary)]">
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
          离线一键体验：
        </span>
        <button
          type="button"
          disabled={Boolean(busyMsg)}
          onClick={() => void handleGenerate('pdf', '示例数学讲义 PDF')}
          className="rounded-full border border-[var(--accent-primary)]/30 bg-[var(--surface-base)] px-3 py-1 font-medium text-[var(--accent-primary)] transition hover:bg-[var(--accent-container)] active:scale-[0.97] disabled:opacity-60"
        >
          示例 PDF
        </button>
        <button
          type="button"
          disabled={Boolean(busyMsg)}
          onClick={() => void handleGenerate('markdown', '示例高数 Markdown')}
          className="rounded-full border border-[#0F766E]/30 bg-[var(--surface-base)] px-3 py-1 font-medium text-[#0F766E] transition hover:bg-[#F0FDFA] active:scale-[0.97] disabled:opacity-60 dark:border-[#5EEAD4]/40 dark:bg-[#1E1F20] dark:text-[#5EEAD4] dark:hover:bg-[#134E4A]/45"
        >
          示例 Markdown 公式
        </button>
        <button
          type="button"
          disabled={Boolean(busyMsg)}
          onClick={() => void handleGenerate('csv', '示例宽表 CSV')}
          className="rounded-full border border-[#047857]/30 bg-[var(--surface-base)] px-3 py-1 font-medium text-[#047857] transition hover:bg-[#ECFDF5] active:scale-[0.97] disabled:opacity-60 dark:border-[#6EE7B7]/40 dark:bg-[#1E1F20] dark:text-[#6EE7B7] dark:hover:bg-[#064E3B]/45"
        >
          示例宽表 CSV
        </button>
        <button
          type="button"
          disabled={Boolean(busyMsg)}
          onClick={() => void handleGenerate('image', '示例高清相图 PNG')}
          className="rounded-full border border-[#BE185D]/30 bg-[var(--surface-base)] px-3 py-1 font-medium text-[#BE185D] transition hover:bg-[#FDF2F8] active:scale-[0.97] disabled:opacity-60 dark:border-[#F9A8D4]/40 dark:bg-[#1E1F20] dark:text-[#F9A8D4] dark:hover:bg-[#831843]/40"
        >
          示例高清图 (1800×1200)
        </button>
      </div>

      {/* 筛选、搜索与排序栏 */}
      {documents.length > 0 && (
        <div className="flex flex-col gap-2.5 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-3 shadow-xs">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-tertiary)]" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索标题、文件名、科目或标签…"
                className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-1.5 pl-8 pr-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>

            <select
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              aria-label="按科目筛选"
            >
              {allSubjects.map((s) => (
                <option key={s} value={s}>
                  {s === 'all' ? '全部科目' : s}
                </option>
              ))}
            </select>

            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              aria-label="按标签筛选"
            >
              {allTags.map((t) => (
                <option key={t} value={t}>
                  {t === 'all' ? '全部标签' : `#${t}`}
                </option>
              ))}
            </select>

            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
              className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              aria-label="排序方式"
            >
              <option value="recent_update">按最近更新</option>
              <option value="recent_open">按最近阅读</option>
              <option value="title">按名称排序</option>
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
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {busyMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 px-4 py-3 text-sm text-[var(--accent-on-container)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
          {busyMsg}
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
          <h2 className="mt-4 text-base font-semibold text-[var(--text-primary)]">还没有导入任何学习文档</h2>
          <p className="mx-auto mt-1.5 max-w-lg text-xs leading-relaxed text-[var(--text-secondary)]">
            全部文档文件、原始矢量笔迹、胶带与本页草稿都保存在本机 IndexedDB 中。你可以导入自己的课件/电子书/表格，或点击上方「离线一键体验」立刻试用！
          </p>
        </div>
      ) : filteredDocs.length === 0 ? (
        <div className="rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] px-6 py-10 text-center text-xs text-[var(--text-secondary)]">
          当前筛选条件下没有找到文档，请尝试清空搜索词或切换格式筛选。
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
            const badgeLabel = getFormatLabel(docType);
            const badgeCls = getFormatBadgeClass(docType);
            const extLabel = (doc.fileExtension || '').replace('.', '').toUpperCase();

            return (
              <article
                key={doc.uuid}
                className="flex flex-col rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs transition hover:border-[var(--accent-primary)]/40"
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
                          实验性预览
                        </span>
                      )}
                      {doc.notebookTemplate && (
                        <span className="rounded-md bg-[var(--accent-container)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-on-container)] ring-1 ring-[#C7DBD4]">
                          {getPaperTemplateLabel(doc.notebookTemplate)}
                        </span>
                      )}
                      {Boolean(doc.missingOriginalBlob || !doc.pdfBlob || doc.pdfBlob.size === 0) && (
                        <span className="rounded-md bg-[var(--sem-warn-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--sem-warn-fg)] ring-1 ring-[#F2D29B]">
                          仅批注（缺原文件）
                        </span>
                      )}
                      <span className="rounded-md bg-[var(--surface-hover)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        {doc.subject || '未分类'}
                      </span>
                    </div>
                    <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]" title={doc.title}>
                      {doc.title}
                    </h3>
                    <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                      共 {doc.pageCount} 节/页 · {doc.fileSizeKB} KB · 锁定宽{' '}
                      {doc.lockedBaseWidth ?? 595}px
                    </p>
                    {(doc.tags ?? []).length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {(doc.tags ?? []).map((t) => (
                          <span
                            key={t}
                            className="rounded bg-[var(--surface-hover)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                          >
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="mt-1 text-[10px] text-[var(--text-tertiary)]">
                      上次读到第 {doc.lastOpenedPage} 节 · {new Date(doc.updatedAt).toLocaleString('zh-CN')}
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
                      打开批注
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditMeta(doc)}
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]"
                      title="编辑科目与标签"
                    >
                      <Tag className="h-3 w-3" />
                      分类
                    </button>
                  </div>

                  {confirmDeleteUuid === doc.uuid ? (
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className="text-[var(--sem-danger-fg)]">连同批注删除？</span>
                      <button
                        type="button"
                        onClick={() => void handleConfirmDelete(doc.uuid)}
                        className="rounded-lg bg-[var(--sem-danger-fg)] px-2 py-1 font-medium text-[var(--surface-base)]"
                      >
                        确认
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteUuid(null)}
                        className="rounded-lg border border-[var(--divider)] px-2 py-1 text-[var(--text-secondary)]"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteUuid(doc.uuid)}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      删除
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
          onClick={() => setNotebookModalOpen(false)}
        >
          <div
            className="w-full max-w-lg space-y-4 rounded-2xl bg-[var(--surface-container)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  新建空白手写笔记本
                </h3>
                <p className="text-xs text-[var(--text-secondary)]">
                  纯矢量模板纸（绝无手写美化），原生支持笔触切换、胶带、草稿区与导出 PDF。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNotebookModalOpen(false)}
                className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--surface-base)]"
                aria-label="关闭新建弹窗"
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
                      {tpl.label}
                    </span>
                    <span className="mt-0.5 text-[10px] leading-snug text-[var(--text-secondary)]">
                      {tpl.description}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <label className="block space-y-1 text-xs sm:col-span-2">
                <span className="font-medium text-[var(--text-primary)]">笔记本标题</span>
                <input
                  type="text"
                  value={nbTitle}
                  onChange={(e) => setNbTitle(e.target.value)}
                  placeholder="留空自动生成，如：高数课堂康奈尔笔记"
                  className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[var(--text-primary)]">科目</span>
                <input
                  type="text"
                  value={nbSubject}
                  onChange={(e) => setNbSubject(e.target.value)}
                  placeholder="高等数学"
                  className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </label>
            </div>

            <label className="flex items-center gap-3 text-xs text-[var(--text-primary)]">
              <span className="font-medium">初始页数：</span>
              <input
                type="number"
                min={1}
                max={20}
                value={nbPages}
                onChange={(e) => setNbPages(Math.max(1, Math.min(20, Number(e.target.value) || 2)))}
                className="w-20 rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1 text-center text-xs"
              />
              <span className="text-[11px] text-[var(--text-tertiary)]">进入后随时可「+ 加一页 / 删本页」</span>
            </label>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNotebookModalOpen(false)}
                className="rounded-xl border border-[var(--divider)] px-3.5 py-1.5 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleCreateNotebookSubmit()}
                className="rounded-xl bg-[var(--accent-primary)] px-4 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
              >
                立即创建并开始书写
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 科目与标签编辑弹窗 */}
      {editingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
          onClick={() => setEditingDoc(null)}
        >
          <div
            className="w-full max-w-sm space-y-3 rounded-2xl bg-[var(--surface-container)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">编辑科目与标签</h3>
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--surface-base)]"
                aria-label="关闭编辑"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="truncate text-xs text-[var(--text-secondary)]">{editingDoc.title}</p>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-[var(--text-primary)]">科目</span>
              <input
                type="text"
                value={editSubject}
                onChange={(e) => setEditSubject(e.target.value)}
                placeholder="如：高等数学、数据结构、大学物理"
                className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-[var(--text-primary)]">标签（逗号或空格分隔）</span>
              <input
                type="text"
                value={editTagsText}
                onChange={(e) => setEditTagsText(e.target.value)}
                placeholder="如：期中复习, 重点, 错题"
                className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="rounded-xl border border-[var(--divider)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void saveEditMeta()}
                className="rounded-xl bg-[var(--accent-primary)] px-4 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-[var(--divider-subtle)] bg-[var(--surface-hover)] px-4 py-3 text-[11px] leading-relaxed text-[var(--text-secondary)]">
        开源合规说明：主力引擎选用 <code className="rounded bg-[var(--surface-container)] px-1">pdfjs-dist</code>（Apache-2.0）、
        <code className="rounded bg-[var(--surface-container)] px-1">pdf-lib</code>（MIT）、
        <code className="rounded bg-[var(--surface-container)] px-1">perfect-freehand</code>（MIT）、
        <code className="rounded bg-[var(--surface-container)] px-1">docx-preview</code>（Apache-2.0）、
        <code className="rounded bg-[var(--surface-container)] px-1">exceljs</code>（MIT）、
        <code className="rounded bg-[var(--surface-container)] px-1">pptx-preview</code>（ISC）、
        <code className="rounded bg-[var(--surface-container)] px-1">foliate-js</code>（MIT）、
        <code className="rounded bg-[var(--surface-container)] px-1">jszip</code>（MIT/GPL 双协议选用 MIT）、
        <code className="rounded bg-[var(--surface-container)] px-1">dompurify</code>（Apache-2.0/MPL 双协议选用 Apache-2.0）、
        <code className="rounded bg-[var(--surface-container)] px-1">html-to-image</code>（MIT）与按需懒加载的
        <code className="rounded bg-[var(--surface-container)] px-1">@p10node/office-engine</code>（MIT，仅打开旧版/扩展办公格式时加载）。绝不使用 tldraw、绝不引入百兆级 LibreOffice WASM、绝不做手写美化。
      </div>
    </div>
  );
}
