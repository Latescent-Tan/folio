import { type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Cloud, CloudDownload, CloudUpload, ExternalLink, Link2, Loader2, Unlink } from 'lucide-react';
import { formatLocaleDate, LOCALE_DICTIONARIES, useI18n, type TranslationKey } from '../../i18n';
import { registerBackHandler } from '../../platform/backHandler';
import { formatSizeLabel } from '../../services/backup/zipBackupService';
import { createCloudRestoreGuard } from '../../services/snapshots/restoreGuard';
import { notifyDataRestored } from '../../services/snapshots/snapshotService';
import type { ParsedSyncBundle } from '../../services/sync/types';
import type { NotebookReplacement } from './onedriveClient';
import {
  ONEDRIVE_SESSION_KEY, clearSession, closePopup, createAuthorization, createConnectedSession,
  externalSignIn, launchOneDrive, sameConnection,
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
function loadTransfers(signal: AbortSignal): Promise<typeof import('./onedriveClient')> {
  requireNetwork();
  if (signal.aborted) return Promise.reject(new Error('cancelled'));
  // An import itself cannot be cancelled. Release the UI lock immediately if
  // the user stops waiting, and never resume a transfer from a late chunk.
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); };
    const cancel = () => { stop(); reject(new Error('cancelled')); };
    const failed = () => { stop(); reject(new Error('chunk')); };
    const timer = window.setTimeout(failed, 30_000);
    signal.addEventListener('abort', cancel);
    void import('./onedriveClient').then((module) => { stop(); resolve(module); }, failed);
  });
}

const READER_LOCK = 'folio:onedrive:reader';
const hasReader = () => Boolean(document.querySelector('[data-tab-panel="pdf"] .folio-editor'));

function readerLocks() {
  try { return navigator.locks; } catch { return undefined; }
}

// Older WebViews without Web Locks can still ask responsive, same-origin windows.
// Do not persist a lease (a crashed tab could otherwise block restores indefinitely).
function readerPulse(value: 'check' | 'busy') {
  try {
    localStorage.setItem(READER_LOCK, value);
    localStorage.removeItem(READER_LOCK);
    return true;
  } catch { return false; }
}

function checkLegacyReaders(signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (clear: boolean) => {
      window.clearTimeout(timer);
      window.removeEventListener('storage', receive);
      signal.removeEventListener('abort', cancel);
      resolve(clear);
    };
    const cancel = () => finish(false);
    const receive = (event: StorageEvent) => {
      if (event.key === READER_LOCK && event.newValue === 'busy') cancel();
    };
    const timer = window.setTimeout(() => finish(true), 400);
    window.addEventListener('storage', receive);
    signal.addEventListener('abort', cancel);
    if (signal.aborted || !readerPulse('check')) cancel();
  });
}

// The sync route may never mount in the window that is reading. Start once at
// module load. Once App mounts, observe only tab/shelf transitions, never ink.
function watchReaders() {
  window.addEventListener('storage', (event) => {
    if (event.key === READER_LOCK && event.newValue === 'check' && hasReader()) readerPulse('busy');
  });
  const root = document.getElementById('root');
  const locks = readerLocks();
  if (!locks || !root) return;
  let release: (() => void) | undefined;
  const update = () => {
    const main = root.querySelector('main');
    const panel = main?.querySelector('[data-tab-panel="pdf"]');
    observer.disconnect();
    observer.observe(root, { childList: true, subtree: !main });
    if (main) observer.observe(main, { childList: true });
    if (panel) observer.observe(panel, { childList: true });
    if (panel?.firstElementChild) observer.observe(panel.firstElementChild, { childList: true });
    if (!hasReader()) {
      release?.();
      release = undefined;
    } else if (!release) {
      const held = new Promise<void>((resolve) => { release = resolve; });
      void locks.request(READER_LOCK, { mode: 'shared' }, () => held).catch(() => {
        // Storage-restricted contexts can refuse a lock. Never interrupt the reader.
      });
    }
  };
  const observer = new MutationObserver(update);
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) {
      observer.disconnect();
      release?.();
    }
  });
  update();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') watchReaders();

async function ensureReadersClosed(signal: AbortSignal): Promise<void> {
  if (signal.aborted || hasReader()) throw new Error('closeReader');
  const locks = readerLocks();
  const probe = () => locks
    ? locks.request(READER_LOCK, { ifAvailable: true }, Boolean)
      .catch(() => checkLegacyReaders(signal))
    : checkLegacyReaders(signal);
  let clear = await probe();
  if (locks && !clear && !signal.aborted) {
    // A closed tab can retain its lock for one more browser task. Retry only
    // once and still require an actual grant, never a timeout, to proceed.
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    clear = await probe();
  }
  if (!clear || signal.aborted || hasReader()) throw new Error('closeReader');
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
  const [skippedDocs, setSkippedDocs] = useState(0);
  const [popupClosed, setPopupClosed] = useState(false);
  const [retryAfter, setRetryAfter] = useState<number>();
  const [reauthorize, setReauthorize] = useState(false);
  const restoreButton = useRef<HTMLButtonElement>(null);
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
    setPopupClosed(false);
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
    setReauthorize(false);
    setSkippedDocs(0);
    nextRefresh.current = 0;
    accept(other);
  }, [accept, cancelAuth]);

  useEffect(() => {
    function changed(event: StorageEvent) {
      if (event.key !== null && event.key !== ONEDRIVE_SESSION_KEY) return;
      const other = readSession();
      if (sameConnection(current.current, other)) {
        const rotated = !sessionMatches(current.current, other);
        if (other.clientId) accept(rotated ? other : { ...other, tokens: current.current.tokens });
        if (rotated) {
          nextRefresh.current = other.refreshAfter ?? 0;
          setReauthorize(false);
        }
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

  // An explicit sign-in owns a session. A token rotation inside it must not
  // discard a pending preview, a transfer or the user's attachment preference.
  const perform = useCallback(async (kind: Operation, task: (signal: AbortSignal) => Promise<void>) => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = { kind, controller };
    setBusy(kind);
    setError(null);
    setRetryAfter(undefined);
    if (kind !== 'refresh') setNotice(null);
    try {
      await task(controller.signal);
    } catch (reason) {
      if (controller.signal.aborted) return;
      let code = reason instanceof Error ? reason.message : 'failed';
      if (reason instanceof Error) {
        if (['NotFoundError', 'NotReadableError'].includes(reason.name)) code = 'unreadableFile';
        if (['QuotaExceededError', 'DatabaseClosedError'].includes(reason.name)) code = 'storage';
        if ('retryAfterSeconds' in reason && typeof reason.retryAfterSeconds === 'number') {
          setRetryAfter(reason.retryAfterSeconds);
        }
      }
      const latest = readSession();
      if (!sameConnection(current.current, latest)) {
        switchSession(latest);
        if (code === 'storage' || latest.expired) setError(code === 'storage' ? code : 'expired');
        return;
      }
      // Only the refresh owner can invalidate a grant. A cancelled sign-in,
      // gateway error or refusal of a Graph request must not erase a valid RT.
      if (latest.tokens && !sessionMatches(current.current, latest)) accept(latest);
      if (code === 'expired' && (kind === 'download' || kind === 'upload')) setReauthorize(true);
      setError(code || 'failed');
    } finally {
      if (operation.current?.controller === controller) {
        operation.current = null;
        setBusy(null);
      }
    }
  }, [accept, switchSession]);

  const authorized = useCallback(async (signal: AbortSignal, rejected?: OneDriveSession) => {
    requireNetwork();
    const owner = rejected ?? current.current;
    if (signal.aborted || !owner.tokens || !sameConnection(owner)) throw new Error('expired');
    if (needsRefresh(owner.tokens.expiresAt)) nextRefresh.current = Date.now() + 60_000;
    const next = await refreshSession(owner, signal, Boolean(rejected));
    if (signal.aborted || !next.tokens || !sameConnection(next)) throw new Error('expired');
    if (!sessionMatches(current.current, next)) accept(next);
    return { ...next, tokens: next.tokens };
  }, [accept]);

  // Only a definitive Graph 401 can trigger a single replay. Never retry a PUT
  // after a network failure, as the server may already have committed it.
  async function withGraph<T>(signal: AbortSignal, send: (token: string) => Promise<T>) {
    const first = await authorized(signal);
    try {
      return await send(first.tokens.accessToken);
    } catch (reason) {
      if (signal.aborted || !(reason instanceof Error) || reason.message !== 'expired') throw reason;
      const fresh = await authorized(signal, first);
      return send(fresh.tokens.accessToken);
    }
  }

  useEffect(() => {
    const expires = session.tokens?.expiresAt;
    if (!expires) return;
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
      const ready = Math.max(nextRefresh.current, session.refreshAfter ?? 0);
      if (ready > Date.now()) return schedule(ready - Date.now());
      if (operation.current) return schedule(5_000);
      void perform('refresh', async (signal) => { await authorized(signal); })
        .then(() => schedule(60_000));
    }
    function wake() {
      if (document.visibilityState === 'visible') schedule(1_000);
    }
    schedule(Math.max(0, tokens.expiresAt - Date.now() - 59_999));
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', check);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', check);
    };
  }, [authorized, pending, perform, preview, session.tokens, session.refreshAfter]);

  function finish(auth: PendingAuthorization, input: string, manual: boolean) {
    if (activeAuth.current !== auth) return;
    void perform('connect', async (signal) => {
      requireNetwork();
      const owner = current.current;
      try {
        const grant = takeAuthorizationCode(auth, input, manual);
        cancelAuth();
        const tokens = await requestTokens(auth.clientId, grant, signal);
        if (signal.aborted || !sameConnection(owner)) throw new Error('expired');
        const next = createConnectedSession(auth.clientId, tokens);
        saveSession(next);
        nextRefresh.current = 0;
        if (owner.clientId) setIncludeOriginals(false);
        setReauthorize(false);
        accept(next);
        setNotice('connected');
      } catch (reason) {
        if (!signal.aborted && reason instanceof Error) {
          if (['denied', 'expired'].includes(reason.message)) cancelAuth();
          if (!auth.verifier && ['network', 'retry'].includes(reason.message)) throw new Error('restartAuth');
        }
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
        setPopupClosed(false);
        const stop = await launchOneDrive(auth.url, popup, (url) => finish(auth, url, false), () => {
          if (activeAuth.current === auth) setPopupClosed(true);
        });
        if (signal.aborted || activeAuth.current !== auth) stop();
        else stopListening.current = stop;
      } catch (reason) {
        closePopup(popup);
        if (externalSignIn() && reason instanceof Error && reason.message === 'popup') throw new Error('external');
        throw reason;
      }
    });
  }

  function disconnect() {
    try {
      const latest = readSession();
      if (!sameConnection(current.current, latest)) {
        switchSession(latest);
        return;
      }
      clearSession();
      switchSession({ clientId: '' });
      setNotice('disconnected');
    } catch {
      setError('storage');
    }
  }

  function record(kind: 'uploaded' | 'restored', size: number, signal: AbortSignal) {
    const latest = readSession();
    if (signal.aborted) return;
    if (!sameConnection(current.current, latest)) {
      switchSession(latest);
      return;
    }
    setNotice(kind);
    const key = kind === 'uploaded' ? 'uploadedAt' : 'restoredAt';
    const next = { ...latest, size, [key]: Date.now() };
    accept(next);
    try { saveSession(next); } catch { setError('summary'); }
  }

  function upload() {
    void perform('upload', async (signal) => {
      const { buildOneDriveBackup, putBackup } = await loadTransfers(signal);
      const blob = await buildOneDriveBackup(includeOriginals, signal);
      await withGraph(signal, (token) => putBackup(token, blob, signal));
      record('uploaded', blob.size, signal);
    });
  }

  function download() {
    void perform('download', async (signal) => {
      const { getBackup, prepareOneDriveRestore, notebookReplacements } = await loadTransfers(signal);
      const owner = current.current;
      const blob = await withGraph(signal, (token) => getBackup(token, signal));
      const bundle = await prepareOneDriveRestore(blob, signal);
      if (signal.aborted || !root.current?.getClientRects().length) return;
      if (bundle.data.pdfDocuments.length) await ensureReadersClosed(signal);
      const replacements = await notebookReplacements(bundle, undefined, signal);
      // More is kept mounted behind other pages. Never open a modal over local notes.
      if (!signal.aborted && sameConnection(owner) && root.current?.getClientRects().length) {
        setPreview({ bundle, size: blob.size, owner, replacements });
      }
    });
  }

  function cancelTransfer() {
    const task = operation.current;
    if (!task || (task.kind !== 'upload' && task.kind !== 'download')) return;
    task.controller.abort();
    setError('cancelled');
  }

  const closePreview = useCallback(() => {
    setPreview(null);
    window.requestAnimationFrame(() => {
      if (restoreButton.current?.getClientRects().length) restoreButton.current.focus();
    });
  }, []);

  function confirmRestore(selected: ReadonlySet<string>) {
    if (!preview) return;
    void perform('merge', async (signal) => {
      setPreview(null);
      const { applyOneDriveRestore, verifyOneDriveRestoreReady } = await import('./onedriveClient');
      const confirmed = new Map<string, NotebookReplacement>();
      const skipped = new Set<string>();
      for (const [uuid, choice] of preview.replacements) {
        if (selected.has(uuid) && choice.canReplace) confirmed.set(uuid, choice);
        else skipped.add(uuid);
      }
      const isCurrent = () => sameConnection(preview.owner);
      if (preview.bundle.data.pdfDocuments.some((doc) => !skipped.has(doc.uuid))) await ensureReadersClosed(signal);
      if (signal.aborted || !isCurrent()) throw new Error('expired');
      // Verify conflicts and cancellation before creating a pre-restore snapshot,
      // and create the snapshot outside applyOneDriveRestore's outer rw transaction.
      await verifyOneDriveRestoreReady(preview.bundle, undefined, confirmed, {
        skipped, signal, isCurrent,
      });
      const cloudGuard = createCloudRestoreGuard();
      try {
        await cloudGuard.ensureProtectedOnce();
      } catch {
        throw new Error('snapshotFailed');
      }
      if (signal.aborted || !isCurrent()) throw new Error('cancelled');
      const result = await applyOneDriveRestore(preview.bundle, undefined, confirmed, {
        skipped, signal, isCurrent, checkReaders: () => ensureReadersClosed(signal),
      });
      notifyDataRestored('cloud_sync');
      onDataChanged();
      setMissingDocs(result.missingBlobDocs);
      setSkippedDocs(result.skippedDocs);
      record('restored', preview.size, signal);
    });
  }

  const expired = Boolean(reauthorize || session.expired || (session.tokens && session.tokens.expiresAt <= now));
  const status: OneDriveStatus = (pending && !popupClosed) || busy === 'connect' ? 'connecting'
    : busy === 'refresh' ? 'refreshing' : busy ? 'syncing' : expired ? 'expired' : session.tokens ? 'connected' : 'disconnected';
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
        clientId={clientId} redirectUri={oneDriveRedirectUri()} restoreButton={restoreButton}
        popupClosed={popupClosed}
        connected={Boolean(session.tokens)} expired={expired}
        pending={Boolean(pending)} busy={Boolean(busy || preview)}
        signInLink={error === 'popup' ? pending?.url : undefined}
        includeOriginals={includeOriginals} onIncludeOriginalsChange={setIncludeOriginals}
        onClientIdChange={(value) => { setClientId(value); setError(null); setNotice(null); }}
        onConnect={() => connect()} onReopen={() => { if (pending) connect(pending); }}
        onFinish={(input) => { if (pending) finish(pending, input, true); }}
        onCancel={cancelAuth} onUpload={upload} onRestore={download} onDisconnect={disconnect}
      />
      {(busy === 'upload' || busy === 'download') && (
        <button type="button" className={oneDriveSecondary} onClick={cancelTransfer}>
          {t('sync.onedrive.cancelTransfer')}
        </button>
      )}
      <OneDriveSummary
        expiresAt={session.tokens?.expiresAt} uploadedAt={session.uploadedAt}
        restoredAt={session.restoredAt} size={session.size} missingDocs={missingDocs}
        error={error} notice={notice} skippedDocs={skippedDocs} retryAfter={retryAfter}
      />
      {preview && (
        <OneDriveRestoreDialog
          size={preview.size} onCancel={closePreview} onConfirm={confirmRestore}
          books={preview.replacements}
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
  popupClosed: boolean;
  restoreButton: RefObject<HTMLButtonElement>;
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
      {!pending && props.includeOriginals && (
        <p className="leading-relaxed">{t('sync.onedrive.largeUpload')}</p>
      )}
      {pending ? (
        <>
          <p id={`${id}-manual`} className="leading-relaxed">
            {t(externalSignIn() ? 'sync.onedrive.externalHint' : props.popupClosed
              ? 'sync.onedrive.popupClosed' : 'sync.onedrive.manualHint')}
            {' '}{t('sync.onedrive.pendingHint')}
          </p>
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
          <button type="button" ref={props.restoreButton} disabled={busy || !ready} onClick={props.onRestore} className={oneDriveSecondary}>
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

type OneDriveStatus = 'disconnected' | 'connected' | 'connecting' | 'refreshing' | 'syncing' | 'expired';
type OneDriveNotice = 'connected' | 'disconnected' | 'uploaded' | 'restored';

function OneDriveBadge({ status }: { status: OneDriveStatus }) {
  const { t } = useI18n();
  const busy = status === 'connecting' || status === 'syncing' || status === 'refreshing';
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
  skippedDocs: number;
  retryAfter?: number;
}

function OneDriveSummary({
  expiresAt, uploadedAt, restoredAt, size, error, notice, missingDocs, skippedDocs, retryAfter,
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
          {retryAfter && <span className="block">{t('sync.onedrive.retryAfter', { seconds: retryAfter })}</span>}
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
          {notice === 'restored' && skippedDocs > 0 && (
            <p className="rounded-xl bg-[var(--sem-warn-bg)] px-3 py-2.5 text-[var(--sem-warn-fg)]">
              {t('sync.onedrive.skippedDocs', { count: skippedDocs })}
            </p>
          )}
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

const SKIP_KEYS = {
  missing: 'sync.onedrive.skipMissing',
  template: 'sync.onedrive.skipTemplate',
  deleted: 'sync.onedrive.skipDeleted',
  protected: 'sync.onedrive.skipProtected',
} as const;

function OneDriveRestoreDialog({ size, books, onCancel, onConfirm }: {
  size: number;
  books: ReadonlyMap<string, NotebookReplacement>;
  onCancel: () => void;
  onConfirm: (selected: ReadonlySet<string>) => void;
}) {
  const { t } = useI18n();
  const title = useId();
  const detail = useId();
  const overlay = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [decisions, setDecisions] = useState(new Map<string, boolean>());
  const undecided = Array.from(books).some(([id, book]) => book.canReplace && !decisions.has(id));
  function choose(id: string, replace: boolean, active: boolean) {
    setDecisions((previous) => {
      const next = new Map(previous);
      if (active) next.delete(id);
      else next.set(id, replace);
      return next;
    });
  }
  useEffect(() => registerBackHandler(() => {
    if (!cancel.current?.getClientRects().length) return false;
    onCancel();
    return true;
  }), [onCancel]);
  useEffect(() => {
    if (!overlay.current?.getClientRects().length) return;
    const blocked: Element[] = [];
    // Keep the dialog in its own panel and preserve any pre-existing inert state.
    for (let node: HTMLElement | null = overlay.current; node && node !== document.body; node = node.parentElement) {
      for (const sibling of Array.from(node.parentElement?.children ?? [])) {
        if (sibling !== node && !sibling.hasAttribute('inert')) {
          sibling.setAttribute('inert', '');
          blocked.push(sibling);
        }
      }
    }
    cancel.current?.focus({ preventScroll: true });
    return () => { for (const sibling of blocked) sibling.removeAttribute('inert'); };
  }, []);
  return (
    <div
      ref={overlay}
      className="folio-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(event) => { if (event.target === event.currentTarget) onCancel(); }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); onCancel(); }
        if (event.key === 'Tab') {
          event.preventDefault();
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input:enabled, button:enabled'));
          const index = controls.indexOf(event.target as HTMLElement);
          const step = event.shiftKey ? -1 : 1;
          const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0) :
            (index + step + controls.length) % controls.length;
          controls[next]?.focus();
        }
      }}
    >
      <div
        role="dialog" aria-modal="true" aria-labelledby={title} aria-describedby={detail} tabIndex={-1}
        className="folio-glass flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden break-words rounded-2xl bg-[var(--surface-container)] shadow-2xl"
      >
        <div className="min-h-0 overflow-y-auto bg-[var(--surface-container)] p-5 pb-3">
          <h3 id={title} className="text-base font-semibold text-[var(--text-primary)]">
            {t('sync.onedrive.confirmTitle')}
          </h3>
          <p id={detail} className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
            {t('sync.onedrive.confirmDetail')}
          </p>
          <p className="mt-2 text-xs text-[var(--text-secondary)]">
            {t('sync.onedrive.size')} <strong>{formatSizeLabel(size / 1024)}</strong>
          </p>
          {books.size > 0 && (
            <div className="mt-3 space-y-2 text-xs leading-relaxed">
              <p>{t('sync.onedrive.replaceBooks', { count: books.size })}</p>
              {Array.from(books, ([id, book], index) => {
                const choice = decisions.get(id);
                const label = `${title}-doc-${index}`;
                return (
                  <div key={id} role="group" aria-labelledby={label} className="space-y-2 rounded-xl bg-[var(--surface-hover)] p-3">
                    <strong id={label} className="block break-all text-sm text-[var(--text-primary)]">{book.title}</strong>
                    {book.reason === 'replace' || book.reason === 'remove' ? (
                      <>
                        <button type="button" aria-pressed={choice === false}
                          onClick={() => choose(id, false, choice === false)}
                          className={choice === false ? oneDrivePrimary : oneDriveSecondary}>
                          {t('sync.onedrive.keepOne')}
                        </button>
                        <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg bg-[var(--sem-warn-bg)] p-2 text-[var(--sem-warn-fg)]">
                          <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={choice === true}
                            onChange={() => choose(id, true, choice === true)} />
                          {t(book.reason === 'remove' ? 'sync.onedrive.removeOne' : 'sync.onedrive.replaceOne')}
                        </label>
                      </>
                    ) : (
                      <span className="block text-[var(--text-secondary)]">{t(SKIP_KEYS[book.reason])}</span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-[var(--divider)] bg-[var(--surface-container)] px-5 py-3">
          <button type="button" ref={cancel} onClick={onCancel} className={oneDriveSecondary}>
            {t('sync.onedrive.cancel')}
          </button>
          <button type="button" disabled={undecided} className={oneDrivePrimary}
            onClick={() => onConfirm(new Set([...decisions].filter(([, replace]) => replace).map(([id]) => id)))}>
            {t('sync.onedrive.confirmRestore')}
          </button>
        </div>
      </div>
    </div>
  );
}
