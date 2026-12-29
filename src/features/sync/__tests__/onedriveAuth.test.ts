import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultSlotConfigs, db, makePageKey } from '../../../db/database';
import { ERROR_REASONS, type PdfDocumentRecord, type PdfPageAnnotationRecord, type StudyNote } from '../../../db/types';
import { buildBackupPayload } from '../../../services/backup/backupService';
import { collectParsedBundleFromDb } from '../../../services/sync/syncSerializer';
import {
  clearSession, createAuthorization, createPkce, launchOneDrive, needsRefresh, oneDriveRedirectUri,
  parseOneDriveCallback, pkceChallenge,
  readSession, refreshSession, requestTokens, saveSession, sessionMatches, takeAuthorizationCode,
} from '../onedriveAuth';
import {
  applyOneDriveRestore, buildOneDriveBackup, getBackup, notebookReplacements, prepareOneDriveRestore, putBackup,
} from '../onedriveClient';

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

  it('will refresh an initial short grant but rejects an already due replacement', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...tokens, expires_in: 40 }))
      .mockResolvedValueOnce(Response.json({ ...tokens, expires_in: 60 }));
    const first = await requestTokens(clientId, grant);
    expect(needsRefresh(first.expiresAt)).toBe(true);
    await expect(requestTokens(clientId, { refreshToken: first.refreshToken })).rejects.toThrow('retry');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('cannot resurrect a session disconnected by another tab while refreshing', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key),
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
    const session = { clientId, tokens: {
      accessToken: crypto.randomUUID(), refreshToken: crypto.randomUUID(), expiresAt: Date.now() - 1,
    } };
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

  it.each([401, 403])('treats temporary download URL status %i as retryable', async (status) => {
    fetchMock.mockResolvedValueOnce(Response.json(metadata))
      .mockResolvedValueOnce(new Response(null, { status }));
    await expect(getBackup(tokens.access_token)).rejects.toThrow(/^retry$/);
    expect(sent(1).headers.has('Authorization')).toBe(false);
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
    for (const invalid of [{ expires_in: 0 }, { access_token: ' ' }, { refresh_token: undefined }]) {
      fetchMock.mockResolvedValueOnce(Response.json({ ...tokens, ...invalid }));
      await expect(requestTokens(clientId, grant)).rejects.toThrow(/^(expired|retry)$/);
    }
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
    fetchMock.mockResolvedValueOnce(Response.json(metadata)).mockRejectedValueOnce(new TypeError(download));
    await expect(getBackup(tokens.access_token)).rejects.toThrow(/^network$/);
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
    await expect(notebookReplacements(ordinary)).rejects.toThrow('notebookConflict');
    await expect(applyOneDriveRestore(ordinary)).rejects.toThrow('notebookConflict');
    const notebook = await prepareOneDriveRestore(await buildOneDriveBackup(true));
    await db.pdfDocuments.update(id, { notebookTemplate: undefined });
    await expect(notebookReplacements(notebook)).rejects.toThrow('notebookConflict');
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
});
