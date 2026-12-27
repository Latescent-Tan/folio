import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Filter,
  Image as ImageIcon,
  MessageSquare,
  RotateCcw,
  Search,
  TrendingDown,
} from 'lucide-react';
import { db } from '../../db/database';
import {
  ERROR_REASONS,
  type ErrorReason,
  type MasteryStatus,
  type MistakeRecord,
  type SlotConfig,
  type StudyNote,
  type VaultJumpTarget,
} from '../../db/types';
import { VaultBackupCard } from './VaultBackupCard';
import { MistakeDetailModal } from './MistakeDetailModal';
import { NotesTabPanel } from './NotesTabPanel';
import {
  OverviewCardModal,
  type OverviewCardSource,
} from '../overview-card/components/OverviewCardModal';
import type { ClassifiedAiError } from '../../services/ai/errorGuard';
import { PageHero } from '../../components/PageHero';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { useI18n, type TranslationKey } from '../../i18n';

const ERROR_REASON_KEYS: Record<ErrorReason, TranslationKey> = {
  概念模糊: 'reason.concept',
  公式记混: 'reason.formula',
  审题漏条件: 'reason.reading',
  计算粗心: 'reason.calc',
  无思路: 'reason.stuck',
};

const MASTERY_KEYS: Record<MasteryStatus, TranslationKey> = {
  unmastered: 'mastery.unmastered',
  fuzzy: 'mastery.fuzzy',
  mastered: 'mastery.mastered',
};

interface VaultPageProps {
  mistakes: MistakeRecord[];
  notes: StudyNote[];
  reviewConfig?: SlotConfig;
  slotConfigs: SlotConfig[];
  jumpTarget?: VaultJumpTarget | null;
  onJumpConsumed?: () => void;
  onOpenLightbox: (src: string) => void;
  onAiError: (error: ClassifiedAiError) => void;
  onChanged: () => void;
}

export function VaultPage({
  mistakes,
  notes,
  reviewConfig,
  slotConfigs,
  jumpTarget,
  onJumpConsumed,
  onOpenLightbox,
  onAiError,
  onChanged,
}: VaultPageProps) {
  const { t } = useI18n();
  const { layoutMode, isLandscapeWide, isTabletPortrait } = useViewportLayout();
  const [activeTab, setActiveTab] = useState<'mistakes' | 'notes'>('mistakes');
  const [subjectFilter, setSubjectFilter] = useState<string>('ALL');
  const [tagFilter, setTagFilter] = useState<string>('ALL');
  const [reasonFilter, setReasonFilter] = useState<string>('ALL');
  const [masteryFilter, setMasteryFilter] = useState<string>('ALL');
  const [keyword, setKeyword] = useState('');
  const [selectedMistakeId, setSelectedMistakeId] = useState<number | null>(null);
  const [cardSource, setCardSource] = useState<OverviewCardSource | null>(null);
  const [highlightNoteUuid, setHighlightNoteUuid] = useState<string | null>(null);
  const [jumpNotice, setJumpNotice] = useState('');

  useEffect(() => {
    if (!jumpTarget) return;
    setJumpNotice('');
    if (jumpTarget.kind === 'mistake') {
      setActiveTab('mistakes');
      setSubjectFilter('ALL');
      setTagFilter('ALL');
      setReasonFilter('ALL');
      setMasteryFilter('ALL');
      setKeyword('');
      const found = mistakes.find((m) => m.uuid === jumpTarget.uuid && !m.deletedAt);
      if (found && found.id !== undefined) {
        setSelectedMistakeId(found.id);
      } else {
        setJumpNotice(t('vault.jumpMistakeMissing'));
      }
      onJumpConsumed?.();
    } else if (jumpTarget.kind === 'note') {
      setActiveTab('notes');
      const found = notes.find((n) => n.uuid === jumpTarget.uuid && !n.deletedAt);
      if (found) {
        setHighlightNoteUuid(found.uuid);
        window.setTimeout(() => {
          setHighlightNoteUuid((prev) => (prev === found.uuid ? null : prev));
        }, 4000);
      } else {
        setJumpNotice(t('vault.jumpNoteMissing'));
      }
      onJumpConsumed?.();
    }
  }, [jumpTarget?.nonce]);

  const selectedMistake = useMemo(
    () => mistakes.find((m) => m.id === selectedMistakeId) ?? null,
    [mistakes, selectedMistakeId],
  );

  // 薄弱点统计
  const stats = useMemo(() => {
    const total = mistakes.length;
    const mastered = mistakes.filter((m) => m.mastery === 'mastered').length;
    const pending = total - mastered;
    const masteryRate = total > 0 ? Math.round((mastered / total) * 100) : 0;

    const subjectMap = new Map<string, number>();
    const reasonMap = new Map<ErrorReason, number>();
    const tagSet = new Set<string>();

    for (const m of mistakes) {
      for (const t of m.tags) tagSet.add(t);
      if (m.mastery !== 'mastered') {
        subjectMap.set(m.subject, (subjectMap.get(m.subject) ?? 0) + 1);
      }
      reasonMap.set(m.errorReason, (reasonMap.get(m.errorReason) ?? 0) + 1);
    }

    const weakestSubject = [...subjectMap.entries()].sort((a, b) => b[1] - a[1])[0];
    const topReasons = [...reasonMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    const allSubjects = [...new Set(mistakes.map((m) => m.subject))];

    return {
      total,
      mastered,
      pending,
      masteryRate,
      weakestSubject,
      topReasons,
      allSubjects,
      allTags: [...tagSet],
    };
  }, [mistakes]);

  const filteredMistakes = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return mistakes.filter((m) => {
      if (subjectFilter !== 'ALL' && m.subject !== subjectFilter) return false;
      if (tagFilter !== 'ALL' && !m.tags.includes(tagFilter)) return false;
      if (reasonFilter !== 'ALL' && m.errorReason !== reasonFilter) return false;
      if (masteryFilter !== 'ALL' && m.mastery !== masteryFilter) return false;
      if (q) {
        const hay = `${m.subject} ${m.tags.join(' ')} ${m.errorReason} ${m.pitfall} ${m.questionText ?? ''} ${m.analysisMarkdown}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [mistakes, subjectFilter, tagFilter, reasonFilter, masteryFilter, keyword]);

  const resetFilters = () => {
    setSubjectFilter('ALL');
    setTagFilter('ALL');
    setReasonFilter('ALL');
    setMasteryFilter('ALL');
    setKeyword('');
  };

  const quickMastery = async (id: number, status: MasteryStatus) => {
    await db.mistakes.update(id, { mastery: status, updatedAt: Date.now() });
    onChanged();
  };

  return (
    <div
      className={`mx-auto min-w-0 space-y-5 ${
        isLandscapeWide ? 'max-w-7xl' : isTabletPortrait ? 'max-w-4xl' : 'max-w-6xl'
      }`}
    >
      <PageHero
        logoIdPrefix="folio-hero-vault"
        prefix={t('vault.heroPrefix')}
        highlight={t('vault.heroHighlight')}
        subtitle={t('vault.heroSubtitle')}
        actions={
          <div className="inline-flex rounded-full bg-[var(--surface-container)] p-1">
            <button
              type="button"
              onClick={() => setActiveTab('mistakes')}
              className={`rounded-full px-4 py-1.5 text-xs font-semibold transition active:scale-[0.97] ${
                activeTab === 'mistakes'
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t('vault.tabMistakes', { n: mistakes.length })}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('notes')}
              className={`rounded-full px-4 py-1.5 text-xs font-semibold transition active:scale-[0.97] ${
                activeTab === 'notes'
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t('vault.tabNotes', { n: notes.length })}
            </button>
          </div>
        }
      />

      {/* 完整离线 .zip 备份卡片 */}
      <VaultBackupCard onBackupChanged={onChanged} />

      {jumpNotice && (
        <div className="rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-4 py-2 text-xs text-[var(--sem-warn-fg)]">
          {jumpNotice}
        </div>
      )}

      {activeTab === 'notes' ? (
        <NotesTabPanel
          notes={notes}
          slotConfigs={slotConfigs}
          highlightNoteUuid={highlightNoteUuid}
          onAiError={onAiError}
          onChanged={onChanged}
        />
      ) : (
        <>
          {/* 顶部薄弱点统计卡片 */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="folio-card rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs">
              <div className="text-xs text-[var(--text-secondary)]">{t('vault.statTotal')}</div>
              <div className="mt-1 text-2xl font-semibold text-[var(--text-primary)]">{stats.total}</div>
              <div className="mt-1 text-[11px] text-[var(--text-tertiary)]">
                {t('vault.statMasteredCount', { n: stats.mastered })}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setMasteryFilter('unmastered');
                setReasonFilter('ALL');
              }}
              className="folio-card rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 text-left shadow-xs transition hover:border-[var(--accent-primary)]/40"
            >
              <div className="text-xs text-[var(--text-secondary)]">{t('vault.statPending')}</div>
              <div className="mt-1 text-2xl font-semibold text-[var(--sem-warn-fg)]">{stats.pending}</div>
              <div className="mt-1 text-[11px] text-[var(--accent-primary)]">
                {t('vault.statPendingHint')}
              </div>
            </button>

            <div className="folio-card rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs">
              <div className="text-xs text-[var(--text-secondary)]">{t('vault.statRate')}</div>
              <div className="mt-1 text-2xl font-semibold text-[var(--accent-primary)]">{stats.masteryRate}%</div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#EFECE2]">
                <div
                  className="h-full rounded-full bg-[var(--accent-primary)] transition-all"
                  style={{ width: `${stats.masteryRate}%` }}
                />
              </div>
            </div>

            <div className="folio-card rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs">
              <div className="flex items-center gap-1 text-xs text-[var(--text-secondary)]">
                <TrendingDown className="h-3.5 w-3.5 text-[var(--sem-warn-fg)]" />
                {t('vault.statRadar')}
              </div>
              {stats.weakestSubject ? (
                <button
                  type="button"
                  onClick={() => setSubjectFilter(stats.weakestSubject![0])}
                  className="mt-1 block text-left text-sm font-semibold text-[var(--text-primary)] hover:text-[var(--accent-primary)]"
                >
                  {t('vault.statWeakest', {
                    subject: stats.weakestSubject[0],
                    n: stats.weakestSubject[1],
                  })}
                </button>
              ) : (
                <div className="mt-1 text-sm font-medium text-[var(--accent-primary)]">
                  {t('vault.statNoWeak')}
                </div>
              )}
              <div className="mt-1.5 flex flex-wrap gap-1">
                {stats.topReasons.map(([reason, count]) => (
                  <button
                    key={reason}
                    type="button"
                    onClick={() => setReasonFilter(reason)}
                    className="rounded bg-[var(--sem-warn-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--sem-warn-fg)] hover:bg-[#FDECC8]"
                  >
                    {t(ERROR_REASON_KEYS[reason])} · {count}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 筛选栏 */}
          <div className="folio-card rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-3.5 shadow-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)]">
                <Filter className="h-3.5 w-3.5" />
                {t('common.filter')}
              </span>
              <div className="relative min-w-[160px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-tertiary)]" />
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder={t('vault.searchPlaceholder')}
                  className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-1.5 pl-8 pr-3 text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                />
              </div>

              <select
                value={subjectFilter}
                onChange={(e) => setSubjectFilter(e.target.value)}
                className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="ALL">{t('vault.allSubjects')}</option>
                {stats.allSubjects.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>

              <select
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
                className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="ALL">{t('vault.allTags')}</option>
                {stats.allTags.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </select>

              <select
                value={reasonFilter}
                onChange={(e) => setReasonFilter(e.target.value)}
                className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="ALL">{t('vault.allReasons')}</option>
                {ERROR_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {t(ERROR_REASON_KEYS[r])}
                  </option>
                ))}
              </select>

              <select
                value={masteryFilter}
                onChange={(e) => setMasteryFilter(e.target.value)}
                className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="ALL">{t('vault.allStatuses')}</option>
                <option value="unmastered">{t('mastery.unmastered')}</option>
                <option value="fuzzy">{t('mastery.fuzzy')}</option>
                <option value="mastered">{t('mastery.mastered')}</option>
              </select>

              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 rounded-xl border border-[var(--divider)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-base)]"
              >
                <RotateCcw className="h-3 w-3" />
                {t('common.reset')}
              </button>
            </div>
          </div>

          {/* 错题卡片列表 */}
          {filteredMistakes.length === 0 ? (
            <div className="rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] py-14 text-center text-sm text-[var(--text-secondary)]">
              <BookOpen className="mx-auto h-9 w-9 text-[var(--text-tertiary)]" />
              <p className="mt-2 font-medium text-[var(--text-primary)]">
                {mistakes.length === 0 ? t('vault.emptyTitle') : t('vault.emptyFilteredTitle')}
              </p>
              <p className="mt-1 text-xs">
                {mistakes.length === 0 ? t('vault.emptyDesc') : t('vault.emptyFilteredDesc')}
              </p>
            </div>
          ) : (
            <div
              className={`grid gap-3.5 ${
                layoutMode === 'landscape-wide'
                  ? 'grid-cols-2 xl:grid-cols-3'
                  : layoutMode === 'tablet-portrait'
                    ? 'grid-cols-2'
                    : 'grid-cols-1'
              }`}
            >
              {filteredMistakes.map((item) => (
                <article
                  key={item.id}
                  className="folio-card flex flex-col rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs transition hover:border-[var(--accent-primary)]/40"
                >
                  <div className="flex items-start gap-3">
                    {item.imageDataUrl && (
                      <img
                        src={item.imageDataUrl}
                        alt={t('vault.thumbAlt')}
                        className="h-16 w-16 shrink-0 cursor-zoom-in rounded-xl border border-[var(--divider)] object-cover"
                        onClick={() => onOpenLightbox(item.imageDataUrl!)}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md bg-[var(--accent-container)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-primary)]">
                          {item.subject}
                        </span>
                        <span className="rounded-md bg-[var(--sem-warn-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--sem-warn-fg)]">
                          {t(ERROR_REASON_KEYS[item.errorReason])}
                        </span>
                        {item.followUpMessages && item.followUpMessages.length > 0 && (
                          <span className="inline-flex items-center gap-0.5 rounded-md bg-[var(--accent-container)]/45 px-1.5 py-0.5 text-[10px] text-[var(--accent-primary)]">
                            <MessageSquare className="h-3 w-3" />
                            {t('vault.followUpTurns', {
                              n: item.followUpMessages.filter((m) => m.role === 'user').length,
                            })}
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 line-clamp-2 text-sm font-medium text-[var(--text-primary)]">
                        {t('vault.pitfallPrefix', { text: item.pitfall })}
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {item.tags.slice(0, 4).map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full bg-[var(--surface-base)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--divider-subtle)] pt-3">
                    <div className="flex gap-1">
                      {(['unmastered', 'fuzzy', 'mastered'] as MasteryStatus[]).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => {
                            if (item.id !== undefined) void quickMastery(item.id, st);
                          }}
                          className={`rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                            item.mastery === st
                              ? st === 'mastered'
                                ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                                : st === 'fuzzy'
                                  ? 'bg-[#D97706] text-white'
                                  : 'bg-[var(--sem-danger-fg)] text-[var(--surface-base)]'
                              : 'bg-[var(--surface-base)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover-strong)]'
                          }`}
                        >
                          {t(MASTERY_KEYS[st])}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setCardSource({
                            sourceType: 'mistake',
                            sourceUuid: item.uuid,
                            title: t('vault.cardTitleSuffix', {
                              subject: item.subject,
                              reason: t(ERROR_REASON_KEYS[item.errorReason]),
                            }),
                            subject: item.subject,
                            content: `${item.questionText ?? ''}\n${t('vault.cardPitfallLabel')}${item.pitfall}\n${item.analysisMarkdown}`,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-container)] hover:text-[var(--accent-primary)]"
                      >
                        <ImageIcon className="h-3 w-3" />
                        {t('vault.overviewCardBtn')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedMistakeId(item.id ?? null)}
                        className="rounded-lg bg-[var(--accent-container)] px-2.5 py-1 text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover-strong)]"
                      >
                        {t('vault.detailBtn')}
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}

      <MistakeDetailModal
        mistake={selectedMistake}
        reviewConfig={reviewConfig}
        onClose={() => setSelectedMistakeId(null)}
        onOpenLightbox={onOpenLightbox}
        onOpenOverviewCard={(m) =>
          setCardSource({
            sourceType: 'mistake',
            sourceUuid: m.uuid,
            title: t('vault.cardTitleSuffix', {
              subject: m.subject,
              reason: t(ERROR_REASON_KEYS[m.errorReason]),
            }),
            subject: m.subject,
            content: `${m.questionText ?? ''}\n${t('vault.cardPitfallLabel')}${m.pitfall}\n${m.analysisMarkdown}`,
          })
        }
        onAiError={onAiError}
        onUpdated={onChanged}
      />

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
