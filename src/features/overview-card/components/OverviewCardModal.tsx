import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Download,
  Edit3,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { db } from '../../../db/database';
import {
  createUuid,
  type OverviewCardData,
  type OverviewCardRecord,
  type OverviewCardTheme,
  type SlotConfig,
} from '../../../db/types';
import { callChatCompletion } from '../../../services/ai/client';
import { resolveAvailableTextSlot } from '../../../services/ai/transcribe';
import type { ClassifiedAiError } from '../../../services/ai/errorGuard';
import { SafeMathMarkdown } from '../../../components/SafeMathMarkdown';
import { CorsNoticeCard } from '../../../components/CorsNoticeCard';
import {
  OVERVIEW_THEMES,
  OVERVIEW_THEME_LIST,
  buildLocalOverviewCardDraft,
  buildOverviewCardSystemPrompt,
  exportOverviewCardToPng,
  parseOverviewCardResponse,
} from '../services/overviewCardService';

export interface OverviewCardSource {
  sourceType: 'note' | 'mistake' | 'voice';
  sourceUuid: string;
  title: string;
  subject: string;
  content: string;
}

interface OverviewCardModalProps {
  source: OverviewCardSource | null;
  slotConfigs: SlotConfig[];
  onClose: () => void;
  onAiError: (error: ClassifiedAiError) => void;
  onUsageUpdated: () => void;
}

type EditingTarget =
  | { field: 'title' | 'subject' | 'subtitle' }
  | { field: 'coreConcepts' | 'keyFormulasOrSteps' | 'pitfalls'; index: number }
  | null;

export function OverviewCardModal({
  source,
  slotConfigs,
  onClose,
  onAiError,
  onUsageUpdated,
}: OverviewCardModalProps) {
  const [recordUuid, setRecordUuid] = useState<string>('');
  const [recordId, setRecordId] = useState<number | undefined>(undefined);
  const [card, setCard] = useState<OverviewCardData | null>(null);
  const [editing, setEditing] = useState<EditingTarget>(null);
  const [allEditMode, setAllEditMode] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [corsError, setCorsError] = useState<ClassifiedAiError | null>(null);
  const [exportedPreview, setExportedPreview] = useState<{
    fileName: string;
    dataUrl: string;
    width: number;
    height: number;
  } | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const textSlot = resolveAvailableTextSlot(slotConfigs);

  // 打开时读取已有保存过的卡片，或直接生成本地草稿
  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    setEditing(null);
    setAllEditMode(false);
    setErrorMsg('');
    setStatusMsg('');
    setCorsError(null);
    setExportedPreview(null);

    void db.overviewCards
      .where('sourceUuid')
      .equals(source.sourceUuid)
      .filter((r) => r.sourceType === source.sourceType)
      .first()
      .then((existing) => {
        if (cancelled) return;
        if (existing) {
          setRecordId(existing.id);
          setRecordUuid(existing.uuid);
          setCard(existing.data);
        } else {
          const fresh = buildLocalOverviewCardDraft({
            title: source.title,
            subject: source.subject,
            rawContent: source.content,
            theme: 'forest',
          });
          setRecordId(undefined);
          setRecordUuid(createUuid());
          setCard(fresh);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [source?.sourceType, source?.sourceUuid]);

  if (!source || !card) return null;

  const themeStyle = OVERVIEW_THEMES[card.theme] ?? OVERVIEW_THEMES.forest;

  const persistCard = async (next: OverviewCardData) => {
    setCard(next);
    const now = Date.now();
    const rec: OverviewCardRecord = {
      id: recordId,
      uuid: recordUuid || createUuid(),
      sourceType: source.sourceType,
      sourceUuid: source.sourceUuid,
      subject: next.subject || source.subject,
      data: next,
      createdAt: now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
    };
    if (recordId !== undefined) {
      await db.overviewCards.put(rec);
    } else {
      const id = await db.overviewCards.add(rec);
      setRecordId(id);
      setRecordUuid(rec.uuid);
    }
  };

  const handleAiGenerate = async () => {
    setErrorMsg('');
    setCorsError(null);
    setStatusMsg('');
    if (!textSlot) {
      setErrorMsg(
        '尚未配置可用的文本大模型槽位（深度复盘 / 拍题识图 / 备用兜底均未填写 API Key）。请前往设置页填写，或直接双击修改当前本地草稿。',
      );
      return;
    }

    setIsGenerating(true);
    const res = await callChatCompletion({
      config: textSlot,
      messages: [
        { role: 'system', content: buildOverviewCardSystemPrompt() },
        {
          role: 'user',
          content: `标题：${source.title}\n科目：${source.subject}\n内容：\n${source.content.slice(0, 4500)}`,
        },
      ],
      temperature: 0.3,
    });
    setIsGenerating(false);

    if (!res.ok) {
      if (res.error?.kind === 'cors_or_network') setCorsError(res.error);
      else if (res.error?.kind === 'billing_exhausted') onAiError(res.error);
      else setErrorMsg(res.error?.message ?? 'AI 生成速览图失败，请重试。');
      return;
    }

    onUsageUpdated();
    const parsed = parseOverviewCardResponse(
      res.content ?? '',
      source.title,
      source.subject,
      card.theme,
    );
    await persistCard(parsed);
    setStatusMsg('AI 速览图已生成！请核对文字，双击任意位置即可直接修改防错字～');
  };

  const handleExportPng = async () => {
    setEditing(null);
    setAllEditMode(false);
    setErrorMsg('');
    setStatusMsg('');
    setIsExporting(true);

    // 等一帧确保输入框已退出、KaTeX 公式 DOM 已渲染就绪
    await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
    try {
      if (!cardRef.current) throw new Error('找不到卡片节点');
      const res = await exportOverviewCardToPng(
        cardRef.current,
        card.title,
        themeStyle.bgHex,
      );
      setExportedPreview({
        fileName: res.fileName,
        dataUrl: res.dataUrl,
        width: res.width,
        height: res.height,
      });
      setStatusMsg(
        res.warning
          ? `已导出 ${res.fileName}（提示：${res.warning}）`
          : `已成功导出高清 PNG：${res.fileName}（${res.width}×${res.height}）`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? `导出 PNG 失败：${err.message}` : '导出 PNG 失败');
    } finally {
      setIsExporting(false);
    }
  };

  const updateListItem = (
    field: 'coreConcepts' | 'keyFormulasOrSteps' | 'pitfalls',
    index: number,
    value: string,
  ) => {
    const nextList = [...card[field]];
    nextList[index] = value;
    void persistCard({ ...card, [field]: nextList });
  };

  const addListItem = (field: 'coreConcepts' | 'keyFormulasOrSteps' | 'pitfalls') => {
    const nextList = [...card[field], '双击填写新条目'];
    void persistCard({ ...card, [field]: nextList });
    setEditing({ field, index: nextList.length - 1 });
  };

  const removeListItem = (
    field: 'coreConcepts' | 'keyFormulasOrSteps' | 'pitfalls',
    index: number,
  ) => {
    const nextList = card[field].filter((_, i) => i !== index);
    void persistCard({ ...card, [field]: nextList.length > 0 ? nextList : ['双击填写内容'] });
    setEditing(null);
  };

  const renderEditableList = (
    field: 'coreConcepts' | 'keyFormulasOrSteps' | 'pitfalls',
    heading: string,
    boxClass: string,
    boxStyle: React.CSSProperties,
    badgeColor: string,
  ) => (
    <section className={`rounded-2xl border p-4 ${boxClass}`} style={boxStyle}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-xs font-bold tracking-wide" style={{ color: badgeColor }}>
          {heading}
        </h4>
        <button
          type="button"
          onClick={() => addListItem(field)}
          className="no-export inline-flex items-center gap-0.5 rounded-lg bg-white/80 px-2 py-0.5 text-[10px] font-medium text-[#57606A] ring-1 ring-black/5 hover:bg-white"
        >
          <Plus className="h-3 w-3" />
          添加
        </button>
      </div>
      <div className="space-y-2">
        {card[field].map((item, idx) => {
          const isEditingThis =
            allEditMode ||
            (editing?.field === field && editing.index === idx);
          return (
            <div key={`${field}-${idx}`} className="group relative flex items-start gap-2">
              <span
                className="mt-1.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-white"
                style={{ backgroundColor: badgeColor }}
              >
                {idx + 1}
              </span>
              {isEditingThis ? (
                <div className="flex-1 space-y-1">
                  {/* 多行要点与公式文本框：允许正常回车换行，点「完成」或失焦保存 */}
                  <textarea
                    rows={Math.max(2, item.split('\n').length)}
                    autoFocus={!allEditMode}
                    value={item}
                    onChange={(e) => updateListItem(field, idx, e.target.value)}
                    onBlur={() => {
                      if (!allEditMode) setEditing(null);
                    }}
                    className="w-full resize-y rounded-lg border border-[#2E6F5E] bg-white px-2.5 py-1.5 text-xs leading-relaxed text-[#1F2937] focus:outline-none"
                  />
                  <div className="flex items-center justify-between text-[10px] text-[#6B7280]">
                    <span>支持回车换行，数学公式用 $...$ 或 $$...$$</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => removeListItem(field, idx)}
                        className="inline-flex items-center gap-0.5 rounded bg-[#FEF2F2] px-1.5 py-0.5 text-[#991B1B]"
                      >
                        <Trash2 className="h-3 w-3" />
                        删除
                      </button>
                      {!allEditMode && (
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => setEditing(null)}
                          className="inline-flex items-center gap-0.5 rounded bg-[#2E6F5E] px-2 py-0.5 font-medium text-white"
                        >
                          <Check className="h-3 w-3" />
                          完成
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  onDoubleClick={() => setEditing({ field, index: idx })}
                  title="双击直接修改文字或公式"
                  className="min-w-0 flex-1 cursor-text rounded-lg px-1 py-0.5 transition hover:bg-black/[0.03]"
                >
                  <SafeMathMarkdown content={item} className="text-[13px] leading-relaxed [&>p]:m-0" />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );

  return (
    <div
      className="folio-dialog m3-backdrop-enter fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="folio-glass m3-modal-enter flex max-h-[94dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-3xl bg-[var(--surface-base)] shadow-2xl sm:rounded-3xl">
        {/* 顶部工具条 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--divider-subtle)] bg-[var(--surface-container)] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              可编辑信息速览图
            </h3>
            <div className="flex items-center gap-1 rounded-full bg-[var(--surface-hover)] p-1">
              {OVERVIEW_THEME_LIST.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => void persistCard({ ...card, theme: t.id as OverviewCardTheme })}
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition active:scale-[0.97] ${
                    card.theme === t.id
                      ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={isGenerating}
              onClick={() => void handleAiGenerate()}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-container)] px-3 py-1.5 text-xs font-medium text-[var(--accent-on-container)] transition hover:opacity-90 active:scale-[0.97] disabled:opacity-60"
            >
              {isGenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              AI 重新提炼
            </button>

            <button
              type="button"
              onClick={() => {
                setAllEditMode((v) => !v);
                setEditing(null);
              }}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition active:scale-[0.97] ${
                allEditMode
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                  : 'bg-[var(--surface-hover)] text-[var(--text-primary)] hover:bg-[var(--surface-hover-strong)]'
              }`}
            >
              {allEditMode ? <Check className="h-3.5 w-3.5" /> : <Edit3 className="h-3.5 w-3.5" />}
              {allEditMode ? '完成编辑' : '一键编辑'}
            </button>

            <button
              type="button"
              disabled={isExporting}
              onClick={() => void handleExportPng()}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] transition hover:bg-[var(--accent-hover)] active:scale-[0.97] disabled:opacity-60"
            >
              {isExporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              导出高清 PNG
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
              aria-label="关闭速览图"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4 sm:p-6">
          <p className="text-center text-[11px] text-[var(--text-secondary)]">
            提示：<strong>双击卡片上任意文字</strong>即可直接修改（防错字与 AI 幻觉）；手机/平板触屏可点上方「一键编辑」。多行内容回车可正常换行。导出模板独立保持浅色配色，不受深色主题影响。
          </p>

          {corsError && (
            <CorsNoticeCard
              providerName={corsError.providerName}
              detailText={corsError.rawSnippet}
              onDismiss={() => setCorsError(null)}
            />
          )}
          {errorMsg && (
            <div className="rounded-2xl bg-[var(--sem-danger-bg)] px-3.5 py-2 text-xs text-[var(--sem-danger-fg)]">
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div className="rounded-2xl bg-[var(--sem-success-bg)] px-3.5 py-2 text-xs text-[var(--sem-success-fg)]">
              {statusMsg}
            </div>
          )}

          {/* 待导出 PNG 的清爽高颜值模板画布（固定独立浅色保护岛，不受深色主题污染） */}
          <div className="overflow-x-auto pb-2">
            <div
              ref={cardRef}
              className="light-paper-island mx-auto w-[680px] max-w-full space-y-4 rounded-3xl border p-6 shadow-md sm:w-[720px]"
              style={{
                backgroundColor: themeStyle.bgHex,
                borderColor: themeStyle.borderHex,
                color: themeStyle.textHex,
                fontFamily:
                  '"Google Sans", "PingFang SC", "PingFang TC", "Microsoft YaHei", "Microsoft JhengHei", "Roboto", "Noto Sans SC", "Noto Sans TC", system-ui, sans-serif',
              }}
            >
              {/* 顶部标题区 */}
              <div
                className="rounded-2xl border p-5"
                style={{
                  backgroundColor: themeStyle.surfaceHex,
                  borderColor: themeStyle.borderHex,
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  {allEditMode || editing?.field === 'subject' ? (
                    <input
                      type="text"
                      autoFocus={!allEditMode}
                      value={card.subject}
                      onChange={(e) => void persistCard({ ...card, subject: e.target.value })}
                      onBlur={() => {
                        if (!allEditMode) setEditing(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !allEditMode) setEditing(null);
                      }}
                      className="rounded-md border border-[#2E6F5E] bg-white px-2 py-0.5 text-xs font-semibold focus:outline-none"
                    />
                  ) : (
                    <span
                      onDoubleClick={() => setEditing({ field: 'subject' })}
                      className="cursor-text rounded-full px-3 py-0.5 text-xs font-semibold"
                      style={{
                        backgroundColor: themeStyle.accentSoftHex,
                        color: themeStyle.accentHex,
                      }}
                    >
                      {card.subject}
                    </span>
                  )}
                  <span className="text-[11px]" style={{ color: themeStyle.mutedHex }}>
                    Folio · 复习信息速览图
                  </span>
                </div>

                {allEditMode || editing?.field === 'title' ? (
                  <input
                    type="text"
                    autoFocus={!allEditMode}
                    value={card.title}
                    onChange={(e) => void persistCard({ ...card, title: e.target.value })}
                    onBlur={() => {
                      if (!allEditMode) setEditing(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !allEditMode) setEditing(null);
                    }}
                    className="mt-2.5 w-full rounded-lg border border-[#2E6F5E] bg-white px-2.5 py-1 text-xl font-bold focus:outline-none"
                  />
                ) : (
                  <h2
                    onDoubleClick={() => setEditing({ field: 'title' })}
                    title="双击修改标题（回车保存）"
                    className="mt-2.5 cursor-text text-xl font-bold leading-snug tracking-tight"
                    style={{ color: themeStyle.textHex }}
                  >
                    {card.title}
                  </h2>
                )}

                {allEditMode || editing?.field === 'subtitle' ? (
                  <input
                    type="text"
                    autoFocus={!allEditMode}
                    value={card.subtitle}
                    onChange={(e) => void persistCard({ ...card, subtitle: e.target.value })}
                    onBlur={() => {
                      if (!allEditMode) setEditing(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !allEditMode) setEditing(null);
                    }}
                    className="mt-1.5 w-full rounded-lg border border-[#2E6F5E] bg-white px-2.5 py-1 text-xs focus:outline-none"
                  />
                ) : (
                  <p
                    onDoubleClick={() => setEditing({ field: 'subtitle' })}
                    className="mt-1.5 cursor-text text-xs leading-relaxed"
                    style={{ color: themeStyle.mutedHex }}
                  >
                    {card.subtitle}
                  </p>
                )}
              </div>

              {renderEditableList(
                'coreConcepts',
                '核心概念',
                '',
                { backgroundColor: themeStyle.surfaceHex, borderColor: themeStyle.borderHex },
                themeStyle.accentHex,
              )}

              {renderEditableList(
                'keyFormulasOrSteps',
                '关键公式与步骤',
                '',
                { backgroundColor: themeStyle.surfaceHex, borderColor: themeStyle.borderHex },
                themeStyle.accentHex,
              )}

              {renderEditableList(
                'pitfalls',
                '易错避坑提醒',
                '',
                {
                  backgroundColor: themeStyle.pitfallBgHex,
                  borderColor: themeStyle.pitfallBorderHex,
                },
                themeStyle.pitfallTextHex,
              )}

              <div
                className="flex items-center justify-between pt-1 text-[10px]"
                style={{ color: themeStyle.mutedHex }}
              >
                <span>本地生成 · 内容已校对可放心保存复习</span>
                <span>{new Date().toLocaleDateString('zh-CN')}</span>
              </div>
            </div>
          </div>

          {exportedPreview && (
            <div className="rounded-2xl bg-[var(--surface-container)] p-3.5 text-xs">
              <div className="mb-2 flex items-center justify-between text-[var(--text-primary)]">
                <span className="font-semibold">
                  导出预览核验：{exportedPreview.fileName}（{exportedPreview.width}×{exportedPreview.height}）
                </span>
                <span className="text-[11px] text-[var(--text-secondary)]">
                  已触发下载，可在此核对公式是否清晰
                </span>
              </div>
              <img
                src={exportedPreview.dataUrl}
                alt="已导出 PNG 预览"
                className="mx-auto max-h-64 rounded-xl border border-[var(--divider)] object-contain"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
