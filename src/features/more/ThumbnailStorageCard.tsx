import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Images, Trash2 } from 'lucide-react';
import { useI18n } from '../../i18n';
import { clearThumbnailCache, getThumbnailUsage, MAX_THUMBNAILS } from '../pdf-studio/services/pdfThumbnailCache';

export function ThumbnailStorageCard() {
  const { t, locale } = useI18n();
  const usage = useLiveQuery(() => getThumbnailUsage().catch(() => null), []);
  const [state, setState] = useState<'idle' | 'confirm' | 'busy' | 'done' | 'error'>('idle');
  const size = (usage?.bytes ?? 0) / 1024;
  const amount = (size >= 1024 ? size / 1024 : size).toLocaleString(locale, { maximumFractionDigits: 1 });
  const clear = async () => {
    setState('busy');
    try {
      await clearThumbnailCache();
      setState('done');
    } catch {
      setState('error');
    }
  };
  return (
    <section data-testid="thumbnail-storage"
      className="folio-card space-y-4 rounded-3xl bg-[var(--surface-container)] p-4 text-xs text-[var(--text-secondary)] sm:p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
        <Images size={17} className="text-[var(--accent-primary)]" />{t('more.storage')}
      </h2>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium text-[var(--text-primary)]">{t('more.pdfCache')}</h3>
          {usage && <span className="tabular-nums">{t('more.cacheUsage', {
            count: usage.count, max: MAX_THUMBNAILS, size: amount, unit: size >= 1024 ? 'MiB' : 'KiB',
          })}</span>}
        </div>
        <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-hover-strong)]">
          <div className="h-full rounded-full bg-[var(--accent-primary)]"
            style={{ width: `${Math.min(100, 100 * (usage?.count ?? 0) / MAX_THUMBNAILS)}%` }} />
        </div>
      </div>
      <p id="thumbnail-clear-description" className="leading-relaxed">{t('more.cacheSafety')}</p>
      <div className="flex flex-wrap items-center gap-2" aria-live="polite">
        {state === 'confirm' ? (
          <>
            <span>{t('more.confirmCache')}</span>
            <button type="button" onClick={() => void clear()}
              className="min-h-10 rounded-full bg-[var(--sem-danger-bg)] px-4 font-semibold text-[var(--sem-danger-fg)]">
              {t('common.confirm')}
            </button>
            <button type="button" onClick={() => setState('idle')}
              className="min-h-10 rounded-full bg-[var(--surface-hover)] px-4">{t('common.cancel')}</button>
          </>
        ) : (
          <button type="button" disabled={!usage?.count || state === 'busy'}
            aria-describedby="thumbnail-clear-description" onClick={() => setState('confirm')}
            className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[var(--accent-container)] px-4 font-medium text-[var(--accent-on-container)] disabled:opacity-50">
            <Trash2 size={15} />{t('more.clearCache')}
          </button>
        )}
        {state === 'done' && !usage?.count && <span role="status">{t('more.cacheCleared')}</span>}
        {(usage === null || state === 'error') && <span role="alert">{t('more.cacheUnavailable')}</span>}
      </div>
    </section>
  );
}
