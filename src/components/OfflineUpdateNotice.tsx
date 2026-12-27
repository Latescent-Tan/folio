import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../i18n';
import { registerFolioWorker } from '../platform/pwa';

export function OfflineUpdateNotice() {
  const { t } = useI18n();
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const pending = registerFolioWorker();
    if (!pending) return;
    let disposed = false;
    let remove = () => {};
    void pending.then(reg => {
      if (!reg || disposed) return;
      const check = () => {
        if (reg.waiting && reg.active) setAvailable(true);
      };
      const watch = () => reg.installing?.addEventListener('statechange', check);
      const refresh = () => {
        if (document.visibilityState === 'visible' && navigator.onLine) {
          void reg.update().catch(() => {});
        }
      };
      check();
      watch();
      reg.addEventListener('updatefound', watch);
      document.addEventListener('visibilitychange', refresh);
      remove = () => {
        reg.installing?.removeEventListener('statechange', check);
        reg.removeEventListener('updatefound', watch);
        document.removeEventListener('visibilitychange', refresh);
      };
    });
    return () => { disposed = true; remove(); };
  }, []);

  if (!available) return null;
  return (
    <div role="status" className="folio-update folio-glass flex items-center gap-3 rounded-3xl bg-[var(--surface-container)] py-2 pr-2 pl-4 text-xs leading-relaxed">
      {t('offline.update')}
      <button type="button" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
        onClick={() => setAvailable(false)} aria-label={t('common.close')}>
        <X size={18} />
      </button>
    </div>
  );
}
