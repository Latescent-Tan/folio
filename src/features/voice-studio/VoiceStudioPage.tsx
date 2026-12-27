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
  buildVoiceOrganizeSystemPrompt,
  parseVoiceOrganizeResponse,
} from './services/voicePrompts';
import {
  LOCALE_DICTIONARIES,
  SUPPORTED_LOCALES,
  formatLocaleDate,
  useI18n,
  type TranslationKey,
} from '../../i18n';

const VOICE_PRESET_KEYS = [
  { id: 'summary', labelKey: 'voice.preset.summary.label', promptKey: 'voice.preset.summary.prompt' },
  { id: 'outline', labelKey: 'voice.preset.outline.label', promptKey: 'voice.preset.outline.prompt' },
  { id: 'exam', labelKey: 'voice.preset.exam.label', promptKey: 'voice.preset.exam.prompt' },
  { id: 'todo', labelKey: 'voice.preset.todo.label', promptKey: 'voice.preset.todo.prompt' },
] as const satisfies ReadonlyArray<{
  id: string;
  labelKey: TranslationKey;
  promptKey: TranslationKey;
}>;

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
  const { t, locale } = useI18n();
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
  const [instruction, setInstruction] = useState(() => t('voice.preset.summary.prompt'));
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

  // 切换界面语言时，若输入框仍为任一语言下的 4 个预设 prompt 之一，则自动同步为新语言预设
  useEffect(() => {
    setInstruction((prev) => {
      for (const preset of VOICE_PRESET_KEYS) {
        for (const loc of SUPPORTED_LOCALES) {
          if (prev === LOCALE_DICTIONARIES[loc.code][preset.promptKey]) {
            return t(preset.promptKey);
          }
        }
      }
      return prev;
    });
  }, [locale, t]);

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
      t('voice.audioReady', {
        name: audio.fileName,
        size: audio.sizeKB,
        dur: audio.durationSec ? t('voice.durSuffix', { sec: audio.durationSec }) : '',
      }),
    );
  };

  const handleTranscribe = async () => {
    setErrorMsg('');
    setCorsError(null);
    setNotice('');
    if (!selectedAudio) {
      setErrorMsg(t('voice.errNoAudio'));
      return;
    }
    if (!transcribeSlot || !isTranscribeReady) {
      setErrorMsg(t('voice.errNoTranscribeSlot'));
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
      language: locale.startsWith('zh') ? 'zh' : locale,
      signal: controller.signal,
    });
    setIsTranscribing(false);
    abortRef.current = null;

    if (!res.ok) {
      if (res.error?.kind === 'cors_or_network') setCorsError(res.error);
      else if (res.error?.kind === 'billing_exhausted') onAiError(res.error);
      else {
        setErrorMsg(
          `${res.error?.message ?? t('voice.errTranscribeFail')}${res.error?.suggestion ? ` (${res.error.suggestion})` : ''}`,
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
      title: selectedAudio.fileName.replace(/\.[^.]+$/, '') || t('voice.defaultRecordTitle'),
      subject: activeRecord?.subject || t('common.general'),
      tags: activeRecord?.tags ?? [t('voice.defaultTag')],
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
        ? t('voice.noticeEmptyVoice')
        : t('voice.noticeTranscribed'),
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
      todos: DEMO_VOICE_LECTURE.organized.todos.map((item) => ({ ...item })),
      createdAt: now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
    };
    await persistVoiceRecord(rec);
    setNotice(t('voice.noticeDemoLoaded'));
  };

  const handleAiOrganize = async () => {
    setErrorMsg('');
    setCorsError(null);
    setNotice('');
    if (!transcript.trim()) {
      setErrorMsg(t('voice.errNoTranscript'));
      return;
    }
    if (!activeTextSlot) {
      setErrorMsg(t('voice.errNoTextSlot'));
      return;
    }

    setIsOrganizing(true);
    const res = await callChatCompletion({
      config: activeTextSlot,
      messages: [
        { role: 'system', content: buildVoiceOrganizeSystemPrompt() },
        {
          role: 'user',
          content: `整理要求：${instruction || t('voice.preset.summary.prompt')}\n\n课堂转写稿：\n${transcript}`,
        },
      ],
      temperature: 0.25,
    });
    setIsOrganizing(false);

    if (!res.ok) {
      if (res.error?.kind === 'cors_or_network') setCorsError(res.error);
      else if (res.error?.kind === 'billing_exhausted') onAiError(res.error);
      else setErrorMsg(res.error?.message ?? t('voice.errOrganizeFail'));
      return;
    }

    onUsageUpdated();
    const parsed = parseVoiceOrganizeResponse(
      res.content ?? '',
      activeRecord?.title || t('voice.defaultOrganizedTitle'),
    );
    const now = Date.now();
    await persistVoiceRecord({
      uuid: activeRecord?.uuid || createUuid(),
      id: activeRecord?.id,
      title: parsed.title,
      subject: parsed.subject,
      tags: parsed.tags,
      audioFileName:
        activeRecord?.audioFileName || selectedAudio?.fileName || t('voice.defaultRecordTitle'),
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
    setNotice(t('voice.noticeOrganized'));
  };

  /** 待办勾选状态立即持久化到 IndexedDB，刷新不丢失 */
  const handleToggleTodo = async (todoId: string) => {
    if (!activeRecord) return;
    const nextTodos: VoiceTodoItem[] = activeRecord.todos.map((item) =>
      item.id === todoId ? { ...item, done: !item.done } : item,
    );
    await persistVoiceRecord({ ...activeRecord, todos: nextTodos });
  };

  const handleSaveToSearchableNotes = async () => {
    if (!activeRecord && !transcript.trim()) {
      setErrorMsg(t('voice.errEmptySave'));
      return;
    }
    const now = Date.now();
    const noteUuid = activeRecord?.savedNoteUuid || createUuid();
    const markdownParts: string[] = [];
    if (activeRecord?.keyPoints.length) {
      markdownParts.push(
        `#### ${t('voice.mdKeyPoints')}\n${activeRecord.keyPoints.map((k) => `- ${k}`).join('\n')}`,
      );
    }
    if (activeRecord?.structuredMarkdown) {
      markdownParts.push(activeRecord.structuredMarkdown);
    } else {
      markdownParts.push(transcript);
    }
    if (activeRecord?.examPoints.length) {
      markdownParts.push(
        `#### ${t('voice.mdExamPoints')}\n${activeRecord.examPoints.map((e) => `- **${e}**`).join('\n')}`,
      );
    }
    if (activeRecord?.todos.length) {
      markdownParts.push(
        `#### ${t('voice.mdTodos')}\n${activeRecord.todos.map((item) => `- [${item.done ? 'x' : ' '}] ${item.text}`).join('\n')}`,
      );
    }

    const existing = await db.notes.where('uuid').equals(noteUuid).first();
    const notePayload: StudyNote = {
      id: existing?.id,
      uuid: noteUuid,
      title: activeRecord?.title || t('voice.defaultRecordTitle'),
      subject: activeRecord?.subject || t('common.general'),
      tags: activeRecord?.tags ?? [t('voice.defaultTag')],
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
    setNotice(t('voice.noticeSavedNote'));
  };

  const handleOpenHistory = (rec: VoiceNoteRecord) => {
    setActiveRecord(rec);
    setTranscript(rec.transcript);
    setInstruction(rec.customInstruction || t('voice.preset.summary.prompt'));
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
            {t('voice.loadDemo')}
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
            {t('voice.goSettingsBtn')}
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
            <div className="folio-card flex flex-col gap-2 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-3.5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                  <Volume2 className="h-4 w-4 text-[var(--accent-primary)]" />
                  {selectedAudio?.fileName}
                </span>
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  {selectedAudio?.sizeKB} KB
                  {selectedAudio?.durationSec
                    ? t('voice.durApprox', { sec: selectedAudio.durationSec })
                    : ''}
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
                  {isTranscribing ? t('voice.transcribing') : t('voice.transcribeBtn')}
                </button>
                {isTranscribing && (
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="inline-flex items-center gap-1 rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--surface-container)] px-3 py-2 text-xs text-[var(--sem-danger-fg)]"
                  >
                    <X className="h-3.5 w-3.5" />
                    {t('voice.cancelUpload')}
                  </button>
                )}
                {!isTranscribeReady && (
                  <span className="text-[11px] text-[var(--sem-warn-fg)]">
                    {t('voice.slot3Missing')}
                  </span>
                )}
              </div>
            </div>
          ) : (
            activeRecord && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--divider-subtle)] bg-[var(--surface-hover)] px-4 py-2.5 text-[11px] text-[var(--text-secondary)]">
                <span>
                  {t('voice.reselectHintPrefix')}
                  <strong>{activeRecord.audioFileName}</strong>
                  {t('voice.reselectHintSuffix')}
                </span>
                <button
                  type="button"
                  onClick={() => replayInputRef.current?.click()}
                  className="rounded-lg border border-[var(--divider)] bg-[var(--surface-container)] px-2.5 py-1 font-medium text-[var(--accent-primary)]"
                >
                  {t('voice.reselectBtn')}
                </button>
              </div>
            )
          )}

          {/* 转写文稿编辑与自然语言 AI 整理 */}
          <div className="folio-card space-y-3 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {t('voice.transcriptTitle')}
              </h2>
              <span className="text-[11px] text-[var(--text-tertiary)]">
                {t('voice.charCount', { n: transcript.length })}
              </span>
            </div>
            <textarea
              rows={5}
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder={t('voice.transcriptPlaceholder')}
              className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 text-sm leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
            />

            <div className="flex flex-wrap gap-1.5">
              {VOICE_PRESET_KEYS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setInstruction(t(p.promptKey))}
                  className="rounded-lg border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--accent-container)] hover:text-[var(--accent-on-container)]"
                >
                  {t(p.labelKey)}
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder={t('voice.instructionPlaceholder')}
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
                {isOrganizing ? t('voice.organizing') : t('voice.organizeBtn')}
              </button>
            </div>
            <p className="text-[11px] text-[var(--text-tertiary)]">
              {t('voice.textSlotLabel')}
              {activeTextSlot
                ? t('voice.textSlotActive', { model: activeTextSlot.model })
                : t('voice.textSlotEmpty')}
            </p>
          </div>

          {/* 历史语音记录（横屏置左栏下部，便于随时点开对比） */}
          <aside className="folio-card space-y-3 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
              <History className="h-4 w-4 text-[var(--accent-primary)]" />
              {t('voice.historyTitle', { n: historyRecords.length })}
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--text-tertiary)]">
              {t('voice.historyDesc')}
            </p>

            {historyRecords.length === 0 ? (
              <div className="rounded-xl bg-[var(--surface-hover)] px-3 py-6 text-center text-xs text-[var(--text-tertiary)]">
                {t('voice.historyEmpty')}
              </div>
            ) : (
              <div className="space-y-2">
                {historyRecords.map((rec) => {
                  const active = activeRecord?.uuid === rec.uuid;
                  const doneCount = rec.todos.filter((item) => item.done).length;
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
                              {t('voice.todoProgress', { done: doneCount, total: rec.todos.length })}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[10px] text-[var(--text-tertiary)]">
                          {formatLocaleDate(rec.updatedAt, locale)}
                        </div>
                      </button>
                      <div className="mt-2 flex justify-end">
                        <button
                          type="button"
                          onClick={() => void handleDeleteHistory(rec)}
                          className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]"
                        >
                          <Trash2 className="h-3 w-3" />
                          {t('common.delete')}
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
              <div className="folio-card space-y-4 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs sm:p-5">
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
                      {t('voice.saveToNotesBtn')}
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
                      {t('voice.genCardBtn')}
                    </button>
                  </div>
                </div>

                {activeRecord.keyPoints.length > 0 && (
                  <div className="min-w-0 max-w-full overflow-hidden rounded-xl bg-[var(--accent-container)]/45 p-3.5">
                    <h4 className="text-xs font-bold text-[var(--accent-on-container)]">
                      {t('voice.keyPointsTitle')}
                    </h4>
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
                    <h4 className="text-xs font-bold text-[var(--sem-warn-fg)]">
                      {t('voice.examPointsTitle')}
                    </h4>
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
                      {t('voice.todosTitle')}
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
                {t('voice.rightEmptyTitle')}
              </h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                {t('voice.rightEmptyDesc')}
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
