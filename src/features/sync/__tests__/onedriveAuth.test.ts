import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultSlotConfigs, db, makePageKey } from '../../../db/database';
import { ERROR_REASONS, type PdfDocumentRecord, type PdfPageAnnotationRecord, type StudyNote } from '../../../db/types';
import { buildBackupPayload } from '../../../services/backup/backupService';
import { collectParsedBundleFromDb } from '../../../services/sync/syncSerializer';
import { translate } from '../../../i18n';
import { OneDriveCard } from '../OneDriveCard';
import {
  clearSession, createAuthorization, createConnectedSession, createPkce, launchOneDrive, needsRefresh, oneDriveRedirectUri,
  parseOneDriveCallback, pkceChallenge,
  readSession, refreshSession, requestTokens, sameConnection, saveSession, sessionMatches, takeAuthorizationCode,
} from '../onedriveAuth';
import {
  applyOneDriveRestore, buildOneDriveBackup, getBackup, notebookReplacements, prepareOneDriveRestore, putBackup,
} from '../onedriveClient';

describe('OneDrive card initial states', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['none', 'connected', 'expired', 'broken storage'] as const)(
    'renders the real card and gates the four actions for %s without exposing grants', (mode) => {
      const clientId = crypto.randomUUID();
      const tokens = {
        accessToken: crypto.randomUUID(), refreshToken: crypto.randomUUID(), expiresAt: Date.now() + 3600_000,
      };
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      vi.stubGlobal('window', {
        location: { protocol: 'https:', origin: 'https://folio.example', pathname: '/app/' },
        navigator: { userAgent: 'Browser' },
      });
      vi.stubGlobal('localStorage', { getItem: () => {
        if (mode === 'broken storage') throw new Error('storage failed');
        if (mode === 'none') return null;
        return JSON.stringify(mode === 'expired' ? { clientId, expired: true } :
          { ...createConnectedSession(clientId, tokens), uploadedAt: Date.now(), size: 7000 });
      } });
      const rendered = renderToStaticMarkup(createElement(OneDriveCard, { onDataChanged: vi.fn() }));
      const buttons = [...rendered.matchAll(/<button\b([^>]*)>/g)].map((match) => match[1].includes('disabled=""'));
      const active = mode === 'connected';
      expect(buttons).toEqual([active, !active, !active, !active && mode !== 'expired']);
      const key = active ? 'connected' : mode === 'expired' ? 'expired' : 'disconnected';
      expect(rendered).toContain(translate(`sync.onedrive.status.${key}`));
      expect(rendered).toContain('https://folio.example/app/');
      expect(rendered).not.toContain(tokens.accessToken);
      expect(rendered).not.toContain(tokens.refreshToken);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe('OneDrive PKCE and token lifetime', () => {
  it('matches the public S256 test vector in RFC 7636 Appendix B', async () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(await pkceChallenge(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('creates independent URL-safe state and verifier values for each attempt', async () => {
    const first = await createPkce();
    const second = await createPkce();
    for (const { verifier, state, challenge } of [first, second]) {
      expect(verifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
      expect(state).toMatch(/^[A-Za-z0-9_-]{22,}$/);
      expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(challenge).toBe(await pkceChallenge(verifier));
      expect(state).not.toBe(challenge);
    }
    expect(new Set([first.verifier, first.state, second.verifier, second.state]).size).toBe(4);
  });

  it('stops authorization when secure randomness is unavailable', async () => {
    vi.stubGlobal('crypto', undefined);
    try {
      await expect(createPkce()).rejects.toThrow(/^crypto$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refreshes strictly below one minute, including expired or invalid timestamps', () => {
    const now = 1_800_000_000_000;
    expect(needsRefresh(now + 60_001, now)).toBe(false);
    expect(needsRefresh(now + 60_000, now)).toBe(false);
    expect(needsRefresh(now + 59_999, now)).toBe(true);
    expect(needsRefresh(now - 1, now)).toBe(true);
    expect(needsRefresh(Number.NaN, now)).toBe(true);
    expect(needsRefresh(Infinity, now)).toBe(true);
  });
});

describe('OneDrive callback binding', () => {
  const redirectUri = 'https://folio.example/app/';
  const pending = { state: 'current-request', redirectUri };
  const params = 'state=current-request&code=sample%2Bcode';

  it('binds a public SPA request to the current path, verifier, state and single use', async () => {
    const client = crypto.randomUUID();
    const auth = await createAuthorization(client, redirectUri);
    const url = new URL(auth.url);
    expect(url.origin + url.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: client, redirect_uri: redirectUri, scope: 'Files.ReadWrite.AppFolder offline_access',
      response_type: 'code', response_mode: 'fragment', state: auth.state,
      code_challenge_method: 'S256', code_challenge: await pkceChallenge(auth.verifier),
    });
    expect(auth.url).not.toContain(auth.verifier);
    const reply = redirectUri + '#code=sample&state=' + auth.state;
    const grant = { code: 'sample', verifier: auth.verifier, redirectUri };
    expect(takeAuthorizationCode(auth, reply, false)).toEqual(grant);
    expect(() => takeAuthorizationCode(auth, reply, false)).toThrow('expired');
    expect(() => takeAuthorizationCode(auth, 'sample', true)).toThrow('expired');
  });

  it('refuses stale grants and invalid client IDs without a token request', async () => {
    await expect(createAuthorization(' ', redirectUri)).rejects.toThrow('missingClient');
    await expect(createAuthorization('malformed', redirectUri)).rejects.toThrow('invalidClient');
    const auth = await createAuthorization(crypto.randomUUID(), redirectUri);
    auth.deadline = Date.now() - 1;
    expect(() => takeAuthorizationCode(auth, 'sample', true)).toThrow('expired');
  });

  it('uses the existing desktop bridge and accepts one matching same-page return only', async () => {
    const channel = new EventTarget();
    const openExternal = vi.fn(async () => {});
    const location = { protocol: 'folio:', href: 'folio://app/index.html', hash: '' };
    const replaceState = vi.fn();
    vi.stubGlobal('window', Object.assign(channel, {
      location, isSecureContext: true, history: { replaceState },
      folioDesktop: { isElectron: true, openExternal },
    }));
    try {
      const uri = oneDriveRedirectUri();
      expect(uri).toMatch(/^http:\/\/localhost:\d+\/folio-onedrive$/);
      const auth = await createAuthorization(crypto.randomUUID());
      const receive = vi.fn();
      const stop = await launchOneDrive(auth.url, null, receive);
      expect(openExternal).toHaveBeenCalledWith(auth.url);
      const reply = (state: string) => {
        location.hash = '#state=' + state + '&code=example';
        channel.dispatchEvent(new Event('hashchange'));
      };
      reply('unexpected');
      expect(receive).not.toHaveBeenCalled();
      reply(auth.state);
      reply(auth.state);
      expect(receive).toHaveBeenCalledTimes(1);
      expect(receive).toHaveBeenCalledWith(uri + location.hash);
      expect(replaceState).toHaveBeenCalledWith(null, '', location.href);
      stop();
      const cancel = await launchOneDrive(auth.url, null, receive);
      cancel();
      reply(auth.state);
      expect(receive).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('accepts the registered URL and decodes the returned code exactly once', () => {
    expect(parseOneDriveCallback(redirectUri + '#' + params, pending, false)).toBe('sample+code');
    expect(parseOneDriveCallback('  ' + redirectUri + '?' + params + '  ', pending, true)).toBe('sample+code');
  });

  it('limits bare codes to explicit manual input', () => {
    expect(parseOneDriveCallback('  sample.code  ', pending, true)).toBe('sample.code');
    expect(() => parseOneDriveCallback('sample.code', pending, false)).toThrow(/^invalidCallback$/);
  });

  it.each([
    'https://other.example/app/#' + params,
    'https://folio.example/#' + params,
    redirectUri + '#code=sample',
    redirectUri + '#state=previous-request&code=sample',
    redirectUri + '#' + params + '&state=current-request',
    redirectUri + '#' + params + '&code=another',
    redirectUri + '?' + params + '#state=current-request&code=another',
    redirectUri + '#' + params + '&error=access_denied',
    redirectUri + '#state=current-request&code=%0A',
  ])('rejects mismatched or ambiguous URLs even when pasted: %s', (input) => {
    expect(() => parseOneDriveCallback(input, pending, true)).toThrow(/^invalidCallback$/);
  });

  it('validates state before reporting denial and never forwards provider details', () => {
    const denial = redirectUri + '#error=access_denied&error_description=private&state=';
    expect(() => parseOneDriveCallback(denial + 'other', pending, false)).toThrow(/^invalidCallback$/);
    expect(() => parseOneDriveCallback(denial + pending.state, pending, false)).toThrow(/^denied$/);
  });
});

describe('OneDrive network boundaries', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const sent = (i = 0) => new Request(...fetchMock.mock.calls[i]);
  const clientId = crypto.randomUUID();
  const scope = 'Files.ReadWrite.AppFolder offline_access';
  const grant = { code: 'mock+code/=', verifier: 'v'.repeat(43), redirectUri: 'http://localhost/' };
  const tokens = { access_token: 'mock-access', expires_in: 3600, refresh_token: 'mock-next' };
  const name = 'folio-backup-latest.zip';
  const item = `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${name}`;
  const download = 'https://cdn.example.invalid/backup?signature=mock';
  // Transport checks the signature and length. Archive parsing has its own integration tests.
  const body = new Blob(['PK\x03\x04', new Uint8Array(28)], { type: 'application/zip' });
  const metadata = {
    name, size: body.size, file: { mimeType: body.type }, '@microsoft.graph.downloadUrl': download,
  };

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock.mockReset());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('redeems PKCE with a public client and the AppFolder scope only', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(tokens));
    const start = Date.now();
    const result = await requestTokens(clientId, grant);
    const req = sent();
    expect(req.url).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/token');
    expect(req.method).toBe('POST');
    expect(req.credentials).toBe('omit');
    expect(req.headers.has('Authorization')).toBe(false);
    expect(req.headers.get('Content-Type')).toContain('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(await req.text()))).toEqual({
      client_id: clientId, scope, grant_type: 'authorization_code', code: grant.code,
      code_verifier: grant.verifier, redirect_uri: grant.redirectUri,
    });
    expect(result.expiresAt).toBeGreaterThanOrEqual(start + tokens.expires_in * 1000);
    expect(result.expiresAt).toBeLessThanOrEqual(Date.now() + tokens.expires_in * 1000);
  });

  it('rotates refresh tokens and retains the latest when no replacement arrives', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(tokens))
      .mockResolvedValueOnce(Response.json({ ...tokens, refresh_token: undefined }));
    const first = await requestTokens(clientId, { refreshToken: 'mock-old' });
    expect(first.refreshToken).toBe(tokens.refresh_token);
    const next = await requestTokens(clientId, { refreshToken: first.refreshToken });
    expect(next.refreshToken).toBe(tokens.refresh_token);
    expect(Object.fromEntries(new URLSearchParams(await sent(1).text()))).toEqual({
      client_id: clientId, scope, grant_type: 'refresh_token', refresh_token: tokens.refresh_token,
    });
  });

  it('recognizes a short replacement without discarding its new refresh grant', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...tokens, expires_in: 40 }))
      .mockResolvedValueOnce(Response.json({ ...tokens, expires_in: 60 }));
    const first = await requestTokens(clientId, grant);
    expect(needsRefresh(first.expiresAt)).toBe(true);
    const next = await requestTokens(clientId, { refreshToken: first.refreshToken });
    expect(next.expiresAt - Date.now()).toBeLessThanOrEqual(60_000);
    expect(next.refreshToken).toBe(tokens.refresh_token);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('cannot resurrect a session disconnected by another tab while refreshing', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key),
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
    const session = createConnectedSession(clientId, {
      accessToken: crypto.randomUUID(), refreshToken: crypto.randomUUID(), expiresAt: Date.now() - 1,
    });
    saveSession(session);
    expect(readSession()).toEqual(session);
    expect(sessionMatches(session, { ...session, size: 100 })).toBe(true);
    fetchMock.mockResolvedValueOnce(Response.json(tokens));
    const result = refreshSession(session, new AbortController().signal);
    clearSession();
    await expect(result).rejects.toThrow('expired');
    expect(readSession()).toEqual({ clientId: '' });
    expect(sessionMatches(session)).toBe(false);
    expect(store.size).toBe(0);
  });

  it('keeps disabled or corrupt storage from blocking the rest of the app', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => '{corrupt',
      setItem: () => { throw new Error('private'); },
      removeItem: () => { throw new Error('private'); },
    });
    expect(readSession()).toEqual({ clientId: '' });
    expect(() => saveSession({ clientId })).toThrow(/^storage$/);
    expect(() => clearSession()).toThrow(/^storage$/);
  });

  function expectGraphRead(index: number, url: string) {
    const request = sent(index);
    expect(request.url).toBe(url);
    expect(request.method).toBe('GET');
    expect(request.headers.get('Authorization')).toBe(`Bearer ${tokens.access_token}`);
    expect(request.redirect).toBe('error');
    expect(request.credentials).toBe('omit');
    expect(request.cache).toBe('no-store');
  }

  it.each([401, 403, 302])('recovers from a signed URL HTTP %i using only the fixed Graph item', async (status) => {
    fetchMock.mockResolvedValueOnce(Response.json(metadata))
      .mockResolvedValueOnce(new Response(null, { status, headers: { Location: 'https://other.example.invalid/' } }))
      .mockResolvedValueOnce(new Response(body));
    expect(await (await getBackup(tokens.access_token)).arrayBuffer()).toEqual(await body.arrayBuffer());
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sent(1).url).toBe(download);
    expect(sent(1).headers.has('Authorization')).toBe(false);
    expect(sent(1).credentials).toBe('omit');
    expect(sent(1).redirect).toBe('error');
    expect(sent(1).referrerPolicy).toBe('no-referrer');
    expectGraphRead(2, `${item}:/content`);
  });

  it.each([null, undefined])('uses Graph directly when the signed link is %s', async (link) => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...metadata, '@microsoft.graph.downloadUrl': link }))
      .mockResolvedValueOnce(new Response(body));
    expect(await (await getBackup(tokens.access_token)).arrayBuffer()).toEqual(await body.arrayBuffer());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expectGraphRead(1, `${item}:/content`);
  });

  it.each([
    [401, 'expired'], [403, 'downloadPolicy'], [302, 'downloadPolicy'],
  ] as const)('classifies authenticated fallback HTTP %i without following redirects or looping', async (status, message) => {
    fetchMock.mockResolvedValueOnce(Response.json(metadata))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status, headers: { Location: download } }));
    await expect(getBackup(tokens.access_token)).rejects.toMatchObject({ message });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expectGraphRead(2, `${item}:/content`);
  });

  it('reports tenant policy when the signed link was denied and fetch blocks the Graph redirect', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(metadata))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockRejectedValueOnce(new TypeError(download));
    await expect(getBackup(tokens.access_token)).rejects.toThrow(/^downloadPolicy$/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expectGraphRead(2, `${item}:/content`);
  });

  const streamItem = { ...metadata, id: 'file1', parentReference: { driveId: 'drive1' } };
  const stream = 'https://graph.microsoft.com/v1.0/drives/drive1/items/file1/contentStream';
  it.each([
    stream, 'https://graph.microsoft.com/v1.0/me/drive/items/file1/contentStream', `${item}:/contentStream`,
  ])('authenticates the exact Graph content stream %s', async (link) => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...streamItem, '@microsoft.graph.downloadUrl': link }))
      .mockResolvedValueOnce(new Response(body));
    expect(await (await getBackup(tokens.access_token)).arrayBuffer()).toEqual(await body.arrayBuffer());
    const fields = new URL(sent().url).searchParams.get('$select')?.split(',');
    expect(fields).toEqual(expect.arrayContaining(['id', 'parentReference', '@microsoft.graph.downloadUrl']));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expectGraphRead(1, link);
  });

  it.each([
    stream.replace('drive1', 'drive2'), stream.replace('file1', 'file2'),
    stream.replace('file1', 'file1%2Fother'), stream.replace('.com/', '.com:8443/'),
    stream + '?redirect=other', 'https://graph.microsoft.com/v1.0/me/messages',
  ])('rejects an unbound Graph link before issuing a request to %s', async (link) => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...streamItem, '@microsoft.graph.downloadUrl': link }));
    await expect(getBackup(tokens.access_token)).rejects.toThrow(/^invalidBackup$/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never sends a bearer to a similarly named external download host', async () => {
    const link = stream.replace('.com/', '.com.example.invalid/');
    fetchMock.mockResolvedValueOnce(Response.json({ ...streamItem, '@microsoft.graph.downloadUrl': link }))
      .mockResolvedValueOnce(new Response(body));
    await getBackup(tokens.access_token);
    expect(sent(1).url).toBe(link);
    expect(sent(1).headers.has('Authorization')).toBe(false);
    expect(sent(1).credentials).toBe('omit');
    expect(sent(1).redirect).toBe('error');
  });

  it('uses Electron only for the fixed Graph GET, never for a signed link or a failed PUT', async () => {
    const netRequest = vi.fn(async (options: { url: string; method: string; headers: HeadersInit }) => {
      expect(options.method).toBe('GET');
      return { ok: true, status: 200, statusText: 'OK', headers: {}, body: await body.arrayBuffer() };
    });
    vi.stubGlobal('window', { folioDesktop: { isElectron: true, netRequest } });
    fetchMock.mockResolvedValueOnce(Response.json(metadata)).mockRejectedValue(new TypeError(download));
    expect(await (await getBackup(tokens.access_token)).arrayBuffer()).toEqual(await body.arrayBuffer());
    expectGraphRead(2, `${item}:/content`);
    expect(netRequest).toHaveBeenCalledTimes(1);
    const request = netRequest.mock.calls[0][0];
    expect(request.url).toBe(`${item}:/content`);
    expect(request.method).toBe('GET');
    expect(new Headers(request.headers).get('Authorization')).toBe(`Bearer ${tokens.access_token}`);
    await expect(putBackup(tokens.access_token, body)).rejects.toThrow(/^network$/);
    expect(netRequest).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each([409, 423, 429, 503])('reports a retry delay for HTTP %i without replaying the upload', async (status) => {
    fetchMock.mockResolvedValueOnce(new Response(download, { status, headers: { 'Retry-After': '37' } }));
    await expect(putBackup(tokens.access_token, body)).rejects.toMatchObject({
      message: 'retry', retryAfterSeconds: 37,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('handles a Retry-After HTTP date and rounds a partial second up', async () => {
    const now = Date.UTC(2026, 11, 29, 12, 0, 0, 250);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      fetchMock.mockResolvedValueOnce(new Response(null, {
        status: 429, headers: { 'Retry-After': new Date(now + 9_750).toUTCString() },
      }));
      await expect(getBackup(tokens.access_token)).rejects.toMatchObject({
        message: 'retry', retryAfterSeconds: 10,
      });
    } finally {
      clock.mockRestore();
    }
  });

  it('reports malformed metadata JSON without exposing its contents or claiming the ZIP is corrupt', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"url":"' + download));
    await expect(getBackup(tokens.access_token)).rejects.toThrow(/^failed$/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a missing client locally and never surfaces grant details on failure', async () => {
    await expect(requestTokens(' ', grant)).rejects.toThrow(/^invalidClient$/);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(Response.json(
      { error: 'invalid_grant', error_description: grant.code }, { status: 400 },
    )).mockRejectedValueOnce(new TypeError(grant.code));
    await expect(requestTokens(clientId, { refreshToken: 'mock-old' })).rejects.toThrow(/^expired$/);
    await expect(requestTokens(clientId, grant)).rejects.toThrow(/^network$/);
  });

  it('never accepts an unusable token response as a successful connection', async () => {
    for (const invalid of [{ expires_in: 0 }, { access_token: ' ' }]) {
      fetchMock.mockResolvedValueOnce(Response.json({ ...tokens, ...invalid }));
      await expect(requestTokens(clientId, grant)).rejects.toThrow(/^retry$/);
    }
    fetchMock.mockResolvedValueOnce(Response.json({ ...tokens, refresh_token: undefined }));
    await expect(requestTokens(clientId, grant)).rejects.toThrow(/^offlineAccess$/);
  });

  it('uploads the ZIP to the fixed AppFolder item', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ name, size: body.size }, { status: 201 }));
    await putBackup(tokens.access_token, body);
    const req = sent();
    expect(req.url).toBe(`${item}:/content`);
    expect(req.method).toBe('PUT');
    expect(req.headers.get('Authorization')).toBe(`Bearer ${tokens.access_token}`);
    expect(await req.arrayBuffer()).toEqual(await body.arrayBuffer());
  });

  it('authenticates metadata only and sends no credentials to the temporary URL', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(metadata)).mockResolvedValueOnce(new Response(body));
    const result = await getBackup(tokens.access_token);
    expect(await result.arrayBuffer()).toEqual(await body.arrayBuffer());
    const info = sent();
    expect(info.method).toBe('GET');
    expect(info.url.split('?')[0]).toBe(item);
    expect(info.headers.get('Authorization')).toBe(`Bearer ${tokens.access_token}`);
    const file = sent(1);
    expect(file.url).toBe(download);
    expect(file.method).toBe('GET');
    expect(file.headers.has('Authorization')).toBe(false);
    expect(file.credentials).toBe('omit');
    expect(file.cache).toBe('no-store');
  });

  it.each([
    [401, 'expired'], [403, 'forbidden'], [404, 'missing'], [429, 'retry'], [503, 'retry'],
  ] as const)('maps Graph HTTP %i to %s without exposing provider messages', async (status, message) => {
    fetchMock.mockResolvedValueOnce(new Response(download, { status }));
    await expect(getBackup(tokens.access_token)).rejects.toMatchObject({ message });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not start canceled transfers or expose signed URLs on network failure', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(putBackup(tokens.access_token, body, controller.signal)).rejects.toThrow(/^network$/);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(Response.json(metadata)).mockRejectedValueOnce(new TypeError(download))
      .mockRejectedValueOnce(new TypeError('offline'));
    await expect(getBackup(tokens.access_token)).rejects.toThrow(/^network$/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sent(1).headers.has('Authorization')).toBe(false);
    expectGraphRead(2, item + ':/content');
  });

  it.each([
    [{ name: 'wrong.zip' }, 'invalidBackup'],
    [{ file: { mimeType: 'text/html' } }, 'invalidBackup'],
    [{ size: 0 }, 'invalidBackup'],
    [{ size: 250_000_001 }, 'tooLarge'],
    [{ '@microsoft.graph.downloadUrl': 'http://cdn.example.invalid/file' }, 'invalidBackup'],
  ] as const)('rejects invalid metadata %j before downloading', async (invalid, message) => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...metadata, ...invalid }));
    await expect(getBackup(tokens.access_token)).rejects.toMatchObject({ message });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('detects a truncated, oversized or disguised download even with no Content-Length', async () => {
    for (const invalid of [body.slice(0, -1), new Blob([body, 'x']), new Blob([new Uint8Array(body.size)])]) {
      fetchMock.mockResolvedValueOnce(Response.json(metadata)).mockResolvedValueOnce(new Response(invalid));
      await expect(getBackup(tokens.access_token)).rejects.toThrow(/^invalidBackup$/);
    }
  });
});

describe('OneDrive ZIP and IndexedDB', () => {
  beforeEach(async () => { await db.open(); });
  afterEach(async () => { await db.delete(); });

  const meta = { createdAt: 1000, updatedAt: 1000, syncStatus: 'local' } as const;
  const note: StudyNote = {
    ...meta, uuid: 'note-1', title: 'Limits', subject: 'Math',
    contentMarkdown: '**Continuity** at x = 0', tags: ['calculus'],
  };
  const document: PdfDocumentRecord = {
    ...meta, uuid: 'doc-1', title: 'Lecture', fileName: 'lecture.txt',
    docType: 'text', mimeType: 'text/plain', fileExtension: '.txt',
    pdfBlob: new Blob(['Lecture 1'], { type: 'text/plain' }), fileSizeKB: 1,
    pageCount: 1, lastOpenedPage: 1, marginExpansionEnabled: false, marginRatio: 0.35,
    layerVisibility: { base: true, lecture: true, review: true }, activeLayer: 'lecture',
  };

  it('keeps credentials out of the actual archive and preserves local settings on restore', async () => {
    const marker = `local-only-${Date.now()}`;
    const slot = { ...createDefaultSlotConfigs()[0], apiKey: marker };
    const settings = [
      { key: 'syncConfig', value: { googleDrive: { accessToken: marker }, webdav: { password: marker } } },
      { key: 's3SyncConfig', value: { secretAccessKey: marker } },
      { key: 'oneDriveSyncConfig', value: { refreshToken: marker } },
      { key: 'futureProvider', value: { refreshToken: marker } },
      { key: 'betaPenDiagnostics', value: true },
      { key: 'appTheme', value: 'dark' },
    ];
    const sourceRef = { module: 'manual' as const, refreshToken: marker };
    await db.slotConfigs.put(slot);
    await db.appSettings.bulkPut(settings);
    await db.notes.add({ ...note, sourceRef });

    const blob = await buildOneDriveBackup();
    const zip = await JSZip.loadAsync(blob);
    const manifest = await zip.file('manifest.json')!.async('string');
    const data = await zip.file('data/database.json')!.async('string');
    expect(manifest + data).not.toContain(marker);
    expect(JSON.parse(manifest)).toMatchObject({ includesApiKeys: false, sourceKind: 'cloud_sync' });
    expect(JSON.parse(data).safeAppSettings).toEqual([{ key: 'appTheme', value: 'dark' }]);
    expect((await db.notes.toArray())[0].sourceRef).toEqual(sourceRef);

    await db.notes.clear();
    const preview = await prepareOneDriveRestore(blob);
    expect(await db.notes.count()).toBe(0);
    await applyOneDriveRestore(preview);
    expect((await db.notes.toArray())[0]).toMatchObject(note);
    expect(await db.slotConfigs.get(slot.slotId)).toEqual(slot);
    expect(await db.appSettings.bulkGet(settings.map(({ key }) => key))).toEqual(settings);
  });

  it('also keeps both S3 and OneDrive settings out of legacy JSON and shared offline ZIP data', async () => {
    const marker = crypto.randomUUID();
    await db.slotConfigs.put({ ...createDefaultSlotConfigs()[0], apiKey: marker });
    await db.appSettings.bulkPut([
      { key: 's3SyncConfig', value: { accessKeyId: marker, secretAccessKey: marker } },
      { key: 'oneDriveSyncConfig', value: { accessToken: marker, refreshToken: marker } },
      { key: 'syncConfig', value: { googleDrive: { clientSecret: marker } } },
      { key: 'appLocale', value: 'fr' },
    ]);
    const legacy = await buildBackupPayload({ includeApiKeys: false, targetDb: db });
    const offline = await collectParsedBundleFromDb({ includeOriginalFiles: true, sourceKind: 'zip_backup' });
    expect(JSON.stringify([legacy, offline])).not.toContain(marker);
    expect(offline.data.safeAppSettings).toEqual([{ key: 'appLocale', value: 'fr' }]);
  });

  it('excludes original files by default and keeps available local originals on merge', async () => {
    await db.pdfDocuments.add({ ...document });
    const preview = await prepareOneDriveRestore(await buildOneDriveBackup());
    expect(preview.manifest.includesOriginalFiles).toBe(false);
    expect(Object.keys(preview.blobs)).toEqual([]);
    expect(preview.data.pdfDocuments[0]).toMatchObject({ hasBlob: false, missingOriginalBlob: true });
    await applyOneDriveRestore(preview);
    expect(await (await db.pdfDocuments.toArray())[0].pdfBlob.text()).toBe('Lecture 1');
  });

  it('round-trips the original file and pressure-sensitive strokes without replacing local-only notes', async () => {
    const ink: PdfPageAnnotationRecord = {
      pageKey: makePageKey(document.uuid, 1), docUuid: document.uuid, pageNumber: 1,
      updatedAt: 1000, syncStatus: 'local', tapes: [], elements: [],
      strokes: [{
        id: 'ink-1', layerId: 'lecture', brush: 'pencil', lineStyle: 'solid', color: '#102030',
        size: 2, opacity: 1, smoothing: 0.2, points: [[5, 7, 0.1], [8, 9, 0.8]], createdAt: 1000,
      }],
    };
    await db.pdfDocuments.add({ ...document });
    await db.pdfPageAnnotations.put(ink);
    const blob = await buildOneDriveBackup(true);
    await db.pdfDocuments.clear();
    await db.pdfPageAnnotations.clear();
    await db.notes.add({ ...note });
    const preview = await prepareOneDriveRestore(blob);
    expect(await db.pdfDocuments.count()).toBe(0);
    await applyOneDriveRestore(preview);
    const [restored] = await db.pdfDocuments.toArray();
    expect(await restored.pdfBlob.text()).toBe('Lecture 1');
    expect(await db.pdfPageAnnotations.get(ink.pageKey)).toEqual(ink);
    expect((await db.notes.toArray())[0]).toMatchObject(note);
  });

  it('respects edits and deletions made after the preview, including newer document bytes', async () => {
    const noteId = await db.notes.add({ ...note });
    const docId = await db.pdfDocuments.add({ ...document });
    const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
    await db.notes.update(noteId, { deletedAt: 2000 });
    await db.pdfDocuments.update(docId, { updatedAt: 2000, pdfBlob: new Blob(['Local revision']) });
    await applyOneDriveRestore(preview);
    expect((await db.notes.get(noteId))?.deletedAt).toBe(2000);
    expect(await (await db.pdfDocuments.get(docId))?.pdfBlob.text()).toBe('Local revision');
  });

  it('rejects truncated archives and missing originals before changing data', async () => {
    await db.pdfDocuments.add({ ...document });
    const blob = await buildOneDriveBackup(true);
    const zip = await JSZip.loadAsync(blob);
    zip.remove('blobs/doc-1.txt');
    const missing = await zip.generateAsync({ type: 'blob' });
    await expect(prepareOneDriveRestore(blob.slice(0, -12))).rejects.toThrow('invalidBackup');
    await expect(prepareOneDriveRestore(missing)).rejects.toThrow('invalidBackup');
    expect(await (await db.pdfDocuments.toArray())[0].pdfBlob.text()).toBe('Lecture 1');
  });

  it('will not attach new notebook page metadata to an older PDF with fewer pages', async () => {
    const id = await db.pdfDocuments.add({ ...document, notebookTemplate: 'lined', pageCount: 3 });
    const preview = await prepareOneDriveRestore(await buildOneDriveBackup(false));
    await db.pdfDocuments.update(id, { pageCount: 2, updatedAt: 900 });
    await expect(applyOneDriveRestore(preview)).rejects.toThrow('notebookConflict');
    expect((await db.pdfDocuments.get(id))?.pageCount).toBe(2);
  });

  it('retains legacy document identifiers without turning them into ZIP paths', async () => {
    const ids = ['imported-v2.4', 'old id', '../unsafe', '\u5386\u53f2', 'folio-document-1'];
    for (const uuid of ids) {
      await db.pdfDocuments.add({ ...document, uuid, pdfBlob: new Blob([uuid]) });
    }
    const blob = await buildOneDriveBackup(true);
    const archive = await JSZip.loadAsync(blob);
    const paths = Object.keys(archive.files).filter((key) => key.startsWith('blobs/') && key !== 'blobs/');
    expect(paths).toHaveLength(ids.length);
    for (const path of paths) expect(path).toMatch(/^blobs\/folio-document-\d+\.bin$/);
    const preview = await prepareOneDriveRestore(blob);
    await db.pdfDocuments.clear();
    await applyOneDriveRestore(preview);
    for (const uuid of ids) {
      const doc = await db.pdfDocuments.where('uuid').equals(uuid).first();
      expect(await doc?.pdfBlob.text()).toBe(uuid);
    }
  });

  it.each([2, 3])('detects shifted ink with %i final pages and replaces only confirmed page sets', async (count) => {
    const page = (number: number, id: string, updatedAt = 1000): PdfPageAnnotationRecord => ({
      pageKey: makePageKey(document.uuid, number), docUuid: document.uuid, pageNumber: number,
      updatedAt, syncStatus: 'local', tapes: [], elements: [],
      strokes: [{
        id, layerId: 'lecture', brush: 'pencil', lineStyle: 'solid', color: '#112233',
        size: 2, opacity: 1, smoothing: 0.2, points: [[1, 1, 0.5]], createdAt: 1000,
      }],
    });
    const book = { ...document, notebookTemplate: 'lined' as const };
    const id = await db.pdfDocuments.add({ ...book, pageCount: count, updatedAt: 3000 });
    const moved = page(2, 'third', 3000);
    await db.pdfPageAnnotations.put(moved);
    await db.pdfScratchpads.put(moved);
    const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
    await db.pdfDocuments.update(id, { pageCount: 3, updatedAt: 2000 });
    const before = [page(1, 'first'), page(3, 'third')];
    await db.pdfPageAnnotations.delete(moved.pageKey);
    await db.pdfScratchpads.delete(moved.pageKey);
    await db.pdfPageAnnotations.bulkPut(before);
    await db.pdfScratchpads.bulkPut(before);
    const approvals = await notebookReplacements(preview);
    expect(approvals.has(document.uuid)).toBe(true);
    await expect(applyOneDriveRestore(preview)).rejects.toThrow('notebookConflict');
    expect(await db.pdfPageAnnotations.toArray()).toEqual(before);
    await db.pdfScratchpads.update(before[1].pageKey, { updatedAt: 4000 });
    await expect(applyOneDriveRestore(preview, db, approvals)).rejects.toThrow('notebookConflict');
    expect(await db.pdfPageAnnotations.toArray()).toEqual(before);
    // Even when the highest timestamp on the device remains 2000, the
    // scratchpad changed since the preview and the previous consent is stale.
    await db.pdfScratchpads.update(before[1].pageKey, { updatedAt: 1100 });
    await expect(applyOneDriveRestore(preview, db, approvals)).rejects.toThrow('notebookConflict');
    const confirmed = await notebookReplacements(preview);
    await applyOneDriveRestore(preview, db, confirmed);
    expect(await db.pdfPageAnnotations.toArray()).toEqual([moved]);
    expect(await db.pdfScratchpads.toArray()).toEqual([moved]);
    expect((await db.pdfDocuments.get(id))?.pageCount).toBe(count);
  });

  it('detects replacement of a notebook with no surviving ink and the same page count', async () => {
    const id = await db.pdfDocuments.add({ ...document, notebookTemplate: 'lined', updatedAt: 3000 });
    const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
    await db.pdfDocuments.update(id, { updatedAt: 1000, pdfBlob: new Blob(['A previous notebook']) });
    const changes = await notebookReplacements(preview);
    expect(changes.has(document.uuid)).toBe(true);
    await expect(applyOneDriveRestore(preview)).rejects.toThrow('notebookConflict');
    expect(await (await db.pdfDocuments.get(id))?.pdfBlob.text()).toBe('A previous notebook');
  });

  it('compares same-length originals, lists the local title and keeps equal files on the normal merge path', async () => {
    const id = await db.pdfDocuments.add({ ...document, notebookTemplate: 'lined', updatedAt: 3000 });
    const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
    expect((await notebookReplacements(preview)).size).toBe(0);
    await db.pdfDocuments.update(id, { title: 'Local name', updatedAt: 1000, pdfBlob: new Blob(['Lecture 2']) });
    const approvals = await notebookReplacements(preview);
    expect(approvals.get(document.uuid)?.title).toBe('Local name');
    await expect(applyOneDriveRestore(preview)).rejects.toThrow('notebookConflict');
    await applyOneDriveRestore(preview, db, approvals);
    expect(await (await db.pdfDocuments.get(id))?.pdfBlob.text()).toBe('Lecture 1');
    expect((await notebookReplacements(preview)).size).toBe(0);
  });

  it('cannot bypass notebook consent by adding or removing the notebook template', async () => {
    const id = await db.pdfDocuments.add({ ...document });
    const ordinary = await prepareOneDriveRestore(await buildOneDriveBackup(true));
    await db.pdfDocuments.update(id, { notebookTemplate: 'lined' });
    expect((await notebookReplacements(ordinary)).get(document.uuid)).toMatchObject({
      canReplace: false, reason: 'template',
    });
    await expect(applyOneDriveRestore(ordinary)).rejects.toThrow('notebookConflict');
    const notebook = await prepareOneDriveRestore(await buildOneDriveBackup(true));
    await db.pdfDocuments.update(id, { notebookTemplate: undefined });
    expect((await notebookReplacements(notebook)).get(document.uuid)).toMatchObject({
      canReplace: false, reason: 'template',
    });
    await expect(applyOneDriveRestore(notebook)).rejects.toThrow('notebookConflict');
    expect((await db.pdfDocuments.get(id))?.notebookTemplate).toBeUndefined();
  });

  it('rejects invalid insight categories and remotely hosted note images', async () => {
    const archive = await JSZip.loadAsync(await buildOneDriveBackup());
    const manifest = JSON.parse(await archive.file('manifest.json')!.async('string'));
    const data = JSON.parse(await archive.file('data/database.json')!.async('string'));
    for (const [table, record] of [
      ['insightCards', { title: '', subject: '', summary: '', actionAdvice: '', relatedTags: [], refs: [], category: 'unknown' }],
      ['mistakes', {
        subject: '', analysisMarkdown: '', pitfall: '', personalNote: '', tags: [],
        errorReason: ERROR_REASONS[0], imageDataUrl: 'https://image.example.invalid/remote',
      }],
    ] as const) {
      archive.file('manifest.json', JSON.stringify({ ...manifest, counts: { ...manifest.counts, [table]: 1 } }));
      archive.file('data/database.json', JSON.stringify({ ...data, [table]: [{ ...meta, uuid: table, ...record }] }));
      const invalid = await archive.generateAsync({ type: 'blob' });
      await expect(prepareOneDriveRestore(invalid)).rejects.toThrow('invalidBackup');
    }
  });

  it('ignores settings injected by another device even when the local keys do not exist', async () => {
    const zip = await JSZip.loadAsync(await buildOneDriveBackup());
    const data = JSON.parse(await zip.file('data/database.json')!.async('string'));
    data.safeAppSettings = [
      { key: 'betaPenDiagnostics', value: true },
      { key: 'futureProvider', value: { accessToken: 'untrusted' } },
      { key: 'appTheme', value: { clientSecret: 'untrusted' } },
      { key: 'appLocale', value: 'fr' },
    ];
    zip.file('data/database.json', JSON.stringify(data));
    const preview = await prepareOneDriveRestore(await zip.generateAsync({ type: 'blob' }));
    await applyOneDriveRestore(preview);
    expect(await db.appSettings.toArray()).toEqual([{ key: 'appLocale', value: 'fr' }]);
  });

  it('rejects duplicate note IDs even if the manifest agrees with the row count', async () => {
    const zip = await JSZip.loadAsync(await buildOneDriveBackup());
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
    const data = JSON.parse(await zip.file('data/database.json')!.async('string'));
    manifest.counts.notes = 2;
    data.notes = [note, { ...note, contentMarkdown: 'Conflict' }];
    zip.file('manifest.json', JSON.stringify(manifest));
    zip.file('data/database.json', JSON.stringify(data));
    const invalid = await zip.generateAsync({ type: 'blob' });
    await expect(prepareOneDriveRestore(invalid)).rejects.toThrow('invalidBackup');
    expect(await db.notes.count()).toBe(0);
  });

  it('rolls back earlier tables if a later write fails during merge', async () => {
    await db.notes.add({ ...note });
    await db.pdfDocuments.add({ ...document });
    const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
    await db.notes.clear();
    await db.pdfDocuments.clear();
    let attempted = false;
    const failWrite = () => {
      attempted = true;
      throw new Error('write failed');
    };
    db.pdfDocuments.hook('creating', failWrite);
    try {
      await expect(applyOneDriveRestore(preview)).rejects.toThrow();
      expect(attempted).toBe(true);
      expect(await db.notes.count()).toBe(0);
      expect(await db.pdfDocuments.count()).toBe(0);
    } finally {
      db.pdfDocuments.hook('creating').unsubscribe(failWrite);
    }
  });

  it('checks the manifest CRC and expansion size even when both ZIP headers agree', async () => {
    const bytes = await (await buildOneDriveBackup()).arrayBuffer();
    // The serializer writes manifest.json first. ZIP32 stores the directory offset
    // six bytes from the end of an archive without a comment.
    const directory = new DataView(bytes).getUint32(bytes.byteLength - 6, true);
    const forged = (local: number, central: number, value: number) => {
      const copy = new DataView(bytes.slice(0));
      copy.setUint32(local, value, true);
      copy.setUint32(directory + central, value, true);
      return new Blob([copy]);
    };
    const crc = new DataView(bytes).getUint32(14, true);
    await expect(prepareOneDriveRestore(forged(14, 16, crc ^ 1))).rejects.toThrow('invalidBackup');
    await expect(prepareOneDriveRestore(forged(22, 24, 1))).rejects.toThrow('invalidBackup');
    await expect(prepareOneDriveRestore(forged(22, 24, 65_537))).rejects.toThrow('tooLarge');
  });

  it('excludes credentials in nested legacy properties and signed links, without altering study fields', async () => {
    const marker = crypto.randomUUID();
    const secretNames = [
      'privateKey', 'private_key', 'secretKey', 'secret_key', 'passphrase', 'bearer', 'sessionId',
      'authorizationCode', 'authCode', 'cookieHeader', 'signingKey', 'encryptionKey', 'session-key',
    ];
    const sourceRef = {
      module: 'manual' as const, key: 'keep', refId: 'normal-reference',
      downloadUrl: 'https://file.example.invalid/item?tempauth=' + marker,
      nested: {
        links: ['https://site.example.invalid/file?Sig=' + marker,
          'https://site.example.invalid/file?X-Amz-Signature=' + marker,
          'https://site.example.invalid/file?%61ccess_token=' + marker],
        ...Object.fromEntries(secretNames.map((key) => [key, marker])),
      },
    };
    const contentMarkdown = 'Practice with ?sig= and privateKey in a lesson.';
    await db.notes.put({ ...note, sourceRef, contentMarkdown });
    for (const include of [false, true]) {
      const archive = await JSZip.loadAsync(await buildOneDriveBackup(include));
      const text = await archive.file('data/database.json')!.async('string');
      expect(text).not.toContain(marker);
      expect(JSON.parse(text).notes[0]).toMatchObject({
        contentMarkdown, sourceRef: { key: 'keep', refId: 'normal-reference' },
      });
    }
    expect((await db.notes.toArray())[0].sourceRef).toEqual(sourceRef);
  });

  it('refuses damaged page references and contradictory attachment flags before changing local data', async () => {
    await db.pdfDocuments.add({ ...document });
    const zip = await JSZip.loadAsync(await buildOneDriveBackup(true));
    const raw = await zip.file('data/database.json')!.async('string');
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
    const conflict = JSON.parse(raw);
    conflict.pdfDocuments[0].missingOriginalBlob = true;
    zip.file('data/database.json', JSON.stringify(conflict));
    await expect(prepareOneDriveRestore(await zip.generateAsync({ type: 'blob' }))).rejects.toThrow('invalidBackup');
    for (const deletedAt of [null, 0, '3000']) {
      const data = JSON.parse(raw);
      data.pdfScratchpads = [{
        docUuid: document.uuid, pageKey: makePageKey(document.uuid, 5000), pageNumber: 5000,
        strokes: [], updatedAt: 1000, deletedAt,
      }];
      manifest.counts.pdfScratchpads = 1;
      zip.file('manifest.json', JSON.stringify(manifest));
      zip.file('data/database.json', JSON.stringify(data));
      await expect(prepareOneDriveRestore(await zip.generateAsync({ type: 'blob' }))).rejects.toThrow('invalidBackup');
    }
    expect(await db.pdfScratchpads.count()).toBe(0);
  });

  it('also checks page counts for ordinary PDFs so a conflict cannot poison the next export', async () => {
    const id = await db.pdfDocuments.add({ ...document, pageCount: 2 });
    await db.pdfScratchpads.put({
      pageKey: makePageKey(document.uuid, 2), docUuid: document.uuid, pageNumber: 2,
      strokes: [], updatedAt: 2000, syncStatus: 'local',
    });
    const preview = await prepareOneDriveRestore(await buildOneDriveBackup(false));
    await db.pdfScratchpads.clear();
    await db.pdfDocuments.update(id, { pageCount: 1, updatedAt: 3000 });
    expect((await notebookReplacements(preview)).get(document.uuid)?.canReplace).toBe(false);
    await applyOneDriveRestore(preview, db, new Map(), { skipped: new Set([document.uuid]) });
    expect(await db.pdfScratchpads.count()).toBe(0);
    expect((await prepareOneDriveRestore(await buildOneDriveBackup())).data.pdfDocuments[0].pageCount).toBe(1);
  });

  it('rolls back when a reader opens during the transaction', async () => {
    await db.notes.add({ ...note });
    await db.pdfDocuments.add({ ...document });
    const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
    await db.notes.clear();
    await db.pdfDocuments.clear();
    const checkReaders = vi.fn(async () => { throw new Error('closeReader'); });
    await expect(applyOneDriveRestore(preview, db, new Map(), { checkReaders })).rejects.toThrow('closeReader');
    expect(checkReaders).toHaveBeenCalledTimes(1);
    expect(await db.notes.count()).toBe(0);
    expect(await db.pdfDocuments.count()).toBe(0);
  });

  describe('OneDrive notebook integrity', () => {
    const book: PdfDocumentRecord = {
      ...document, fileName: 'Lecture.pdf', docType: 'pdf', mimeType: 'application/pdf',
      fileExtension: '.pdf', notebookTemplate: 'lined', pageCount: 5,
    };
    const page = (n: number, id: string, updatedAt = 1200, uuid = book.uuid): PdfPageAnnotationRecord => ({
      pageKey: makePageKey(uuid, n), docUuid: uuid, pageNumber: n, updatedAt,
      syncStatus: 'local', tapes: [], elements: [],
      strokes: id ? [{
        id, layerId: 'lecture', brush: 'pencil', lineStyle: 'solid', color: '#112233',
        size: 2, opacity: 1, smoothing: 0.2, points: [[5, 8, 0.5]], createdAt: 1000,
      }] : [],
    });
    const putInk = async (row: PdfPageAnnotationRecord) => {
      const { pageKey, docUuid, pageNumber, strokes, updatedAt, deletedAt, syncStatus } = row;
      await db.pdfPageAnnotations.put(row);
      await db.pdfScratchpads.put({ pageKey, docUuid, pageNumber, strokes, updatedAt, deletedAt, syncStatus });
    };
    const first = makePageKey(book.uuid, 1);

    it.each(['erased', 'moved', 'missing'] as const)('guards shifted pages with %s ink or paper', async (scenario) => {
      const { deleteNotebookPageCascade } = await import('../../../db/database');
      const { createNotebookPdfBlob, removeNotebookPageBlob, appendNotebookPageBlob } =
        await import('../../pdf-studio/services/notebookGenerator');
      const { blob, ...fields } = await createNotebookPdfBlob('lined', 5);
      const id = await db.pdfDocuments.add({ ...book, ...fields, pdfBlob: blob });
      await putInk(page(1, 'old-first'));
      if (scenario === 'erased') {
        for (let n = 2; n <= 5; n++) await putInk(page(n, ''));
      }
      const prior = await prepareOneDriveRestore(await buildOneDriveBackup(scenario !== 'missing'));
      // Only the other device has this stroke, so comparing surviving IDs cannot detect the shift.
      if (scenario === 'moved') await putInk(page(2, 'formerly-second'));
      const trimmed = await removeNotebookPageBlob(blob, 0);
      await deleteNotebookPageCascade({
        docUuid: book.uuid, deletedPageNumber: 1, updatedBlob: trimmed.blob, nextPageCount: 4,
        nextFileSizeKB: trimmed.fileSizeKB, nextSectionLabels: fields.sectionLabels.slice(0, -1),
      });
      const revised = await appendNotebookPageBlob(trimmed.blob, 'lined');
      expect(revised.pageCount).toBe(fields.pageCount);
      expect(revised.fileSizeKB).toBe(fields.fileSizeKB);
      expect(revised.blob.size).not.toBe(blob.size);
      await db.pdfDocuments.update(id, {
        ...fields, pdfBlob: revised.blob, updatedAt: Date.now(),
      });
      await db.notes.add({ ...note });
      const preview = await prepareOneDriveRestore(await buildOneDriveBackup(scenario === 'missing'));
      await db.pdfDocuments.clear();
      await db.pdfPageAnnotations.clear();
      await db.pdfScratchpads.clear();
      await db.notes.clear();
      await applyOneDriveRestore(prior);
      if (scenario === 'moved') {
        await putInk(page(1, 'newer-local-first', Date.now() + 100));
        expect(preview.data.pdfPageAnnotations[0].strokes[0].id).toBe('formerly-second');
      }
      const before = await db.pdfPageAnnotations.get(first);
      const draft = await db.pdfScratchpads.get(first);
      const canReplace = scenario === 'missing';
      const [stored] = await db.pdfDocuments.toArray();
      expect(stored.pdfBlob.size).toBe(canReplace ? 0 : blob.size);
      expect(stored).not.toHaveProperty('oneDriveOriginal');
      const changes = await notebookReplacements(preview);
      expect(changes.get(book.uuid)).toMatchObject({ canReplace });
      await expect(applyOneDriveRestore(preview)).rejects.toThrow('notebookConflict');
      expect(await db.pdfPageAnnotations.get(first)).toEqual(before);
      expect(await db.pdfScratchpads.get(first)).toEqual(draft);
      expect(await db.notes.count()).toBe(0);
      if (canReplace) {
        await applyOneDriveRestore(preview, db, changes);
        expect(await db.pdfPageAnnotations.get(first)).toBeUndefined();
        expect(await db.pdfScratchpads.get(first)).toBeUndefined();
        expect(await (await db.pdfDocuments.toArray())[0].pdfBlob.arrayBuffer()).toEqual(await revised.blob.arrayBuffer());
      } else {
        const report = await applyOneDriveRestore(preview, db, new Map(), { skipped: new Set(changes.keys()) });
        expect(report.skippedDocs).toBe(1);
        expect(await db.pdfPageAnnotations.get(first)).toEqual(before);
        expect(await db.pdfScratchpads.get(first)).toEqual(draft);
        expect(await (await db.pdfDocuments.toArray())[0].pdfBlob.arrayBuffer()).toEqual(await blob.arrayBuffer());
      }
      expect((await db.notes.toArray())[0]).toMatchObject(note);
    });

    it('merges new ink on unchanged paper even when the backup omits original files', async () => {
      const id = await db.pdfDocuments.add({ ...book });
      const added = page(1, 'old-ink', 3000);
      added.strokes.push(...page(1, 'new-ink').strokes);
      await putInk(added);
      const preview = await prepareOneDriveRestore(await buildOneDriveBackup());
      await db.pdfDocuments.update(id, { updatedAt: 6000, lastOpenedPage: 3 });
      await putInk(page(1, 'old-ink'));
      expect((await notebookReplacements(preview)).size).toBe(0);
      await applyOneDriveRestore(preview);
      expect((await db.pdfPageAnnotations.get(first))?.strokes).toEqual(added.strokes);
      expect((await db.pdfScratchpads.get(first))?.strokes).toEqual(added.strokes);
    });

    it('detects a change past the first MiB without an original, even when only a draft exists', async () => {
      const prefix = new Uint8Array(1024 * 1024);
      const cloud = new Blob([prefix, '1']);
      const local = new Blob([prefix, '2']);
      const id = await db.pdfDocuments.add({ ...book, pdfBlob: cloud, fileSizeKB: 1024, updatedAt: 3000 });
      const archive = await buildOneDriveBackup();
      const zip = await JSZip.loadAsync(archive);
      const data = JSON.parse(await zip.file('data/database.json')!.async('string'));
      const digest = expect.stringMatching(/^[a-f0-9]{64}$/);
      expect(data.pdfDocuments[0].oneDriveOriginal).toEqual({ bytes: cloud.size, blocks: [digest, digest] });
      expect(zip.file(/^blobs\//)).toHaveLength(0);
      const preview = await prepareOneDriveRestore(archive);
      expect(local.size).toBe(cloud.size);
      await db.pdfDocuments.update(id, { pdfBlob: local, updatedAt: 2000 });
      await putInk(page(1, 'draft'));
      await db.pdfPageAnnotations.clear();
      expect((await notebookReplacements(preview)).get(book.uuid)?.canReplace).toBe(false);
      await expect(applyOneDriveRestore(preview)).rejects.toThrow('notebookConflict');
      expect((await db.pdfScratchpads.get(first))?.strokes[0].id).toBe('draft');
    });

    it.each(['legacy', 'matching paper'])('will not erase ink from a %s metadata-only archive', async (kind) => {
      const { encodeBundleToZipBlob } = await import('../../../services/sync/syncSerializer');
      await db.pdfDocuments.add({ ...book });
      await putInk(page(1, '', 3000));
      const archive = kind === 'legacy'
        ? await encodeBundleToZipBlob(await collectParsedBundleFromDb({ includeOriginalFiles: false, sourceKind: 'cloud_sync' }))
        : await buildOneDriveBackup();
      const preview = await prepareOneDriveRestore(archive);
      await putInk(page(1, 'keep'));
      expect((await notebookReplacements(preview)).get(book.uuid)?.canReplace).toBe(false);
      await expect(applyOneDriveRestore(preview)).rejects.toThrow('notebookConflict');
      expect(await db.pdfPageAnnotations.get(first)).toEqual(page(1, 'keep'));
      expect((await db.pdfScratchpads.get(first))?.strokes[0].id).toBe('keep');
    });

    it('can fill missing paper directly when there is no local ink to misplace', async () => {
      const id = await db.pdfDocuments.add({ ...book, updatedAt: 3000 });
      const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
      await db.pdfDocuments.update(id, {
        pdfBlob: new Blob([]), missingOriginalBlob: true, fileSizeKB: 0, updatedAt: 1000,
      });
      expect((await notebookReplacements(preview)).size).toBe(0);
      await applyOneDriveRestore(preview);
      const restored = await db.pdfDocuments.get(id);
      expect(restored?.missingOriginalBlob).toBe(false);
      expect(await restored?.pdfBlob.text()).toBe('Lecture 1');
    });

    it('skips a page-count conflict without dropping unrelated records or writing any of its pages', async () => {
      const id = await db.pdfDocuments.add({ ...book, pageCount: 6, updatedAt: 5000 });
      await db.notes.add({ ...note });
      await putInk(page(6, 'new-page'));
      const preview = await prepareOneDriveRestore(await buildOneDriveBackup());
      await db.pdfDocuments.update(id, { pageCount: 5, updatedAt: 1000 });
      await db.notes.clear();
      await db.pdfPageAnnotations.clear();
      await db.pdfScratchpads.clear();
      await putInk(page(1, 'local'));
      const changes = await notebookReplacements(preview);
      expect(changes.get(book.uuid)?.canReplace).toBe(false);
      await expect(applyOneDriveRestore(preview, db, changes)).rejects.toThrow('notebookConflict');
      expect(await db.notes.count()).toBe(0);
      const report = await applyOneDriveRestore(preview, db, new Map(), { skipped: new Set([book.uuid]) });
      expect(report).toMatchObject({ skippedDocs: 1, notesApplied: 1, documentsApplied: 0 });
      expect((await db.pdfDocuments.get(id))?.pageCount).toBe(5);
      expect(await db.pdfPageAnnotations.toArray()).toEqual([page(1, 'local')]);
      expect(await db.pdfScratchpads.toCollection().primaryKeys()).toEqual([first]);
    });

    it('requires a decision per book and allows a newer local page turn to be overridden explicitly', async () => {
      const second = 'different-template';
      const id = await db.pdfDocuments.add({ ...book, pageCount: 6, updatedAt: 5000, pdfBlob: new Blob(['Cloud']) });
      const otherId = await db.pdfDocuments.add({ ...book, uuid: second, updatedAt: 5000 });
      await putInk(page(1, 'cloud', 3000));
      await putInk(page(1, 'other-cloud', 3000, second));
      await db.notes.add({ ...note });
      const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
      await db.notes.clear();
      await db.pdfDocuments.update(id, { pageCount: 5, lastOpenedPage: 4, updatedAt: 6000, pdfBlob: book.pdfBlob });
      await db.pdfDocuments.update(otherId, { notebookTemplate: 'grid', updatedAt: 1000 });
      await putInk(page(1, 'local'));
      await putInk(page(1, 'other-local', 1200, second));
      const changes = await notebookReplacements(preview);
      expect(changes.get(second)?.canReplace).toBe(false);
      expect(changes.get(book.uuid)?.canReplace).toBe(true);
      const approvals = new Map([[book.uuid, changes.get(book.uuid)!]]);
      await expect(applyOneDriveRestore(preview, db, approvals)).rejects.toThrow('notebookConflict');
      expect(await db.notes.count()).toBe(0);
      expect(await db.pdfPageAnnotations.get(first)).toEqual(page(1, 'local'));
      const report = await applyOneDriveRestore(preview, db, approvals, { skipped: new Set([second]) });
      expect(report).toMatchObject({ skippedDocs: 1, notesApplied: 1 });
      const restored = await db.pdfDocuments.get(id);
      expect(restored?.pageCount).toBe(6);
      expect(await restored?.pdfBlob.text()).toBe('Cloud');
      expect((await db.pdfPageAnnotations.get(first))?.strokes[0].id).toBe('cloud');
      expect((await db.pdfDocuments.get(otherId))?.notebookTemplate).toBe('grid');
      expect((await db.pdfScratchpads.get(makePageKey(second, 1)))?.strokes[0].id).toBe('other-local');
    });

    const tombstone = (n: number, deletedAt: number): PdfPageAnnotationRecord => {
      const rect = { id: 'mask', layerId: 'lecture', x: 1, y: 2, width: 3, height: 4, createdAt: 1000 } as const;
      return {
        ...page(n, 'deleted-ink', deletedAt), deletedAt,
        tapes: [{ ...rect, color: '#112233', revealed: false }],
        elements: [{ ...rect, id: 'label', kind: 'text', text: 'deleted-label', locked: false }],
      };
    };

    it.each([2000, 2500])('keeps tied and newer page tombstones at %i when replacing a whole book', async (deletedAt) => {
      const id = await db.pdfDocuments.add({ ...book, pageCount: 6, updatedAt: 5000 });
      await putInk(page(2, 'old-cloud', 2000));
      const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
      await db.pdfDocuments.update(id, { pageCount: 5, updatedAt: 1000 });
      const removed = tombstone(2, deletedAt);
      await putInk(removed);
      const approvals = await notebookReplacements(preview);
      expect(approvals.get(book.uuid)?.canReplace).toBe(true);
      await applyOneDriveRestore(preview, db, approvals);
      expect((await db.pdfDocuments.get(id))?.pageCount).toBe(6);
      expect(await db.pdfPageAnnotations.get(removed.pageKey)).toMatchObject({
        deletedAt, strokes: [], tapes: [], elements: [],
      });
      expect(await db.pdfScratchpads.get(removed.pageKey)).toMatchObject({ deletedAt, strokes: [] });
    });

    it('exports and restores pure tombstones without touching the source or trusting older ZIP contents', async () => {
      const { encodeBundleToZipBlob } = await import('../../../services/sync/syncSerializer');
      await db.pdfDocuments.add({ ...book });
      await putInk(tombstone(1, 5000));
      const zip = await JSZip.loadAsync(await buildOneDriveBackup());
      const data = await zip.file('data/database.json')!.async('string');
      expect(data).not.toMatch(/deleted-ink|deleted-label/);
      expect((await db.pdfPageAnnotations.get(first))?.strokes).toHaveLength(1);
      const legacy = await collectParsedBundleFromDb({ includeOriginalFiles: true, sourceKind: 'zip_backup' });
      expect(legacy.data.pdfPageAnnotations[0].elements).toHaveLength(1);
      const preview = await prepareOneDriveRestore(await encodeBundleToZipBlob(legacy));
      await db.pdfDocuments.clear();
      await db.pdfPageAnnotations.clear();
      await db.pdfScratchpads.clear();
      await applyOneDriveRestore(preview);
      expect(await db.pdfPageAnnotations.get(first)).toMatchObject({
        deletedAt: 5000, strokes: [], tapes: [], elements: [],
      });
      expect(await db.pdfScratchpads.get(first)).toMatchObject({ deletedAt: 5000, strokes: [] });
    });

    it('keeps a local deletion when cloud activity is just a later page turn', async () => {
      const { deletePdfDocumentCascade } = await import('../../../db/database');
      const id = await db.pdfDocuments.add({ ...book, lastOpenedPage: 2, updatedAt: Date.now() + 60_000 });
      await putInk(page(1, 'old-ink'));
      await db.notes.add({ ...note });
      const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
      await db.notes.clear();
      await deletePdfDocumentCascade(book.uuid);
      const deleted = await db.pdfDocuments.get(id);
      expect(deleted?.deletedAt).toBeTruthy();
      expect((await notebookReplacements(preview)).get(book.uuid)).toMatchObject({
        canReplace: false, reason: 'deleted',
      });
      await expect(applyOneDriveRestore(preview)).rejects.toThrow('notebookConflict');
      const report = await applyOneDriveRestore(preview, db, new Map(), { skipped: new Set([book.uuid]) });
      expect(report).toMatchObject({ skippedDocs: 1, notesApplied: 1 });
      expect((await db.pdfDocuments.get(id))?.deletedAt).toBe(deleted?.deletedAt);
      expect((await db.pdfPageAnnotations.get(first))?.deletedAt).toBe(deleted?.deletedAt);
      expect((await db.pdfScratchpads.get(first))?.deletedAt).toBe(deleted?.deletedAt);
    });

    it('does not let a newer blank row on a missing original hide restored ink', async () => {
      const id = await db.pdfDocuments.add({ ...book, updatedAt: 3000 });
      await putInk(page(1, 'cloud-ink', 2000));
      const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
      await db.pdfDocuments.update(id, { pdfBlob: new Blob([]), fileSizeKB: 0, missingOriginalBlob: true });
      await putInk(page(1, '', 9000));
      const approvals = await notebookReplacements(preview);
      expect(approvals.get(book.uuid)?.canReplace).toBe(true);
      await expect(applyOneDriveRestore(preview)).rejects.toThrow('notebookConflict');
      await applyOneDriveRestore(preview, db, approvals);
      expect((await db.pdfPageAnnotations.get(first))?.strokes[0].id).toBe('cloud-ink');
      expect((await db.pdfScratchpads.get(first))?.strokes[0].id).toBe('cloud-ink');
    });

    it('never reuses a replacement decision on another download or on a deletion', async () => {
      const id = await db.pdfDocuments.add({ ...book, updatedAt: 3000 });
      const zip = await buildOneDriveBackup(true);
      const one = await prepareOneDriveRestore(zip);
      const two = await prepareOneDriveRestore(zip);
      await db.pdfDocuments.update(id, { deletedAt: 5000, updatedAt: 5000 });
      const deletion = await prepareOneDriveRestore(await buildOneDriveBackup());
      await db.pdfDocuments.update(id, { deletedAt: null, updatedAt: 1000, pageCount: 4 });
      await putInk(page(1, 'preserve'));
      const decisions = await notebookReplacements(one);
      expect(decisions.get(book.uuid)?.reason).toBe('replace');
      await expect(applyOneDriveRestore(two, db, decisions)).rejects.toThrow('notebookConflict');
      await expect(applyOneDriveRestore(deletion, db, decisions)).rejects.toThrow('notebookConflict');
      expect((await db.pdfDocuments.get(id))?.deletedAt).toBeNull();
      expect((await db.pdfPageAnnotations.get(first))?.strokes[0].id).toBe('preserve');
    });

    it('does not clear still-live child rows when a locally deleted document is skipped', async () => {
      const id = await db.pdfDocuments.add({ ...book });
      await db.notes.add({ ...note });
      const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
      await db.notes.clear();
      await db.pdfDocuments.update(id, { deletedAt: 3000, updatedAt: 3000, pdfBlob: new Blob([]) });
      await putInk(page(1, 'edited-after-deletion', 5000));
      const ann = await db.pdfPageAnnotations.get(first);
      const draft = await db.pdfScratchpads.get(first);
      await applyOneDriveRestore(preview, db, new Map(), { skipped: new Set([book.uuid]) });
      expect(await db.pdfPageAnnotations.get(first)).toEqual(ann);
      expect(await db.pdfScratchpads.get(first)).toEqual(draft);
      expect((await db.pdfDocuments.get(id))?.deletedAt).toBe(3000);
      expect(await db.notes.count()).toBe(1);
    });

    it.each([2000, 6000])('keeps cloud deletion and child pages consistent for a local book at %i', async (updatedAt) => {
      const id = await db.pdfDocuments.add({
        ...book, updatedAt: 5000, deletedAt: 5000, pdfBlob: new Blob([]), fileSizeKB: 0,
      });
      await putInk(tombstone(1, 5000));
      const preview = await prepareOneDriveRestore(await buildOneDriveBackup());
      await db.pdfDocuments.update(id, { ...book, updatedAt, deletedAt: null });
      await putInk(page(1, 'local'));
      const changes = await notebookReplacements(preview);
      if (updatedAt < 5000) {
        expect(changes.get(book.uuid)?.canReplace).toBe(true);
        await expect(applyOneDriveRestore(preview)).rejects.toThrow('notebookConflict');
        expect(await db.pdfPageAnnotations.get(first)).toEqual(page(1, 'local'));
        await applyOneDriveRestore(preview, db, changes);
        expect((await db.pdfDocuments.get(id))?.deletedAt).toBe(5000);
        expect((await db.pdfPageAnnotations.get(first))?.strokes ?? []).toHaveLength(0);
        expect((await db.pdfScratchpads.get(first))?.strokes ?? []).toHaveLength(0);
      } else {
        expect(changes.size).toBe(0);
        await applyOneDriveRestore(preview);
        expect((await db.pdfDocuments.get(id))?.deletedAt).toBeNull();
        expect(await db.pdfPageAnnotations.get(first)).toEqual(page(1, 'local'));
        expect((await db.pdfScratchpads.get(first))?.strokes[0].id).toBe('local');
      }
    });

    it.each(['cancel', 'account change'])('rolls back all tables on %s after replacement starts', async (event) => {
      const id = await db.pdfDocuments.add({ ...book, pageCount: 6, updatedAt: 5000 });
      await db.notes.add({ ...note });
      const preview = await prepareOneDriveRestore(await buildOneDriveBackup(true));
      await db.notes.clear();
      await db.pdfDocuments.update(id, { pageCount: 5, updatedAt: 1000 });
      await putInk(page(1, 'keep'));
      const approvals = await notebookReplacements(preview);
      expect(approvals.get(book.uuid)?.canReplace).toBe(true);
      let current = true;
      const controller = new AbortController();
      const interrupt = () => {
        if (event === 'cancel') controller.abort();
        else current = false;
      };
      db.notes.hook('creating', interrupt);
      try {
        await expect(applyOneDriveRestore(preview, db, approvals, {
          signal: controller.signal, isCurrent: () => current,
        })).rejects.toThrow();
        expect(controller.signal.aborted || !current).toBe(true);
      } finally {
        db.notes.hook('creating').unsubscribe(interrupt);
      }
      expect(await db.notes.count()).toBe(0);
      expect((await db.pdfDocuments.get(id))?.pageCount).toBe(5);
      expect(await db.pdfPageAnnotations.get(first)).toEqual(page(1, 'keep'));
      expect((await db.pdfScratchpads.get(first))?.strokes[0].id).toBe('keep');
    });
  });
});

describe('OneDrive refresh isolation', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const signal = () => new AbortController().signal;
  const nextTokens = { access_token: 'next-access', refresh_token: 'next-refresh', expires_in: 3600 };
  const revoked = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  function connect(clientId: string = crypto.randomUUID()) {
    const session = createConnectedSession(clientId, {
      accessToken: crypto.randomUUID(), refreshToken: crypto.randomUUID(), expiresAt: Date.now() - 1,
    });
    saveSession(session);
    return session;
  }

  // Hold the provider reply while the other tab attempts to renew or changes account.
  function pauseReply() {
    let send!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { send = resolve; });
    fetchMock.mockReturnValueOnce(pending);
    return send;
  }

  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    vi.stubGlobal('fetch', fetchMock.mockReset());
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(['Web Locks', 'IndexedDB'])('serializes two tabs through %s and redeems the old grant once', async (mode) => {
    // Separate modules share only the browser primitives, not a JS single-flight promise.
    vi.resetModules();
    const peer = await import('../onedriveAuth');
    expect(peer.refreshSession).not.toBe(refreshSession);
    // Use Node's native LockManager where available. Older Node versions need a lock queue.
    let queue: Promise<unknown> = Promise.resolve();
    const locks = globalThis.navigator?.locks ?? {
      request: (_key: string, options: unknown, callback?: () => Promise<unknown>) => {
        const run = typeof options === 'function' ? () => options() : callback!;
        const task = queue.then(run);
        queue = task.catch(() => undefined);
        return task;
      },
    };
    vi.stubGlobal('navigator', mode === 'Web Locks' ? { locks } : {});
    const attempts = mode === 'Web Locks' ? vi.spyOn(locks, 'request') : vi.spyOn(IDBDatabase.prototype, 'transaction');
    const initial = connect();
    const send = pauseReply();
    // A second POST using the same refresh token would be rejected before the first resolves.
    fetchMock.mockImplementation(async () => revoked());
    const tasks = Promise.allSettled([
      refreshSession(initial, signal()), peer.refreshSession(peer.readSession(), signal()),
    ]);
    try {
      await vi.waitFor(() => {
        expect(attempts.mock.calls.length).toBeGreaterThanOrEqual(2);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
    } finally {
      send(Response.json(nextTokens));
    }
    const result = await tasks;
    const current = readSession();
    expect(result).toEqual(Array(2).fill({ status: 'fulfilled', value: current }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(current.tokens?.refreshToken).toBe(nextTokens.refresh_token);
    expect(current.expired).not.toBe(true);
    expect(sameConnection(initial, current)).toBe(true);
    expect(sessionMatches(initial, current)).toBe(false);
    // Even a forced retry after a delayed Graph 401 must adopt the winning rotation.
    expect(await refreshSession(initial, signal(), true)).toEqual(current);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Web Locks', 'success'], ['Web Locks', 'invalid_grant'],
    ['IndexedDB', 'success'], ['IndexedDB', 'invalid_grant'],
  ])('waits for delayed localStorage after %s hands over a %s rotation', async (mode, outcome) => {
    const locks = { request: (_name: string, _options: unknown, fn: () => Promise<unknown>) => fn() };
    vi.stubGlobal('navigator', mode === 'Web Locks' ? { locks } : {});
    const old = connect();
    fetchMock.mockResolvedValueOnce(outcome === 'success' ? Response.json(nextTokens) : revoked());
    const initial = refreshSession(old, signal());
    if (outcome === 'success') await initial;
    else await expect(initial).rejects.toThrow('expired');
    const stored = readSession();
    // Some browser processes deliver the lock grant before synchronizing
    // their storage snapshot. The old grant must not be redeemed a second time.
    const read = localStorage.getItem.bind(localStorage);
    const stale = vi.spyOn(localStorage, 'getItem');
    let pending = 4;
    stale.mockImplementation((key) => pending-- > 0 ? JSON.stringify(old) : read(key));
    const queued = refreshSession(old, signal());
    if (outcome === 'success') await expect(queued).resolves.toEqual(stored);
    else await expect(queued).rejects.toThrow('expired');
    expect(pending).toBeLessThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readSession()).toEqual(stored);
  });

  it.each(['failure first', 'success first'])('ignores a lease loser after a tab resumes (%s)', async (order) => {
    vi.stubGlobal('navigator', {});
    const clock = Date.now;
    let jump = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => clock() + jump);
    const initial = connect();
    const rejectOld = pauseReply();
    const acceptNew = pauseReply();
    const old = refreshSession(initial, signal());
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // A suspended tab cannot release its lease. Simulate wall time advancing before its timers run.
    jump += 60_000;
    const replacement = refreshSession(readSession(), signal());
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    if (order === 'failure first') {
      rejectOld(revoked());
      await expect(old).rejects.toThrow(/^retry$/);
      expect(readSession()).toEqual(initial);
    }
    acceptNew(Response.json(nextTokens));
    await expect(replacement).resolves.toMatchObject({ tokens: { refreshToken: nextTokens.refresh_token } });
    if (order === 'success first') {
      rejectOld(revoked());
      await expect(old).resolves.toEqual(readSession());
    }
    expect(readSession().tokens?.refreshToken).toBe(nextTokens.refresh_token);
    expect(readSession().expired).not.toBe(true);
  });

  it('does not post a shared refresh grant when storage denies the fallback lease', async () => {
    vi.stubGlobal('navigator', {});
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
      throw new DOMException('Unavailable', 'InvalidStateError');
    });
    const initial = connect();
    await expect(refreshSession(initial, signal())).rejects.toThrow(/^storage$/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readSession()).toEqual(initial);
  });

  it('migrates the previous session format once and retires the old grant after rotation', async () => {
    const legacy = { clientId: crypto.randomUUID(), uploadedAt: Date.now(), tokens: {
      accessToken: crypto.randomUUID(), refreshToken: crypto.randomUUID(), expiresAt: Date.now() - 1,
    } };
    saveSession(legacy);
    const migrated = readSession();
    expect(migrated.connectionId).toBeTruthy();
    expect(readSession()).toEqual(migrated);
    fetchMock.mockResolvedValueOnce(Response.json(nextTokens));
    const current = await refreshSession(legacy, signal());
    expect(current.connectionId).toBe(migrated.connectionId);
    expect(current.uploadedAt).toBe(legacy.uploadedAt);
    await expect(refreshSession(legacy, signal(), true)).rejects.toThrow(/^expired$/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['success', 'invalid_grant'])('discards a stale %s response after another tab rotated', async (outcome) => {
    const initial = connect();
    const send = pauseReply();
    const result = refreshSession(initial, signal());
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const rotated = { ...initial, size: 123, tokens: {
      accessToken: crypto.randomUUID(), refreshToken: crypto.randomUUID(), expiresAt: Date.now() + 120_000,
    } };
    saveSession(rotated);
    send(outcome === 'success' ? Response.json(nextTokens) : revoked());
    await expect(result).resolves.toEqual(rotated);
    expect(readSession()).toEqual(rotated);
  });

  it.each(['success', 'invalid_grant'])('never overwrites a new login to the same client on late %s', async (outcome) => {
    const initial = connect();
    const send = pauseReply();
    const result = refreshSession(initial, signal());
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const other = connect(initial.clientId);
    expect(sameConnection(initial, other)).toBe(false);
    send(outcome === 'success' ? Response.json(nextTokens) : revoked());
    await expect(result).rejects.toThrow(/^expired$/);
    expect(readSession()).toEqual(other);
  });

  it.each([
    [408, '', 'retry'], [400, '<html>gateway</html>', 'retry'], [400, 'invalid_request', 'retry'],
    [400, 'temporarily_unavailable', 'retry'], [503, 'server_error', 'retry'],
    [400, 'invalid_client', 'invalidClient'], [403, 'access_denied', 'denied'],
  ] as const)('preserves the active refresh token on HTTP %i %s', async (status, error, message) => {
    const initial = connect();
    fetchMock.mockResolvedValueOnce(!error || error.startsWith('<')
      ? new Response(error, { status }) : Response.json({ error }, { status }));
    await expect(refreshSession(initial, signal())).rejects.toMatchObject({ message });
    expect(readSession()).toEqual(initial);
  });

  it('clears tokens only on a confirmed rejection of the active refresh grant', async () => {
    const initial = connect();
    fetchMock.mockResolvedValueOnce(revoked());
    await expect(refreshSession(initial, signal())).rejects.toThrow(/^expired$/);
    expect(readSession()).toMatchObject({ clientId: initial.clientId, expired: true });
    expect(readSession().tokens).toBeUndefined();
  });

  it('uses the latest refresh token across three 40-second grants without an immediate retry loop', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    let active = connect();
    for (let round = 0; round < 3; round++) {
      const replacement = crypto.randomUUID();
      fetchMock.mockResolvedValueOnce(Response.json({ ...nextTokens, expires_in: 40, refresh_token: replacement }));
      await expect(refreshSession(active, signal())).rejects.toThrow(/^retry$/);
      const form = new URLSearchParams(await new Request(...fetchMock.mock.calls[round]).text());
      expect(form.get('refresh_token')).toBe(active.tokens?.refreshToken);
      active = readSession();
      expect(active.tokens?.refreshToken).toBe(replacement);
      await expect(refreshSession(active, signal())).rejects.toThrow(/^retry$/);
      expect(fetchMock).toHaveBeenCalledTimes(round + 1);
      now += 60_001;
    }
  });

  it.each([
    ['access_denied', 'denied'], ['temporarily_unavailable', 'retry'], ['server_error', 'retry'],
    ['unknown', 'invalidCallback'],
  ] as const)('keeps the previous login on a reconnect callback with %s', async (error, message) => {
    const active = connect();
    const auth = await createAuthorization(active.clientId, 'https://folio.example/app/');
    const url = auth.redirectUri + '#state=' + auth.state + '&error=' + error;
    expect(() => takeAuthorizationCode(auth, url, false)).toThrow(new Error(message));
    expect(auth.verifier).not.toBe('');
    expect(readSession()).toEqual(active);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('OneDrive opaque manual codes', () => {
  const pending = { state: 'expected', redirectUri: 'https://folio.example/app/' };
  it.each([
    ['AbC/def+123=', 'AbC/def+123='], ['abc%2Bdef%3D%3D', 'abc+def=='], ['abc%252B', 'abc%2B'],
  ])('decodes %s once only for a manual paste', (input, expected) => {
    expect(parseOneDriveCallback(input, pending, true)).toBe(expected);
    expect(() => parseOneDriveCallback(input, pending, false)).toThrow(/^invalidCallback$/);
  });

  it.each([
    'https%3A%2F%2Fother.example%2F%23code%3Dsample%26state%3Dexpected',
    '#code=sample&state=wrong', '%23code%3Dsample%26state%3Dwrong', 'sample%0Acode',
  ])('rejects pasted callback fragments and control characters: %s', (input) => {
    expect(() => parseOneDriveCallback(input, pending, true)).toThrow(/^invalidCallback$/);
  });
});
