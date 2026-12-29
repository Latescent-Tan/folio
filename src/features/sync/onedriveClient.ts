import Dexie from 'dexie';
import JSZip from 'jszip';
import { db, makePageKey, type StudyWorkbenchDB } from '../../db/database';
import {
  ERROR_REASONS, type AppSetting, type PdfPageAnnotationRecord, type PdfScratchpadRecord,
} from '../../db/types';
import { SUPPORTED_LOCALES } from '../../i18n/types';
import {
  applyBundleToDatabase,
  collectParsedBundleFromDb,
  encodeBundleToZipBlob,
  mergeTimestampedRecord,
  parseAndValidateZipBundle,
} from '../../services/sync/syncSerializer';
import type { ParsedSyncBundle, SyncBundleData, SyncMergeReport } from '../../services/sync/types';

const ONEDRIVE_MAX_BYTES = 250_000_000; // Graph single-request upload limit
const ONEDRIVE_FILE = 'folio-backup-latest.zip';
const GRAPH_ITEM = `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${ONEDRIVE_FILE}`;
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];

class GraphError extends Error {}

function checkGraphStatus(status: number): void {
  if (status === 401) throw new GraphError('expired');
  if (status === 403) throw new GraphError('forbidden');
  if (status === 404) throw new GraphError('missing');
  if (status === 413) throw new GraphError('tooLarge');
  if (status === 408 || status === 429 || status >= 500) throw new GraphError('retry');
  if (status < 200 || status >= 300) throw new GraphError('failed');
}

function checkBackupSize(size: number): void {
  if (!Number.isSafeInteger(size) || size < ZIP_SIGNATURE.length) throw new GraphError('invalidBackup');
  if (size > ONEDRIVE_MAX_BYTES) throw new GraphError('tooLarge');
}

// Keep the timeout and caller cancellation active until the body has been read.
async function graphRequest<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  read: (response: Response) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new GraphError('network');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort);
  const timer = setTimeout(abort, timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: controller.signal,
    });
    // An expired temporary download URL does not invalidate the Graph session.
    if (!init.headers && (response.status === 401 || response.status === 403)) {
      throw new GraphError('retry');
    }
    checkGraphStatus(response.status);
    return await read(response);
  } catch (error) {
    // Fetch/JSON errors can contain the temporary URL or a response excerpt.
    if (error instanceof GraphError) throw error;
    throw new GraphError(error instanceof SyntaxError ? 'invalidBackup' : 'network');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    abort(); // Also discard unread error or PUT response bodies.
  }
}

function graphAuthorization(token: string): string {
  if (!token.trim() || /[\r\n]/.test(token)) throw new GraphError('expired');
  return `Bearer ${token}`;
}

export async function putBackup(token: string, blob: Blob, signal?: AbortSignal): Promise<void> {
  checkBackupSize(blob.size);
  await graphRequest(`${GRAPH_ITEM}:/content`, {
    method: 'PUT',
    headers: { Authorization: graphAuthorization(token), 'Content-Type': 'application/zip' },
    body: blob,
  }, 300_000, async () => undefined, signal);
}

async function readDriveItem(response: Response): Promise<{ size: number; url: string }> {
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
  const link = item['@microsoft.graph.downloadUrl'];
  if (typeof link !== 'string') throw new GraphError('invalidBackup');
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new GraphError('invalidBackup');
  }
  if (url.protocol !== 'https:' || url.username || url.password) throw new GraphError('invalidBackup');
  return { size: item.size, url: url.href };
}

async function readBackup(response: Response, expected: number): Promise<Blob> {
  const length = response.headers.get('content-length');
  if (length !== null) {
    if (!/^\d+$/.test(length)) throw new GraphError('invalidBackup');
    checkBackupSize(Number(length));
    if (Number(length) !== expected) throw new GraphError('invalidBackup');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new GraphError('invalidBackup');
  const parts: BlobPart[] = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (received + value.length > ONEDRIVE_MAX_BYTES) throw new GraphError('tooLarge');
      if (received + value.length > expected) throw new GraphError('invalidBackup');
      for (let i = 0; i < value.length && received + i < ZIP_SIGNATURE.length; i++) {
        if (value[i] !== ZIP_SIGNATURE[received + i]) throw new GraphError('invalidBackup');
      }
      received += value.length;
      parts.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (received !== expected) throw new GraphError('invalidBackup');
  return new Blob(parts, { type: 'application/zip' });
}

export async function getBackup(token: string, signal?: AbortSignal): Promise<Blob> {
  // Browser /content GETs redirect after a CORS preflight. Use Graph's equivalent
  // signed URL immediately and never forward the Graph token to the download host.
  const item = await graphRequest(`${GRAPH_ITEM}?$select=name,size,file,@microsoft.graph.downloadUrl`, {
    method: 'GET',
    headers: { Authorization: graphAuthorization(token) },
  }, 30_000, readDriveItem, signal);
  return graphRequest(item.url, { method: 'GET' }, 300_000, (response) => readBackup(response, item.size), signal);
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
const PRIVATE_FIELD = /(?:apiKeys?|tokens?|passwords?|secrets?|credentials?|authorization|cookies?|clientId|codeVerifier|pkceVerifier|accessKey(?:Id)?|deviceId|syncConfig|slotConfigs|oauthPending)$/i;

function stripPrivateFields<T>(value: T, depth = 0): T {
  if (!value || typeof value !== 'object') return value;
  if (depth > 32) throw new Error('invalidBackup');
  // Copy only branches containing a private field. In particular, do not duplicate ink points.
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const next = stripPrivateFields(value[i], depth + 1);
      if (next !== value[i]) (copy ??= value.slice())[i] = next;
    }
    return (copy ?? value) as T;
  }
  const record = value as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(record)) {
    if (PRIVATE_FIELD.test(key.replace(/[-_]/g, ''))) {
      delete (copy ??= { ...record })[key];
    } else {
      const next = stripPrivateFields(record[key], depth + 1);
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

export async function buildOneDriveBackup(includeOriginalFiles = false): Promise<Blob> {
  const bundle = sanitizeOneDriveBundle(await collectParsedBundleFromDb({
    includeOriginalFiles,
    sourceKind: 'cloud_sync',
  }));
  // Legacy imports can use titles or other non-ASCII document IDs. Keep the
  // database IDs but never allow them to supply an unsafe path to JSZip.
  if (!Object.keys(bundle.blobs).every(isOneDriveBlobPath)) {
    const files: Record<string, Blob> = {};
    bundle.data.pdfDocuments.forEach((doc, index) => {
      if (!doc.hasBlob || !doc.blobPath) return;
      const path = indexedBlobPath(index);
      files[path] = bundle.blobs[doc.blobPath];
      doc.blobPath = path;
    });
    bundle.blobs = files;
  }
  validateOneDriveBundle(bundle);
  const paths = Object.keys(bundle.blobs);
  const blobBytes = paths.reduce((sum, path) => sum + bundle.blobs[path].size, 0);
  const databaseBytes = new Blob([JSON.stringify(bundle.data)]).size;
  checkOneDriveBundleSize(databaseBytes, blobBytes, paths.length);
  bundle.manifest.totalBytesEstimate = databaseBytes + blobBytes;
  return encodeBundleToZipBlob(bundle);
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

async function checkBackupZip(blob: Blob): Promise<ArrayBuffer> {
  checkBackupSize(blob.size);
  try {
    const buffer = await readBlob(blob);
    const files = readBackupDirectory(buffer);
    const zip = await JSZip.loadAsync(buffer);
    const paths = new Set<string>();
    for (const [path, { size, crc }] of files) {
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
    if (error instanceof Error && error.message === 'tooLarge') throw error;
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
        (row.deletedAt == null || timestamp(row.deletedAt)));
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
      requireBackup(!doc.deletedAt && typeof doc.blobPath === 'string' &&
        (doc.blobPath.startsWith('blobs/' + doc.uuid + '.') || doc.blobPath === indexedBlobPath(index)) &&
        blobs[doc.blobPath]?.size > 0);
    } else {
      requireBackup(!doc.blobPath && (doc.deletedAt || doc.missingOriginalBlob));
    }
    docs.set(doc.uuid, doc.notebookTemplate ? doc.pageCount : Infinity);
  }
  for (const pages of [data.pdfPageAnnotations, data.pdfScratchpads]) {
    for (const page of pages) {
      requireBackup(page.pageNumber <= (docs.get(page.docUuid) ?? 0) && Number.isSafeInteger(page.pageNumber) &&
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

export async function prepareOneDriveRestore(blob: Blob): Promise<ParsedSyncBundle> {
  const result = await parseAndValidateZipBundle(await checkBackupZip(blob));
  requireBackup(result.valid && result.bundle);
  validateOneDriveBundle(result.bundle);
  return sanitizeOneDriveBundle(result.bundle);
}

type InkPage = PdfPageAnnotationRecord | PdfScratchpadRecord;
export interface NotebookReplacement {
  version: string;
  title: string;
}

// A page deletion and insertion can leave the PDF's length unchanged. Compare
// actual originals when available, without allocating two copies of a large file.
async function sameNotebookFile(a: Blob, b: Blob): Promise<boolean> {
  if (a.size !== b.size) return false;
  const block = 1024 * 1024;
  for (let start = 0; start < a.size; start += block) {
    const [first, second] = await Promise.all([a, b].map(async (blob) =>
      new Uint8Array(await readBlob(blob.slice(start, start + block)))));
    if (first.length !== second.length) return false;
    for (let i = 0; i < first.length; i++) if (first[i] !== second[i]) return false;
  }
  return true;
}

function elementIds(page: InkPage): string[] {
  const ids = page.strokes.map((stroke) => stroke.id);
  if ('tapes' in page) {
    for (const item of page.tapes) ids.push(item.id);
    for (const item of page.elements) ids.push(item.id);
  }
  return ids;
}

// V2 identifies a page by position. Deleting a page and adding a blank one
// can move existing strokes even when the final number of pages is unchanged.
export async function notebookReplacements(bundle: ParsedSyncBundle, targetDb = db) {
  const changes = new Map<string, NotebookReplacement>();
  const documents = bundle.data.pdfDocuments.filter((doc) => !doc.deletedAt);
  if (!documents.length) return changes;
  const existing = await targetDb.pdfDocuments.where('uuid').anyOf(documents.map((doc) => doc.uuid)).toArray();
  const byId = new Map(existing.map((doc) => [doc.uuid, doc]));
  const remotePages = new Map<string, InkPage[]>();
  for (const pages of [bundle.data.pdfPageAnnotations, bundle.data.pdfScratchpads]) {
    for (const page of pages) {
      if (page.deletedAt) continue;
      const group = remotePages.get(page.docUuid) ?? [];
      group.push(page);
      remotePages.set(page.docUuid, group);
    }
  }
  for (const book of documents) {
    const local = byId.get(book.uuid);
    if (!local || local.deletedAt) continue;
    if ((local.notebookTemplate ?? null) !== (book.notebookTemplate ?? null)) throw new Error('notebookConflict');
    if (!book.notebookTemplate) continue;
    const annotations = await targetDb.pdfPageAnnotations.where('docUuid').equals(book.uuid).toArray();
    const drafts = await targetDb.pdfScratchpads.where('docUuid').equals(book.uuid).toArray();
    const locations = new Map<string, number>();
    for (const page of remotePages.get(book.uuid) ?? []) {
      for (const id of elementIds(page)) locations.set(id, page.pageNumber);
    }
    // A deleted page may have been the only ink-bearing page. In that case
    // no surviving stroke ID can reveal the change in the underlying notebook.
    const original = book.blobPath && bundle.blobs[book.blobPath];
    const differentFile = original && local.pdfBlob?.size
      ? !await Dexie.waitFor(sameNotebookFile(original, local.pdfBlob))
      : book.fileSizeKB > 0 && local.fileSizeKB > 0 && book.fileSizeKB !== local.fileSizeKB;
    let shifted = book.pageCount !== local.pageCount || differentFile;
    let latest = local.updatedAt;
    for (const page of [...annotations, ...drafts]) {
      latest = Math.max(latest, page.updatedAt, page.deletedAt ?? 0);
      if (!shifted && !page.deletedAt) {
        shifted = elementIds(page).some((id) => locations.has(id) && locations.get(id) !== page.pageNumber);
      }
    }
    if (!shifted) continue;
    if (!book.hasBlob || book.updatedAt <= latest) throw new Error('notebookConflict');
    // A remote edit may be older than the newest local timestamp. Check each
    // row's version independently instead of binding consent to just a maximum.
    const pageVersion = (page: InkPage) => [page.pageKey, page.updatedAt, page.deletedAt];
    const version = JSON.stringify([
      local.updatedAt, local.pageCount, local.pdfBlob?.size, local.title, local.fileName,
      annotations.map(pageVersion), drafts.map(pageVersion),
    ]);
    changes.set(book.uuid, { version, title: local.title || local.fileName });
  }
  return changes;
}

// Call only after confirmation. Resolve conflicts against current local state, not a preview snapshot.
export async function applyOneDriveRestore(
  bundle: ParsedSyncBundle,
  targetDb: StudyWorkbenchDB = db,
  confirmed: ReadonlyMap<string, NotebookReplacement> = new Map(),
): Promise<SyncMergeReport> {
  const tables = [...RESTORE_TABLES.map((key) => targetDb[key]), targetDb.appSettings];
  return targetDb.transaction('rw', tables, async () => {
    // Only replace a page set explicitly listed in the confirmation. The outer
    // transaction rolls back the entire operation if either recheck or merge fails.
    for (const [uuid, replacement] of await notebookReplacements(bundle, targetDb)) {
      if (confirmed.get(uuid)?.version !== replacement.version) throw new Error('notebookConflict');
      await targetDb.pdfPageAnnotations.where('docUuid').equals(uuid).delete();
      await targetDb.pdfScratchpads.where('docUuid').equals(uuid).delete();
    }
    // The shared merge prefers any packaged blob, even if the newer local metadata wins.
    // Suppress stale originals in this transaction to keep notebook pages and ink aligned.
    const blobs = { ...bundle.blobs };
    for (const doc of bundle.data.pdfDocuments) {
      if (!doc.hasBlob || !doc.blobPath) continue;
      const local = await targetDb.pdfDocuments.where('uuid').equals(doc.uuid).first();
      if (!local || local.deletedAt || local.missingOriginalBlob || !local.pdfBlob?.size) continue;
      const keepLocal = mergeTimestampedRecord<typeof local | typeof doc>(local, doc) === local;
      if (keepLocal) delete blobs[doc.blobPath];
    }
    return applyBundleToDatabase({ ...bundle, blobs }, 'smart_merge', targetDb);
  });
}
