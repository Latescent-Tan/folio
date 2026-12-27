import { useEffect, useState } from 'react';
import { Image as ImageIcon, Loader2, MessageSquare, Sparkles, Trash2, X, ZoomIn } from 'lucide-react';
import { db } from '../../db/database';
import {
  MASTERY_LABELS,
  type MasteryStatus,
  type MistakeRecord,
  type SlotConfig,
} from '../../db/types';
import { callChatCompletion } from '../../services/ai/client';
import { buildDeepReviewSystemPrompt } from '../../services/ai/prompts';
import type { ClassifiedAiError } from '../../services/ai/errorGuard';
import { SafeMathMarkdown } from '../../components/SafeMathMarkdown';
import { CorsNoticeCard } from '../../components/CorsNoticeCard';

interface MistakeDetailModalProps {
  mistake: MistakeRecord | null;
  reviewConfig?: SlotConfig;
  onClose: () => void;
  onOpenLightbox: (src: string) => void;
  onOpenOverviewCard: (mistake: MistakeRecord) => void;
  onAiError: (error: ClassifiedAiError) => void;
  onUpdated: () => void;
}

export function MistakeDetailModal({
  mistake,
  reviewConfig,
  onClose,
  onOpenLightbox,
  onOpenOverviewCard,
  onAiError,
  onUpdated,
}: MistakeDetailModalProps) {
  const [noteText, setNoteText] = useState('');
  const [isReviewing, setIsReviewing] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const [corsError, setCorsError] = useState<ClassifiedAiError | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setNoteText(mistake?.personalNote ?? '');
    setReviewError('');
    setCorsError(null);
    setConfirmDelete(false);
  }, [mistake?.id]);

  if (!mistake || mistake.id === undefined) return null;

  const handleSaveNote = async () => {
    await db.mistakes.update(mistake.id!, {
      personalNote: noteText,
      updatedAt: Date.now(),
    });
    onUpdated();
  };

  const handleMastery = async (status: MasteryStatus) => {
    await db.mistakes.update(mistake.id!, {
      mastery: status,
      updatedAt: Date.now(),
    });
    onUpdated();
  };

  const handleDeepReview = async () => {
    setReviewError('');
    setCorsError(null);
    if (!reviewConfig?.apiKey.trim() || !reviewConfig?.model.trim()) {
      setReviewError('还没有配置第 2 槽位「深度复盘模型」，请先去设置页填写后再试。');
      return;
    }
    setIsReviewing(true);
    const res = await callChatCompletion({
      config: reviewConfig,
      messages: [
        { role: 'system', content: buildDeepReviewSystemPrompt() },
        {
          role: 'user',
          content: `科目：${mistake.subject}\n知识点：${mistake.tags.join('、')}\n错因：${mistake.errorReason}\n核心避坑点：${mistake.pitfall}\n题目补充：${mistake.questionText ?? '（见原解析）'}\n原解析：\n${mistake.analysisMarkdown}`,
        },
      ],
      temperature: 0.3,
    });
    setIsReviewing(false);

    if (!res.ok) {
      if (res.error?.kind === 'cors_or_network') {
        setCorsError(res.error);
      } else if (res.error?.kind === 'billing_exhausted') {
        onAiError(res.error);
      } else {
        setReviewError(res.error?.message ?? '深度复盘请求失败');
      }
      return;
    }

    await db.mistakes.update(mistake.id!, {
      deepReviewMarkdown: res.content ?? '',
      updatedAt: Date.now(),
    });
    onUpdated();
  };

  const handleDelete = async () => {
    const now = Date.now();
    await db.mistakes.update(mistake.id!, {
      deletedAt: now,
      updatedAt: now,
      syncStatus: 'local',
    });
    onUpdated();
    onClose();
  };

  return (
    <div
      className="folio-dialog fixed inset-0 z-50 flex items-end justify-center bg-[#1E1F20]/45 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="folio-glass flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-3xl bg-[var(--surface-container)] shadow-2xl sm:rounded-2xl">
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-[var(--divider-subtle)] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-lg bg-[var(--accent-container)] px-2.5 py-0.5 text-xs font-semibold text-[var(--accent-primary)]">
              {mistake.subject}
            </span>
            <span className="rounded-lg bg-[var(--sem-warn-bg)] px-2 py-0.5 text-xs font-medium text-[var(--sem-warn-fg)]">
              {mistake.errorReason}
            </span>
            <span className="text-xs text-[var(--text-tertiary)]">
              {new Date(mistake.createdAt).toLocaleDateString('zh-CN')}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-base)]"
            aria-label="关闭详情"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 内容滚动区 */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* 掌握状态快切 */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-hover)] p-3">
            <span className="text-xs font-medium text-[var(--text-secondary)]">当前掌握状态：</span>
            <div className="flex gap-1.5">
              {(['unmastered', 'fuzzy', 'mastered'] as MasteryStatus[]).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => void handleMastery(status)}
                  className={`rounded-lg px-3 py-1 text-xs font-medium transition ${
                    mistake.mastery === status
                      ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                      : 'bg-[var(--surface-container)] text-[var(--text-secondary)] ring-1 ring-[var(--divider)] hover:bg-[var(--accent-container)]'
                  }`}
                >
                  {MASTERY_LABELS[status]}
                </button>
              ))}
            </div>
          </div>

          {mistake.imageDataUrl && (
            <div className="relative overflow-hidden rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)]">
              <img
                src={mistake.imageDataUrl}
                alt="原题图片"
                className="max-h-72 w-full cursor-zoom-in object-contain"
                onClick={() => onOpenLightbox(mistake.imageDataUrl!)}
              />
              <button
                type="button"
                onClick={() => onOpenLightbox(mistake.imageDataUrl!)}
                className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-lg bg-black/65 px-2.5 py-1 text-xs text-white"
              >
                <ZoomIn className="h-3.5 w-3.5" />
                查看大图
              </button>
            </div>
          )}

          {mistake.questionText && (
            <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-[var(--divider-subtle)] bg-[var(--surface-hover)] p-3.5">
              <div className="text-xs font-semibold text-[var(--text-secondary)]">题干 / 补充描述</div>
              <SafeMathMarkdown content={mistake.questionText} className="mt-1 text-sm" />
            </div>
          )}

          <div className="rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3.5 py-2.5 text-sm text-[var(--sem-warn-fg)]">
            <strong>核心避坑点：</strong>
            {mistake.pitfall}
          </div>

          <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] p-3.5 sm:p-4">
            <div className="text-xs font-semibold text-[var(--text-secondary)]">AI 解析正文</div>
            <SafeMathMarkdown content={mistake.analysisMarkdown} className="mt-2" />
          </div>

          {/* 启发引导追问记录 */}
          {mistake.followUpMessages && mistake.followUpMessages.length > 0 && (
            <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 p-3.5 sm:p-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-on-container)]">
                <MessageSquare className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                启发引导追问记录（{mistake.followUpMessages.length} 条）
              </div>
              <div className="mt-2.5 min-w-0 max-w-full space-y-2">
                {mistake.followUpMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`min-w-0 max-w-full overflow-hidden break-words rounded-xl px-3 py-2 text-sm ${
                      msg.role === 'user'
                        ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                        : 'bg-[var(--surface-container)] text-[var(--text-primary)] ring-1 ring-[#DCEAE4]'
                    }`}
                  >
                    {msg.role === 'user' ? (
                      <p>{msg.content}</p>
                    ) : (
                      <SafeMathMarkdown content={msg.content} className="text-sm" />
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 深度复盘区 */}
          <div className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">深度复盘与变式巩固</span>
              <button
                type="button"
                disabled={isReviewing}
                onClick={() => void handleDeepReview()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
              >
                {isReviewing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {mistake.deepReviewMarkdown ? '重新深度复盘' : '调用深度复盘模型'}
              </button>
            </div>
            {corsError && (
              <div className="mt-2.5">
                <CorsNoticeCard
                  providerName={corsError.providerName}
                  detailText={corsError.rawSnippet}
                  onDismiss={() => setCorsError(null)}
                />
              </div>
            )}
            {reviewError && (
              <p className="mt-2 rounded-lg bg-[var(--sem-danger-bg)] px-3 py-2 text-xs text-[var(--sem-danger-fg)]">
                {reviewError}
              </p>
            )}
            {mistake.deepReviewMarkdown && (
              <div className="mt-3 min-w-0 max-w-full overflow-hidden rounded-xl bg-[var(--surface-container)] p-3.5 ring-1 ring-[var(--divider)]">
                <SafeMathMarkdown content={mistake.deepReviewMarkdown} />
              </div>
            )}
          </div>

          {/* 个人复盘笔记 */}
          <div>
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-[var(--text-secondary)]">个人复盘笔记</label>
              <button
                type="button"
                onClick={() => void handleSaveNote()}
                className="rounded-lg bg-[var(--accent-container)] px-2.5 py-1 text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover-strong)]"
              >
                保存笔记
              </button>
            </div>
            <textarea
              rows={3}
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="写下你的复盘心得或下一次考试提醒…"
              className="mt-1.5 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-sm focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
            />
          </div>
        </div>

        {/* 底部删除确认 */}
        <div className="flex items-center justify-between border-t border-[var(--divider-subtle)] px-5 py-3">
          {confirmDelete ? (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-[var(--sem-danger-fg)]">确定永久删除这道错题吗？</span>
              <button
                type="button"
                onClick={() => void handleDelete()}
                className="rounded-lg bg-[var(--sem-danger-fg)] px-3 py-1 font-medium text-[var(--surface-base)]"
              >
                确认删除
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-lg border border-[var(--divider)] px-3 py-1 text-[var(--text-secondary)]"
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除错题
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenOverviewCard(mistake)}
            className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent-container)] px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover-strong)]"
          >
            <ImageIcon className="h-3.5 w-3.5" />
            生成信息速览图
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[var(--divider)] px-4 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-base)]"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
