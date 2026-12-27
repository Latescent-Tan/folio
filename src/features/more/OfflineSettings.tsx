import { useEffect, useRef, useState } from 'react';
import { Check, CloudDownload, HardDrive, Loader2, Share } from 'lucide-react';
import { useI18n } from '../../i18n';
import { getFolioWorker, isIOSWeb, isStandalone, requestReaders } from '../../platform/pwa';

export function OfflineSettings() {
  const { t } = useI18n();
  const ios = isIOSWeb();
  const [worker, setWorker] = useState<ServiceWorker>();
  const [unavailable, setUnavailable] = useState(false);
  const [download, setDownload] = useState<'idle' | 'busy' | 'ready' | 'error'>('idle');
  const [percent, setPercent] = useState(0);
  const [storage, setStorage] = useState<'idle' | 'busy' | 'saved' | 'denied'>('idle');
  const close = useRef<() => void>();

  useEffect(() => {
    let alive = true;
    void getFolioWorker().then(active => {
      if (!alive) return;
      if (!active) return setUnavailable(true);
      setWorker(active);
      close.current = requestReaders(active, false, progress => {
        if (progress && progress.done === progress.total) setDownload('ready');
      });
    });
    if (ios && navigator.storage?.persisted) {
      void navigator.storage.persisted().then(saved => {
        if (alive && saved) setStorage('saved');
      }).catch(() => {});
    }
    return () => {
      alive = false;
      close.current?.();
    };
  }, [ios]);

  async function persist() {
    setStorage('busy');
    try {
      setStorage(await navigator.storage.persist() ? 'saved' : 'denied');
    } catch {
      setStorage('denied');
    }
  }

  function downloadReaders() {
    if (!worker) return;
    close.current?.();
    setDownload('busy');
    setPercent(0);
    close.current = requestReaders(worker, true, progress => {
      if (!progress) return setDownload('error');
      setPercent(Math.floor(progress.done * 100 / progress.total));
      if (progress.done === progress.total) setDownload('ready');
    });
  }

  if (!ios && !worker) return null;
  const ready = download === 'ready';
  const busy = download === 'busy';
  const button = 'inline-flex min-h-11 items-center gap-2 rounded-full bg-[var(--accent-container)] px-4 py-2 text-left font-medium text-[var(--accent-on-container)]';
  return (
    <section className="folio-card space-y-3 rounded-3xl bg-[var(--surface-container)] p-4 text-xs leading-relaxed text-[var(--text-secondary)] sm:p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
        <HardDrive className="h-4 w-4 text-[var(--accent-primary)]" />
        {t('offline.title')}
      </h2>
      {ios && !isStandalone() && (
        <p className="flex items-start gap-2">
          <Share className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          {t('offline.install')}
        </p>
      )}
      {unavailable && <p role="status">{t('offline.unavailable')}</p>}
      {worker && (
        <>
          <p>{t('offline.details')}</p>
          <button type="button" onClick={downloadReaders} disabled={busy || ready}
            className={button} data-testid="offline-readers">
            {ready ? <Check size={16} /> : busy ? <Loader2 size={16} className="animate-spin" /> : <CloudDownload size={16} />}
            <span role="status">{ready ? t('offline.ready') : busy ? t('offline.progress', { percent }) : t('offline.download')}</span>
          </button>
          {download === 'error' && <p role="alert">{t('offline.retry')}</p>}
        </>
      )}
      {ios && (
        <>
          <p>{t('offline.backup', { vault: t('nav.vault.short') })}</p>
          {typeof navigator.storage?.persist === 'function' && (
            <button type="button" className={button} onClick={() => void persist()}
              disabled={storage === 'saved' || storage === 'busy'}>
              {storage === 'saved' && <Check size={16} />}
              {storage === 'saved' ? t('offline.persisted') : t('offline.persist')}
            </button>
          )}
          {storage === 'denied' && <p role="status">{t('offline.denied')}</p>}
        </>
      )}
    </section>
  );
}
