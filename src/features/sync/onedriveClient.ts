import Dexie from 'dexie';
import JSZip from 'jszip';
import { db, invalidatePdfSource, makePageKey, type StudyWorkbenchDB } from '../../db/database';
import {
  ERROR_REASONS, type AppSetting, type PdfDocumentRecord, type PdfPageAnnotationRecord, type PdfScratchpadRecord,
} from '../../db/types';
import { SUPPORTED_LOCALES } from '../../i18n/types';
import {
  applyBundleToDatabase,
  collectParsedBundleFromDb,
  encodeBundleToZipBlob,
  mergeTimestampedRecord,
  parseAndValidateZipBundle,
} from '../../services/sync/syncSerializer';
import type { ParsedSyncBundle, SerializedPdfDocumentRecord, SyncBundleData, SyncMergeReport } from '../../services/sync/types';

const ONEDRIVE_MAX_BYTES = 250_000_000; // Graph single-request upload limit
const ONEDRIVE_FILE = 'folio-backup-latest.zip';
const GRAPH_ORIGIN = 'https://graph.microsoft.com';
const GRAPH_ITEM = `${GRAPH_ORIGIN}/v1.0/me/drive/special/approot:/${ONEDRIVE_FILE}`;
const GRAPH_CONTENT = `${GRAPH_ITEM}:/content`;
const GRAPH_METADATA = `${GRAPH_ITEM}?$select=id,parentReference,name,size,file,@microsoft.graph.downloadUrl`;
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];

class GraphError extends Error {
  retryAfterSeconds?: number;
}

type DownloadTarget = { kind: 'signed' | 'stream' | 'direct'; url: string };
type GraphRequest =
  | { kind: 'upload'; token: string; body: Blob }
  | { kind: 'metadata'; token: string }
  | { kind: 'signed'; url: string }
  | { kind: 'stream' | 'direct'; url: string; token: string; size: number };

function checkGraphStatus(response: Response, kind: GraphRequest['kind']): void {
  const { status } = response;
  if (response.ok) return;
  if (kind === 'signed' && (status === 401 || status === 403 || (status >= 300 && status < 400))) {
    throw new GraphError('downloadPolicy');
  }
  if ((kind === 'direct' || kind === 'stream') && (status === 403 || (status >= 300 && status < 400))) {
    throw new GraphError('downloadPolicy');
  }
  if (status === 401) throw new GraphError('expired');
  if (status === 403) throw new GraphError('forbidden');
  if (status === 404) throw new GraphError('missing');
  if (status === 413) throw new GraphError('tooLarge');
  if ([408, 409, 423, 429].includes(status) || status >= 500) {
    const error = new GraphError('retry');
    const value = response.headers.get('Retry-After')?.trim();
    if (value) {
      const seconds = /^\d+$/.test(value) ? Number(value) :
        / GMT$/i.test(value) ? Math.ceil((Date.parse(value) - Date.now()) / 1000) : NaN;
      if (Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86_400) error.retryAfterSeconds = seconds;
    }
    throw error;
  }
  throw new GraphError('failed');
}

function checkBackupSize(size: number): void {
  if (!Number.isSafeInteger(size) || size < ZIP_SIGNATURE.length) throw new GraphError('invalidBackup');
  if (size > ONEDRIVE_MAX_BYTES) throw new GraphError('tooLarge');
}

function graphOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

async function fetchGraph(request: GraphRequest, signal: AbortSignal): Promise<Response> {
  const url = request.kind === 'upload' ? GRAPH_CONTENT :
    request.kind === 'metadata' ? GRAPH_METADATA : request.url;
  const headers: Record<string, string> = {};
  if (request.kind !== 'signed') {
    if (!url.startsWith(`${GRAPH_ORIGIN}/`)) throw new GraphError('invalidBackup');
    if (!/^[\x21-\x7e]+$/.test(request.token)) throw new GraphError('expired');
    headers.Authorization = `Bearer ${request.token}`;
  }
  const body = request.kind === 'upload' ? request.body : undefined;
  if (body) headers['Content-Type'] = 'application/zip';
  try {
    return await fetch(url, {
      method: body ? 'PUT' : 'GET',
      headers, body, signal,
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
    });
  } catch (error) {
    // A renderer CORS failure is indistinguishable from other fetch failures.
    // Retry only small, read-only Graph requests. IPC buffers the whole body,
    // cannot abort in flight, and must never become a proxy for signed URLs.
    const desktop = typeof window !== 'undefined' ? window.folioDesktop : undefined;
    if (!(error instanceof TypeError) || signal.aborted || graphOffline() ||
        !desktop?.isElectron || typeof desktop.netRequest !== 'function' ||
        request.kind === 'signed' || request.kind === 'upload' ||
        (request.kind !== 'metadata' && request.size > 16 * 1024 * 1024)) {
      throw error;
    }
    const timeoutMs = request.kind === 'metadata' ? 30_000 : 180_000;
    const result = await desktop.netRequest({ url, method: 'GET', headers, timeoutMs }).catch((reason: unknown) => {
      if (reason instanceof Error && /\bERR_TIMEOUT$/.test(reason.message)) throw new GraphError('timeout');
      if (reason instanceof Error && /\bERR_SIZE$/.test(reason.message)) throw new GraphError('tooLarge');
      throw new GraphError('network');
    });
    if (signal.aborted) throw new GraphError('network');
    const limit = request.kind === 'metadata' ? 256 * 1024 : request.size;
    if (result.ok && result.body.byteLength > limit) throw new GraphError('invalidBackup');
    return new Response(result.ok ? result.body : null, { status: result.status, headers: result.headers });
  }
}

// Keep a watchdog through the final byte. Downloads reset it on progress.
async function graphRequest<T>(
  request: GraphRequest,
  read: (response: Response, progress: () => void, signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new GraphError('network');
  if (graphOffline()) throw new GraphError('offline');
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timedOut = false;
  // Fetch exposes no upload progress. Scale the deadline for large files on slow connections.
  const timeoutMs = request.kind === 'metadata' ? 30_000 :
    request.kind === 'upload' ? Math.max(300_000, 60_000 + Math.ceil(request.body.size / 128)) : 300_000;
  let timer: ReturnType<typeof setTimeout>;
  function progress() {
    clearTimeout(timer);
    timer = setTimeout(() => { timedOut = true; abort(); }, timeoutMs);
  }
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new GraphError(timedOut ? 'timeout' : 'network')));
  });
  signal?.addEventListener('abort', abort);
  progress();
  let response: Response | undefined;
  try {
    response = await Promise.race([fetchGraph(request, controller.signal), cancelled]);
    checkGraphStatus(response, request.kind);
    return await Promise.race([read(response, progress, controller.signal), cancelled]);
  } catch (error) {
    // Fetch and JSON exceptions can contain the temporary URL or a response excerpt.
    if (timedOut) throw new GraphError('timeout');
    if (signal?.aborted) throw new GraphError('network');
    if (graphOffline()) throw new GraphError('offline');
    if (error instanceof GraphError) throw error;
    if (error instanceof SyntaxError) throw new GraphError('failed');
    if (!response && request.kind === 'signed') throw new GraphError('signedUnavailable');
    throw new GraphError('network');
  } finally {
    clearTimeout(timer!);
    signal?.removeEventListener('abort', abort);
    abort(); // Discard unread bodies and ignore late IPC replies.
  }
}

export async function putBackup(token: string, blob: Blob, signal?: AbortSignal): Promise<void> {
  checkBackupSize(blob.size);
  await graphRequest({ kind: 'upload', token, body: blob }, async () => undefined, signal);
}

const DIRECT_DOWNLOAD = { kind: 'direct', url: GRAPH_CONTENT } as const;

// A Graph token is valid for Graph only. Match service-supplied contentStream
// URLs against the exact item/drive in the same metadata response.
function downloadTarget(link: unknown, itemId: unknown, driveId: unknown): DownloadTarget {
  if (link == null || link === '' || link === GRAPH_CONTENT) return DIRECT_DOWNLOAD;
  if (typeof link !== 'string' || !/^https:\/\//i.test(link) || /[^\x21-\x7e]|[\\#]/.test(link)) {
    throw new GraphError('invalidBackup');
  }
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new GraphError('invalidBackup');
  }
  if (url.username || url.password || url.port) throw new GraphError('invalidBackup');
  if (url.origin !== GRAPH_ORIGIN) return { kind: 'signed', url: url.href };
  const safeId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9!_-]+$/.test(id);
  const routes = [`me/drive/special/approot:/${ONEDRIVE_FILE}:`];
  if (safeId(itemId)) {
    routes.push(`me/drive/items/${itemId}`);
    if (safeId(driveId)) routes.push(`drives/${driveId}/items/${itemId}`);
  }
  // Never guess a beta endpoint or accept extra query/path components.
  for (const version of ['v1.0', 'beta']) {
    if (routes.some((route) => link === `${GRAPH_ORIGIN}/${version}/${route}/contentStream`)) {
      return { kind: 'stream', url: link };
    }
  }
  throw new GraphError('invalidBackup');
}

async function readDriveItem(response: Response): Promise<{ size: number; target: DownloadTarget }> {
  const item = await response.json();
  const file = item?.file;
  if (item?.name !== ONEDRIVE_FILE || !file || typeof file !== 'object' || Array.isArray(file)) {
    throw new GraphError('invalidBackup');
  }
  checkBackupSize(item.size);
  const mime = file.mimeType;
  const zipType = /^application\/(zip|x-zip(?:-compressed)?|octet-stream)$/i;
  if (mime != null && (typeof mime !== 'string' || !zipType.test(mime))) {
    throw new GraphError('invalidBackup');
  }
  const link = item['@microsoft.graph.downloadUrl'] ?? item['@content.downloadUrl'];
  const target = downloadTarget(link, item.id, item.parentReference?.driveId);
  return { size: item.size, target };
}

async function readBackup(response: Response, expected: number, progress: () => void, signal: AbortSignal): Promise<Blob> {
  const length = response.headers.get('content-length');
  if (length !== null && !response.headers.has('content-encoding')) {
    if (!/^\d+$/.test(length)) throw new GraphError('invalidBackup');
    checkBackupSize(Number(length));
    if (Number(length) !== expected) throw new GraphError('invalidBackup');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new GraphError('invalidBackup');
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel);
  const parts: BlobPart[] = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) break;
      if (!value.length) continue;
      if (received + value.length > ONEDRIVE_MAX_BYTES) throw new GraphError('tooLarge');
      if (received + value.length > expected) throw new GraphError('invalidBackup');
      for (let i = 0; i < value.length && received + i < ZIP_SIGNATURE.length; i++) {
        if (value[i] !== ZIP_SIGNATURE[received + i]) throw new GraphError('invalidBackup');
      }
      received += value.length;
      parts.push(value);
      progress();
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
  if (received !== expected) throw new GraphError('invalidBackup');
  return new Blob(parts, { type: 'application/zip' });
}

export async function getBackup(token: string, signal?: AbortSignal): Promise<Blob> {
  const { size, target } = await graphRequest({ kind: 'metadata', token }, readDriveItem, signal);
  const read = (response: Response, progress: () => void, active: AbortSignal) =>
    readBackup(response, size, progress, active);
  let policyDenied = target.kind === 'direct';
  if (target.kind === 'signed') {
    try {
      return await graphRequest({ kind: 'signed', url: target.url }, read, signal);
    } catch (error) {
      if (!(error instanceof GraphError) || !['downloadPolicy', 'signedUnavailable'].includes(error.message)) {
        throw error;
      }
      policyDenied = error.message === 'downloadPolicy';
    }
  }
  // Some tenants no longer issue pre-authenticated URLs. Try the fixed Graph
  // endpoint exactly once, without following any redirect to a third party.
  const { kind, url } = target.kind === 'stream' ? target : DIRECT_DOWNLOAD;
  try {
    return await graphRequest({ kind, url, token, size }, read, signal);
  } catch (error) {
    if (policyDenied && !signal?.aborted && error instanceof GraphError && error.message === 'network') {
      throw new GraphError('downloadPolicy');
    }
    throw error;
  }
}

// AppSetting.value is opaque. Only accept public preferences of the expected shape.
function isPublicPreference(row: AppSetting): boolean {
  if (!row) return false;
  const { key, value } = row;
  const isColor = (color: unknown) => typeof color === 'string' && /^#[\da-f]{6}$/i.test(color);
  switch (key) {
    case 'appLocale': return SUPPORTED_LOCALES.some(({ code }) => value === code);
    case 'appTheme': return value === 'system' || value === 'light' || value === 'dark';
    case 'aiFollowUiLanguage': return typeof value === 'boolean';
    case 'defaultSolveMode': return value === 'fast' || value === 'socratic';
    case 'pressureSensitivity': return value === 'light' || value === 'standard' || value === 'firm';
    case 'lastPenColor':
    case 'lastHighlighterColor': return isColor(value);
    case 'customSavedColors': return Array.isArray(value) && value.length <= 10 && value.every(isColor);
    default: return false;
  }
}

// Older imports can carry extra properties. Leave note text and original files intact.
const PRIVATE_FIELD = /(?:apiKeys?|tokens?|passwords?|secrets?|credentials?|authorization|cookies?|clientId|codeVerifier|pkceVerifier|accessKey(?:Id)?|deviceId|syncConfig|slotConfigs|oauthPending|privateKeys?|secretKeys?|sessionKeys?|signingKeys?|encryptionKeys?|passphrase|bearer|sessionId|authorizationCode|authCode|cookieHeader|tempAuth)$/i;

function hasPrivateUrl(value: string): boolean {
  if (!/^(?:https?:)?\/\//i.test(value.trim())) return false;
  try {
    const url = new URL(value, 'https://local.invalid');
    if (url.username || url.password) return true;
    const credentials = /^(?:tempauth|sig|signature|access_token|refresh_token|id_token|authkey|api[_-]?key|x-amz-(?:signature|security-token|credential)|x-goog-(?:signature|credential))$/i;
    for (const params of [url.searchParams, new URLSearchParams(url.hash.slice(1))]) {
      if (params.has('state') && params.has('code')) return true;
      for (const key of params.keys()) if (credentials.test(key)) return true;
    }
  } catch { return true; }
  return false;
}

function stripPrivateFields<T>(value: T, depth = 0, urlContext = false): T {
  if (urlContext && typeof value === 'string' && hasPrivateUrl(value)) return '' as T;
  if (!value || typeof value !== 'object') return value;
  if (depth > 32) throw new Error('invalidBackup');
  // Copy only branches containing a private field. In particular, do not duplicate ink points.
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const next = stripPrivateFields(value[i], depth + 1, urlContext);
      if (next !== value[i]) (copy ??= value.slice())[i] = next;
    }
    return (copy ?? value) as T;
  }
  const record = value as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(record)) {
    if (PRIVATE_FIELD.test(key.replace(/[^a-z0-9]/gi, ''))) {
      delete (copy ??= { ...record })[key];
    } else {
      const inRef = urlContext || /(?:url|uri|href|link|sourceRef)/i.test(key);
      const next = stripPrivateFields(record[key], depth + 1, inRef);
      if (next !== record[key]) (copy ??= { ...record })[key] = next;
    }
  }
  return (copy ?? value) as T;
}

function sanitizeOneDriveBundle(bundle: ParsedSyncBundle): ParsedSyncBundle {
  const { data, manifest, blobs } = bundle;
  const safeData: SyncBundleData = {
    mistakes: data.mistakes,
    notes: data.notes,
    pdfDocuments: data.pdfDocuments,
    pdfPageAnnotations: data.pdfPageAnnotations,
    pdfScratchpads: data.pdfScratchpads,
    voiceNotes: data.voiceNotes,
    overviewCards: data.overviewCards,
    insightCards: data.insightCards,
    safeAppSettings: (data.safeAppSettings ?? [])
      .filter(isPublicPreference)
      .map(({ key, value }) => ({ key, value })),
  };
  return {
    manifest: { ...stripPrivateFields(manifest), includesApiKeys: false },
    data: stripPrivateFields(safeData),
    blobs,
  };
}

// Stored only in the ZIP. One digest per 1 MiB block keeps peak memory bounded
// on mobile and lets a metadata-only backup prove the exact notebook layout.
type PaperProof = { bytes: number; blocks: string[] };
type TransferDocument = SerializedPdfDocumentRecord & { oneDriveOriginal?: PaperProof };
type InkPage = PdfPageAnnotationRecord | PdfScratchpadRecord;
const PROOF_BLOCK = 1024 * 1024;

function checkCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('cancelled');
}

async function fileProof(blob: Blob, signal?: AbortSignal): Promise<PaperProof> {
  const blocks: string[] = [];
  for (let offset = 0; offset < blob.size; offset += PROOF_BLOCK) {
    checkCancelled(signal);
    const bytes = await readBlob(blob.slice(offset, offset + PROOF_BLOCK));
    if (bytes.byteLength !== Math.min(PROOF_BLOCK, blob.size - offset)) throw new Error('unreadableFile');
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    blocks.push(Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join(''));
  }
  return { bytes: blob.size, blocks };
}

function samePaper(a?: PaperProof, b?: PaperProof): boolean {
  return Boolean(a && b && a.bytes === b.bytes && a.blocks.length === b.blocks.length &&
    a.blocks.every((part, i) => part === b.blocks[i]));
}

function cleanTombstone(page: InkPage, removedAt: number, annotation: boolean): InkPage {
  const { pageKey, docUuid, pageNumber, updatedAt, syncStatus } = page;
  return {
    pageKey, docUuid, pageNumber, updatedAt, syncStatus,
    deletedAt: Math.max(removedAt, page.deletedAt ?? 0), strokes: [],
    ...(annotation ? { tapes: [], elements: [] } : {}),
  };
}

// Legacy Folio versions can retain display data on deleted rows. Readers may
// render it despite deletedAt, so never transfer or restore that payload.
function normalizeDeletedPages(data: SyncBundleData): SyncBundleData {
  const deleted = new Map(data.pdfDocuments.filter((d) => d.deletedAt).map((d) => [d.uuid, d.deletedAt]));
  function normalize<T extends InkPage>(page: T, annotation: boolean): T {
    requireBackup(page && typeof page === 'object');
    requireBackup(page.deletedAt == null || (Number.isSafeInteger(page.deletedAt) && page.deletedAt > 0));
    const date = Math.max(deleted.get(page.docUuid) ?? 0, page.deletedAt ?? 0);
    if (!date) return page;
    return cleanTombstone(page, date, annotation) as T;
  }
  return {
    ...data,
    pdfPageAnnotations: data.pdfPageAnnotations.map((p) => normalize(p, true)),
    pdfScratchpads: data.pdfScratchpads.map((p) => normalize(p, false)),
  };
}

export async function buildOneDriveBackup(includeOriginalFiles = false, signal?: AbortSignal): Promise<Blob> {
  checkCancelled(signal);
  // Read original references and rows from one consistent snapshot. Only pass
  // opted-in attachments to the shared encoder, never the temporary snapshot.
  const source = await db.transaction('r', [...RESTORE_TABLES.map((name) => db[name]), db.appSettings], async () => collectParsedBundleFromDb({
    includeOriginalFiles: true, sourceKind: 'cloud_sync',
  }));
  const bundle = sanitizeOneDriveBundle(source);
  const indexed = !Object.keys(source.blobs).every(isOneDriveBlobPath);
  const files: Record<string, Blob> = {};
  const documents: TransferDocument[] = [];
  const annotated = new Set<string>();
  for (const rows of [bundle.data.pdfPageAnnotations, bundle.data.pdfScratchpads]) {
    for (const page of rows) if (hasInk(page)) annotated.add(page.docUuid);
  }
  let blobBytes = 0;
  for (const [index, row] of bundle.data.pdfDocuments.entries()) {
    checkCancelled(signal);
    const doc: TransferDocument = { ...row };
    delete doc.oneDriveOriginal;
    const original = doc.hasBlob && doc.blobPath ? source.blobs[doc.blobPath] : undefined;
    if (!includeOriginalFiles) {
      if (original && (doc.notebookTemplate || annotated.has(doc.uuid))) {
        doc.oneDriveOriginal = await fileProof(original, signal);
      }
      delete doc.blobPath;
      doc.hasBlob = false;
      doc.missingOriginalBlob = !doc.deletedAt;
    } else if (original && doc.blobPath) {
      if (indexed) doc.blobPath = indexedBlobPath(index);
      files[doc.blobPath] = original;
      blobBytes += original.size;
      if (blobBytes > ONEDRIVE_MAX_BYTES) throw new Error('tooLarge');
    }
    documents.push(doc);
  }
  bundle.data = normalizeDeletedPages({ ...bundle.data, pdfDocuments: documents });
  bundle.blobs = files;
  bundle.manifest.includesOriginalFiles = includeOriginalFiles;
  bundle.manifest.counts = { ...bundle.manifest.counts, originalBlobs: Object.keys(files).length };
  validateOneDriveBundle(bundle);
  const databaseBytes = new Blob([JSON.stringify(bundle.data)]).size;
  checkOneDriveBundleSize(databaseBytes, blobBytes, bundle.manifest.counts.originalBlobs);
  bundle.manifest.totalBytesEstimate = databaseBytes + blobBytes;
  // Avoid spending memory on a large archive the simple PUT cannot accept.
  if (bundle.manifest.totalBytesEstimate > ONEDRIVE_MAX_BYTES) throw new Error('tooLarge');
  checkCancelled(signal);
  const archive = await encodeBundleToZipBlob(bundle);
  checkCancelled(signal);
  checkBackupSize(archive.size);
  return archive;
}

const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_ZIP_ENTRIES = 4096;
const DATABASE_PATH = 'data/database.json';

// Reserve room for the manifest and two directory records on both upload and restore.
function checkOneDriveBundleSize(databaseBytes: number, blobBytes: number, blobCount: number): void {
  if (databaseBytes > 128 * 1024 * 1024 || databaseBytes + blobBytes + MAX_MANIFEST_BYTES > 512 * 1024 * 1024
      || blobCount > MAX_ZIP_ENTRIES - 4) throw new Error('tooLarge');
}

function isOneDriveBlobPath(path: string): boolean {
  return path.length <= 255 && /^blobs\/[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/.test(path);
}

function indexedBlobPath(index: number): string {
  return `blobs/folio-document-${index}.bin`;
}

// Folio writes single-disk ZIP32 with ASCII paths, no comments or extra fields.
// Inspect the directory before JSZip normalizes names and collapses duplicate entries.
function readBackupDirectory(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const end = buffer.byteLength - 22;
  requireBackup(end > 0 && u32(end) === 0x06054b50 && u32(end + 4) === 0 && u16(end + 20) === 0);
  const count = u16(end + 10);
  const start = u32(end + 16);
  requireBackup(u16(end + 8) === count && start + u32(end + 12) === end);
  if (count > MAX_ZIP_ENTRIES) throw new Error('tooLarge');
  const files = new Map<string, { size: number; crc: number }>();
  let offset = start;
  let local = 0;
  let blobBytes = 0;
  let blobCount = 0;
  for (let i = 0; i < count; i++) {
    requireBackup(u32(offset) === 0x02014b50 && u32(offset + 42) === local && u32(local) === 0x04034b50);
    const length = u16(offset + 28);
    const size = u32(offset + 24);
    const packed = u32(offset + 20);
    requireBackup(length <= 255 && u16(local + 26) === length && u16(local + 28) === 0
      && u32(offset + 30) === 0 && u16(offset + 34) === 0);
    const path = String.fromCharCode(...new Uint8Array(buffer, offset + 46, length));
    requireBackup(!files.has(path) && path === String.fromCharCode(...new Uint8Array(buffer, local + 30, length)));
    requireBackup(u32(offset + 8) === u32(local + 6) && u16(offset + 8) === 0
      && u32(local + 14) === u32(offset + 16) && u32(local + 18) === packed && u32(local + 22) === size);
    if (path === 'blobs/' || path === 'data/') {
      requireBackup(size === 0 && packed === 0);
    } else if (path === 'manifest.json') {
      if (size > MAX_MANIFEST_BYTES) throw new Error('tooLarge');
    } else if (path !== DATABASE_PATH) {
      requireBackup(isOneDriveBlobPath(path) && size > 0);
      blobBytes += size;
      blobCount++;
    }
    files.set(path, { size, crc: u32(offset + 16) });
    offset += 46 + length;
    local += 30 + length + packed;
  }
  const database = files.get(DATABASE_PATH);
  requireBackup(offset === end && local === start && files.get('manifest.json')?.size && database?.size);
  checkOneDriveBundleSize(database.size, blobBytes, blobCount);
  return files;
}

const zipCrcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

// JSZip's async() accumulates output before verifying its size. Bound each stream
// as it inflates, including archives whose two headers agree on a forged size.
function checkZipEntry(entry: JSZip.JSZipObject, size: number, crc: number): Promise<void> {
  // JSZip 3.10 exposes internalStream at runtime but omits it from JSZipObject's types.
  const source = entry as JSZip.JSZipObject & {
    internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>;
  };
  return new Promise((resolve, reject) => {
    let remaining = size;
    let checksum = -1;
    const stream = source.internalStream('uint8array');
    stream.on('data', (chunk) => {
      remaining -= chunk.byteLength;
      if (remaining < 0) {
        stream.pause();
        reject(new Error('invalidBackup'));
        return;
      }
      for (const byte of chunk) checksum = (checksum >>> 8) ^ zipCrcTable[(checksum ^ byte) & 255];
    }).on('error', reject).on('end', () => {
      if (remaining === 0 && (~checksum >>> 0) === crc) resolve();
      else reject(new Error('invalidBackup'));
    }).resume();
  });
}

function readBlob(blob: Blob): Promise<ArrayBuffer> {
  return typeof blob.arrayBuffer === 'function'
    ? blob.arrayBuffer()
    : new Response(blob).arrayBuffer(); // WebView 70
}

async function checkBackupZip(blob: Blob, signal?: AbortSignal): Promise<ArrayBuffer> {
  checkBackupSize(blob.size);
  try {
    const buffer = await readBlob(blob);
    const files = readBackupDirectory(buffer);
    const zip = await JSZip.loadAsync(buffer);
    const paths = new Set<string>();
    for (const [path, { size, crc }] of files) {
      checkCancelled(signal);
      if (path.endsWith('/')) continue;
      const entry = zip.file(path);
      requireBackup(entry && entry.unsafeOriginalName === path);
      await checkZipEntry(entry, size, crc);
      if (path.startsWith('blobs/')) paths.add(path);
    }
    // The shared parser inflates once per document reference, so reject replays first.
    const data = JSON.parse(await zip.file(DATABASE_PATH)!.async('string'));
    requireBackup(RESTORE_TABLES.every((table) => Array.isArray(data[table])));
    for (const doc of data.pdfDocuments) {
      if (doc.hasBlob) requireBackup(paths.delete(doc.blobPath));
    }
    requireBackup(paths.size === 0);
    return buffer;
  } catch (error) {
    if (error instanceof Error && ['tooLarge', 'cancelled'].includes(error.message)) throw error;
    throw new Error('invalidBackup');
  }
}

const RESTORE_TABLES = [
  'mistakes', 'notes', 'pdfDocuments', 'pdfPageAnnotations',
  'pdfScratchpads', 'voiceNotes', 'overviewCards', 'insightCards',
] as const;

function requireBackup(condition: unknown): asserts condition {
  if (!condition) throw new Error('invalidBackup');
}

// The shared ZIP reader checks the schema but trusts the rows and defaults absent tables to [].
// Reject broken records before presenting a confirmation or opening a write transaction.
function validateOneDriveBundle({ manifest, data, blobs }: ParsedSyncBundle): void {
  const strings = (...values: unknown[]) => values.every((value) => typeof value === 'string');
  const optionalText = (value: unknown) => value == null || typeof value === 'string';
  // Image fields are rendered directly in <img>. A backup must not cause a network request.
  const localImage = (url?: string) => url == null || url === '' ||
    (typeof url === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(url));
  const textList = (list: unknown) => Array.isArray(list) && list.every((v) => typeof v === 'string');
  const timestamp = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
  // Canvas hatching iterates across tape.width; extreme coordinates can stall that loop.
  const rectangle = (r: { id: string; x: number; y: number; width: number; height: number }) =>
    r && strings(r.id) && [r.x, r.y, r.width, r.height].every((v) => Number.isFinite(v) && Math.abs(v) <= 1e6);
  requireBackup(
    manifest.includesApiKeys === false && typeof manifest.includesOriginalFiles === 'boolean' &&
    (manifest.sourceKind === 'cloud_sync' || manifest.sourceKind === 'zip_backup') &&
    typeof manifest.exportedAt === 'string' && Number.isFinite(Date.parse(manifest.exportedAt)) &&
    manifest.counts?.originalBlobs === Object.keys(blobs).length &&
    (manifest.includesOriginalFiles || manifest.counts.originalBlobs === 0),
  );
  for (const table of RESTORE_TABLES) {
    requireBackup(manifest.counts[table] === data[table].length);
    const seen = new Set<string>();
    for (const row of data[table]) {
      requireBackup(row && typeof row === 'object' && timestamp(row.updatedAt) &&
        (row.deletedAt == null || (timestamp(row.deletedAt) && row.deletedAt > 0)));
      const isPage = table === 'pdfPageAnnotations' || table === 'pdfScratchpads';
      requireBackup(isPage || ('createdAt' in row && timestamp(row.createdAt)));
      const key = isPage
        ? ('pageKey' in row && row.pageKey) : ('uuid' in row && row.uuid);
      requireBackup(typeof key === 'string' && key.trim() && !seen.has(key));
      seen.add(key);
    }
  }

  for (const note of data.notes) {
    requireBackup(strings(note.title, note.subject, note.contentMarkdown) && textList(note.tags));
  }
  for (const item of data.mistakes) {
    requireBackup(strings(item.subject, item.analysisMarkdown, item.pitfall, item.personalNote) &&
      ERROR_REASONS.includes(item.errorReason) && textList(item.tags) && localImage(item.imageDataUrl) &&
      optionalText(item.questionText) && optionalText(item.deepReviewMarkdown) &&
      (!item.followUpMessages || (Array.isArray(item.followUpMessages) &&
        item.followUpMessages.every((m) => m && strings(m.id, m.role, m.content)))));
  }
  for (const voice of data.voiceNotes) {
    requireBackup(strings(voice.title, voice.subject, voice.transcript, voice.structuredMarkdown, voice.audioFileName) &&
      textList(voice.tags) && textList(voice.keyPoints) && textList(voice.examPoints) &&
      Array.isArray(voice.todos) && voice.todos.every((todo) => todo && strings(todo.id, todo.text)));
  }
  for (const { data: card } of data.overviewCards) {
    requireBackup(card && strings(card.title, card.subtitle, card.subject) &&
      textList(card.coreConcepts) && textList(card.keyFormulasOrSteps) && textList(card.pitfalls));
  }
  for (const card of data.insightCards) {
    requireBackup(strings(card.title, card.subject, card.summary, card.actionAdvice) &&
      ['repeated_pitfall', 'cross_chapter', 'priority_review'].includes(card.category) &&
      textList(card.relatedTags) && Array.isArray(card.refs) &&
      card.refs.every((ref) => ref && strings(ref.uuid, ref.kind, ref.label)));
  }
  const docs = new Map<string, number>();
  for (const [index, doc] of data.pdfDocuments.entries()) {
    // The reader allocates an array of labels for every page.
    if (typeof doc.pageCount === 'number' && doc.pageCount > 100_000) throw new Error('tooLarge');
    requireBackup(strings(doc.title, doc.fileName) && Number.isSafeInteger(doc.pageCount) &&
      doc.pageCount > 0 && typeof doc.hasBlob === 'boolean' &&
      doc.layerVisibility && typeof doc.layerVisibility === 'object' &&
      optionalText(doc.subject) && optionalText(doc.fileExtension) && optionalText(doc.mimeType) &&
      (doc.docType == null || ['pdf', 'word', 'excel', 'ppt', 'ebook', 'markdown',
        'text', 'image', 'comic', 'legacy_office'].includes(doc.docType)) &&
      (doc.notebookTemplate == null || ['lined', 'grid', 'dot', 'cornell'].includes(doc.notebookTemplate)) &&
      (doc.sectionLabels == null || textList(doc.sectionLabels)) &&
      (doc.tags == null || textList(doc.tags)));
    if (doc.hasBlob) {
      requireBackup(!doc.deletedAt && !doc.missingOriginalBlob && typeof doc.blobPath === 'string' &&
        (doc.blobPath.startsWith('blobs/' + doc.uuid + '.') || doc.blobPath === indexedBlobPath(index)) &&
        blobs[doc.blobPath]?.size > 0);
    } else {
      requireBackup(!doc.blobPath && (doc.deletedAt || doc.missingOriginalBlob));
    }
    const proof = (doc as TransferDocument).oneDriveOriginal;
    if (proof !== undefined) {
      requireBackup(!doc.hasBlob && !doc.deletedAt && proof &&
        Number.isSafeInteger(proof.bytes) && proof.bytes > 0 && Array.isArray(proof.blocks) &&
        proof.blocks.length === Math.ceil(proof.bytes / PROOF_BLOCK) &&
        proof.blocks.every((h) => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)));
    }
    docs.set(doc.uuid, doc.pageCount);
  }
  for (const pages of [data.pdfPageAnnotations, data.pdfScratchpads]) {
    for (const page of pages) {
      // A retained tombstone can outlive a removed page. Live out-of-range
      // annotations are never valid, including in ordinary PDFs.
      requireBackup(docs.has(page.docUuid) && (page.deletedAt ? !page.strokes.length :
        page.pageNumber <= (docs.get(page.docUuid) ?? 0)) && Number.isSafeInteger(page.pageNumber) &&
        page.pageNumber > 0 && page.pageKey === makePageKey(page.docUuid, page.pageNumber) &&
        Array.isArray(page.strokes) && page.strokes.every((stroke) =>
          stroke && strings(stroke.id, stroke.color) && Number.isFinite(stroke.size) &&
          (stroke.shapeOverride?.vertices == null || (Array.isArray(stroke.shapeOverride.vertices) &&
            stroke.shapeOverride.vertices.every((v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)))) &&
          Array.isArray(stroke.points) && stroke.points.every((point) =>
            Array.isArray(point) && point.length === 3 && point.every(Number.isFinite))));
    }
  }
  for (const page of data.pdfPageAnnotations) {
    requireBackup(Array.isArray(page.tapes) && page.tapes.every(rectangle) &&
      Array.isArray(page.elements) && page.elements.every((el) =>
        rectangle(el) && optionalText(el.text) && localImage(el.imageDataUrl)));
  }
}

export async function prepareOneDriveRestore(blob: Blob, signal?: AbortSignal): Promise<ParsedSyncBundle> {
  checkCancelled(signal);
  const result = await parseAndValidateZipBundle(await checkBackupZip(blob, signal));
  checkCancelled(signal);
  requireBackup(result.valid && result.bundle);
  result.bundle.data = normalizeDeletedPages(result.bundle.data);
  validateOneDriveBundle(result.bundle);
  return sanitizeOneDriveBundle(result.bundle);
}

export interface NotebookReplacement {
  title: string;
  version: string;
  canReplace: boolean;
  reason: 'replace' | 'remove' | 'deleted' | 'missing' | 'template' | 'protected';
}

// A decision for one preview cannot authorize a different download, even
// when the local document was left untouched between the two previews.
const previewSources = new WeakMap<NotebookReplacement, ParsedSyncBundle>();

function hasInk(page: InkPage) {
  return page.deletedAt == null && (page.strokes.length > 0 ||
    ('tapes' in page && (page.tapes.length > 0 || page.elements.length > 0)));
}

function marks(page: InkPage) {
  const ids = page.strokes.map((stroke) => 'stroke:' + stroke.id);
  if ('tapes' in page) {
    for (const tape of page.tapes) ids.push('tape:' + tape.id);
    for (const element of page.elements) ids.push('element:' + element.id);
  }
  return ids;
}

// An equal paper hash alone is not permission to clear existing ink. Compare
// annotations and scratchpads independently; neither authorizes replacing the other.
function losesInk(local: InkPage[], remote: InkPage[]) {
  if (!local.some(hasInk)) return false;
  const byKey = new Map(remote.map((row) => [row.pageKey, row]));
  const positions = new Map<string, number>();
  for (const row of remote) {
    if (!row.deletedAt) for (const id of marks(row)) positions.set(id, row.pageNumber);
  }
  for (const page of local) {
    if (!hasInk(page)) continue;
    const incoming = byKey.get(page.pageKey);
    const ids = marks(page);
    if (ids.some((id) => positions.has(id) && positions.get(id) !== page.pageNumber)) return true;
    if (incoming && mergeTimestampedRecord(page, incoming) === incoming) {
      const remaining = new Set(marks(incoming));
      if (ids.some((id) => !remaining.has(id))) return true;
    }
  }
  return false;
}

function byDocument<T extends InkPage>(pages: T[]) {
  const groups = new Map<string, T[]>();
  for (const page of pages) {
    const group = groups.get(page.docUuid) ?? [];
    group.push(page);
    groups.set(page.docUuid, group);
  }
  return groups;
}

type RestoreOptions = {
  skipped?: ReadonlySet<string>;
  signal?: AbortSignal;
  isCurrent?: () => boolean;
  checkReaders?: () => Promise<void>;
};

function requireActive(options: RestoreOptions) {
  checkCancelled(options.signal);
  if (options.isCurrent && !options.isCurrent()) throw new Error('cancelled');
}

// V2 identifies pages by position. No source PDF or proof means identity
// is unknown, even if page counts, filenames and rounded KB happen to match.
export async function notebookReplacements(bundle: ParsedSyncBundle, targetDb = db, signal?: AbortSignal) {
  const changes = new Map<string, NotebookReplacement>();
  const documents: TransferDocument[] = bundle.data.pdfDocuments;
  if (!documents.length) return changes;
  const existing = await targetDb.pdfDocuments.where('uuid').anyOf(documents.map((doc) => doc.uuid)).toArray();
  const byId = new Map(existing.map((doc) => [doc.uuid, doc]));
  const pages = byDocument(bundle.data.pdfPageAnnotations);
  const drafts = byDocument(bundle.data.pdfScratchpads);
  for (const book of documents) {
    checkCancelled(signal);
    const local = byId.get(book.uuid);
    if (!local) continue;
    const title = local.title || local.fileName;
    const blocked = (reason: NotebookReplacement['reason']) => {
      changes.set(book.uuid, { title, version: '', reason, canReplace: false });
    };
    if (local.deletedAt) {
      if (!book.deletedAt) blocked('deleted');
      continue;
    }
    if ((local.notebookTemplate ?? null) !== (book.notebookTemplate ?? null)) {
      blocked('template');
      continue;
    }
    if (book.deletedAt && mergeTimestampedRecord<SerializedPdfDocumentRecord | PdfDocumentRecord>(local, book) === local) continue;
    const annotations = await targetDb.pdfPageAnnotations.where('docUuid').equals(book.uuid).toArray();
    const scratch = await targetDb.pdfScratchpads.where('docUuid').equals(book.uuid).toArray();
    const rows = [...annotations, ...scratch];
    const original = book.blobPath ? bundle.blobs[book.blobPath] : undefined;
    const localFile = !local.missingOriginalBlob && local.pdfBlob?.size ? local.pdfBlob : undefined;
    const danger = losesInk(annotations, pages.get(book.uuid) ?? []) ||
      losesInk(scratch, drafts.get(book.uuid) ?? []);
    let proof: PaperProof | undefined;
    if (book.deletedAt) {
      if (rows.some((page) => !page.deletedAt && page.updatedAt > book.deletedAt!)) {
        blocked('protected');
        continue;
      }
      if (!rows.some(hasInk) && !book.notebookTemplate) continue;
    } else {
      const localPages = rows.some((p) => !p.deletedAt);
      let uncertain = local.pageCount !== book.pageCount ||
        (Boolean(original) && !localFile && localPages);
      const remoteInk = pages.get(book.uuid)?.some(hasInk) || drafts.get(book.uuid)?.some(hasInk);
      if (book.notebookTemplate || rows.some(hasInk) || remoteInk) {
        if (localFile) proof = await Dexie.waitFor(fileProof(localFile, signal));
        const incoming = original ? await Dexie.waitFor(fileProof(original, signal)) : book.oneDriveOriginal;
        // Filling an empty placeholder with no local marks cannot displace any ink.
        uncertain = uncertain || (Boolean(localFile) || localPages) &&
          !samePaper(proof, incoming);
      }
      if (!uncertain && !danger) continue;
      if (!original) {
        blocked('missing');
        continue;
      }
    }
    if (!proof && localFile) proof = await Dexie.waitFor(fileProof(localFile, signal));
    // Commit rechecks even same-size file edits and low-timestamp changes. Do
    // not use lastOpenedPage's updatedAt as a veto on a user's explicit choice.
    const snapshot = new Blob([JSON.stringify([{ ...local, pdfBlob: undefined }, proof, annotations, scratch])]);
    const version = JSON.stringify(await Dexie.waitFor(fileProof(snapshot, signal)));
    const decision: NotebookReplacement = {
      title, version, canReplace: true, reason: book.deletedAt ? 'remove' : 'replace',
    };
    previewSources.set(decision, bundle);
    changes.set(book.uuid, decision);
  }
  return changes;
}

// All decisions are per document. Never mix a skipped document with its remote
// annotations or drafts, or silently accept a different decision after preview.
export async function applyOneDriveRestore(
  bundle: ParsedSyncBundle,
  targetDb: StudyWorkbenchDB = db,
  confirmed: ReadonlyMap<string, NotebookReplacement> = new Map(),
  options: RestoreOptions = {},
): Promise<SyncMergeReport & { skippedDocs: number }> {
  requireActive(options);
  const tables = [...RESTORE_TABLES.map((key) => targetDb[key]), targetDb.appSettings, targetDb.pdfThumbnails];
  return targetDb.transaction('rw', tables, async (tx) => {
    const abort = () => tx.abort();
    options.signal?.addEventListener('abort', abort);
    try {
      requireActive(options);
      const skipped = new Set(options.skipped);
      const changes = await notebookReplacements(bundle, targetDb, options.signal);
      for (const [uuid, decision] of changes) {
        if (skipped.has(uuid)) continue;
        const grant = confirmed.get(uuid);
        if (!decision.canReplace || !grant?.canReplace || grant.reason !== decision.reason ||
            grant.version !== decision.version || previewSources.get(grant) !== bundle) {
          throw new Error('notebookConflict');
        }
      }
      for (const uuid of confirmed.keys()) {
        if (!changes.get(uuid)?.canReplace || skipped.has(uuid)) throw new Error('notebookConflict');
      }
      requireActive(options);
      const documents: SerializedPdfDocumentRecord[] = [];
      const blobs = { ...bundle.blobs };
      const excluded = new Set(skipped);
      const deleted = new Map<string, number>();
      const skippedDeletions = new Set<string>();
      let replaced = 0;
      for (const item of bundle.data.pdfDocuments) {
        const doc: TransferDocument = { ...item };
        delete doc.oneDriveOriginal; // Backup-only proof must never enter IndexedDB.
        const key = doc.uuid;
        const local = await targetDb.pdfDocuments.where('uuid').equals(key).first();
        if (skipped.has(key)) {
          // A concurrent older client can leave live child rows under a deleted
          // parent. Never discard them when the user opted out of this document.
          if (local?.deletedAt) skippedDeletions.add(key);
          continue;
        }
        if (local?.deletedAt) deleted.set(key, local.deletedAt);
        const keepLocal = local && mergeTimestampedRecord<SerializedPdfDocumentRecord | PdfDocumentRecord>(local, doc) === local;
        if (doc.deletedAt) {
          if (keepLocal) {
            excluded.add(key);
            continue;
          }
          deleted.set(key, doc.deletedAt);
        }
        if (confirmed.has(key) && !doc.deletedAt) {
          requireBackup(local?.id !== undefined && doc.hasBlob && doc.blobPath && blobs[doc.blobPath]);
          // Retain tombstones so the shared merge can suppress older or tied remote ink.
          await targetDb.pdfPageAnnotations.where('docUuid').equals(key).filter((p) => !p.deletedAt).delete();
          await targetDb.pdfScratchpads.where('docUuid').equals(key).filter((p) => !p.deletedAt).delete();
          const { blobPath, hasBlob, ...meta } = doc;
          requireBackup(hasBlob && blobPath);
          const pdfBlob = blobs[blobPath];
          await invalidatePdfSource(targetDb, key);
          await targetDb.pdfDocuments.put({
            ...meta, id: local.id, pdfBlob, missingOriginalBlob: false,
            fileSizeKB: Math.max(1, Math.round(pdfBlob.size / 1024)),
          });
          replaced++;
          continue;
        }
        if (!doc.deletedAt && local?.pdfBlob?.size && !local.missingOriginalBlob && !local.deletedAt) {
          // Do not put an old IDB-backed Blob back into the same record when
          // local metadata won. Annotations still participate in the merge.
          if (keepLocal) continue;
          // WebKit can invalidate a previously read IDB file on re-put. If only
          // metadata changed, keep the bytes but detach the original handle.
          if (!doc.hasBlob && typeof navigator !== 'undefined' &&
              /AppleWebKit/.test(navigator.userAgent) && !/Chrome\/|Edg\//.test(navigator.userAgent)) {
            const bytes = await Dexie.waitFor(readBlob(local.pdfBlob));
            requireBackup(bytes.byteLength === local.pdfBlob.size);
            const { hasBlob, blobPath, ...metadata } = doc;
            requireBackup(!hasBlob && !blobPath);
            const next: PdfDocumentRecord = {
              ...metadata, id: local.id, pdfBlob: new Blob([bytes], { type: local.pdfBlob.type }),
              fileSizeKB: local.fileSizeKB, missingOriginalBlob: false,
            };
            await targetDb.pdfDocuments.put(next);
            replaced++;
            continue;
          }
        }
        documents.push(doc);
      }
      requireActive(options);
      const data = {
        ...bundle.data, pdfDocuments: documents,
        pdfPageAnnotations: bundle.data.pdfPageAnnotations.filter((p) => !excluded.has(p.docUuid)),
        pdfScratchpads: bundle.data.pdfScratchpads.filter((p) => !excluded.has(p.docUuid)),
      };
      const report = await applyBundleToDatabase({ ...bundle, data, blobs }, 'smart_merge', targetDb);
      // Older clients read rows without checking deletedAt. Clear only the
      // display fields of winning tombstones, retaining their merge timestamps.
      const touched = bundle.data.pdfDocuments.map((d) => d.uuid)
        .filter((id) => !excluded.has(id) || deleted.has(id) || skippedDeletions.has(id));
      if (touched.length) {
        const isDeleted = (p: InkPage) => Boolean(p.deletedAt || deleted.has(p.docUuid));
        const scrub = (page: InkPage, annotation: boolean) => {
          const date = deleted.get(page.docUuid) ?? 0;
          Object.assign(page, cleanTombstone(page, date, annotation));
        };
        await targetDb.pdfPageAnnotations.where('docUuid').anyOf(touched).filter(isDeleted).modify((p) => scrub(p, true));
        await targetDb.pdfScratchpads.where('docUuid').anyOf(touched).filter(isDeleted).modify((p) => scrub(p, false));
      }
      if (touched.length && options.checkReaders) await Dexie.waitFor(options.checkReaders());
      requireActive(options);
      return { ...report, documentsApplied: report.documentsApplied + replaced, skippedDocs: skipped.size };
    } finally {
      options.signal?.removeEventListener('abort', abort);
    }
  });
}
