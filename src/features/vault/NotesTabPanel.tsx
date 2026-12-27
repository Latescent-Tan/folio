import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Image as ImageIcon, Plus, Search, Trash2 } from 'lucide-react';
import { db } from '../../db/database';
import { createUuid, type SlotConfig, type StudyNote } from '../../db/types';
import { SafeMathMarkdown } from '../../components/SafeMathMarkdown';
import type { ClassifiedAiError } from '../../services/ai/errorGuard';
import {
  OverviewCardModal,
  type OverviewCardSource,
} from '../overview-card/components/OverviewCardModal';
import {
  LOCALE_DICTIONARIES,
  SUPPORTED_LOCALES,
  formatLocaleDate,
  useI18n,
} from '../../i18n';

export function filterStudyNotes(
  notes: StudyNote[],
  options: { keyword: string; subject: string; source: 'all' | 'voice' | 'manual' },
): StudyNote[] {
  const q = options.keyword.trim().toLowerCase();
  return notes.filter((n) => {
    if (options.subject !== 'ALL' && n.subject !== options.subject) return false;
    if (options.source === 'voice' && n.sourceRef?.module !== 'voice') return false;
    if (options.source === 'manual' && n.sourceRef?.module === 'voice') return false;
    if (q) {
      const hay = `${n.title} ${n.subject} ${n.tags.join(' ')} ${n.contentMarkdown}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

interface NotesTabPanelProps {
  notes: StudyNote[];
  slotConfigs: SlotConfig[];
  highlightNoteUuid?: string | null;
  onAiError: (error: ClassifiedAiError) => void;
  onChanged: () => void;
}

export function NotesTabPanel({
  notes,
  slotConfigs,
  highlightNoteUuid,
  onAiError,
  onChanged,
}: NotesTabPanelProps) {
  const { t, locale } = useI18n();
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState(() => t('common.general'));
  const [content, setContent] = useState('');

  useEffect(() => {
    setSubject((prev) => {
      for (const loc of SUPPORTED_LOCALES) {
        if (prev === LOCALE_DICTIONARIES[loc.code]['common.general']) {
          return t('common.general');
        }
      }
      return prev;
    });
  }, [locale, t]);

  const [keyword, setKeyword] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('ALL');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'voice' | 'manual'>('all');
  const [cardSource, setCardSource] = useState<OverviewCardSource | null>(null);
  const noteCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    if (!highlightNoteUuid) return;
    setKeyword('');
    setSubjectFilter('ALL');
    setSourceFilter('all');
    const timer = window.setTimeout(() => {
      const el = noteCardRefs.current.get(highlightNoteUuid);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [highlightNoteUuid]);

  const allSubjects = useMemo(
    () => [...new Set(notes.map((n) => n.subject || t('common.general')))],
    [notes, t],
  );

  const filteredNotes = useMemo(
    () => filterStudyNotes(notes, { keyword, subject: subjectFilter, source: sourceFilter }),
    [notes, keyword, subjectFilter, sourceFilter],
  );

  const handleAddNote = async () => {
    if (!title.trim() && !content.trim()) return;
    const now = Date.now();
    await db.notes.add({
      uuid: createUuid(),
      title: title.trim() || t('notes.defaultTitle'),
      subject: subject.trim() || t('common.general'),
      tags: [],
      contentMarkdown: content.trim(),
      createdAt: now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
      sourceRef: { module: 'manual' },
    });
    setTitle('');
    setContent('');
    onChanged();
  };

  return (
    <div className="space-y-4">
      <div className="folio-card rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">{t('notes.quickTitle')}</h3>
        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('notes.titlePlaceholder')}
            className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-sm focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none sm:col-span-2"
          />
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder={t('snap.subjectLabel')}
            className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-sm focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
          />
        </div>
        <textarea
          rows={3}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder={t('notes.contentPlaceholder')}
          className="mt-2.5 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-sm focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
        />
        <div className="mt-2.5 flex justify-end">
          <button
            type="button"
            onClick={() => void handleAddNote()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('notes.saveBtn')}
          </button>
        </div>
      </div>

      {/* 可搜索与来源筛选栏 */}
      {notes.length > 0 && (
        <div className="folio-card flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-3 shadow-xs">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-tertiary)]" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={t('notes.searchPlaceholder')}
              className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-1.5 pl-8 pr-3 text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
            />
          </div>
          <select
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">{t('vault.allSubjects')}</option>
            {allSubjects.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value as 'all' | 'voice' | 'manual')}
            className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs"
          >
            <option value="all">{t('notes.sourceAll')}</option>
            <option value="voice">{t('notes.sourceVoice')}</option>
            <option value="manual">{t('notes.sourceManual')}</option>
          </select>
        </div>
      )}

      {filteredNotes.length === 0 ? (
        <div className="rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] py-12 text-center text-sm text-[var(--text-secondary)]">
          <BookOpen className="mx-auto h-8 w-8 text-[var(--text-tertiary)]" />
          <p className="mt-2">
            {notes.length === 0 ? t('notes.empty') : t('notes.emptyFiltered')}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filteredNotes.map((note) => {
            const highlighted = Boolean(highlightNoteUuid && highlightNoteUuid === note.uuid);
            return (
              <div
                key={note.id}
                ref={(el) => {
                  if (el) noteCardRefs.current.set(note.uuid, el);
                  else noteCardRefs.current.delete(note.uuid);
                }}
                className={`folio-card flex flex-col rounded-2xl border bg-[var(--surface-container)] p-4 shadow-xs transition ${
                  highlighted
                    ? 'border-[var(--accent-primary)] ring-2 ring-[var(--accent-primary)]/35'
                    : 'border-[var(--divider)]'
                }`}
              >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-[var(--accent-container)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-primary)]">
                      {note.subject}
                    </span>
                    {note.sourceRef?.module === 'voice' && (
                      <span className="rounded bg-[var(--sem-warn-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--sem-warn-fg)]">
                        {t('notes.voiceBadge')}
                      </span>
                    )}
                  </div>
                  <h4 className="mt-1 text-sm font-semibold text-[var(--text-primary)]">{note.title}</h4>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (note.id !== undefined) {
                      const now = Date.now();
                      void db.notes.update(note.id, {
                        deletedAt: now,
                        updatedAt: now,
                        syncStatus: 'local',
                      });
                    }
                  }}
                  className="rounded-lg p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--sem-danger-bg)] hover:text-[var(--sem-danger-fg)]"
                  aria-label={t('notes.deleteAria')}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              <SafeMathMarkdown content={note.contentMarkdown} className="mt-2 min-w-0 max-w-full text-sm" />
              <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-[var(--divider-subtle)] pt-3">
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  {formatLocaleDate(note.updatedAt, locale)}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setCardSource({
                      sourceType: 'note',
                      sourceUuid: note.uuid,
                      title: note.title,
                      subject: note.subject,
                      content: note.contentMarkdown,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-container)] px-2.5 py-1 text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover-strong)]"
                >
                  <ImageIcon className="h-3.5 w-3.5" />
                  {t('voice.genCardBtn')}
                </button>
              </div>
            </div>
            );
          })}
        </div>
      )}

      <OverviewCardModal
        source={cardSource}
        slotConfigs={slotConfigs}
        onClose={() => setCardSource(null)}
        onAiError={onAiError}
        onUsageUpdated={onChanged}
      />
    </div>
  );
}
