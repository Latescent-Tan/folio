import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Cloud, CloudDownload, CloudUpload, ExternalLink, Link2, Loader2, Unlink } from 'lucide-react';
import { formatLocaleDate, LOCALE_DICTIONARIES, useI18n, type TranslationKey } from '../../i18n';
import { registerBackHandler } from '../../platform/backHandler';
import { formatSizeLabel } from '../../services/backup/zipBackupService';
import type { ParsedSyncBundle } from '../../services/sync/types';
import type { NotebookReplacement } from './onedriveClient';
import {
  ONEDRIVE_SESSION_KEY, clearSession, closePopup, createAuthorization, launchOneDrive,
  needsRefresh, oneDriveRedirectUri, readSession, refreshSession, requestTokens,
  reserveAuthWindow, saveSession, sessionMatches, takeAuthorizationCode, validateClientId,
  type OneDriveSession, type PendingAuthorization,
} from './onedriveAuth';

type Operation = 'connect' | 'upload' | 'download' | 'merge' | 'refresh';
type Preview = {
  bundle: ParsedSyncBundle;
  size: number;
  owner: OneDriveSession;
  replacements: Map<string, NotebookReplacement>;
};

function requireNetwork() {
  if (navigator.onLine === false) throw new Error('offline');
}

// Local notes and the sign-in callback do not need the Graph and ZIP implementation.
function loadTransfers() {
  requireNetwork();
  return import('./onedriveClient').catch(() => { throw new Error('network'); });
}

// Document Studio is kept alive behind More. Its current page and scratchpad
// remain in memory until the reader returns to the shelf.
function requireClosedReader(bundle: ParsedSyncBundle) {
  if (bundle.data.pdfDocuments.length && document.querySelector('[data-tab-panel="pdf"] .folio-editor')) {
    throw new Error('closeReader');
  }
}

export function OneDriveCard({ onDataChanged }: { onDataChanged: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const root = useRef<HTMLElement>(null);
  const [session, setSession] = useState(readSession);
  const current = useRef(session);
  const [clientId, setClientId] = useState(session.clientId);
  const [includeOriginals, setIncludeOriginals] = useState(false);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [pending, setPending] = useState<PendingAuthorization | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<OneDriveNotice | null>(null);
  const [missingDocs, setMissingDocs] = useState(0);
  const [now, setNow] = useState(Date.now);
  const operation = useRef<{ kind: Operation; controller: AbortController } | null>(null);
  const nextRefresh = useRef(0);
  const stopListening = useRef<(() => void) | null>(null);
  const activeAuth = useRef<PendingAuthorization | null>(null);

  const accept = useCallback((next: OneDriveSession) => {
    current.current = next;
    setSession(next);
    setClientId(next.clientId);
  }, []);

  const cancelAuth = useCallback(() => {
    stopListening.current?.();
    stopListening.current = null;
    activeAuth.current = null;
    setPending(null);
    setError(null);
  }, []);

  const switchSession = useCallback((other: OneDriveSession) => {
    // Storage notifications may trail an in-flight response. Every transition
    // to another session must discard the old account's preview and consent.
    operation.current?.controller.abort();
    if (operation.current?.kind !== 'merge') {
      operation.current = null;
      setBusy(null);
    }
    cancelAuth();
    setPreview(null);
    setNotice(null);
    setIncludeOriginals(false);
    nextRefresh.current = 0;
    accept(other);
  }, [accept, cancelAuth]);

  useEffect(() => {
    function changed(event: StorageEvent) {
      if (event.key !== null && event.key !== ONEDRIVE_SESSION_KEY) return;
      const other = readSession();
      if (sessionMatches(current.current, other)) {
        // A summary update in another tab need not interrupt a transfer.
        if (other.clientId) accept({ ...other, tokens: current.current.tokens });
        return;
      }
      switchSession(other);
    }
    window.addEventListener('storage', changed);
    return () => {
      window.removeEventListener('storage', changed);
      operation.current?.controller.abort();
      operation.current = null;
      stopListening.current?.();
      activeAuth.current = null;
    };
  }, [accept, switchSession]);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => {
      cancelAuth();
      setError('expired');
    }, Math.max(0, pending.deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [cancelAuth, pending]);

  // Use a synchronous lock as two clicks or a callback can arrive before React commits.
  const perform = useCallback(async (kind: Operation, task: (signal: AbortSignal) => Promise<void>) => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = { kind, controller };
    setBusy(kind);
    setError(null);
    if (kind !== 'refresh') setNotice(null);
    try {
      await task(controller.signal);
    } catch (reason) {
      if (controller.signal.aborted) return;
      let code = reason instanceof Error ? reason.message : 'failed';
      if (reason instanceof Error) {
        if (['NotFoundError', 'NotReadableError'].includes(reason.name)) code = 'unreadableFile';
        if (['QuotaExceededError', 'DatabaseClosedError'].includes(reason.name)) code = 'storage';
      }
      const latest = readSession();
      if (code !== 'storage' && !sessionMatches(current.current, latest)) {
        switchSession(latest);
        return;
      }
      if (current.current.tokens && ['expired', 'denied', 'invalidClient'].includes(code)) {
        const expired = { ...latest, tokens: undefined, expired: true };
        try { saveSession(expired); } catch { code = 'storage'; }
        accept(expired);
        setIncludeOriginals(false);
      }
      setError(code || 'failed');
    } finally {
      if (operation.current?.controller === controller) {
        operation.current = null;
        setBusy(null);
      }
    }
  }, [accept, switchSession]);

  const authorized = useCallback(async (signal: AbortSignal) => {
    requireNetwork();
    if (signal.aborted || !sessionMatches(current.current)) throw new Error('expired');
    if (current.current.tokens && needsRefresh(current.current.tokens.expiresAt)) {
      nextRefresh.current = Date.now() + 60_000;
    }
    const next = await refreshSession(current.current, signal);
    if (signal.aborted || !next.tokens) throw new Error('expired');
    if (next !== current.current) accept(next);
    return next.tokens.accessToken;
  }, [accept]);

  useEffect(() => {
    const expires = session.tokens?.expiresAt;
    if (!expires) return;
    // Offline sessions retain the refresh token, but must not appear connected indefinitely.
    const tick = () => setNow(Date.now());
    const timer = window.setTimeout(tick, Math.min(Math.max(0, expires - Date.now()), 2_147_483_647));
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [session.tokens]);

  useEffect(() => {
    const tokens = session.tokens;
    if (!tokens || pending || preview) return;
    let stopped = false;
    let timer: number;
    function schedule(ms: number) {
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(check, Math.min(ms, 2_147_483_647));
    }
    function check() {
      if (!tokens || stopped || navigator.onLine === false) return;
      if (!needsRefresh(tokens.expiresAt)) return schedule(tokens.expiresAt - Date.now() - 59_999);
      if (nextRefresh.current > Date.now()) return schedule(nextRefresh.current - Date.now());
      if (operation.current) return schedule(5_000);
      // Retry transient failures at most once a minute. Local views never await this request.
      void perform('refresh', async (signal) => { await authorized(signal); })
        .then(() => schedule(60_000));
    }
    schedule(Math.max(0, tokens.expiresAt - Date.now() - 59_999));
    window.addEventListener('online', check);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.removeEventListener('online', check);
    };
  }, [authorized, pending, perform, preview, session.tokens]);

  function finish(auth: PendingAuthorization, input: string, manual: boolean) {
    if (activeAuth.current !== auth) return;
    void perform('connect', async (signal) => {
      requireNetwork();
      try {
        const grant = takeAuthorizationCode(auth, input, manual);
        cancelAuth();
        const tokens = await requestTokens(auth.clientId, grant, signal);
        if (signal.aborted || !sessionMatches(current.current)) throw new Error('expired');
        const next = { clientId: auth.clientId, tokens };
        saveSession(next);
        nextRefresh.current = 0;
        if (current.current.clientId) setIncludeOriginals(false);
        accept(next);
        setNotice('connected');
      } catch (reason) {
        if (!signal.aborted && reason instanceof Error && ['denied', 'expired'].includes(reason.message)) cancelAuth();
        throw reason;
      }
    });
  }

  function connect(reopen?: PendingAuthorization) {
    void perform('connect', async (signal) => {
      const id = validateClientId(clientId);
      requireNetwork();
      const popup = reserveAuthWindow();
      try {
        const auth = reopen ?? await createAuthorization(id);
        if (signal.aborted || auth.deadline <= Date.now()) throw new Error('expired');
        stopListening.current?.();
        activeAuth.current = auth;
        setPending(auth);
        const stop = await launchOneDrive(auth.url, popup, (url) => finish(auth, url, false));
        if (signal.aborted || activeAuth.current !== auth) stop();
        else stopListening.current = stop;
      } catch (reason) {
        closePopup(popup);
        throw reason;
      }
    });
  }

  function disconnect() {
    try {
      clearSession();
      cancelAuth();
      setPreview(null);
      accept({ clientId: '' });
      setIncludeOriginals(false);
      setNotice('disconnected');
    } catch {
      setError('storage');
    }
  }

  function record(kind: 'uploaded' | 'restored', size: number, signal: AbortSignal) {
    const latest = readSession();
    if (signal.aborted) return;
    if (!sessionMatches(current.current, latest)) {
      switchSession(latest);
      return;
    }
    setNotice(kind);
    const key = kind === 'uploaded' ? 'uploadedAt' : 'restoredAt';
    const next = { ...latest, size, [key]: Date.now() };
    accept(next);
    // The PUT or transaction has already committed. Do not ask the user to repeat it.
    try { saveSession(next); } catch { setError('summary'); }
  }

  function upload() {
    void perform('upload', async (signal) => {
      const { buildOneDriveBackup, putBackup } = await loadTransfers();
      if (signal.aborted) return;
      const blob = await buildOneDriveBackup(includeOriginals);
      const token = await authorized(signal);
      await putBackup(token, blob, signal);
      record('uploaded', blob.size, signal);
    });
  }

  function download() {
    void perform('download', async (signal) => {
      const { getBackup, prepareOneDriveRestore, notebookReplacements } = await loadTransfers();
      const token = await authorized(signal);
      const owner = current.current;
      const blob = await getBackup(token, signal);
      const bundle = await prepareOneDriveRestore(blob);
      if (signal.aborted || !root.current?.getClientRects().length) return;
      requireClosedReader(bundle);
      const replacements = await notebookReplacements(bundle);
      // More is kept mounted when navigating away. Never cover another page with a dialog.
      if (!signal.aborted && sessionMatches(owner) && root.current?.getClientRects().length) {
        requireClosedReader(bundle);
        setPreview({ bundle, size: blob.size, owner, replacements });
      }
    });
  }

  function confirmRestore() {
    if (!preview) return;
    void perform('merge', async (signal) => {
      setPreview(null);
      // The download already loaded this module. Confirmation can finish offline.
      const { applyOneDriveRestore } = await import('./onedriveClient');
      if (signal.aborted) return;
      if (!sessionMatches(preview.owner)) throw new Error('expired');
      requireClosedReader(preview.bundle);
      const result = await applyOneDriveRestore(preview.bundle, undefined, preview.replacements);
      onDataChanged();
      setMissingDocs(result.missingBlobDocs);
      record('restored', preview.size, signal);
    });
  }

  const expired = Boolean(session.expired || (session.tokens && session.tokens.expiresAt <= now));
  const status: OneDriveStatus = pending || busy === 'connect' ? 'connecting'
    : busy ? 'syncing' : expired ? 'expired' : session.tokens ? 'connected' : 'disconnected';
  return (
    <section
      ref={root} aria-labelledby={titleId}
      className="folio-card min-w-0 space-y-4 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs sm:p-5 md:col-span-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={titleId} className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <Cloud aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          {t('sync.onedrive.title')}
        </h2>
        <OneDriveBadge status={status} />
      </div>
      <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{t('sync.onedrive.description')}</p>
      <OneDriveControls
        clientId={clientId} redirectUri={oneDriveRedirectUri()}
        connected={Boolean(session.tokens)} expired={expired}
        pending={Boolean(pending)} busy={Boolean(busy || preview)}
        signInLink={error === 'popup' ? pending?.url : undefined}
        includeOriginals={includeOriginals} onIncludeOriginalsChange={setIncludeOriginals}
        onClientIdChange={(value) => { setClientId(value); setError(null); setNotice(null); }}
        onConnect={() => connect()} onReopen={() => { if (pending) connect(pending); }}
        onFinish={(input) => { if (pending) finish(pending, input, true); }}
        onCancel={cancelAuth} onUpload={upload} onRestore={download} onDisconnect={disconnect}
      />
      <OneDriveSummary
        expiresAt={session.tokens?.expiresAt} uploadedAt={session.uploadedAt}
        restoredAt={session.restoredAt} size={session.size} missingDocs={missingDocs}
        error={error} notice={notice}
      />
      {preview && (
        <OneDriveRestoreDialog
          size={preview.size} onCancel={() => setPreview(null)} onConfirm={confirmRestore}
          books={Array.from(preview.replacements.values(), (entry) => entry.title)}
        />
      )}
    </section>
  );
}

interface OneDriveControlsProps {
  clientId: string;
  redirectUri: string;
  connected: boolean;
  expired: boolean;
  pending: boolean;
  signInLink?: string;
  busy: boolean;
  includeOriginals: boolean;
  onIncludeOriginalsChange: (value: boolean) => void;
  onClientIdChange: (value: string) => void;
  onConnect: () => void;
  onReopen: () => void;
  onFinish: (input: string) => void;
  onCancel: () => void;
  onUpload: () => void;
  onRestore: () => void;
  onDisconnect: () => void;
}

const oneDriveField = 'mt-1 min-h-11 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none';
const oneDriveButton = 'inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-medium disabled:opacity-60';
const oneDrivePrimary = `${oneDriveButton} bg-[var(--accent-primary)] text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]`;
const oneDriveSecondary = `${oneDriveButton} border border-[var(--divider)] bg-[var(--surface-hover)] text-[var(--text-primary)] hover:bg-[var(--surface-hover-strong)]`;

function OneDriveControls(props: OneDriveControlsProps) {
  const { t } = useI18n();
  const id = useId();
  const callback = useRef<HTMLInputElement>(null);
  const { connected, expired, busy, pending } = props;
  const ready = connected && !expired;

  return (
    <form
      className="min-w-0 space-y-3 text-xs text-[var(--text-secondary)]"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (!pending) {
          if (!ready) props.onConnect();
        } else if (callback.current) {
          // Keep the pasted response out of persisted state and clear it before token exchange.
          const input = callback.current.value.trim();
          callback.current.value = '';
          props.onFinish(input);
        }
      }}
    >
      <div id={`${id}-setup`} className="space-y-1.5 rounded-xl bg-[var(--surface-hover)] px-3 py-2.5 leading-relaxed">
        <p>{t('sync.onedrive.setup')}</p>
        <p>
          {t('sync.onedrive.redirectUri')}{' '}
          <code dir="ltr" className="select-all break-all text-[var(--text-primary)]">{props.redirectUri}</code>
        </p>
      </div>
      <label className="block font-medium">
        {t('sync.onedrive.clientId')}
        <input
          type="text"
          dir="ltr"
          value={props.clientId}
          onChange={(event) => props.onClientIdChange(event.target.value)}
          readOnly={busy || pending || connected || expired}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={`${id}-setup`}
          className={oneDriveField}
        />
      </label>
      {!pending && (
        <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-[var(--surface-hover)] px-3 py-2 font-medium text-[var(--text-primary)]">
          <input
            type="checkbox"
            checked={props.includeOriginals}
            disabled={busy}
            onChange={(event) => props.onIncludeOriginalsChange(event.target.checked)}
            className="h-4 w-4 shrink-0 accent-[var(--accent-primary)]"
          />
          <span>{t('sync.onedrive.includeOriginals')}</span>
        </label>
      )}
      {pending ? (
        <>
          <p id={`${id}-manual`} className="leading-relaxed">{t('sync.onedrive.manualHint')}</p>
          <label className="block font-medium">
            {t('sync.onedrive.callback')}
            <input
              ref={callback}
              type="text"
              dir="ltr"
              disabled={busy}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-describedby={`${id}-manual`}
              className={oneDriveField}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && !busy) props.onCancel();
              }}
            />
          </label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <button type="submit" disabled={busy} className={oneDrivePrimary}>
              {t('sync.onedrive.finish')}
            </button>
            {props.signInLink && !busy ? (
              <a href={props.signInLink} target="_blank" rel="noopener noreferrer" className={oneDriveSecondary}>
                <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0" />
                {t('sync.onedrive.openAuth')}
              </a>
            ) : (
              <button type="button" disabled={busy} onClick={props.onReopen} className={oneDriveSecondary}>
                <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0" />
                {t('sync.onedrive.openAuth')}
              </button>
            )}
            <button type="button" disabled={busy} onClick={props.onCancel} className={oneDriveSecondary}>
              {t('sync.onedrive.cancel')}
            </button>
          </div>
        </>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <button type="submit" disabled={busy || ready} className={ready ? oneDriveSecondary : oneDrivePrimary}>
            <Link2 aria-hidden="true" className="h-4 w-4 shrink-0" />
            {expired ? t('sync.onedrive.reconnect') : t('sync.onedrive.connect')}
          </button>
          <button type="button" disabled={busy || !ready} onClick={props.onUpload} className={ready ? oneDrivePrimary : oneDriveSecondary}>
            <CloudUpload aria-hidden="true" className="h-4 w-4 shrink-0" />
            {t('sync.onedrive.upload')}
          </button>
          <button type="button" disabled={busy || !ready} onClick={props.onRestore} className={oneDriveSecondary}>
            <CloudDownload aria-hidden="true" className="h-4 w-4 shrink-0" />
            {t('sync.onedrive.restore')}
          </button>
          <button
            type="button"
            disabled={busy || (!connected && !expired)}
            onClick={props.onDisconnect}
            className={`${oneDriveButton} border border-[var(--divider)] text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]`}
          >
            <Unlink aria-hidden="true" className="h-4 w-4 shrink-0" />
            {t('sync.onedrive.disconnect')}
          </button>
        </div>
      )}
    </form>
  );
}

type OneDriveStatus = 'disconnected' | 'connected' | 'connecting' | 'syncing' | 'expired';
type OneDriveNotice = 'connected' | 'disconnected' | 'uploaded' | 'restored';

function OneDriveBadge({ status }: { status: OneDriveStatus }) {
  const { t } = useI18n();
  const busy = status === 'connecting' || status === 'syncing';
  const tone = busy
    ? 'bg-[var(--accent-container)] text-[var(--accent-on-container)]'
    : status === 'expired'
      ? 'bg-[var(--sem-warn-bg)] text-[var(--sem-warn-fg)]'
      : status === 'connected'
        ? 'bg-[var(--sem-success-bg)] text-[var(--sem-success-fg)]'
        : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]';
  return (
    <span
      role="status"
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium ${tone}`}
    >
      {busy && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-spin" />}
      {t(`sync.onedrive.status.${status}`)}
    </span>
  );
}

interface OneDriveSummaryProps {
  expiresAt?: number;
  uploadedAt?: number;
  restoredAt?: number;
  size?: number;
  error?: string | null;
  notice?: OneDriveNotice | null;
  missingDocs?: number;
}

function OneDriveSummary({
  expiresAt, uploadedAt, restoredAt, size, error, notice, missingDocs,
}: OneDriveSummaryProps) {
  const { t, locale } = useI18n();
  const date = (time?: number) => time ? formatLocaleDate(time, locale) : t('sync.onedrive.never');
  const rows = [
    [t('sync.onedrive.lastUpload'), date(uploadedAt)],
    [t('sync.onedrive.lastRestore'), date(restoredAt)],
    [t('sync.onedrive.size'), size ? formatSizeLabel(size / 1024) : t('sync.onedrive.never')],
  ];
  if (expiresAt) rows.unshift([t('sync.onedrive.expiresAt'), date(expiresAt)]);
  // Unknown errors can contain private URLs. Only localized messages may be displayed.
  const key = `sync.onedrive.error.${error}`;
  const errorKey = Object.prototype.hasOwnProperty.call(LOCALE_DICTIONARIES[locale], key)
    ? key as TranslationKey : 'sync.onedrive.error.failed';
  return (
    <>
      <dl className="space-y-1 rounded-xl bg-[var(--surface-hover)] p-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-2 break-words">
            <dt>{label}</dt>
            <dd className="font-medium tabular-nums text-[var(--text-primary)]">{value}</dd>
          </div>
        ))}
      </dl>
      {error && (
        <p role="alert" className="rounded-xl bg-[var(--sem-danger-bg)] px-3 py-2.5 text-xs leading-relaxed text-[var(--sem-danger-fg)]">
          {t(errorKey)}
          {expiresAt && needsRefresh(expiresAt) && (error === 'network' || error === 'retry') && (
            <span className="block">{t('sync.onedrive.refreshHint')}</span>
          )}
        </p>
      )}
      {notice && (!error || error === 'summary') && (
        <div role="status" className="space-y-1.5 text-xs leading-relaxed">
          <p className="rounded-xl bg-[var(--sem-success-bg)] px-3 py-2.5 text-[var(--sem-success-fg)]">
            {t(`sync.onedrive.${notice}`)}
          </p>
          {notice === 'restored' && Boolean(missingDocs) && (
            <p className="rounded-xl bg-[var(--sem-warn-bg)] px-3 py-2.5 text-[var(--sem-warn-fg)]">
              {t('sync.onedrive.missingDocs')} <strong>{missingDocs}</strong>
            </p>
          )}
        </div>
      )}
    </>
  );
}

function OneDriveRestoreDialog({ size, books, onCancel, onConfirm }: {
  size: number;
  books: string[];
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  const title = useId();
  const detail = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const [approved, setApproved] = useState(false);
  useEffect(() => registerBackHandler(() => {
    // More keeps hidden subpages mounted. Let the visible page handle Back.
    if (!cancel.current?.getClientRects().length) return false;
    onCancel();
    return true;
  }), [onCancel]);
  useEffect(() => {
    if (!cancel.current?.getClientRects().length) return;
    const previous = document.activeElement;
    cancel.current.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  return (
    <div
      className="folio-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(event) => { if (event.target === event.currentTarget) onCancel(); }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onCancel();
        if (event.key === 'Tab') {
          event.preventDefault();
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input:enabled, button:enabled'));
          const index = controls.indexOf(event.target as HTMLElement);
          controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
        }
      }}
    >
      <div
        role="dialog" aria-modal="true" aria-labelledby={title} aria-describedby={detail}
        className="folio-glass w-full max-w-md break-words rounded-2xl bg-[var(--surface-container)] p-5 shadow-2xl"
      >
        <h3 id={title} className="text-base font-semibold text-[var(--text-primary)]">
          {t('sync.onedrive.confirmTitle')}
        </h3>
        <p id={detail} className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
          {t('sync.onedrive.confirmDetail')}
        </p>
        <p className="mt-2 text-xs text-[var(--text-secondary)]">
          {t('sync.onedrive.size')} <strong>{formatSizeLabel(size / 1024)}</strong>
        </p>
        {books.length > 0 && (
          <div className="mt-3 rounded-xl bg-[var(--sem-warn-bg)] p-3 text-xs leading-relaxed text-[var(--sem-warn-fg)]">
            <label className="flex min-h-11 items-start gap-2">
              <input
                type="checkbox" className="mt-0.5 h-4 w-4 shrink-0"
                checked={approved} onChange={(event) => setApproved(event.target.checked)}
              />
              {t('sync.onedrive.replaceBooks', { count: books.length })}
            </label>
            <ul className="mt-1 max-h-24 list-disc overflow-auto pl-5">
              {books.map((book, index) => <li key={index}>{book}</li>)}
            </ul>
          </div>
        )}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button
            type="button" ref={cancel} onClick={onCancel}
            className="min-h-11 rounded-xl border border-[var(--divider)] px-3.5 py-2 text-sm text-[var(--text-primary)]"
          >
            {t('sync.onedrive.cancel')}
          </button>
          <button
            type="button" disabled={books.length > 0 && !approved} onClick={onConfirm}
            className="min-h-11 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-sm font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            {t('sync.onedrive.confirmRestore')}
          </button>
        </div>
      </div>
    </div>
  );
}
