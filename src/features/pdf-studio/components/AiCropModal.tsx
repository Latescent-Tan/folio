import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Lightbulb,
  Loader2,
  Save,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { db, getDeviceId } from '../../../db/database';
import {
  ERROR_REASONS,
  createUuid,
  type ErrorReason,
  type LayerVisibility,
  type PageOverlayElement,
  type SlotConfig,
  type SolveMode,
  type TapeMask,
  type VectorStroke,
} from '../../../db/types';
import { callChatCompletion } from '../../../services/ai/client';
import type { ClassifiedAiError } from '../../../services/ai/errorGuard';
import {
  DEMO_PROBLEM,
  buildSolveSystemPrompt,
  extractMistakeCardMeta,
} from '../../../services/ai/prompts';
import { SafeMathMarkdown } from '../../../components/SafeMathMarkdown';
import { CorsNoticeCard } from '../../../components/CorsNoticeCard';
import { captureStageRegion } from '../services/domCapture';

export interface CropRectLogical {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface AiCropModalProps {
  cropRect: CropRectLogical | null;
  baseCanvas: HTMLCanvasElement | null;
  baseDomElement?: HTMLElement | null;
  baseWidth: number;
  baseHeight: number;
  strokes: VectorStroke[];
  tapes: TapeMask[];
  elements: PageOverlayElement[];
  layerVisibility: LayerVisibility;
  docUuid: string;
  docTitle: string;
  pageNumber: number;
  sectionLabel?: string;
  visionConfig?: SlotConfig;
  activeSolveSlot?: SlotConfig;
  onClose: () => void;
  onAiError: (error: ClassifiedAiError) => void;
  onUsageUpdated: () => void;
}

export function AiCropModal({
  cropRect,
  baseCanvas,
  baseDomElement = null,
  baseWidth,
  baseHeight,
  strokes,
  elements,
  layerVisibility,
  docUuid,
  docTitle,
  pageNumber,
  sectionLabel,
  visionConfig,
  activeSolveSlot,
  onClose,
  onAiError,
  onUsageUpdated,
}: AiCropModalProps) {
  const [includeNotes, setIncludeNotes] = useState(true);
  const [previewUrl, setPreviewUrl] = useState('');
  const [isCapturing, setIsCapturing] = useState(false);
  const [captureWarning, setCaptureWarning] = useState('');
  const [mode, setMode] = useState<SolveMode>('socratic');
  const [isSolving, setIsSolving] = useState(false);
  const [analysis, setAnalysis] = useState('');
  const [subject, setSubject] = useState('高等数学');
  const [tags, setTags] = useState<string[]>(['PDF框选']);
  const [reason, setReason] = useState<ErrorReason>('无思路');
  const [pitfall, setPitfall] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [corsError, setCorsError] = useState<ClassifiedAiError | null>(null);
  const [savedNotice, setSavedNotice] = useState('');

  const slot = activeSolveSlot ?? visionConfig;
  const isSlotReady = Boolean(slot?.apiKey.trim() && slot?.model.trim());

  useEffect(() => {
    if (!cropRect) return;
    let cancelled = false;
    setIsCapturing(true);
    setCaptureWarning('');
    void captureStageRegion({
      cropRect,
      baseCanvas,
      baseDomElement,
      baseWidth,
      baseHeight,
      strokes,
      elements,
      layerVisibility,
      includeNotes,
    })
      .then((res) => {
        if (cancelled) return;
        setPreviewUrl(res.dataUrl);
        if (res.fallbackWarning) setCaptureWarning(res.fallbackWarning);
      })
      .catch((err) => {
        if (cancelled) return;
        setCaptureWarning(
          err instanceof Error
            ? `截图遇到异常：${err.message}`
            : '当前区域截取失败，建议另存为 PDF 后框选或直接截图到「拍题答疑」上传。',
        );
      })
      .finally(() => {
        if (!cancelled) setIsCapturing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    cropRect,
    includeNotes,
    baseCanvas,
    baseDomElement,
    baseWidth,
    baseHeight,
    strokes,
    elements,
    layerVisibility,
  ]);

  if (!cropRect) return null;

  const handleSolve = async () => {
    setErrorMsg('');
    setCorsError(null);
    setSavedNotice('');

    if (!slot || !isSlotReady) {
      setErrorMsg('还没有配置拍题识图模型的 API Key，可以先点「离线演示解读」体验流程。');
      return;
    }

    setIsSolving(true);
    const res = await callChatCompletion({
      config: slot,
      messages: [
        { role: 'system', content: buildSolveSystemPrompt(mode) },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: includeNotes
                ? '这是从学习 PDF 中框选的题目及手写推导过程，请帮我分析思路或定位错误。'
                : '这是从学习 PDF 中框选的原题截图，请按要求讲解。',
            },
            { type: 'image_url', image_url: { url: previewUrl } },
          ],
        },
      ],
    });
    setIsSolving(false);

    if (!res.ok) {
      if (res.error?.kind === 'cors_or_network') {
        setCorsError(res.error);
      } else if (res.error?.kind === 'billing_exhausted') {
        onAiError(res.error);
      } else {
        setErrorMsg(res.error?.message ?? '解读失败，请重试');
      }
      return;
    }

    onUsageUpdated();
    const { cleanMarkdown, meta } = extractMistakeCardMeta(res.content ?? '');
    setAnalysis(cleanMarkdown);
    setSubject(meta.subject);
    setTags(meta.tags);
    setReason(meta.errorReason);
    setPitfall(meta.pitfall);
  };

  const handleDemoSolve = () => {
    setErrorMsg('');
    setCorsError(null);
    setSavedNotice('');
    setAnalysis(mode === 'socratic' ? DEMO_PROBLEM.socraticReply : DEMO_PROBLEM.fastReply);
    setSubject(DEMO_PROBLEM.subject);
    setTags([...DEMO_PROBLEM.tags, 'PDF框选']);
    setReason(DEMO_PROBLEM.errorReason);
    setPitfall(DEMO_PROBLEM.pitfall);
  };

  const handleSaveMistake = async () => {
    if (!analysis.trim()) return;
    const now = Date.now();
    const deviceId = await getDeviceId();
    await db.mistakes.add({
      uuid: createUuid(),
      subject: subject || '高等数学',
      tags,
      errorReason: reason,
      mastery: 'unmastered',
      imageDataUrl: previewUrl || undefined,
      questionText: `来源：${docTitle}（第 ${pageNumber} 页框选）`,
      solveMode: mode,
      analysisMarkdown: analysis,
      pitfall: pitfall || '请复盘该框选区域的关键步骤。',
      personalNote: '',
      createdAt: now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
      deviceId,
      sourceRef: { module: 'pdf', refId: `${docUuid}#p${pageNumber}` },
    });
    setSavedNotice('已存入错题库！来源已自动标记为当前 PDF 页码。');
    onUsageUpdated();
  };

  return (
    <div
      className="folio-dialog fixed inset-0 z-50 flex items-end justify-center bg-[#1E1F20]/45 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="folio-glass flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-[var(--surface-container)] shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[var(--divider-subtle)] px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              AI 框选解读（仅解题，绝不改动原笔迹）
            </h3>
            <p className="text-[11px] text-[var(--text-tertiary)]">
              {docTitle} · {sectionLabel || `第 ${pageNumber} 页`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-base)]"
            aria-label="关闭框选解读"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
          {/* 截图来源切换 */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-hover)] p-2.5 text-xs">
            <span className="font-medium text-[var(--text-secondary)]">截图范围：</span>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setIncludeNotes(true)}
                className={`rounded-lg px-2.5 py-1 font-medium ${
                  includeNotes
                    ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                    : 'bg-[var(--surface-container)] text-[var(--text-secondary)] ring-1 ring-[var(--divider)]'
                }`}
              >
                PDF 原稿 + 可见手写笔记
              </button>
              <button
                type="button"
                onClick={() => setIncludeNotes(false)}
                className={`rounded-lg px-2.5 py-1 font-medium ${
                  !includeNotes
                    ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                    : 'bg-[var(--surface-container)] text-[var(--text-secondary)] ring-1 ring-[var(--divider)]'
                }`}
              >
                仅截原题底图
              </button>
            </div>
          </div>

          {isCapturing ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-10 text-xs text-[var(--text-secondary)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
              正在清晰截取框选区域…
            </div>
          ) : (
            previewUrl && (
              <div className="overflow-hidden rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] p-2">
                <img
                  src={previewUrl}
                  alt="框选区域预览"
                  className="mx-auto max-h-52 rounded-lg object-contain"
                />
                {includeNotes && (
                  <p className="mt-1.5 text-center text-[11px] text-[var(--text-tertiary)]">
                    已自动避开盖住的胶带，方便 AI 直接看到原题与你的推导过程。
                  </p>
                )}
              </div>
            )
          )}

          {captureWarning && (
            <div className="rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--sem-warn-fg)]">
              {captureWarning}
            </div>
          )}

          {/* 模式与操作 */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setMode('socratic')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                mode === 'socratic'
                  ? 'bg-[var(--accent-container)] text-[var(--accent-on-container)] ring-1 ring-[var(--accent-primary)]/30'
                  : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
              }`}
            >
              <Lightbulb className="h-3.5 w-3.5" />
              启发引导
            </button>
            <button
              type="button"
              onClick={() => setMode('fast')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                mode === 'fast'
                  ? 'bg-[var(--accent-container)] text-[var(--accent-on-container)] ring-1 ring-[var(--accent-primary)]/30'
                  : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
              }`}
            >
              <Zap className="h-3.5 w-3.5" />
              速通解析
            </button>
            <button
              type="button"
              disabled={isSolving}
              onClick={() => void handleSolve()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              {isSolving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              调用识图模型解读
            </button>
            <button
              type="button"
              onClick={handleDemoSolve}
              className="rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-container)] px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)]"
            >
              离线演示解读（无需 Key）
            </button>
          </div>

          {corsError && (
            <CorsNoticeCard
              providerName={corsError.providerName}
              detailText={corsError.rawSnippet}
              onDismiss={() => setCorsError(null)}
            />
          )}
          {errorMsg && (
            <p className="rounded-xl bg-[var(--sem-danger-bg)] px-3 py-2 text-xs text-[var(--sem-danger-fg)]">
              {errorMsg}
            </p>
          )}

          {analysis && (
            <div className="min-w-0 max-w-full space-y-3 overflow-hidden rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] p-3.5 sm:p-4">
              <SafeMathMarkdown content={analysis} />
              <div className="grid grid-cols-2 gap-2 border-t border-[var(--divider-subtle)] pt-3">
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs"
                  placeholder="科目"
                />
                <select
                  value={reason}
                  onChange={(e) => setReason(e.target.value as ErrorReason)}
                  className="rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs"
                >
                  {ERROR_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              {savedNotice && (
                <div className="flex items-center gap-1.5 rounded-lg bg-[var(--accent-container)] px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)]">
                  <CheckCircle2 className="h-4 w-4" />
                  {savedNotice}
                </div>
              )}
              <button
                type="button"
                onClick={() => void handleSaveMistake()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-semibold text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
              >
                <Save className="h-4 w-4" />
                一键保存到错题库
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
