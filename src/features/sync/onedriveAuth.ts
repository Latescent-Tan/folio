import { Capacitor } from '@capacitor/core';
import Dexie from 'dexie';
import { openExternalUrl } from '../../config/appMeta';

function pkceBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomPkceValue(): string {
  try {
    return pkceBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  } catch {
    throw new Error('crypto');
  }
}

export async function pkceChallenge(verifier: string): Promise<string> {
  if (
    (typeof window !== 'undefined' && !window.isSecureContext) ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
  ) {
    throw new Error('crypto');
  }
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return pkceBase64Url(new Uint8Array(digest));
  } catch {
    throw new Error('crypto');
  }
}

export async function createPkce(): Promise<{ verifier: string; challenge: string; state: string }> {
  // RFC 7636 §4.1. Keep the public state independent of the private verifier.
  const verifier = randomPkceValue();
  const state = randomPkceValue();
  return { verifier, challenge: await pkceChallenge(verifier), state };
}

/** Only an explicit paste can omit state. Code redemption still requires the pending PKCE verifier. */
export function parseOneDriveCallback(
  input: string,
  pending: { state: string; redirectUri: string },
  allowBareCode: boolean,
): string {
  const invalid = new Error('invalidCallback');
  const value = typeof input === 'string' ? input.trim() : '';
  if (!isToken(value) || value.includes('\\') || !pending?.state || !pending.redirectUri) {
    throw invalid;
  }
  // Compare the exact redirect before parsing. URL normalization can hide extra path segments.
  const separator = value.search(/[?#]/);
  if (separator < 0 && allowBareCode === true) {
    // An opaque code can contain +, / and =. Decode once, preserving literal plus
    // signs. Never reinterpret a pasted URL or parameter list as a bare code.
    let code: string;
    try { code = decodeURIComponent(value); } catch { throw invalid; }
    if (!isToken(code) || /[?#\\&]/.test(code) || /^(?:[a-z][\w+.-]*:|\/\/|(?:code|state|error)=)/i.test(code)) {
      throw invalid;
    }
    return code;
  }
  const target = value.slice(0, separator);
  const response = value.slice(separator + 1);
  if (separator < 0 || target !== pending.redirectUri || /[?#]|%(?![a-f\d]{2})/i.test(response)) {
    throw invalid;
  }
  const params = new URLSearchParams(response);
  const states = params.getAll('state');
  const codes = params.getAll('code');
  const errors = params.getAll('error');
  if (states.length !== 1 || states[0] !== pending.state || codes.length + errors.length !== 1) {
    throw invalid;
  }
  if (errors.length) {
    if (errors[0] === 'access_denied') throw new Error('denied');
    if (errors[0] === 'temporarily_unavailable' || errors[0] === 'server_error') throw new Error('retry');
    throw invalid;
  }
  if (!isToken(codes[0])) throw invalid;
  return codes[0];
}

const ONEDRIVE_TOKEN_ENDPOINT = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const ONEDRIVE_SCOPES = 'Files.ReadWrite.AppFolder offline_access';

export type OneDriveTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

export function needsRefresh(expiresAt: number, now = Date.now()): boolean {
  return !Number.isFinite(expiresAt) || expiresAt - now < 60_000;
}

function tokenError(status: number, error: unknown): string {
  if (status === 408 || status === 429 || status >= 500) return 'retry';
  if ((status === 400 || status === 401) && error === 'invalid_grant') return 'expired';
  if (status === 403 || error === 'access_denied' || error === 'invalid_scope') return 'denied';
  if (error === 'invalid_client' || error === 'unauthorized_client') return 'invalidClient';
  // A malformed gateway response cannot tell us that a refresh token is invalid.
  return 'retry';
}

// Treat Microsoft tokens as opaque. Reject blank values and control characters before storage.
function isToken(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]+$/.test(value);
}

export async function requestTokens(
  clientId: string,
  grant: { code: string; verifier: string; redirectUri: string } | { refreshToken: string },
  signal?: AbortSignal,
): Promise<OneDriveTokens> {
  if (!clientId.trim()) throw new Error('invalidClient');
  if (signal?.aborted) throw new Error('network');
  const form = new URLSearchParams({ client_id: clientId.trim(), scope: ONEDRIVE_SCOPES });
  if ('code' in grant) {
    if (!grant.code || !grant.verifier || !grant.redirectUri) throw new Error('expired');
    form.set('grant_type', 'authorization_code');
    form.set('code', grant.code);
    form.set('code_verifier', grant.verifier);
    form.set('redirect_uri', grant.redirectUri);
  } else {
    if (!isToken(grant.refreshToken)) throw new Error('expired');
    form.set('grant_type', 'refresh_token');
    form.set('refresh_token', grant.refreshToken);
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort);
  const timer = setTimeout(abort, 30_000);
  const startedAt = Date.now();
  let response: Response;
  let data: Record<string, unknown> | null;
  try {
    response = await fetch(ONEDRIVE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    data = await response.json().catch((error: unknown) => {
      if (error instanceof SyntaxError) return null;
      throw error;
    });
    if (controller.signal.aborted) throw new Error('network');
  } catch {
    // Never expose raw network or provider messages, which can include grant details.
    throw new Error('network');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }

  if (!response.ok || data?.error) throw new Error(tokenError(response.status, data?.error));
  if (
    !data || !isToken(data.access_token) ||
    (data.token_type !== undefined && (typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer')) ||
    typeof data.expires_in !== 'number' || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0
  ) {
    throw new Error('retry');
  }
  const expiresAt = startedAt + data.expires_in * 1000;
  if (!Number.isFinite(new Date(expiresAt).getTime()) || ('code' in grant && expiresAt <= Date.now())) {
    throw new Error('retry');
  }
  const refreshToken = data.refresh_token === undefined && 'refreshToken' in grant
    ? grant.refreshToken
    : data.refresh_token;
  if (!isToken(refreshToken)) throw new Error('code' in grant ? 'offlineAccess' : 'retry');
  return { accessToken: data.access_token, refreshToken, expiresAt };
}

// Keep credentials outside appSettings, which is read by the legacy JSON exporter.
export const ONEDRIVE_SESSION_KEY = 'folio.onedrive.session.v1';

export interface OneDriveSession {
  clientId: string;
  connectionId?: string;
  generation?: number;
  tokens?: OneDriveTokens;
  refreshAfter?: number;
  expired?: boolean;
  uploadedAt?: number;
  restoredAt?: number;
  size?: number;
}

// Two accounts can sign in with the same application ID. A fresh sign-in
// replaces consent and transfer history, while token rotation preserves them.
export function createConnectedSession(clientId: string, tokens: OneDriveTokens): OneDriveSession {
  return { clientId, connectionId: randomPkceValue(), tokens };
}

function validSessionTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
}

function cleanSession(value: OneDriveSession): OneDriveSession {
  const clientId = typeof value?.clientId === 'string' ? value.clientId.trim() : '';
  if (!clientId) return { clientId: '' };

  const session: OneDriveSession = { clientId };
  if (validSessionTime(value.uploadedAt)) session.uploadedAt = value.uploadedAt;
  if (validSessionTime(value.restoredAt)) session.restoredAt = value.restoredAt;
  if (typeof value.size === 'number' && Number.isSafeInteger(value.size) && value.size >= 0) {
    session.size = value.size;
  }
  if (typeof value.expired === 'boolean') session.expired = value.expired;
  if (!session.expired && value.tokens) {
    const { accessToken, refreshToken, expiresAt } = value.tokens;
    if (
      isToken(accessToken) && isToken(refreshToken) &&
      validSessionTime(expiresAt)
    ) {
      session.tokens = { accessToken, refreshToken, expiresAt };
      if (isToken(value.connectionId)) session.connectionId = value.connectionId;
      if (typeof value.generation === 'number' && Number.isSafeInteger(value.generation) && value.generation > 0) {
        session.generation = value.generation;
      }
      if (validSessionTime(value.refreshAfter) && value.refreshAfter <= Date.now() + 60_000) {
        session.refreshAfter = value.refreshAfter;
      }
    } else {
      session.expired = true;
    }
  }
  return session;
}

export function readSession(): OneDriveSession {
  try {
    const stored = localStorage.getItem(ONEDRIVE_SESSION_KEY);
    if (stored) {
      const session = cleanSession(JSON.parse(stored));
      if (session.tokens && !session.connectionId) {
        // Upgrade pre-ID sessions before the first rotation. Recheck storage
        // for a concurrent disconnect or new sign-in.
        try {
          const upgraded = { ...session, connectionId: 'legacy:' + randomPkceValue() };
          if (localStorage.getItem(ONEDRIVE_SESSION_KEY) === stored) saveSession(upgraded);
        } catch { /* Read-only storage keeps the original credentials usable. */ }
        const latest = localStorage.getItem(ONEDRIVE_SESSION_KEY);
        if (latest !== stored) return cleanSession(JSON.parse(latest ?? 'null'));
      }
      return session;
    }
  } catch {
    // Disabled storage or corrupt data must not block local notes.
  }
  return { clientId: '' };
}

export function saveSession(session: OneDriveSession): void {
  try {
    const clean = cleanSession(session);
    if (session.tokens && session.expired !== true && !clean.tokens) throw new Error('storage');
    localStorage.setItem(ONEDRIVE_SESSION_KEY, JSON.stringify(clean));
  } catch {
    throw new Error('storage');
  }
}

export function clearSession(): void {
  try {
    localStorage.removeItem(ONEDRIVE_SESSION_KEY);
  } catch {
    throw new Error('storage');
  }
}

const ONEDRIVE_AUTHORIZE_ENDPOINT = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const ONE_DRIVE_STATE = /^od-[A-Za-z0-9_-]{43}$/;
let desktopRedirect: string | undefined;

export function externalSignIn(): boolean {
  return Boolean(window.folioDesktop?.isElectron || window.location.protocol === 'folio:' ||
    /Electron\//i.test(window.navigator.userAgent) || Capacitor.isNativePlatform());
}

export function oneDriveRedirectUri(): string {
  // An external browser cannot navigate to the packaged app's private origin.
  if (window.location.protocol === 'folio:') {
    // Entra matches localhost by path, ignoring the port. Keep one stable
    // registration hint for this window and avoid relying on privileged port 80.
    if (!desktopRedirect) {
      try {
        const port = 49_152 + (crypto.getRandomValues(new Uint16Array(1))[0] % 16_384);
        desktopRedirect = `http://localhost:${port}/folio-onedrive`;
      } catch {
        // The sign-in action itself reports missing Web Crypto.
        return 'http://localhost/folio-onedrive';
      }
    }
    return desktopRedirect;
  }
  return externalSignIn() ? 'http://localhost/folio-onedrive' : window.location.origin + window.location.pathname;
}

export function closePopup(popup: Window | null) {
  try {
    if (popup && !popup.closed &&
        (popup.location.href === 'about:blank' || popup.location.origin === window.location.origin)) {
      popup.close();
    }
  } catch { /* Never navigate or close an isolated, cross-origin login tab. */ }
}

// Call inside the click handler, before awaiting Web Crypto, to retain Safari user activation.
export function reserveAuthWindow(): Window | null {
  if (externalSignIn()) return null;
  let popup: Window | null = null;
  try {
    popup = window.open('about:blank', '_blank');
    if (popup) popup.opener = null;
    return popup;
  } catch {
    closePopup(popup);
    return null;
  }
}

function callbackChannel(state: string) {
  try { return new BroadcastChannel('folio:onedrive:' + state); } catch { return null; }
}

// A provider's Cross-Origin-Opener-Policy can sever the handle to the popup.
// Relay only this flow's fragment, even before More is mounted. Leave it available
// for manual paste unless the initiating tab confirms receipt on the private channel.
function relayOneDriveFragment() {
  if (typeof window === 'undefined' || !window.location?.hash) return;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const state = params.get('state');
  if (!state || !ONE_DRIVE_STATE.test(state) || !(params.has('code') || params.has('error'))) return;
  const href = window.location.href;
  const channel = callbackChannel(state);
  function clearFragment() {
    window.clearTimeout(timer);
    window.removeEventListener('pagehide', clearFragment);
    channel?.close();
    if (window.location.href === href) {
      try { window.history.replaceState(null, '', href.split('#')[0]); } catch { /* Restricted history. */ }
    }
  }
  const timer = window.setTimeout(clearFragment, 30_000);
  window.addEventListener('pagehide', clearFragment);
  if (!channel) return;
  channel.onmessage = ({ data }) => {
    if (data !== 'received' || window.location.href !== href) return;
    clearFragment();
    closePopup(window);
  };
  try { channel.postMessage(href); } catch { channel.close(); }
}
relayOneDriveFragment();

function matchesAuthorization(raw: string, state: string, redirectUri: string): boolean {
  try {
    parseOneDriveCallback(raw, { state, redirectUri }, false);
    return true;
  } catch (error) {
    // Relay provider errors only after the callback's state and URI have been verified.
    return error instanceof Error && (error.message === 'denied' || error.message === 'retry');
  }
}

// A host with a loopback receiver can return the OAuth fragment to the same
// app page without a reload or a new preload API. Otherwise manual paste remains available.
function listenForDesktopReturn(state: string, redirectUri: string, receive: (url: string) => void) {
  const base = window.location.href.split('#')[0];
  const waiting = '#onedrive=' + state + '&port=' + new URL(redirectUri).port;
  // A packaged host can observe same-page navigation. This contains only
  // public request parameters, never the verifier or any token.
  try { window.history.replaceState(null, '', base + waiting); } catch { /* Manual paste is independent. */ }
  const stop = () => {
    window.removeEventListener('hashchange', changed);
    if (window.location.hash === waiting) {
      try { window.history.replaceState(null, '', base); } catch { /* Restricted history. */ }
    }
  };
  function changed() {
    const fragment = window.location.hash;
    if (new URLSearchParams(fragment.slice(1)).get('state') !== state) return;
    const raw = redirectUri + fragment;
    if (!matchesAuthorization(raw, state, redirectUri)) return;
    stop();
    try { window.history.replaceState(null, '', base); } catch { /* Restricted history. */ }
    receive(raw);
  }
  window.addEventListener('hashchange', changed);
  return stop;
}

export async function launchOneDrive(
  url: string,
  popup: Window | null,
  onCallback: (url: string) => void,
  onClosed?: () => void,
): Promise<() => void> {
  const params = new URLSearchParams(url.slice(ONEDRIVE_AUTHORIZE_ENDPOINT.length + 1));
  const state = params.get('state');
  const redirectUri = oneDriveRedirectUri();
  if (!url.startsWith(ONEDRIVE_AUTHORIZE_ENDPOINT + '?') || !state || !ONE_DRIVE_STATE.test(state) ||
      params.get('response_mode') !== 'fragment' || params.get('redirect_uri') !== redirectUri) {
    closePopup(popup);
    throw new Error('invalidCallback');
  }
  try {
    if (externalSignIn()) {
      const desktop = window.location.protocol === 'folio:';
      const stop = desktop ? listenForDesktopReturn(state, redirectUri, onCallback) : () => {};
      try {
        if (window.folioDesktop?.openExternal) await window.folioDesktop.openExternal(url);
        else await openExternalUrl(url);
        return stop;
      } catch {
        stop();
        throw new Error('popup');
      }
    }
    if (!popup || popup.closed) throw new Error('popup');
    popup.location.replace(url);
  } catch {
    closePopup(popup);
    throw new Error('popup');
  }

  const channel = callbackChannel(state);
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    window.clearInterval(poll);
    window.clearTimeout(timeout);
    channel?.close();
    closePopup(popup);
  };
  const receive = (raw: unknown) => {
    if (stopped || typeof raw !== 'string' || !raw.startsWith(redirectUri + '#')) return;
    if (!matchesAuthorization(raw, state, redirectUri)) return;
    try { channel?.postMessage('received'); } catch { /* Polling still works. */ }
    try {
      if (popup.location.href === raw) popup.history.replaceState(null, '', redirectUri);
    } catch { /* An isolated popup clears its own fragment on receipt. */ }
    stop();
    onCallback(raw);
  };
  if (channel) channel.onmessage = ({ data }) => receive(data);
  const poll = window.setInterval(() => {
    if (stopped) return;
    if (popup.closed) {
      // COOP isolation also reports closed. Stop polling the lost handle but
      // leave the state-bound channel available for a real return.
      window.clearInterval(poll);
      if (!channel) stop();
      onClosed?.();
      return;
    }
    let raw: string;
    try { raw = popup.location.href; } catch { return; } // Still on Microsoft's origin.
    receive(raw);
  }, 500);
  const timeout = window.setTimeout(stop, 10 * 60_000);
  return stop;
}

export interface PendingAuthorization {
  clientId: string;
  redirectUri: string;
  state: string;
  verifier: string;
  url: string;
  deadline: number;
}

export function validateClientId(input: string): string {
  const id = input.trim();
  if (!id) throw new Error('missingClient');
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) throw new Error('invalidClient');
  return id;
}

export async function createAuthorization(input: string, redirectUri = oneDriveRedirectUri()): Promise<PendingAuthorization> {
  const clientId = validateClientId(input);
  const { challenge, verifier, state: nonce } = await createPkce();
  const state = 'od-' + nonce;
  // Folio's Google OAuth handler owns the query string on startup. Keep the
  // one-time code in the fragment so neither it nor the HTTP server sees it.
  const query = new URLSearchParams({
    client_id: clientId, scope: ONEDRIVE_SCOPES, response_type: 'code',
    response_mode: 'fragment', redirect_uri: redirectUri, state,
    code_challenge: challenge, code_challenge_method: 'S256',
  });
  const url = ONEDRIVE_AUTHORIZE_ENDPOINT + '?' + query.toString();
  return { clientId, redirectUri, state, verifier, url, deadline: Date.now() + 10 * 60_000 };
}

// Keep the verifier only in the initiating window. Consume a valid response before
// starting the request so a manual paste and a popup cannot redeem it concurrently.
export function takeAuthorizationCode(
  pending: PendingAuthorization, input: string, manual: boolean,
): { code: string; verifier: string; redirectUri: string } {
  if (Date.now() >= pending.deadline || !pending.verifier) throw new Error('expired');
  const code = parseOneDriveCallback(input, pending, manual);
  const { verifier, redirectUri } = pending;
  pending.verifier = '';
  return { code, verifier, redirectUri };
}

export function sessionMatches(expected: OneDriveSession, actual = readSession()): boolean {
  return actual.clientId === expected.clientId && actual.connectionId === expected.connectionId &&
    actual.generation === expected.generation &&
    actual.expired === expected.expired &&
    actual.tokens?.accessToken === expected.tokens?.accessToken &&
    actual.tokens?.expiresAt === expected.tokens?.expiresAt &&
    actual.tokens?.refreshToken === expected.tokens?.refreshToken;
}

/** A transfer or preview belongs to a connection, not to a specific access token. */
export function sameConnection(expected: OneDriveSession, actual = readSession()): boolean {
  if (!expected.connectionId || !actual.connectionId || !expected.tokens || !actual.tokens ||
      expected.expired || actual.expired) {
    return sessionMatches(expected, actual);
  }
  return expected.clientId === actual.clientId && expected.connectionId === actual.connectionId;
}

const REFRESH_LOCK = 'folio:onedrive:refresh';
const LEASE_MS = 45_000; // Longer than the token request's 30-second timeout.
type RefreshLease = {
  name: string;
  owner: string;
  until: number;
  consumed?: { connection: string; generation: number };
};
type RefreshTask = (lease: RefreshLease, stillOwns: () => Promise<boolean>) => Promise<OneDriveSession>;

async function withRefreshLock(
  signal: AbortSignal,
  run: RefreshTask,
): Promise<OneDriveSession> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    const waiting = new AbortController();
    const cancel = () => waiting.abort();
    const timer = setTimeout(cancel, LEASE_MS);
    signal.addEventListener('abort', cancel);
    try {
      return await navigator.locks.request(REFRESH_LOCK, { signal: waiting.signal }, () => {
        clearTimeout(timer);
        return withRefreshLease(signal, run);
      });
    } catch (error) {
      if (waiting.signal.aborted) throw new Error(signal.aborted ? 'network' : 'retry');
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  return withRefreshLease(signal, run);
}

// The lock queue and localStorage changes are delivered independently by
// different browser processes. Use one atomic receipt for both Web Locks and
// older WebViews. It contains no tokens, client ID or user data.
async function withRefreshLease(signal: AbortSignal, run: RefreshTask): Promise<OneDriveSession> {
  const owner = randomPkceValue();
  const lease: RefreshLease = { name: REFRESH_LOCK, owner, until: 0 };
  const db = new Dexie('folio.onedrive.locks');
  db.version(1).stores({ leases: 'name' });
  const leases = db.table<RefreshLease, string>('leases');
  const deadline = Date.now() + LEASE_MS;
  let acquired = false;
  try {
    while (!acquired) {
      if (signal.aborted) throw new Error('network');
      if (Date.now() >= deadline) throw new Error('retry');
      acquired = await db.transaction('rw', leases, async () => {
        const current = await leases.get(REFRESH_LOCK);
        const now = Date.now();
        if (current && current.until > now && current.until <= now + LEASE_MS) return false;
        lease.until = now + LEASE_MS;
        lease.consumed = current?.consumed;
        await leases.put(lease);
        return true;
      }).catch(() => { throw new Error('storage'); });
      if (!acquired) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return await run(lease, async () => {
      const active = await leases.get(REFRESH_LOCK);
      return active?.owner === owner && active.until > Date.now();
    });
  } finally {
    if (acquired) {
      await db.transaction('rw', leases, async () => {
        if ((await leases.get(REFRESH_LOCK))?.owner !== owner) return;
        if (lease.consumed) await leases.put({ ...lease, owner: '', until: 0 });
        else await leases.delete(REFRESH_LOCK);
      }).catch(() => { /* A failed release expires without touching a successor. */ });
    }
    db.close();
  }
}

export async function refreshSession(
  session: OneDriveSession, signal: AbortSignal, force = false,
): Promise<OneDriveSession> {
  // A pre-upgrade caller may still hold the exact legacy record that readSession
  // just migrated. Adopt its ID only when every original credential matches.
  if (!session.connectionId && session.tokens) {
    const migrated = readSession();
    if (migrated.connectionId?.startsWith('legacy:') &&
        sessionMatches({ ...session, connectionId: migrated.connectionId }, migrated)) {
      session = migrated;
    }
  }

  function currentSession() {
    if (signal.aborted) throw new Error('network');
    const latest = readSession();
    if (!latest.tokens || !sameConnection(session, latest)) throw new Error('expired');
    if (latest.refreshAfter && latest.refreshAfter > Date.now()) throw new Error('retry');
    return { ...latest, tokens: latest.tokens };
  }

  const initial = currentSession();
  if (!force && !needsRefresh(initial.tokens.expiresAt)) return initial;
  return withRefreshLock(signal, async (lease, stillOwnsLease) => {
    // A previous waiter may already have rotated the credentials, including
    // when Graph rejected the old access token before its nominal expiry.
    let active = currentSession();
    // A peer can acquire the lock before the previous tab's storage mutation is
    // visible. Wait only for that consumed grant. Never retry it on timeout.
    const previous = lease.consumed;
    for (let i = 0; previous && previous.connection === active.connectionId &&
        previous.generation >= (active.generation ?? 0); i++) {
      if (i >= 30) throw new Error('retry');
      await new Promise((resolve) => setTimeout(resolve, 50));
      active = currentSession();
    }
    if (!needsRefresh(active.tokens.expiresAt) && (!force || !sessionMatches(session, active))) return active;
    if (!active.connectionId) throw new Error('storage');
    const consumed = { connection: active.connectionId, generation: active.generation ?? 0 };
    let result: OneDriveTokens | Error;
    try {
      result = await requestTokens(active.clientId, { refreshToken: active.tokens.refreshToken }, signal);
    } catch (error) {
      result = error instanceof Error ? error : new Error('network');
    }

    const ownsLease = await stillOwnsLease();
    const latest = currentSession();
    if (!sessionMatches(active, latest)) {
      if (needsRefresh(latest.tokens.expiresAt)) throw new Error('retry');
      return latest;
    }
    if (!ownsLease) throw new Error('retry');
    if (result instanceof Error) {
      if (result.message === 'expired') {
        saveSession({ ...latest, tokens: undefined, expired: true });
        lease.consumed = consumed;
      }
      throw result;
    }

    // Persist an already-rotated refresh token even when its access token is
    // too short for a transfer. Share the cooldown across tabs and reloads.
    const now = Date.now();
    const refreshAfter = result.expiresAt - now <= 60_000 ? now + 60_000 : undefined;
    const updated = { ...latest, tokens: result, refreshAfter, generation: consumed.generation + 1 };
    saveSession(updated);
    lease.consumed = consumed;
    if (refreshAfter) throw new Error('retry');
    return updated;
  });
}
