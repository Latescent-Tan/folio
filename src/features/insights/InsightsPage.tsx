import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowUpRight,
  BookOpen,
  Eraser,
  FileWarning,
  Loader2,
  Settings,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { db } from '../../db/database';
import type {
  InsightCardRecord,
  InsightCategory,
  MistakeRecord,
  SlotConfig,
  StudyNote,
  VaultJumpTarget,
} from '../../db/types';
import type { ClassifiedAiError } from '../../services/ai/errorGuard';
import { SLOT_METADATA } from '../../services/ai/presets';
import { CorsNoticeCard } from '../../components/CorsNoticeCard';
import { PageHero } from '../../components/PageHero';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { formatLocaleDate, useI18n, type TranslationKey } from '../../i18n';

const INSIGHT_CAT_KEY_MAP: Record<InsightCategory, TranslationKey> = {
  repeated_pitfall: 'insights.cat.repeated_pitfall',
  cross_chapter: 'insights.cat.cross_chapter',
  priority_review: 'insights.cat.priority_review',
};

const SLOT_SHORT_KEY_MAP: Record<string, TranslationKey> = {
  vision: 'settings.slot.vision.shortTitle',
  review: 'settings.slot.review.shortTitle',
  transcribe: 'settings.slot.transcribe.shortTitle',
  fallback: 'settings.slot.fallback.shortTitle',
};
import {
  INSIGHTS_MAX_RECENT_ITEMS,
  INSIGHT_CATEGORY_META,
  buildCompactKnowledgeDigest,
  clearDemoInsights,
  createOfflineDemoInsights,
  generateKnowledgeInsights,
  pickInsightsSlotConfig,
} from './services/insightsService';

interface InsightsPageProps {
  mistakes: MistakeRecord[];
  notes: StudyNote[];
  slotConfigs: SlotConfig[];
  onJumpToTarget: (target: Omit<VaultJumpTarget, 'nonce'>) => void;
  onOpenSettings: () => void;
  onAiError: (error: ClassifiedAiError) => void;
  onUsageUpdated: () => void;
}

export function InsightsPage({
  mistakes,
  notes,
  slotConfigs,
  onJumpToTarget,
  onOpenSettings,
  onAiError,
  onUsageUpdated,
}: InsightsPageProps) {
  const { locale, t } = useI18n();
  const { layoutMode, isLandscapeWide } = useViewportLayout();
  const insightCards = useLiveQuery(
    async () => {
      const all = await db.insightCards.orderBy('updatedAt').reverse().toArray();
      return all.filter((c) => !c.deletedAt);
    },
    [],
    [],
  );

  const [categoryFilter, setCategoryFilter] = useState<'ALL' | InsightCategory>('ALL');
  const [isGenerating, setIsGenerating] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [corsNotice, setCorsNotice] = useState<{
    providerName?: string;
    detailText?: string;
  } | null>(null);

  const digestPreview = useMemo(
    () => buildCompactKnowledgeDigest(mistakes, notes),
    [mistakes, notes],
  );
  const activeSlot = useMemo(
    () => pickInsightsSlotConfig(slotConfigs),
    [slotConfigs],
  );

  const filteredCards = useMemo(() => {
    if (categoryFilter === 'ALL') return insightCards;
    return insightCards.filter((c) => c.category === categoryFilter);
  }, [insightCards, categoryFilter]);

  const demoCount = useMemo(
    () => insightCards.filter((c) => c.isDemo).length,
    [insightCards],
  );

  const handleDiscover = async () => {
    setIsGenerating(true);
    setNotice('');
    setErrorMsg('');
    setCorsNotice(null);

    const res = await generateKnowledgeInsights({
      mistakes,
      notes,
      slotConfigs,
    });
    setIsGenerating(false);
    onUsageUpdated();

    if (!res.ok) {
      if (res.error?.kind === 'cors_or_network') {
        setCorsNotice({
          providerName: res.error.providerName,
          detailText: res.error.rawSnippet,
        });
      } else if (res.error?.kind === 'billing_exhausted') {
        onAiError(res.error);
      }
      setErrorMsg(res.message ?? res.error?.message ?? t('insights.genFail'));
      return;
    }

    setNotice(
      t('insights.genSuccess', {
        count: res.cards?.length ?? 0,
        recent: res.digest?.totalRecentCount ?? 0,
        chars: res.digest?.estimatedChars ?? 0,
      }),
    );
  };

  const handleLoadDemo = async () => {
    setErrorMsg('');
    setCorsNotice(null);
    const created = await createOfflineDemoInsights(mistakes, notes);
    setNotice(
      mistakes.length > 0 || notes.length > 0
        ? t('insights.demoLoadedWithRefs', { count: created.length })
        : t('insights.demoLoadedEmpty', { count: created.length }),
    );
  };

  const handleClearDemo = async () => {
    const removed = await clearDemoInsights();
    setNotice(t('insights.demoCleared', { count: removed }));
  };

  const handleDeleteCard = async (card: InsightCardRecord) => {
    if (card.id === undefined) return;
    const now = Date.now();
    await db.insightCards.update(card.id, {
      deletedAt: now,
      updatedAt: now,
      syncStatus: 'local',
    });
  };

  return (
    <div
      className={`mx-auto min-w-0 space-y-5 ${
        isLandscapeWide ? 'max-w-6xl' : 'max-w-3xl'
      }`}
    >
      <PageHero
        logoIdPrefix="folio-hero-insights"
        prefix={t('insights.heroPrefix')}
        highlight={t('insights.heroHighlight')}
        subtitle={t('insights.heroSubtitle')}
        actions={
          <>
            <button
              type="button"
              disabled={isGenerating}
              onClick={() => void handleDiscover()}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-5 py-2.5 text-xs font-semibold text-[var(--accent-on-primary)] transition hover:bg-[var(--accent-hover)] active:scale-[0.97] disabled:opacity-60"
            >
              {isGenerating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" strokeWidth={1.85} />
              )}
              {t('insights.discover')}
            </button>
            <button
              type="button"
              onClick={() => void handleLoadDemo()}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-container)] px-5 py-2.5 text-xs font-medium text-[var(--accent-on-container)] transition hover:opacity-90 active:scale-[0.97]"
            >
              {t('insights.loadDemo')}
            </button>
            {demoCount > 0 && (
              <button
                type="button"
                onClick={() => void handleClearDemo()}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-container)] px-3.5 py-2 text-xs text-[var(--text-secondary)] transition hover:bg-[var(--surface-hover)] active:scale-[0.97]"
              >
                <Eraser className="h-3.5 w-3.5" />
                {t('insights.clearDemo', { n: demoCount })}
              </button>
            )}
          </>
        }
      />

      {isGenerating && (
        <div className="folio-card space-y-2 rounded-3xl bg-[var(--surface-container)] p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[#4285F4]" />
            <span>{t('insights.generating')}</span>
          </div>
          <div className="ai-thinking-bar" />
        </div>
      )}

      {/* 省 Token 与余额保护说明条 */}
      <div className="folio-card grid grid-cols-1 gap-3 rounded-3xl bg-[var(--surface-container)] p-4 text-xs text-[var(--text-secondary)] sm:grid-cols-3 sm:p-5">
        <div>
          <div className="font-semibold text-[var(--text-primary)]">{t('insights.tokenSaverTitle')}</div>
          <p className="mt-1 leading-relaxed">
            {t('insights.tokenSaverDesc', { n: INSIGHTS_MAX_RECENT_ITEMS })}
          </p>
        </div>
        <div>
          <div className="font-semibold text-[var(--text-primary)]">{t('insights.scopeTitle')}</div>
          <p className="mt-1 leading-relaxed">
            {t('insights.scopeDesc', {
              mistakes: digestPreview.includedMistakes,
              notes: digestPreview.includedNotes,
              recent: digestPreview.totalRecentCount,
              total: digestPreview.totalAvailableCount,
              chars: digestPreview.estimatedChars,
            })}
          </p>
        </div>
        <div className="flex flex-col justify-between gap-2">
          <div>
            <div className="font-semibold text-[var(--text-primary)]">{t('insights.slotTitle')}</div>
            <p className="mt-1 leading-relaxed">
              {activeSlot
                ? t('insights.slotActive', {
                    slot: SLOT_SHORT_KEY_MAP[activeSlot.slotId]
                      ? t(SLOT_SHORT_KEY_MAP[activeSlot.slotId])
                      : SLOT_METADATA[activeSlot.slotId].shortTitle,
                    model: activeSlot.model,
                  })
                : t('insights.slotEmpty')}
            </p>
          </div>
          {!activeSlot && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex w-fit items-center gap-1 rounded-full bg-[var(--surface-hover)] px-3 py-1 text-[11px] font-medium text-[var(--accent-primary)] transition hover:bg-[var(--surface-hover-strong)] active:scale-[0.97]"
            >
              <Settings className="h-3 w-3" />
              {t('insights.goSettings')}
            </button>
          )}
        </div>
      </div>

      {corsNotice && (
        <CorsNoticeCard
          providerName={corsNotice.providerName}
          detailText={corsNotice.detailText}
          onDismiss={() => setCorsNotice(null)}
        />
      )}

      {notice && (
        <div className="rounded-2xl bg-[var(--sem-success-bg)] px-4 py-2.5 text-xs text-[var(--sem-success-fg)]">
          {notice}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-2xl bg-[var(--sem-danger-bg)] px-4 py-2.5 text-xs text-[var(--sem-danger-fg)]">
          {errorMsg}
        </div>
      )}

      {/* 分类筛选胶囊 */}
      {insightCards.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {(
            [
              { id: 'ALL', label: t('insights.filterAll', { n: insightCards.length }) },
              {
                id: 'repeated_pitfall',
                label: t('insights.filterPitfall', {
                  n: insightCards.filter((c) => c.category === 'repeated_pitfall').length,
                }),
              },
              {
                id: 'cross_chapter',
                label: t('insights.filterCross', {
                  n: insightCards.filter((c) => c.category === 'cross_chapter').length,
                }),
              },
              {
                id: 'priority_review',
                label: t('insights.filterPriority', {
                  n: insightCards.filter((c) => c.category === 'priority_review').length,
                }),
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategoryFilter(tab.id)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition active:scale-[0.97] ${
                categoryFilter === tab.id
                  ? 'bg-[var(--nav-pill-bg)] font-semibold text-[var(--nav-pill-fg)]'
                  : 'bg-[var(--surface-container)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}

      {/* 洞察卡片网格（大圆角无边框分层 + 错峰渐显上限 6 张） */}
      {filteredCards.length > 0 && (
        <div
          className={`grid gap-4 ${
            layoutMode === 'landscape-wide'
              ? 'grid-cols-2 xl:grid-cols-3'
              : layoutMode === 'tablet-portrait'
                ? 'grid-cols-2'
                : 'grid-cols-1'
          }`}
        >
          {filteredCards.map((card, index) => {
            const meta = INSIGHT_CATEGORY_META[card.category];
            return (
              <article
                key={card.uuid}
                className="folio-card m3-card-stagger flex flex-col rounded-3xl bg-[var(--surface-container)] p-5 transition hover:bg-[var(--surface-hover)]"
                style={{ '--stagger-i': Math.min(index, 5) } as React.CSSProperties}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}>
                      {t(INSIGHT_CAT_KEY_MAP[card.category])}
                    </span>
                    <span className="rounded-full bg-[var(--surface-base)]/80 px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                      {card.subject}
                    </span>
                    {card.isDemo && (
                      <span className="rounded-full bg-[var(--sem-warn-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--sem-warn-fg)]">
                        {t('insights.demoBadge')}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteCard(card)}
                    className="rounded-full p-1.5 text-[var(--text-tertiary)] transition hover:bg-[var(--sem-danger-bg)] hover:text-[var(--sem-danger-fg)]"
                    aria-label={t('insights.deleteAria')}
                  >
                    <Trash2 className="h-4 w-4" strokeWidth={1.75} />
                  </button>
                </div>

                <h3 className="mt-3 text-sm font-semibold text-[var(--text-primary)]">
                  {card.title}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {card.summary}
                </p>

                <div className="mt-3 rounded-2xl bg-[var(--surface-base)]/75 p-3 text-xs leading-relaxed text-[var(--text-primary)]">
                  <span className="font-semibold text-[var(--accent-primary)]">{t('insights.advicePrefix')}</span>
                  {card.actionAdvice}
                </div>

                {card.relatedTags.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {card.relatedTags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-[var(--surface-base)]/70 px-2.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}

                {card.refs.length > 0 && (
                  <div className="mt-3 border-t border-[var(--divider-subtle)] pt-3">
                    <div className="mb-1.5 text-[10px] font-medium text-[var(--text-tertiary)]">
                      {t('insights.refsHint')}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {card.refs.map((ref) => (
                        <button
                          key={`${ref.kind}-${ref.uuid}`}
                          type="button"
                          onClick={() =>
                            onJumpToTarget({ kind: ref.kind, uuid: ref.uuid })
                          }
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-container)] px-3 py-1 text-[11px] font-medium text-[var(--accent-on-container)] transition hover:opacity-90 active:scale-[0.97]"
                        >
                          {ref.kind === 'mistake' ? (
                            <FileWarning className="h-3 w-3" />
                          ) : (
                            <BookOpen className="h-3 w-3" />
                          )}
                          <span className="max-w-[200px] truncate">{ref.label}</span>
                          <ArrowUpRight className="h-3 w-3 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="mt-auto pt-2.5 text-right text-[10px] text-[var(--text-tertiary)]">
                  {formatLocaleDate(card.createdAt, locale)}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
