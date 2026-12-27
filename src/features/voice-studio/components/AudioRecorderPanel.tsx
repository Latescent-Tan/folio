import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Mic,
  Pause,
  Play,
  Square,
  Upload,
  X,
} from 'lucide-react';
import {
  MAX_RECOMMENDED_AUDIO_MB,
  SUPPORTED_AUDIO_ACCEPT,
  normalizeAudioFileName,
} from '../../../services/ai/transcribe';
import { useI18n } from '../../../i18n';

export interface SelectedAudioItem {
  blob: Blob;
  fileName: string;
  mimeType: string;
  sizeKB: number;
  durationSec?: number;
  source: 'import' | 'record';
}

interface AudioRecorderPanelProps {
  onAudioReady: (audio: SelectedAudioItem) => void;
  disabled?: boolean;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function AudioRecorderPanel({
  onAudioReady,
  disabled = false,
}: AudioRecorderPanelProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<'import' | 'record'>('import');
  const [dragActive, setDragActive] = useState(false);
  const [recordState, setRecordState] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [levelPct, setLevelPct] = useState(0);
  const [recError, setRecError] = useState('');
  const [sizeTip, setSizeTip] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const elapsedRef = useRef(0);
  const cancelledRef = useRef(false);

  /** 严格释放麦克风硬件轨、计时器与音量分析器 */
  const releaseResources = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // 忽略重复停止
        }
      });
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    setLevelPct(0);
  };

  // 组件卸载时确保释放麦克风设备
  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      } catch {
        // 忽略清理异常
      }
      releaseResources();
    };
  }, []);

  const readAudioDuration = (blob: Blob): Promise<number | undefined> => {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      const finish = (val?: number) => {
        URL.revokeObjectURL(url);
        resolve(val);
      };
      audio.onloadedmetadata = () => {
        const d = audio.duration;
        finish(Number.isFinite(d) && d > 0 ? Math.round(d) : undefined);
      };
      audio.onerror = () => finish(undefined);
      audio.src = url;
    });
  };

  const handleFilePicked = async (file: File) => {
    setRecError('');
    setSizeTip('');
    const sizeMB = file.size / (1024 * 1024);
    const tips: string[] = [];
    if (sizeMB > MAX_RECOMMENDED_AUDIO_MB) {
      tips.push(
        t('voice.sizeWarn', {
          size: sizeMB.toFixed(1),
          mb: MAX_RECOMMENDED_AUDIO_MB,
        }),
      );
    }
    if (file.name.toLowerCase().endsWith('.aac')) {
      tips.push(t('voice.aacWarn'));
    }
    if (tips.length > 0) setSizeTip(tips.join(' '));

    const durationSec = await readAudioDuration(file);
    onAudioReady({
      blob: file,
      fileName: file.name,
      mimeType: file.type || 'audio/mpeg',
      sizeKB: Math.max(1, Math.round(file.size / 1024)),
      durationSec,
      source: 'import',
    });
  };

  const pickMimeType = (): string => {
    if (typeof MediaRecorder === 'undefined') return '';
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    for (const mime of candidates) {
      if (MediaRecorder.isTypeSupported?.(mime)) return mime;
    }
    return '';
  };

  const startRecording = async () => {
    setRecError('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setRecError(t('voice.unsupportedRec'));
      return;
    }

    try {
      cancelledRef.current = false;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const mimeType = pickMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];
      elapsedRef.current = 0;
      setElapsedSec(0);

      // 实时音量波纹
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          src.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          const tick = () => {
            if (!audioCtxRef.current) return;
            analyser.getByteFrequencyData(data);
            const avg = data.reduce((s, v) => s + v, 0) / Math.max(1, data.length);
            setLevelPct(Math.min(100, Math.round((avg / 140) * 100)));
            rafRef.current = window.requestAnimationFrame(tick);
          };
          tick();
        }
      } catch {
        // 音量条失败不影响正常录音
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const durationSec = Math.max(1, elapsedRef.current);
        const rawChunks = chunksRef.current;
        chunksRef.current = [];
        releaseResources();
        setRecordState('idle');

        if (cancelledRef.current || rawChunks.length === 0) return;
        const blob = new Blob(rawChunks, { type: finalMime });
        const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');
        const fileName = normalizeAudioFileName(
          `${t('voice.recordedFilePrefix')}-${stamp}`,
          finalMime,
        );
        onAudioReady({
          blob,
          fileName,
          mimeType: finalMime,
          sizeKB: Math.max(1, Math.round(blob.size / 1024)),
          durationSec,
          source: 'record',
        });
      };

      recorder.start(1000);
      setRecordState('recording');
      timerRef.current = window.setInterval(() => {
        elapsedRef.current += 1;
        setElapsedSec(elapsedRef.current);
      }, 1000);
    } catch (err) {
      releaseResources();
      setRecordState('idle');
      const msg = err instanceof Error ? err.message : '';
      setRecError(
        /denied|permission|NotAllowed/i.test(msg)
          ? t('voice.micDenied')
          : t('voice.micFail', { msg: msg || t('voice.micNotFound') }),
      );
    }
  };

  const togglePause = () => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording') {
      rec.pause();
      setRecordState('paused');
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    } else if (rec.state === 'paused') {
      rec.resume();
      setRecordState('recording');
      timerRef.current = window.setInterval(() => {
        elapsedRef.current += 1;
        setElapsedSec(elapsedRef.current);
      }, 1000);
    }
  };

  const stopRecording = (cancel = false) => {
    cancelledRef.current = cancel;
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    } else {
      releaseResources();
      setRecordState('idle');
    }
  };

  return (
    <div className="folio-card space-y-3 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] p-1 text-xs">
          <button
            type="button"
            disabled={recordState !== 'idle'}
            onClick={() => setMode('import')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
              mode === 'import'
                ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            {t('voice.tabImport')}
          </button>
          <button
            type="button"
            onClick={() => setMode('record')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
              mode === 'record'
                ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Mic className="h-3.5 w-3.5" />
            {t('voice.tabRecord')}
          </button>
        </div>

        <span className="text-[11px] text-[var(--text-tertiary)]">
          {t('voice.supportedFormats')}
        </span>
      </div>

      {/* 防中断温和提示 */}
      <div className="flex items-start gap-2 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3 py-2 text-[11px] leading-relaxed text-[var(--sem-warn-fg)]">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          {t('voice.lockWarningPrefix')}
          <strong>{t('voice.lockWarningBold')}</strong>
          {t('voice.lockWarningSuffix')}
        </span>
      </div>

      {mode === 'import' ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void handleFilePicked(f);
          }}
          className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-8 text-center transition ${
            dragActive
              ? 'border-[var(--accent-primary)] bg-[var(--accent-container)]'
              : 'border-[#D5D1C3] bg-[var(--surface-hover)]'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept={SUPPORTED_AUDIO_ACCEPT}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFilePicked(f);
              e.target.value = '';
            }}
          />
          <Upload className="h-7 w-7 text-[var(--accent-primary)]" />
          <p className="mt-2 text-sm font-medium text-[var(--text-primary)]">
            {t('voice.dropTitle')}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
            {t('voice.dropHint', { mb: MAX_RECOMMENDED_AUDIO_MB })}
          </p>
          <button
            type="button"
            disabled={disabled}
            onClick={() => fileInputRef.current?.click()}
            className="mt-3 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            {t('voice.pickAudio')}
          </button>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-[var(--divider-subtle)] bg-[var(--surface-hover)] px-4 py-6">
          <div className="font-mono text-3xl font-semibold tracking-wider text-[var(--text-primary)]">
            {formatDuration(elapsedSec)}
          </div>
          <div className="h-2.5 w-full max-w-xs overflow-hidden rounded-full bg-[var(--divider)]">
            <div
              className="h-full rounded-full bg-[var(--accent-primary)] transition-all duration-100"
              style={{ width: `${recordState === 'recording' ? Math.max(6, levelPct) : 0}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {recordState === 'idle' ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => void startRecording()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-5 py-2 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
              >
                <Mic className="h-4 w-4" />
                {t('voice.recStart')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={togglePause}
                  className="inline-flex items-center gap-1 rounded-xl border border-[var(--divider)] bg-[var(--surface-container)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)]"
                >
                  {recordState === 'paused' ? (
                    <>
                      <Play className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                      {t('voice.recResume')}
                    </>
                  ) : (
                    <>
                      <Pause className="h-3.5 w-3.5 text-[var(--sem-warn-fg)]" />
                      {t('voice.recPause')}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => stopRecording(false)}
                  className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
                >
                  <Square className="h-3.5 w-3.5" />
                  {t('voice.recStopUse')}
                </button>
                <button
                  type="button"
                  onClick={() => stopRecording(true)}
                  className="inline-flex items-center gap-1 rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--surface-container)] px-3 py-2 text-xs text-[var(--sem-danger-fg)]"
                >
                  <X className="h-3.5 w-3.5" />
                  {t('common.cancel')}
                </button>
              </>
            )}
          </div>
          {recordState !== 'idle' && (
            <p className="text-[11px] text-[var(--text-secondary)]">
              {recordState === 'paused' ? t('voice.recPaused') : t('voice.recActive')}
            </p>
          )}
        </div>
      )}

      {sizeTip && (
        <div className="rounded-xl bg-[var(--sem-warn-bg)] px-3 py-2 text-[11px] text-[var(--sem-warn-fg)]">
          {sizeTip}
        </div>
      )}
      {recError && (
        <div className="rounded-xl bg-[var(--sem-danger-bg)] px-3 py-2 text-xs text-[var(--sem-danger-fg)]">
          {recError}
        </div>
      )}
    </div>
  );
}
