import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ClipboardPaste,
  ImagePlus,
  Lightbulb,
  Loader2,
  MessageSquarePlus,
  Plus,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Square,
  Trash2,
  X,
  ZoomIn,
  Zap,
} from 'lucide-react';
import { db, getDeviceId } from '../../db/database';
import {
  ERROR_REASONS,
  createUuid,
  type ErrorReason,
  type FollowUpMessage,
  type MistakeImageMeta,
  type SlotConfig,
  type SolveMode,
} from '../../db/types';
import { compressImageFile } from '../../services/image/compress';
import {
  callChatCompletionStream,
  type ChatMessageInput,
} from '../../services/ai/client';
import type { ClassifiedAiError } from '../../services/ai/errorGuard';
import {
  DEMO_PROBLEM,
  buildSolveSystemPrompt,
  extractMistakeCardMeta,
  stripStreamingMetaBlock,
} from '../../services/ai/prompts';
import { SafeMathMarkdown } from '../../components/SafeMathMarkdown';
import { CorsNoticeCard } from '../../components/CorsNoticeCard';
import { PageHero } from '../../components/PageHero';
import { isIOSWeb } from '../../platform/pwa';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import {
  LOCALE_DICTIONARIES,
  SUPPORTED_LOCALES,
  useI18n,
  type TranslationKey,
} from '../../i18n';

const ERROR_REASON_KEY_MAP: Record<ErrorReason, TranslationKey> = {
  概念模糊: 'reason.concept',
  公式记混: 'reason.formula',
  审题漏条件: 'reason.reading',
  计算粗心: 'reason.calc',
  无思路: 'reason.stuck',
};

type SolveStage = 'idle' | 'preparing' | 'waiting' | 'thinking' | 'streaming';

interface SnapSolvePageProps {
  isActive?: boolean;
  visionConfig?: SlotConfig;
  activeSolveSlot?: SlotConfig;
  usingFallbackForSolve: boolean;
  onResetSolveSlot: () => void;
  onOpenSettings: () => void;
  onOpenLightbox: (src: string) => void;
  onAiError: (error: ClassifiedAiError) => void;
  onUsageUpdated: () => void;
  onSavedMistake: () => void;
}

export function SnapSolvePage({
  isActive = true,
  visionConfig,
  activeSolveSlot,
  usingFallbackForSolve,
  onResetSolveSlot,
  onOpenSettings,
  onOpenLightbox,
  onAiError,
  onUsageUpdated,
  onSavedMistake,
}: SnapSolvePageProps) {
  const { t, locale } = useI18n();
  const ios = isIOSWeb();
  const { isLandscapeWide } = useViewportLayout();
  const effectiveSlot = activeSolveSlot ?? visionConfig;
  const isSlotReady = Boolean(
    effectiveSlot?.apiKey.trim() &&
      effectiveSlot?.baseUrl.trim() &&
      effectiveSlot?.model.trim(),
  );

  const [mode, setMode] = useState<SolveMode>('socratic');
  const [imageDataUrl, setImageDataUrl] = useState<string>('');
  const [imageMeta, setImageMeta] = useState<MistakeImageMeta | undefined>(undefined);
  const [originalSizeKB, setOriginalSizeKB] = useState<number>(0);
  const [questionText, setQuestionText] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [isCompressing, setIsCompressing] = useState(false);

  const [isSolving, setIsSolving] = useState(false);
  const [solveStage, setSolveStage] = useState<SolveStage>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [stoppedNotice, setStoppedNotice] = useState('');
  const [welcomeAnimKey, setWelcomeAnimKey] = useState(0);
  const [isDemoSession, setIsDemoSession] = useState(false);
  const [analysisMarkdown, setAnalysisMarkdown] = useState('');
  const [followUpMessages, setFollowUpMessages] = useState<FollowUpMessage[]>([]);
  const [followUpInput, setFollowUpInput] = useState('');
  const [isFollowingUp, setIsFollowingUp] = useState(false);

  const [corsError, setCorsError] = useState<ClassifiedAiError | null>(null);
  const [inlineError, setInlineError] = useState<string>('');
  const [saveNotice, setSaveNotice] = useState<string>('');

  // 可编辑错题档案卡片字段
  const [showCardDraft, setShowCardDraft] = useState(false);
  const [cardSubject, setCardSubject] = useState(() => t('common.defaultMath'));
  const [cardTags, setCardTags] = useState<string[]>([]);
  const [newTagInput, setNewTagInput] = useState('');
  const [cardReason, setCardReason] = useState<ErrorReason>('概念模糊');
  const [cardPitfall, setCardPitfall] = useState('');

  useEffect(() => {
    setCardSubject((prev) => {
      for (const loc of SUPPORTED_LOCALES) {
        if (prev === LOCALE_DICTIONARIES[loc.code]['common.defaultMath']) {
          return t('common.defaultMath');
        }
      }
      return prev;
    });
  }, [locale, t]);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const albumInputRef = useRef<HTMLInputElement>(null);
  const solveAbortRef = useRef<AbortController | null>(null);
  const followUpAbortRef = useRef<AbortController | null>(null);
  const isActiveRef = useRef(isActive);
  const streamThrottleRef = useRef<number | null>(null);

  useEffect(() => {
    isActiveRef.current = isActive;
  }, [isActive]);

  // 组件卸载时中断正在进行的请求
  useEffect(() => {
    return () => {
      solveAbortRef.current?.abort();
      followUpAbortRef.current?.abort();
      if (streamThrottleRef.current !== null) {
        window.clearTimeout(streamThrottleRef.current);
      }
    };
  }, []);

  // 等待首字 / 流式期间实时秒表
  useEffect(() => {
    if (!isSolving) {
      setElapsedSec(0);
      return undefined;
    }
    const started = Date.now();
    setElapsedSec(0);
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isSolving]);

  const handleImageBlob = async (blob: File | Blob) => {
    setInlineError('');
    setIsCompressing(true);
    try {
      const compressed = await compressImageFile(blob, {
        maxLongEdge: 1280,
        quality: 0.8,
      });
      setImageDataUrl(compressed.dataUrl);
      setImageMeta({
        width: compressed.width,
        height: compressed.height,
        sizeKB: compressed.sizeKB,
      });
      setOriginalSizeKB(compressed.originalSizeKB);
      setIsDemoSession(false);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : t('snap.imgFail'));
    } finally {
      setIsCompressing(false);
    }
  };

  // 支持电脑端直接 Ctrl+V 粘贴剪贴板截图（仅当前可见页生效，防止切页保活后劫持粘贴）
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (!isActiveRef.current) return;
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            event.preventDefault();
            void handleImageBlob(blob);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const stopGeneration = () => {
    solveAbortRef.current?.abort();
    followUpAbortRef.current?.abort();
  };

  const handleResetAll = () => {
    stopGeneration();
    if (streamThrottleRef.current !== null) {
      window.clearTimeout(streamThrottleRef.current);
      streamThrottleRef.current = null;
    }
    setImageDataUrl('');
    setImageMeta(undefined);
    setOriginalSizeKB(0);
    setQuestionText('');
    setIsDemoSession(false);
    setAnalysisMarkdown('');
    setFollowUpMessages([]);
    setFollowUpInput('');
    setShowCardDraft(false);
    setCardTags([]);
    setNewTagInput('');
    setCardPitfall('');
    setInlineError('');
    setCorsError(null);
    setSaveNotice('');
    setStoppedNotice('');
    setIsSolving(false);
    setIsFollowingUp(false);
    setSolveStage('idle');
    setWelcomeAnimKey((k) => k + 1);
  };

  const clearImage = () => {
    setImageDataUrl('');
    setImageMeta(undefined);
    setOriginalSizeKB(0);
  };

  const applyDraftMeta = (subject: string, tags: string[], errorReason: ErrorReason, pitfall: string) => {
    setCardSubject(subject);
    setCardTags(tags);
    setCardReason(errorReason);
    setCardPitfall(pitfall);
    setShowCardDraft(true);
  };

  const handleLoadDemo = () => {
    setInlineError('');
    setCorsError(null);
    setSaveNotice('');
    setIsDemoSession(true);
    setQuestionText(DEMO_PROBLEM.questionText);
    setAnalysisMarkdown(
      mode === 'socratic' ? DEMO_PROBLEM.socraticReply : DEMO_PROBLEM.fastReply,
    );
    setFollowUpMessages([]);
    applyDraftMeta(
      DEMO_PROBLEM.subject,
      DEMO_PROBLEM.tags,
      DEMO_PROBLEM.errorReason,
      DEMO_PROBLEM.pitfall,
    );
  };

  const runSolve = async (overrideMode?: SolveMode) => {
    const targetMode = overrideMode ?? mode;
    if (overrideMode) setMode(overrideMode);
    setInlineError('');
    setCorsError(null);
    setSaveNotice('');
    setStoppedNotice('');

    if (isDemoSession && !imageDataUrl && questionText.trim() === DEMO_PROBLEM.questionText) {
      setAnalysisMarkdown(
        targetMode === 'socratic' ? DEMO_PROBLEM.socraticReply : DEMO_PROBLEM.fastReply,
      );
      applyDraftMeta(
        DEMO_PROBLEM.subject,
        DEMO_PROBLEM.tags,
        DEMO_PROBLEM.errorReason,
        DEMO_PROBLEM.pitfall,
      );
      return;
    }

    if (!imageDataUrl && !questionText.trim()) {
      setInlineError(t('snap.emptyInputErr'));
      return;
    }

    if (!effectiveSlot || !isSlotReady) {
      setInlineError(t('snap.noKeyErr'));
      return;
    }

    solveAbortRef.current?.abort();
    const controller = new AbortController();
    solveAbortRef.current = controller;

    setIsSolving(true);
    setSolveStage(imageDataUrl ? 'preparing' : 'waiting');
    setIsDemoSession(false);
    setAnalysisMarkdown('');
    setShowCardDraft(false);
    if (targetMode === 'socratic' && !overrideMode) {
      setFollowUpMessages([]);
    }

    const userContent: ChatMessageInput['content'] = [];
    const promptText = questionText.trim()
      ? `请分析这道题。学生补充说明：${questionText.trim()}`
      : '请仔细阅读图片中的题目并按要求讲解。';
    userContent.push({ type: 'text', text: promptText });
    if (imageDataUrl) {
      userContent.push({ type: 'image_url', image_url: { url: imageDataUrl } });
    }

    let latestPendingText = '';
    const flushStreamPreview = (raw: string) => {
      const visible = stripStreamingMetaBlock(raw);
      setAnalysisMarkdown(visible);
    };

    const res = await callChatCompletionStream({
      config: effectiveSlot,
      messages: [
        { role: 'system', content: buildSolveSystemPrompt(targetMode) },
        { role: 'user', content: userContent },
      ],
      temperature: targetMode === 'socratic' ? 0.35 : 0.2,
      signal: controller.signal,
      onThinking: () => {
        setSolveStage((prev) => (prev === 'streaming' ? prev : 'thinking'));
      },
      onToken: (_delta, fullText) => {
        setSolveStage('streaming');
        latestPendingText = fullText;
        if (streamThrottleRef.current === null) {
          streamThrottleRef.current = window.setTimeout(() => {
            streamThrottleRef.current = null;
            flushStreamPreview(latestPendingText);
          }, 60);
        }
      },
    });

    if (streamThrottleRef.current !== null) {
      window.clearTimeout(streamThrottleRef.current);
      streamThrottleRef.current = null;
    }

    if (solveAbortRef.current === controller) {
      solveAbortRef.current = null;
    }
    setIsSolving(false);
    setSolveStage('idle');

    if (res.aborted) {
      if (res.ok && res.content) {
        onUsageUpdated();
        const { cleanMarkdown, meta } = extractMistakeCardMeta(res.content);
        setAnalysisMarkdown(cleanMarkdown);
        applyDraftMeta(meta.subject, meta.tags, meta.errorReason, meta.pitfall);
        setStoppedNotice(t('snap.stoppedPartial'));
      } else {
        setStoppedNotice(t('snap.stoppedEmpty'));
      }
      return;
    }

    if (!res.ok) {
      const err = res.error;
      if (err) {
        if (err.kind === 'cors_or_network') {
          setCorsError(err);
        } else if (err.kind === 'billing_exhausted') {
          onAiError(err);
        } else {
          setInlineError(`${err.title}：${err.message} ${err.suggestion}`);
        }
      }
      return;
    }

    onUsageUpdated();
    const { cleanMarkdown, meta } = extractMistakeCardMeta(res.content ?? '');
    setAnalysisMarkdown(cleanMarkdown || t('snap.emptyResponse'));
    applyDraftMeta(meta.subject, meta.tags, meta.errorReason, meta.pitfall);
  };

  const handleSendFollowUp = async (presetText?: string) => {
    const userText = (presetText ?? followUpInput).trim();
    if (!userText) return;
    setInlineError('');
    setCorsError(null);

    const userMsg: FollowUpMessage = {
      id: createUuid(),
      role: 'user',
      content: userText,
      createdAt: Date.now(),
    };
    setFollowUpMessages((prev) => [...prev, userMsg]);
    setFollowUpInput('');

    // 演示模式下离线模拟一轮启发追问回复
    if (isDemoSession && !isSlotReady) {
      const replyMsg: FollowUpMessage = {
        id: createUuid(),
        role: 'assistant',
        content: DEMO_PROBLEM.demoFollowUpAssistant,
        createdAt: Date.now(),
      };
      setFollowUpMessages((prev) => [...prev, replyMsg]);
      return;
    }

    if (!effectiveSlot || !isSlotReady) {
      setInlineError(t('snap.followUpNoKey'));
      return;
    }

    followUpAbortRef.current?.abort();
    const controller = new AbortController();
    followUpAbortRef.current = controller;

    const assistantMsgId = createUuid();
    setFollowUpMessages((prev) => [
      ...prev,
      { id: assistantMsgId, role: 'assistant', content: t('snap.followUpThinking'), createdAt: Date.now() },
    ]);
    setIsFollowingUp(true);

    const history: ChatMessageInput[] = [
      { role: 'system', content: buildSolveSystemPrompt(mode) },
      {
        role: 'user',
        content: imageDataUrl
          ? [
              { type: 'text', text: questionText.trim() || '请看图解答这道题' },
              { type: 'image_url', image_url: { url: imageDataUrl } },
            ]
          : questionText.trim() || '请讲解这道题',
      },
      { role: 'assistant', content: analysisMarkdown },
      ...followUpMessages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
      { role: 'user', content: userText },
    ];

    let pendingReply = '';
    let replyTimer: number | null = null;
    const res = await callChatCompletionStream({
      config: effectiveSlot,
      messages: history,
      temperature: 0.35,
      signal: controller.signal,
      onToken: (_delta, fullText) => {
        pendingReply = stripStreamingMetaBlock(fullText);
        if (replyTimer === null) {
          replyTimer = window.setTimeout(() => {
            replyTimer = null;
            setFollowUpMessages((prev) =>
              prev.map((m) => (m.id === assistantMsgId ? { ...m, content: pendingReply } : m)),
            );
          }, 60);
        }
      },
    });
    if (replyTimer !== null) window.clearTimeout(replyTimer);
    if (followUpAbortRef.current === controller) followUpAbortRef.current = null;
    setIsFollowingUp(false);

    if (res.aborted) {
      if (res.ok && res.content) {
        onUsageUpdated();
        const { cleanMarkdown } = extractMistakeCardMeta(res.content);
        setFollowUpMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId ? { ...m, content: cleanMarkdown } : m)),
        );
      } else {
        setFollowUpMessages((prev) => prev.filter((m) => m.id !== assistantMsgId));
      }
      return;
    }

    if (!res.ok) {
      setFollowUpMessages((prev) => prev.filter((m) => m.id !== assistantMsgId));
      const err = res.error;
      if (err?.kind === 'cors_or_network') {
        setCorsError(err);
      } else if (err?.kind === 'billing_exhausted') {
        onAiError(err);
      } else if (err) {
        setInlineError(`${err.title}：${err.message}`);
      }
      return;
    }

    onUsageUpdated();
    const { cleanMarkdown } = extractMistakeCardMeta(res.content ?? '');
    setFollowUpMessages((prev) =>
      prev.map((m) =>
        m.id === assistantMsgId
          ? { ...m, content: cleanMarkdown || t('snap.emptyFollowUp') }
          : m,
      ),
    );
  };

  const handleAddTag = () => {
    const t = newTagInput.trim();
    if (!t || cardTags.includes(t)) return;
    setCardTags((prev) => [...prev, t].slice(0, 8));
    setNewTagInput('');
  };

  const handleSaveMistake = async () => {
    if (!analysisMarkdown.trim()) return;
    const now = Date.now();
    const deviceId = await getDeviceId();
    await db.mistakes.add({
      uuid: createUuid(),
      subject: cardSubject.trim() || t('common.uncategorized'),
      tags: cardTags.length > 0 ? cardTags : [t('snap.defaultTag')],
      errorReason: cardReason,
      mastery: 'unmastered',
      imageDataUrl: imageDataUrl || undefined,
      imageMeta,
      questionText: questionText.trim() || undefined,
      solveMode: mode,
      analysisMarkdown,
      pitfall: cardPitfall.trim() || t('snap.defaultPitfall'),
      personalNote: '',
      followUpMessages: followUpMessages.length > 0 ? followUpMessages : undefined,
      createdAt: now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
      deviceId,
      sourceRef: { module: 'snap' },
    });
    setSaveNotice(t('snap.savedNotice'));
    onSavedMistake();
  };

  const hasAnyDraftContent = Boolean(
    imageDataUrl || questionText.trim() || analysisMarkdown.trim() || followUpMessages.length > 0,
  );

  const stageStatusText =
    solveStage === 'preparing'
      ? t('snap.stagePreparing', { s: elapsedSec })
      : solveStage === 'thinking'
        ? t('snap.stageThinking', { s: elapsedSec })
        : solveStage === 'streaming'
          ? t('snap.stageStreaming', { s: elapsedSec })
          : t('snap.stageWaiting', { s: elapsedSec });

  return (
    <div
      className={`mx-auto min-w-0 space-y-4 sm:space-y-5 ${
        isLandscapeWide ? 'max-w-7xl' : 'max-w-3xl'
      }`}
    >
      {/* 空态居中统一 Hero 标语头；有内容态保留紧凑操作头与清空按钮 */}
      {!hasAnyDraftContent && !isSolving ? (
        <PageHero
          key={`welcome-${welcomeAnimKey}`}
          logoIdPrefix="folio-hero-snap"
          prefix={t('snap.welcomePrefix')}
          highlight={t('snap.welcomeHighlight')}
          suffix={t('snap.welcomeSuffix')}
          subtitle={t('app.tagline')}
          className="m3-page-enter"
          actions={
            <button
              type="button"
              onClick={handleLoadDemo}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-[var(--accent-container)] px-4 py-2 text-xs font-medium text-[var(--accent-on-container)] transition hover:opacity-90 active:scale-[0.97]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {t('snap.loadDemo')}
            </button>
          }
        />
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-2xl">
              {t('snap.title')}
            </h1>
            <p className="mt-0.5 break-words text-sm text-[var(--text-secondary)]">
              {t('snap.subtitle')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleResetAll}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-[var(--surface-container)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] active:scale-[0.97]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t('snap.reset')}
            </button>
            <button
              type="button"
              onClick={handleLoadDemo}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-[var(--accent-container)] px-4 py-2 text-xs font-medium text-[var(--accent-on-container)] transition hover:opacity-90 active:scale-[0.97]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {t('snap.loadDemo')}
            </button>
          </div>
        </div>
      )}

      {/* 备用模型切换状态提示 */}
      {usingFallbackForSolve && effectiveSlot && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--accent-container)] px-4 py-2.5 text-sm text-[var(--accent-on-container)]">
          <span>
            {t('snap.fallbackBanner', { model: effectiveSlot.model || t('snap.unnamedModel') })}
          </span>
          <button
            type="button"
            onClick={onResetSolveSlot}
            className="rounded-full bg-[var(--surface-base)] px-3 py-1 text-xs font-medium text-[var(--accent-primary)] transition active:scale-[0.97]"
          >
            {t('snap.backToPrimary')}
          </button>
        </div>
      )}

      {/* 未配置 Key 温和引导条 */}
      {!isSlotReady && !isDemoSession && (
        <div className="folio-card flex flex-col gap-2 rounded-2xl bg-[var(--surface-container)] px-4 py-3 text-xs text-[var(--text-secondary)] sm:flex-row sm:items-center sm:justify-between">
          <span>{t('snap.needKeyBanner')}</span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="shrink-0 self-start rounded-full bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] transition hover:bg-[var(--accent-hover)] active:scale-[0.97] sm:self-center"
          >
            {t('snap.goSettings')}
          </button>
        </div>
      )}

      {/* 横屏宽屏启用左右双栏分屏（左原题、右独立滚动解析）；手机/平板竖屏维持上题下解析 */}
      <div
        className={`grid min-w-0 max-w-full gap-4 sm:gap-5 ${
          isLandscapeWide ? 'grid-cols-12 items-start' : 'grid-cols-1'
        }`}
      >
        {/* 左栏：题目图片与答疑模式 */}
        <section
          className={`min-w-0 max-w-full space-y-4 ${
            isLandscapeWide ? 'col-span-5' : ''
          }`}
        >
          <div className="folio-card min-w-0 max-w-full box-border overflow-hidden rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-3.5 shadow-xs sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">{t('snap.step1')}</h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-base)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                {ios ? <ImagePlus className="h-3 w-3" /> : <ClipboardPaste className="h-3 w-3" />}
                {t(ios ? 'snap.touchHint' : 'snap.pasteHint')}
              </span>
            </div>

            {/* 隐藏的文件选择器 */}
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImageBlob(file);
                e.target.value = '';
              }}
            />
            <input
              ref={albumInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImageBlob(file);
                e.target.value = '';
              }}
            />

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const file = e.dataTransfer.files?.[0];
                if (file && file.type.startsWith('image/')) {
                  void handleImageBlob(file);
                }
              }}
              className={`folio-upload mt-3 rounded-xl border-2 border-dashed p-4 text-center transition ${
                isDragging
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-container)]'
                  : 'border-[var(--divider)] bg-[var(--surface-hover)]'
              }`}
            >
              {isCompressing ? (
                <div className="flex flex-col items-center gap-2 py-8 text-sm text-[var(--text-secondary)]">
                  <Loader2 className="h-6 w-6 animate-spin text-[var(--accent-primary)]" />
                  {t('snap.compressing')}
                </div>
              ) : imageDataUrl ? (
                <div className="space-y-2.5">
                  <div className="group relative overflow-hidden rounded-xl border border-[var(--divider)] bg-[var(--surface-container)]">
                    <img
                      src={imageDataUrl}
                      alt={t('snap.uploadedAlt')}
                      className="max-h-72 w-full cursor-zoom-in object-contain"
                      onClick={() => onOpenLightbox(imageDataUrl)}
                    />
                    <button
                      type="button"
                      onClick={() => onOpenLightbox(imageDataUrl)}
                      className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-lg bg-black/65 px-2 py-1 text-xs text-white backdrop-blur-xs hover:bg-black/80"
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                      {t('common.zoomIn')}
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                    <span>
                      {t('snap.imageMeta', {
                        w: imageMeta?.width ?? 0,
                        h: imageMeta?.height ?? 0,
                        size: imageMeta?.sizeKB ?? 0,
                      })}
                      {originalSizeKB > (imageMeta?.sizeKB ?? 0)
                        ? t('snap.imageOriginal', { orig: originalSizeKB })
                        : ''}
                    </span>
                    <button
                      type="button"
                      onClick={clearImage}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t('common.remove')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="py-5">
                  <p className="text-sm font-medium text-[var(--text-primary)]">{t(ios ? 'snap.touchPrompt' : 'snap.dropHint')}</p>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    {t('snap.compressHint')}
                  </p>
                </div>
              )}

              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-3 py-2.5 text-sm font-medium text-[var(--accent-on-primary)] transition hover:bg-[var(--accent-hover)]"
                >
                  <Camera className="h-4 w-4 shrink-0" />
                  <span className="truncate">{t('snap.camera')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => albumInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-3 py-2.5 text-sm font-medium text-[var(--text-primary)] transition hover:bg-[var(--surface-base)]"
                >
                  <ImagePlus className="h-4 w-4 shrink-0" />
                  <span className="truncate">{t('snap.album')}</span>
                </button>
              </div>
            </div>

            {/* 补充文字说明 */}
            <div className="mt-4">
              <label
                htmlFor="question-supplement"
                className="block text-xs font-medium text-[var(--text-secondary)]"
              >
                {t('snap.supplementLabel')}
              </label>
              <textarea
                id="question-supplement"
                rows={3}
                value={questionText}
                onChange={(e) => setQuestionText(e.target.value)}
                placeholder={t('snap.supplementPlaceholder')}
                className="mt-1.5 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
              />
            </div>

            {/* 双模式切换 */}
            <div className="mt-4">
              <span className="block text-xs font-medium text-[var(--text-secondary)]">{t('snap.step2')}</span>
              <div className="mt-1.5 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setMode('socratic')}
                  className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                    mode === 'socratic'
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-container)] text-[var(--accent-on-container)]'
                      : 'border-[var(--divider)] bg-[var(--surface-container)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                    <Lightbulb className="h-4 w-4" />
                    {t('snap.modeSocratic')}
                  </span>
                  <span className="mt-1 text-[11px] leading-snug opacity-85">
                    {t('snap.modeSocraticDesc')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('fast')}
                  className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                    mode === 'fast'
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-container)] text-[var(--accent-on-container)]'
                      : 'border-[var(--divider)] bg-[var(--surface-container)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                    <Zap className="h-4 w-4" />
                    {t('snap.modeFast')}
                  </span>
                  <span className="mt-1 text-[11px] leading-snug opacity-85">
                    {t('snap.modeFastDesc')}
                  </span>
                </button>
              </div>
            </div>

            {isSolving ? (
              <div className="mt-4 flex gap-2">
                <div className="inline-flex min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--accent-container)] px-3 py-3 text-xs font-medium text-[var(--accent-on-container)] sm:text-sm">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent-primary)]" />
                  <span className="truncate">{stageStatusText}</span>
                </div>
                <button
                  type="button"
                  onClick={stopGeneration}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-3.5 py-3 text-xs font-semibold text-[var(--sem-danger-fg)] transition hover:bg-[var(--sem-danger-bg)] sm:text-sm"
                >
                  <Square className="h-3.5 w-3.5 shrink-0 fill-current" />
                  {t('snap.stopGen')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void runSolve()}
                className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent-primary)] px-4 py-3 text-sm font-semibold text-[var(--accent-on-primary)] transition hover:bg-[var(--accent-hover)]"
              >
                <Sparkles className="h-4 w-4 shrink-0" />
                {mode === 'socratic' ? t('snap.startSocratic') : t('snap.startFast')}
              </button>
            )}
          </div>
        </section>

        {/* 右栏：解析结果、多轮追问、错题档案卡（横屏独立滚动，边对照原题边看解析） */}
        <section
          className={`min-w-0 max-w-full space-y-4 ${
            isLandscapeWide
              ? 'col-span-7 max-h-[calc(100dvh-10rem)] overflow-y-auto pr-1'
              : ''
          }`}
        >
          {corsError && (
            <CorsNoticeCard
              providerName={corsError.providerName}
              detailText={corsError.rawSnippet}
              onDismiss={() => setCorsError(null)}
            />
          )}

          {inlineError && (
            <div className="break-words rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-4 py-3 text-sm text-[var(--sem-danger-fg)]">
              {inlineError}
            </div>
          )}

          {stoppedNotice && (
            <div className="break-words rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-4 py-2.5 text-xs text-[var(--sem-warn-fg)]">
              {stoppedNotice}
            </div>
          )}

          {/* 解析结果卡 */}
          <div className="folio-card min-w-0 max-w-full box-border overflow-hidden rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-3.5 shadow-xs sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--divider-subtle)] pb-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  {t('snap.aiAreaTitle')} · {mode === 'socratic' ? t('snap.modeSocratic') : t('snap.modeFast')}
                </h2>
                {isDemoSession && (
                  <span className="rounded-full bg-[var(--accent-container)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-primary)]">
                    {t('snap.demoBadge')}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {isSolving && (
                  <button
                    type="button"
                    onClick={stopGeneration}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-2.5 py-1 text-xs font-medium text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    {t('snap.stopGen')}
                  </button>
                )}
                {!isSolving && analysisMarkdown && mode === 'socratic' && (
                  <button
                    type="button"
                    onClick={() => void runSolve('fast')}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent-primary)]/30 bg-[var(--accent-container)] px-2.5 py-1 text-xs font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover-strong)]"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    {t('snap.expandFast')}
                  </button>
                )}
              </div>
            </div>

            {isSolving && (
              <div className="mt-3 space-y-2 rounded-2xl bg-[var(--surface-hover)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]">
                <div className="flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#4285F4]" />
                  <span className="min-w-0 flex-1 break-words">{stageStatusText}</span>
                </div>
                <div className="ai-thinking-bar" />
              </div>
            )}

            {analysisMarkdown || isSolving ? (
              <div className="mt-3 min-w-0 max-w-full space-y-4">
                {questionText.trim() && (
                  <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-[var(--divider-subtle)] bg-[var(--surface-hover)] px-3 py-2.5">
                    <div className="text-[11px] font-medium text-[var(--text-secondary)]">{t('snap.questionContent')}</div>
                    <SafeMathMarkdown content={questionText} className="mt-1 text-sm" />
                  </div>
                )}

                {analysisMarkdown && (
                  <SafeMathMarkdown content={analysisMarkdown} className="min-w-0 max-w-full" />
                )}

                {/* 启发引导多轮追问区域 */}
                <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] p-3 sm:p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                      <MessageSquarePlus className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                      {t('snap.followUpTitle')}
                    </span>
                    <span className="text-[11px] text-[var(--text-secondary)]">
                      {t('snap.followUpCount', { n: followUpMessages.filter((m) => m.role === 'user').length })}
                    </span>
                  </div>

                  {followUpMessages.length > 0 && (
                    <div className="mt-3 min-w-0 max-w-full space-y-2.5">
                      {followUpMessages.map((msg) => (
                        <div
                          key={msg.id}
                          className={`min-w-0 max-w-full overflow-hidden break-words rounded-xl px-3 py-2 text-sm ${
                            msg.role === 'user'
                              ? 'ml-4 bg-[var(--accent-primary)] text-[var(--accent-on-primary)] sm:ml-6'
                              : 'mr-1 border border-[var(--divider)] bg-[var(--surface-container)] text-[var(--text-primary)] sm:mr-4'
                          }`}
                        >
                          {msg.role === 'user' ? (
                            <p className="break-words">{msg.content}</p>
                          ) : (
                            <SafeMathMarkdown content={msg.content} className="text-sm" />
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="mt-3 flex gap-2">
                    <input
                      type="text"
                      value={followUpInput}
                      onChange={(e) => setFollowUpInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSendFollowUp();
                        }
                      }}
                      placeholder={
                        isDemoSession
                          ? t('snap.followUpDemoPlaceholder')
                          : t('snap.followUpPlaceholder')
                      }
                      className="min-w-0 flex-1 rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={isFollowingUp}
                      onClick={() => void handleSendFollowUp()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[var(--accent-primary)] px-3.5 py-2 text-sm font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
                    >
                      {isFollowingUp ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Send className="h-4 w-4" />
                      )}
                      {t('snap.send')}
                    </button>
                  </div>

                  {isDemoSession && followUpMessages.length === 0 && (
                    <button
                      type="button"
                      onClick={() => void handleSendFollowUp(DEMO_PROBLEM.demoFollowUpUser)}
                      className="mt-2 text-xs text-[var(--accent-primary)] underline underline-offset-2 hover:text-[var(--accent-hover)]"
                    >
                      {t('snap.demoFollowUpTry', { q: DEMO_PROBLEM.demoFollowUpUser })}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-container)] text-[var(--accent-primary)]">
                  <Lightbulb className="h-6 w-6" />
                </div>
                <p className="mt-3 text-sm font-medium text-[var(--text-primary)]">{t('snap.emptyTitle')}</p>
                <p className="mt-1 max-w-sm text-xs leading-relaxed text-[var(--text-secondary)]">
                  {t('snap.emptyDesc')}
                </p>
              </div>
            )}
          </div>

          {/* 错题档案卡片（可编辑 + 一键保存） */}
          {showCardDraft && (
            <div className="folio-card rounded-2xl border border-[var(--accent-primary)]/25 bg-[var(--surface-container)] p-4 shadow-xs sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[var(--accent-on-container)]">{t('snap.draftTitle')}</h3>
                <span className="text-[11px] text-[var(--text-secondary)]">{t('snap.saveToIndexedDb')}</span>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">{t('snap.subjectLabel')}</label>
                  <input
                    type="text"
                    value={cardSubject}
                    onChange={(e) => setCardSubject(e.target.value)}
                    placeholder={t('snap.subjectPlaceholder')}
                    className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-sm focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">{t('snap.reasonLabel')}</label>
                  <select
                    value={cardReason}
                    onChange={(e) => setCardReason(e.target.value as ErrorReason)}
                    className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-sm focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                  >
                    {ERROR_REASONS.map((reason) => (
                      <option key={reason} value={reason}>
                        {t(ERROR_REASON_KEY_MAP[reason])}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 知识点标签 */}
              <div className="mt-3">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">{t('snap.tagsLabel')}</label>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {cardTags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-container)] px-2.5 py-1 text-xs font-medium text-[var(--accent-primary)]"
                    >
                      {tag}
                      <button
                        type="button"
                        onClick={() => setCardTags((prev) => prev.filter((t) => t !== tag))}
                        aria-label={t('snap.removeTagAria', { tag })}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                  <div className="inline-flex items-center gap-1">
                    <input
                      type="text"
                      value={newTagInput}
                      onChange={(e) => setNewTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddTag();
                        }
                      }}
                      placeholder={t('snap.addTagPlaceholder')}
                      className="w-24 rounded-full border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1 text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleAddTag}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--accent-container)] text-[var(--accent-primary)] hover:bg-[var(--surface-hover-strong)]"
                      aria-label={t('snap.addTagAria')}
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* 核心避坑点 */}
              <div className="mt-3">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">{t('snap.pitfallLabel')}</label>
                <textarea
                  rows={2}
                  value={cardPitfall}
                  onChange={(e) => setCardPitfall(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-sm focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
                />
              </div>

              {saveNotice && (
                <div className="mt-3 flex items-center gap-2 rounded-xl bg-[var(--accent-container)] px-3 py-2 text-xs font-medium text-[var(--accent-primary)]">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>{saveNotice}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleSaveMistake()}
                className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent-primary)] px-4 py-2.5 text-sm font-semibold text-[var(--accent-on-primary)] transition hover:bg-[var(--accent-hover)]"
              >
                <Save className="h-4 w-4" />
                {t('snap.saveMistake')}
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
