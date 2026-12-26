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
import { useI18n } from '../../i18n';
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
  const { t } = useI18n();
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
      setErrorMsg(res.message ?? res.error?.message ?? '未能生成关联洞察，请稍后重试。');
      return;
    }

    setNotice(
      `已发现 ${res.cards?.length ?? 0} 条知识关联洞察（仅发送了 ${res.digest?.totalRecentCount ?? 0} 条纯文字摘要，约 ${res.digest?.estimatedChars ?? 0} 字，未上传任何原图）。`,
    );
  };

  const handleLoadDemo = async () => {
    setErrorMsg('');
    setCorsNotice(null);
    const created = await createOfflineDemoInsights(mistakes, notes);
    setNotice(
      `已载入 ${created.length} 张「离线演示洞察」卡片${mistakes.length > 0 || notes.length > 0 ? '，已优先挂接你本机现有的错题/笔记，可直接点击卡片下方标签跳回原处验收！' : '（当前错题/笔记库为空，后续录入后再点可自动关联真实条目）。'}`,
    );
  };

  const handleClearDemo = async () => {
    const removed = await clearDemoInsights();
    setNotice(`已清除 ${removed} 张演示洞察卡片。`);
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
                清除演示（{demoCount}）
              </button>
            )}
          </>
        }
      />

      {isGenerating && (
        <div className="space-y-2 rounded-3xl bg-[var(--surface-container)] p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[#4285F4]" />
            <span>正在分析近期纯文字摘要并寻找知识关联…</span>
          </div>
          <div className="ai-thinking-bar" />
        </div>
      )}

      {/* 省 Token 与余额保护说明条 */}
      <div className="grid grid-cols-1 gap-3 rounded-3xl bg-[var(--surface-container)] p-4 text-xs text-[var(--text-secondary)] sm:grid-cols-3 sm:p-5">
        <div>
          <div className="font-semibold text-[var(--text-primary)]">省 Token 纯文字摘要模式</div>
          <p className="mt-1 leading-relaxed">
            绝不上传任何原图或 Base64；单次默认最多分析最近 <strong className="text-[var(--text-primary)]">{INSIGHTS_MAX_RECENT_ITEMS} 条</strong>记录（错题与笔记各最多 30 条）。
          </p>
        </div>
        <div>
          <div className="font-semibold text-[var(--text-primary)]">本次待分析范围</div>
          <p className="mt-1 leading-relaxed">
            当前纳入错题 <strong className="text-[var(--text-primary)]">{digestPreview.includedMistakes}</strong> 道、笔记 <strong className="text-[var(--text-primary)]">{digestPreview.includedNotes}</strong> 条（共 {digestPreview.totalRecentCount} / 可用 {digestPreview.totalAvailableCount} 条），预估仅约 <strong className="text-[var(--text-primary)]">{digestPreview.estimatedChars}</strong> 字符。
          </p>
        </div>
        <div className="flex flex-col justify-between gap-2">
          <div>
            <div className="font-semibold text-[var(--text-primary)]">当前调用槽位与余额保护</div>
            <p className="mt-1 leading-relaxed">
              {activeSlot
                ? `优先使用「${SLOT_METADATA[activeSlot.slotId].shortTitle} · ${activeSlot.model}」（已接入三层余额预警与 402/429 零重试拦截）。`
                : '尚未配置可用文本模型 Key，可先点「载入离线演示洞察」零成本体验。'}
            </p>
          </div>
          {!activeSlot && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex w-fit items-center gap-1 rounded-full bg-[var(--surface-hover)] px-3 py-1 text-[11px] font-medium text-[var(--accent-primary)] transition hover:bg-[var(--surface-hover-strong)] active:scale-[0.97]"
            >
              <Settings className="h-3 w-3" />
              去设置页配置模型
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
              { id: 'ALL', label: `全部（${insightCards.length}）` },
              {
                id: 'repeated_pitfall',
                label: `重复踩坑（${insightCards.filter((c) => c.category === 'repeated_pitfall').length}）`,
              },
              {
                id: 'cross_chapter',
                label: `跨章节相通（${insightCards.filter((c) => c.category === 'cross_chapter').length}）`,
              },
              {
                id: 'priority_review',
                label: `优先复习建议（${insightCards.filter((c) => c.category === 'priority_review').length}）`,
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
                className="m3-card-stagger flex flex-col rounded-3xl bg-[var(--surface-container)] p-5 transition hover:bg-[var(--surface-hover)]"
                style={{ '--stagger-i': Math.min(index, 5) } as React.CSSProperties}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}>
                      {meta.label}
                    </span>
                    <span className="rounded-full bg-[var(--surface-base)]/80 px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                      {card.subject}
                    </span>
                    {card.isDemo && (
                      <span className="rounded-full bg-[var(--sem-warn-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--sem-warn-fg)]">
                        离线演示
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteCard(card)}
                    className="rounded-full p-1.5 text-[var(--text-tertiary)] transition hover:bg-[var(--sem-danger-bg)] hover:text-[var(--sem-danger-fg)]"
                    aria-label="删除洞察卡片"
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
                  <span className="font-semibold text-[var(--accent-primary)]">行动建议：</span>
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
                      点击跳回对应错题或笔记：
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
                  {new Date(card.createdAt).toLocaleString('zh-CN')}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
