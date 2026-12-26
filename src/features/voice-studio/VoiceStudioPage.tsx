import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CheckCircle2,
  History,
  Image as ImageIcon,
  Loader2,
  Save,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { db } from '../../db/database';
import {
  createUuid,
  type SlotConfig,
  type StudyNote,
  type VoiceNoteRecord,
  type VoiceTodoItem,
} from '../../db/types';
import { callChatCompletion } from '../../services/ai/client';
import {
  resolveAvailableTextSlot,
  transcribeAudioFile,
} from '../../services/ai/transcribe';
import type { ClassifiedAiError } from '../../services/ai/errorGuard';
import { SafeMathMarkdown } from '../../components/SafeMathMarkdown';
import { CorsNoticeCard } from '../../components/CorsNoticeCard';
import { PageHero } from '../../components/PageHero';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import {
  OverviewCardModal,
  type OverviewCardSource,
} from '../overview-card/components/OverviewCardModal';
import {
  AudioRecorderPanel,
  type SelectedAudioItem,
} from './components/AudioRecorderPanel';
import {
  DEMO_VOICE_LECTURE,
  VOICE_QUICK_PRESETS,
  buildVoiceOrganizeSystemPrompt,
  parseVoiceOrganizeResponse,
} from './services/voicePrompts';
import { useI18n } from '../../i18n';

interface VoiceStudioPageProps {
  slotConfigs: SlotConfig[];
  onOpenSettings: () => void;
  onAiError: (error: ClassifiedAiError) => void;
  onUsageUpdated: () => void;
}

export function VoiceStudioPage({
  slotConfigs,
  onOpenSettings,
  onAiError,
  onUsageUpdated,
}: VoiceStudioPageProps) {
  const { t } = useI18n();
  const { isLandscapeWide } = useViewportLayout();
  const historyRecords = useLiveQuery(
    async () => {
      const all = await db.voiceNotes.orderBy('updatedAt').reverse().toArray();
      return all.filter((r) => !r.deletedAt);
    },
    [],
    [],
  );

  const [selectedAudio, setSelectedAudio] = useState<SelectedAudioItem | null>(null);
  const [audioObjectUrl, setAudioObjectUrl] = useState('');
  const [activeRecord, setActiveRecord] = useState<VoiceNoteRecord | null>(null);

  const [transcript, setTranscript] = useState('');
  const [instruction, setInstruction] = useState(VOICE_QUICK_PRESETS[0].instruction);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isOrganizing, setIsOrganizing] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [corsError, setCorsError] = useState<ClassifiedAiError | null>(null);
  const [cardSource, setCardSource] = useState<OverviewCardSource | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const replayInputRef = useRef<HTMLInputElement | null>(null);

  const transcribeSlot = slotConfigs.find((c) => c.slotId === 'transcribe');
  const isTranscribeReady = Boolean(
    transcribeSlot?.apiKey.trim() && transcribeSlot?.model.trim(),
  );
  const activeTextSlot = resolveAvailableTextSlot(slotConfigs);

  // 管理当前本地音频预览 URL，切换或卸载时释放内存
  useEffect(() => {
    if (!selectedAudio) {
      setAudioObjectUrl('');
      return;
    }
    const url = URL.createObjectURL(selectedAudio.blob);
    setAudioObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [selectedAudio]);

  // 卸载时中止未完成的音频上传
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const persistVoiceRecord = async (next: VoiceNoteRecord) => {
    const recordToSave: VoiceNoteRecord = {
      ...next,
      updatedAt: Date.now(),
      syncStatus: 'local',
    };
    if (recordToSave.id !== undefined) {
      await db.voiceNotes.put(recordToSave);
      setActiveRecord(recordToSave);
    } else {
      const id = await db.voiceNotes.add(recordToSave);
      setActiveRecord({ ...recordToSave, id });
    }
  };

  const handleAudioReady = (audio: SelectedAudioItem) => {
    setSelectedAudio(audio);
    setErrorMsg('');
    setNotice(
      `已就绪：「${audio.fileName}」（约 ${audio.sizeKB} KB${audio.durationSec ? ` · ${audio.durationSec} 秒` : ''}）。`,
    );
  };

  const handleTranscribe = async () => {
    setErrorMsg('');
    setCorsError(null);
    setNotice('');
    if (!selectedAudio) {
      setErrorMsg('请先导入本地录音或完成一段实时录音。');
      return;
    }
    if (!transcribeSlot || !isTranscribeReady) {
      setErrorMsg('还没有配置「语音转写模型」槽位，请前往设置页填写，或点击下方「载入离线听课示例」体验全流程。');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsTranscribing(true);

    const res = await transcribeAudioFile({
      config: transcribeSlot,
      file: selectedAudio.blob,
      fileName: selectedAudio.fileName,
      durationSec: selectedAudio.durationSec,
      language: 'zh',
      signal: controller.signal,
    });
    setIsTranscribing(false);
    abortRef.current = null;

    if (!res.ok) {
      if (res.error?.kind === 'cors_or_network') setCorsError(res.error);
      else if (res.error?.kind === 'billing_exhausted') onAiError(res.error);
      else {
        setErrorMsg(
          `${res.error?.message ?? '转写失败'}${res.error?.suggestion ? `（${res.error.suggestion}）` : ''}`,
        );
      }
      return;
    }

    onUsageUpdated();
    const nextText = res.text ?? '';
    setTranscript(nextText);
    const now = Date.now();
    await persistVoiceRecord({
      uuid: activeRecord?.uuid || createUuid(),
      id: activeRecord?.id,
      title: selectedAudio.fileName.replace(/\.[^.]+$/, '') || '课堂语音笔记',
      subject: activeRecord?.subject || '通用',
      tags: activeRecord?.tags ?? ['语音笔记'],
      audioFileName: selectedAudio.fileName,
      audioDurationSec: selectedAudio.durationSec,
      audioSizeKB: selectedAudio.sizeKB,
      audioMimeType: selectedAudio.mimeType,
      transcript: nextText,
      customInstruction: instruction,
      keyPoints: activeRecord?.keyPoints ?? [],
      structuredMarkdown: activeRecord?.structuredMarkdown ?? '',
      examPoints: activeRecord?.examPoints ?? [],
      todos: activeRecord?.todos ?? [],
      savedNoteUuid: activeRecord?.savedNoteUuid,
      createdAt: activeRecord?.createdAt ?? now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
    });
    setNotice(
      res.emptyTranscript
        ? '转写接口已正常返回（HTTP 200），但未识别到清晰人声，请检查音频音量或麦克风。'
        : '转写完成！你可以先修改错别字，再用下方 AI 整理助手提炼重点与待办。',
    );
  };

  const handleLoadDemo = async () => {
    setErrorMsg('');
    setCorsError(null);
    setSelectedAudio(null);
    setTranscript(DEMO_VOICE_LECTURE.transcript);
    const now = Date.now();
    const rec: VoiceNoteRecord = {
      uuid: createUuid(),
      title: DEMO_VOICE_LECTURE.organized.title,
      subject: DEMO_VOICE_LECTURE.organized.subject,
      tags: DEMO_VOICE_LECTURE.organized.tags,
      audioFileName: DEMO_VOICE_LECTURE.audioFileName,
      audioDurationSec: DEMO_VOICE_LECTURE.audioDurationSec,
      audioSizeKB: DEMO_VOICE_LECTURE.audioSizeKB,
      audioMimeType: 'audio/m4a',
      transcript: DEMO_VOICE_LECTURE.transcript,
      customInstruction: instruction,
      keyPoints: DEMO_VOICE_LECTURE.organized.keyPoints,
      structuredMarkdown: DEMO_VOICE_LECTURE.organized.structuredMarkdown,
      examPoints: DEMO_VOICE_LECTURE.organized.examPoints,
      todos: DEMO_VOICE_LECTURE.organized.todos.map((t) => ({ ...t })),
      createdAt: now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
    };
    await persistVoiceRecord(rec);
    setNotice('已载入离线高数听课示例（无需 Key），可直接测试待办勾选持久化、存笔记库与生成带公式信息速览图！');
  };

  const handleAiOrganize = async () => {
    setErrorMsg('');
    setCorsError(null);
    setNotice('');
    if (!transcript.trim()) {
      setErrorMsg('请先完成语音转写或手动粘贴课堂文字稿。');
      return;
    }
    if (!activeTextSlot) {
      setErrorMsg(
        '所有文本模型槽位（深度复盘 / 拍题识图 / 备用兜底）均未填写 API Key。请前往「模型与 Key 设置」配置任一槽位，或点击「载入离线听课示例」体验。',
      );
      return;
    }

    setIsOrganizing(true);
    const res = await callChatCompletion({
      config: activeTextSlot,
      messages: [
        { role: 'system', content: buildVoiceOrganizeSystemPrompt() },
        {
          role: 'user',
          content: `整理要求：${instruction || '请提炼重点、分条整理并标出考点和待办。'}\n\n课堂转写稿：\n${transcript}`,
        },
      ],
      temperature: 0.25,
    });
    setIsOrganizing(false);

    if (!res.ok) {
      if (res.error?.kind === 'cors_or_network') setCorsError(res.error);
      else if (res.error?.kind === 'billing_exhausted') onAiError(res.error);
      else setErrorMsg(res.error?.message ?? 'AI 整理失败，请重试。');
      return;
    }

    onUsageUpdated();
    const parsed = parseVoiceOrganizeResponse(
      res.content ?? '',
      activeRecord?.title || '课堂语音整理笔记',
    );
    const now = Date.now();
    await persistVoiceRecord({
      uuid: activeRecord?.uuid || createUuid(),
      id: activeRecord?.id,
      title: parsed.title,
      subject: parsed.subject,
      tags: parsed.tags,
      audioFileName: activeRecord?.audioFileName || selectedAudio?.fileName || '文字记录',
      audioDurationSec: activeRecord?.audioDurationSec ?? selectedAudio?.durationSec,
      audioSizeKB: activeRecord?.audioSizeKB ?? selectedAudio?.sizeKB,
      audioMimeType: activeRecord?.audioMimeType ?? selectedAudio?.mimeType,
      transcript,
      customInstruction: instruction,
      keyPoints: parsed.keyPoints,
      structuredMarkdown: parsed.structuredMarkdown,
      examPoints: parsed.examPoints,
      todos: parsed.todos,
      savedNoteUuid: activeRecord?.savedNoteUuid,
      createdAt: activeRecord?.createdAt ?? now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
    });
    setNotice('AI 整理完成！已保存至下方历史语音记录，可勾选待办、存入笔记库或一键生成信息速览图。');
  };

  /** 待办勾选状态立即持久化到 IndexedDB，刷新不丢失 */
  const handleToggleTodo = async (todoId: string) => {
    if (!activeRecord) return;
    const nextTodos: VoiceTodoItem[] = activeRecord.todos.map((t) =>
      t.id === todoId ? { ...t, done: !t.done } : t,
    );
    await persistVoiceRecord({ ...activeRecord, todos: nextTodos });
  };

  const handleSaveToSearchableNotes = async () => {
    if (!activeRecord && !transcript.trim()) {
      setErrorMsg('还没有可保存的内容。');
      return;
    }
    const now = Date.now();
    const noteUuid = activeRecord?.savedNoteUuid || createUuid();
    const markdownParts: string[] = [];
    if (activeRecord?.keyPoints.length) {
      markdownParts.push(
        `#### 核心重点\n${activeRecord.keyPoints.map((k) => `- ${k}`).join('\n')}`,
      );
    }
    if (activeRecord?.structuredMarkdown) {
      markdownParts.push(activeRecord.structuredMarkdown);
    } else {
      markdownParts.push(transcript);
    }
    if (activeRecord?.examPoints.length) {
      markdownParts.push(
        `#### 考点提醒\n${activeRecord.examPoints.map((e) => `- **${e}**`).join('\n')}`,
      );
    }
    if (activeRecord?.todos.length) {
      markdownParts.push(
        `#### 课后待办\n${activeRecord.todos.map((t) => `- [${t.done ? 'x' : ' '}] ${t.text}`).join('\n')}`,
      );
    }

    const existing = await db.notes.where('uuid').equals(noteUuid).first();
    const notePayload: StudyNote = {
      id: existing?.id,
      uuid: noteUuid,
      title: activeRecord?.title || '课堂语音笔记',
      subject: activeRecord?.subject || '通用',
      tags: activeRecord?.tags ?? ['语音笔记'],
      contentMarkdown: markdownParts.join('\n\n'),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
      sourceRef: { module: 'voice', refId: activeRecord?.uuid },
    };
    if (existing?.id !== undefined) {
      await db.notes.put(notePayload);
    } else {
      await db.notes.add(notePayload);
    }

    if (activeRecord) {
      await persistVoiceRecord({ ...activeRecord, savedNoteUuid: noteUuid });
    }
    setNotice('已保存到「笔记与错题库 → 学习笔记」，支持按关键词、科目与来源随时搜索！');
  };

  const handleOpenHistory = (rec: VoiceNoteRecord) => {
    setActiveRecord(rec);
    setTranscript(rec.transcript);
    setInstruction(rec.customInstruction || VOICE_QUICK_PRESETS[0].instruction);
    setSelectedAudio(null);
    setErrorMsg('');
    setNotice('');
  };

  const handleDeleteHistory = async (rec: VoiceNoteRecord) => {
    const now = Date.now();
    if (rec.id !== undefined) {
      await db.voiceNotes.update(rec.id, {
        deletedAt: now,
        updatedAt: now,
        syncStatus: 'local',
      });
    }
    if (activeRecord?.uuid === rec.uuid) {
      setActiveRecord(null);
      setTranscript('');
    }
  };

  return (
    <div
      className={`mx-auto min-w-0 space-y-4 ${
        isLandscapeWide ? 'max-w-7xl' : 'max-w-3xl'
      }`}
    >
      <PageHero
        logoIdPrefix="folio-hero-voice"
        prefix={t('voice.heroPrefix')}
        highlight={t('voice.heroHighlight')}
        subtitle={t('voice.heroSubtitle')}
        actions={
          <button
            type="button"
            onClick={() => void handleLoadDemo()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--accent-container)] px-4 py-2 text-xs font-medium text-[var(--accent-on-container)] transition hover:opacity-90 active:scale-[0.97]"
          >
            <Sparkles className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            载入离线听课示例（无需 Key）
          </button>
        }
      />

      {/* 隐藏的本地重选音频回放 input */}
      <input
        ref={replayInputRef}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            setSelectedAudio({
              blob: f,
              fileName: f.name,
              mimeType: f.type || 'audio/mpeg',
              sizeKB: Math.max(1, Math.round(f.size / 1024)),
              source: 'import',
            });
          }
          e.target.value = '';
        }}
      />

      {corsError && (
        <CorsNoticeCard
          providerName={corsError.providerName}
          detailText={corsError.rawSnippet}
          onDismiss={() => setCorsError(null)}
        />
      )}
      {notice && (
        <div className="flex items-center gap-1.5 rounded-xl border border-[var(--accent-primary)]/25 bg-[var(--accent-container)] px-4 py-2 text-xs text-[var(--accent-on-container)]">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          <span>{notice}</span>
        </div>
      )}
      {errorMsg && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-4 py-2.5 text-xs text-[var(--sem-danger-fg)]">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="rounded-lg bg-[var(--surface-container)] px-2.5 py-1 font-medium text-[var(--sem-danger-fg)] ring-1 ring-[#FECACA]"
          >
            去设置页配置
          </button>
        </div>
      )}

      {/* 横屏左右双栏（左录音/转写原稿/历史，右 AI 重点提炼与速览图）；竖屏单栏流畅排布 */}
      <div
        className={`grid min-w-0 max-w-full gap-4 ${
          isLandscapeWide ? 'grid-cols-12 items-start' : 'grid-cols-1'
        }`}
      >
        {/* 左栏：音频导入/录制、转写原稿与历史记录 */}
        <div
          className={`min-w-0 space-y-4 ${
            isLandscapeWide ? 'col-span-5' : ''
          }`}
        >
          <AudioRecorderPanel
            onAudioReady={handleAudioReady}
            disabled={isTranscribing}
          />

          {/* 当前音频播放 / 历史音频重选提示 */}
          {audioObjectUrl ? (
            <div className="flex flex-col gap-2 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-3.5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                  <Volume2 className="h-4 w-4 text-[var(--accent-primary)]" />
                  {selectedAudio?.fileName}
                </span>
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  {selectedAudio?.sizeKB} KB
                  {selectedAudio?.durationSec ? ` · 约 ${selectedAudio.durationSec} 秒` : ''}
                </span>
              </div>
              <audio controls src={audioObjectUrl} className="w-full" />
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={isTranscribing}
                  onClick={() => void handleTranscribe()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
                >
                  {isTranscribing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {isTranscribing ? '正在转写音频…' : '调用语音转写模型转写'}
                </button>
                {isTranscribing && (
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="inline-flex items-center gap-1 rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--surface-container)] px-3 py-2 text-xs text-[var(--sem-danger-fg)]"
                  >
                    <X className="h-3.5 w-3.5" />
                    取消上传
                  </button>
                )}
                {!isTranscribeReady && (
                  <span className="text-[11px] text-[var(--sem-warn-fg)]">
                    第 3 槽位未配置 Key，可先去设置页填写
                  </span>
                )}
              </div>
            </div>
          ) : (
            activeRecord && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--divider-subtle)] bg-[var(--surface-hover)] px-4 py-2.5 text-[11px] text-[var(--text-secondary)]">
                <span>
                  音频文件：<strong>{activeRecord.audioFileName}</strong> — 刷新页面后如需再次回放原音频，请重新选择本地文件；转写稿与笔记已永久保存。
                </span>
                <button
                  type="button"
                  onClick={() => replayInputRef.current?.click()}
                  className="rounded-lg border border-[var(--divider)] bg-[var(--surface-container)] px-2.5 py-1 font-medium text-[var(--accent-primary)]"
                >
                  重新选择音频回放
                </button>
              </div>
            )
          )}

          {/* 转写文稿编辑与自然语言 AI 整理 */}
          <div className="space-y-3 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                转写原稿（可直接修改错别字与术语）
              </h2>
              <span className="text-[11px] text-[var(--text-tertiary)]">{transcript.length} 字</span>
            </div>
            <textarea
              rows={5}
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder="完成转写后文字会出现在这里；也可以直接粘贴课堂速记文字让 AI 整理…"
              className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-sm leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
            />

            <div className="flex flex-wrap gap-1.5">
              {VOICE_QUICK_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setInstruction(p.instruction)}
                  className="rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--accent-container)] hover:text-[var(--accent-on-container)]"
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="用自然语言告诉 AI 你想怎么整理（如：把作业截止时间单独列出）"
                className="flex-1 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-xs focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
              />
              <button
                type="button"
                disabled={isOrganizing}
                onClick={() => void handleAiOrganize()}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
              >
                {isOrganizing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {isOrganizing ? '整理中…' : 'AI 智能整理'}
              </button>
            </div>
            <p className="text-[11px] text-[var(--text-tertiary)]">
              当前文本整理槽位：
              {activeTextSlot
                ? `${activeTextSlot.model}（自动优先 深度复盘 → 拍题识图 → 备用兜底）`
                : '未检测到已填写 Key 的文本模型，请先去设置页配置或点击「载入离线听课示例」'}
            </p>
          </div>

          {/* 历史语音记录（横屏置左栏下部，便于随时点开对比） */}
          <aside className="space-y-3 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
              <History className="h-4 w-4 text-[var(--accent-primary)]" />
              历史语音记录（{historyRecords.length}）
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--text-tertiary)]">
              仅保存转写文字、AI 整理与音频元信息（不占用浏览器存储塞入大音频）。
            </p>

            {historyRecords.length === 0 ? (
              <div className="rounded-xl bg-[var(--surface-hover)] px-3 py-6 text-center text-xs text-[var(--text-tertiary)]">
                还没有保存的语音记录
              </div>
            ) : (
              <div className="space-y-2">
                {historyRecords.map((rec) => {
                  const active = activeRecord?.uuid === rec.uuid;
                  const doneCount = rec.todos.filter((t) => t.done).length;
                  return (
                    <div
                      key={rec.uuid}
                      className={`rounded-xl border p-3 text-xs transition ${
                        active
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-container)]'
                          : 'border-[var(--divider-subtle)] bg-[var(--surface-hover)] hover:border-[var(--accent-primary)]/40'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleOpenHistory(rec)}
                        className="w-full text-left"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-semibold text-[var(--text-primary)]">
                            {rec.title}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                          <span>{rec.subject}</span>
                          {rec.todos.length > 0 && (
                            <span>
                              · 待办 {doneCount}/{rec.todos.length}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[10px] text-[var(--text-tertiary)]">
                          {new Date(rec.updatedAt).toLocaleString('zh-CN')}
                        </div>
                      </button>
                      <div className="mt-2 flex justify-end">
                        <button
                          type="button"
                          onClick={() => void handleDeleteHistory(rec)}
                          className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]"
                        >
                          <Trash2 className="h-3 w-3" />
                          删除
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>
        </div>

        {/* 右栏：AI 重点提炼、考点待办与信息速览图预览精修 */}
        <div
          className={`min-w-0 space-y-4 ${
            isLandscapeWide ? 'col-span-7' : ''
          }`}
        >
          {activeRecord &&
          (activeRecord.keyPoints.length > 0 ||
            activeRecord.structuredMarkdown ||
            activeRecord.todos.length > 0) ? (
              <div className="space-y-4 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-[var(--accent-container)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-primary)]">
                        {activeRecord.subject}
                      </span>
                      {activeRecord.tags.map((t) => (
                        <span
                          key={t}
                          className="rounded bg-[var(--surface-base)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]"
                        >
                          #{t}
                        </span>
                      ))}
                    </div>
                    <h3 className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                      {activeRecord.title}
                    </h3>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleSaveToSearchableNotes()}
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-container)] px-3 py-1.5 text-xs font-medium text-[var(--accent-on-container)] hover:bg-[var(--surface-hover-strong)]"
                    >
                      <Save className="h-3.5 w-3.5" />
                      保存到可搜索笔记库
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setCardSource({
                          sourceType: 'voice',
                          sourceUuid: activeRecord.uuid,
                          title: activeRecord.title,
                          subject: activeRecord.subject,
                          content: activeRecord.structuredMarkdown || activeRecord.transcript,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
                    >
                      <ImageIcon className="h-3.5 w-3.5" />
                      生成信息速览图
                    </button>
                  </div>
                </div>

                {activeRecord.keyPoints.length > 0 && (
                  <div className="min-w-0 max-w-full overflow-hidden rounded-xl bg-[var(--accent-container)]/45 p-3.5">
                    <h4 className="text-xs font-bold text-[var(--accent-on-container)]">核心重点</h4>
                    <ul className="mt-1.5 min-w-0 max-w-full space-y-1 text-xs leading-relaxed text-[var(--text-primary)]">
                      {activeRecord.keyPoints.map((kp, i) => (
                        <li key={i} className="flex min-w-0 max-w-full items-start gap-2">
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-primary)]" />
                          <SafeMathMarkdown content={kp} className="min-w-0 flex-1 text-xs [&>p]:m-0" />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeRecord.examPoints.length > 0 && (
                  <div className="rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] p-3.5">
                    <h4 className="text-xs font-bold text-[var(--sem-warn-fg)]">期末考点与易错提醒</h4>
                    <ul className="mt-1.5 space-y-1 text-xs text-[var(--sem-warn-fg)]">
                      {activeRecord.examPoints.map((ep, i) => (
                        <li key={i}>• {ep}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeRecord.todos.length > 0 && (
                  <div className="rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] p-3.5">
                    <h4 className="text-xs font-bold text-[var(--text-primary)]">
                      课后待办（勾选自动保存，刷新不丢失）
                    </h4>
                    <div className="mt-2 space-y-1.5">
                      {activeRecord.todos.map((todo) => (
                        <label
                          key={todo.id}
                          className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)]"
                        >
                          <input
                            type="checkbox"
                            checked={todo.done}
                            onChange={() => void handleToggleTodo(todo.id)}
                            className="h-4 w-4 rounded border-[var(--divider)] text-[var(--accent-primary)] accent-[var(--accent-primary)]"
                          />
                          <span className={todo.done ? 'line-through text-[var(--text-tertiary)]' : ''}>
                            {todo.text}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                {activeRecord.structuredMarkdown && (
                  <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] p-3.5 sm:p-4">
                    <SafeMathMarkdown content={activeRecord.structuredMarkdown} />
                  </div>
                )}
              </div>
          ) : (
            <div className="flex min-h-[260px] flex-col items-center justify-center rounded-3xl border border-dashed border-[var(--divider)] bg-[var(--surface-container)] px-6 py-12 text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-container)] text-[var(--accent-primary)]">
                <ImageIcon className="h-6 w-6" />
              </div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                AI 重点提炼与信息速览图将在这里展开
              </h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                在左侧导入或录制课堂音频并点击「AI 智能整理」，或直接点击顶部「载入离线听课示例」，即可一键生成可编辑的信息速览图。
              </p>
            </div>
          )}
        </div>
      </div>

      <OverviewCardModal
        source={cardSource}
        slotConfigs={slotConfigs}
        onClose={() => setCardSource(null)}
        onAiError={onAiError}
        onUsageUpdated={onUsageUpdated}
      />
    </div>
  );
}
