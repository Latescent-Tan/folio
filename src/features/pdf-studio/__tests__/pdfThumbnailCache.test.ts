import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteNotebookPageCascade, deletePdfDocumentCascade, invalidatePdfSource, makePageKey, replaceDocumentSource,
  StudyWorkbenchDB,
} from '../../../db/database';
import type { PdfDocumentRecord, PdfThumbnailRecord } from '../../../db/types';
import { applyBundleToDatabase, collectParsedBundleFromDb } from '../../../services/sync/syncSerializer';
import {
  ACCESS_FLUSH_MS, clearThumbnailCache, flushThumbnailAccesses, getThumbnailUsage,
  MAX_THUMBNAILS, MEMORY_THUMBNAILS, PdfThumbnailCache,
} from '../services/pdfThumbnailCache';

const jpeg = new Blob(['image'], { type: 'image/jpeg' });
const doc = (uuid: string): PdfDocumentRecord => ({
  uuid, title: uuid, fileName: uuid + '.pdf', pageCount: 620, fileSizeKB: 1,
  pdfBlob: new Blob(['original']), lastOpenedPage: 1, docType: 'pdf',
  marginExpansionEnabled: false, marginRatio: 0.35,
  layerVisibility: { base: true, lecture: true, review: true }, activeLayer: 'lecture',
  createdAt: 1, updatedAt: 1, syncStatus: 'local',
});
const row = (uuid: string, page: number): PdfThumbnailRecord => ({
  docUuid: uuid, pageKey: makePageKey(uuid, page), pageNumber: page,
  image: jpeg, byteSize: jpeg.size, source: 'rev-1', lastAccessedAt: page,
});

let db: StudyWorkbenchDB;
const cache = (uuid = 'a', source = 'rev-1') => new PdfThumbnailCache(uuid, source, db);

beforeEach(() => {
  db = new StudyWorkbenchDB(`thumbnail-test-${Date.now()}-${Math.random()}`);
});
afterEach(async () => {
  await flushThumbnailAccesses(db);
  vi.useRealTimers();
  vi.restoreAllMocks();
  await db.delete();
});

describe('local thumbnail storage', () => {
  it('adds the v6 table without rewriting v5 documents, ink, settings or drafts', async () => {
    const old = new Dexie(db.name);
    const oldSchema: Record<string, string> = {};
    for (const table of db.tables) {
      if (
        table.name !== 'pdfThumbnails' &&
        table.name !== 'localSnapshots' &&
        table.name !== 'localSnapshotPayloads'
      ) {
        const { primKey, indexes } = table.schema;
        oldSchema[table.name] = [primKey, ...indexes].map(index => index.src).join(',');
      }
    }
    old.version(5).stores(oldSchema);
    await old.open();
    await old.table('pdfDocuments').add(doc('a'));
    const data = { pageKey: 'a::1', strokes: [{ id: 'ink' }], elements: [{ id: 'sticker' }] };
    await old.table('pdfPageAnnotations').add(data);
    await old.table('pdfScratchpads').add(data);
    await old.table('appSettings').add({ key: 'betaPenDiagnostics', value: true });
    old.close();
    await db.open();
    expect(db.verno).toBe(8);
    expect(await db.pdfThumbnails.count()).toBe(0);
    expect(await db.localSnapshots.count()).toBe(0);
    expect(await db.packAssets.count()).toBe(0);
    expect(await (await db.pdfDocuments.get(1))?.pdfBlob.text()).toBe('original');
    expect(await db.pdfPageAnnotations.get('a::1')).toEqual(data);
    expect(await db.pdfScratchpads.get('a::1')).toEqual(data);
    expect((await db.appSettings.get('betaPenDiagnostics'))?.value).toBe(true);
  });

  it('uses memory on revisit, IndexedDB after reopening, and validates the source', async () => {
    await db.pdfDocuments.add(doc('a'));
    const first = cache();
    await first.put(2, jpeg);
    expect(await first.get(2)).toBe(jpeg);
    await db.close();
    await db.open();
    expect(await (await cache().get(2))?.text()).toBe('image');
    expect(await cache('a', 'rev-2').get(2)).toBeUndefined();
    expect(await db.pdfThumbnails.count()).toBe(0);
  });

  it('does not open a write transaction to check a missing thumbnail', async () => {
    await db.open();
    const local = cache();
    const transactions = vi.spyOn(db, 'transaction');
    for (let i = 1; i <= 12; i++) expect(await local.get(i)).toBeUndefined();
    await flushThumbnailAccesses(db);
    expect(transactions.mock.calls.some(([mode]) => mode === 'rw')).toBe(false);
  });

  it('evicts the least recently read entry across documents and never double-counts replacements', async () => {
    await db.pdfDocuments.bulkAdd([doc('a'), doc('b')]);
    const saved = Array.from({ length: MAX_THUMBNAILS }, (_, i) => row('a', i + 1));
    await db.pdfThumbnails.bulkAdd(saved);
    vi.spyOn(Date, 'now').mockReturnValue(MAX_THUMBNAILS);
    const a = cache();
    expect(await a.get(1)).toBeDefined();
    expect((await db.pdfThumbnails.get('a::1'))?.lastAccessedAt).toBeGreaterThan(MAX_THUMBNAILS);
    await Promise.all([cache('b').put(1, jpeg), cache('b').put(2, jpeg)]);
    await a.put(4, new Blob(['updated'], { type: 'image/jpeg' }));
    expect(await db.pdfThumbnails.bulkGet(['a::2', 'a::3'])).toEqual([undefined, undefined]);
    expect(await db.pdfThumbnails.get('a::1')).toBeDefined();
    expect(await getThumbnailUsage(db)).toEqual({
      count: MAX_THUMBNAILS, bytes: (MAX_THUMBNAILS - 1) * jpeg.size + 7,
    });
  });

  it('coalesces repeated L1 hits into a single deferred transaction in last-hit order', async () => {
    await db.pdfDocuments.add(doc('a'));
    const local = cache();
    await local.put(1, jpeg);
    await local.put(2, jpeg);
    const before = (await db.pdfThumbnails.get('a::2'))!.lastAccessedAt;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const writes = vi.spyOn(db, 'transaction');
    for (let i = 0; i < 100; i++) expect(await local.get(i % 2 + 1)).toBe(jpeg);
    expect(await local.get(1)).toBe(jpeg);
    await vi.advanceTimersByTimeAsync(ACCESS_FLUSH_MS - 1);
    expect(writes).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toHaveBeenCalledOnce();
    vi.useRealTimers();
    const [one, two] = await db.pdfThumbnails.bulkGet(['a::1', 'a::2']);
    expect(two!.lastAccessedAt).toBeGreaterThan(before);
    expect(one!.lastAccessedAt).toBeGreaterThan(two!.lastAccessedAt);
    await flushThumbnailAccesses(db);
    expect(writes).toHaveBeenCalledOnce();
  });

  it('applies deferred hits before eviction, including a write from a second document', async () => {
    await db.pdfDocuments.bulkAdd([doc('a'), doc('b')]);
    const a = cache();
    await a.put(1, jpeg);
    const start = (await db.pdfThumbnails.get('a::1'))!.lastAccessedAt;
    await db.pdfThumbnails.bulkAdd(Array.from({ length: MAX_THUMBNAILS - 1 }, (_, i) => ({
      ...row('a', i + 2), lastAccessedAt: start + i + 1,
    })));
    expect(await a.get(1)).toBe(jpeg);
    await cache('b').put(1, jpeg);
    expect(await db.pdfThumbnails.get('a::1')).toBeDefined();
    expect(await db.pdfThumbnails.get('a::2')).toBeUndefined();
    expect(await db.pdfThumbnails.count()).toBe(MAX_THUMBNAILS);
  });

  it('drops pending touches on clear and never refreshes a new source at the same key', async () => {
    const id = await db.pdfDocuments.add(doc('a'));
    const first = cache();
    await first.put(1, jpeg);
    await first.get(1);
    await clearThumbnailCache(db);
    await flushThumbnailAccesses(db);
    expect(await db.pdfThumbnails.count()).toBe(0);
    const second = cache();
    await second.put(1, jpeg);
    await second.get(1);
    await replaceDocumentSource(id, { pdfBlob: new Blob(['replaced']) }, db);
    await db.pdfThumbnails.put(row('a', 1));
    await flushThumbnailAccesses(db);
    expect((await db.pdfThumbnails.get('a::1'))?.lastAccessedAt).toBe(1);
  });

  it('does not recreate a deleted row when flushing on close', async () => {
    await db.pdfDocuments.add(doc('a'));
    const a = cache();
    await a.put(1, jpeg);
    await a.get(1);
    await deletePdfDocumentCascade('a', db);
    await flushThumbnailAccesses(db);
    expect(await db.pdfThumbnails.count()).toBe(0);
  });

  it('keeps the current source and memory previews intact if a replacement rolls back', async () => {
    await db.pdfDocuments.add(doc('a'));
    const local = cache();
    await local.put(1, jpeg);
    await expect(db.transaction('rw', db.pdfThumbnails, async () => {
      await invalidatePdfSource(db, 'a');
      throw new Error('rollback');
    })).rejects.toThrow('rollback');
    expect(await local.get(1)).toBe(jpeg);
    expect(await db.pdfThumbnails.count()).toBe(1);
  });

  it('bounds in-memory entries when cache writes fail and ignores aborted rows', async () => {
    await db.pdfDocuments.add(doc('a'));
    vi.spyOn(db.pdfThumbnails, 'put').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    const local = cache();
    for (let i = 1; i <= MEMORY_THUMBNAILS; i++) await local.put(i, jpeg);
    expect(await local.get(1)).toBe(jpeg);
    await local.put(MEMORY_THUMBNAILS + 1, jpeg);
    expect(await local.get(2)).toBeUndefined();
    expect(await local.get(1)).toBe(jpeg);
    const signal = new AbortController();
    signal.abort();
    await local.put(80, jpeg, signal.signal);
    expect(await local.get(80)).toBeUndefined();
    expect(await db.pdfThumbnails.count()).toBe(0);
  });

  it('clears previews only, including pending encodes, and excludes previews from backups', async () => {
    await db.pdfDocuments.add(doc('a'));
    const original = { pageKey: 'a::1', docUuid: 'a', pageNumber: 1, updatedAt: 1,
      strokes: [{ id: 'pen' }], elements: [{ id: 'sticker' }], tapes: [{ id: 'tape' }], syncStatus: 'local' };
    await db.table('pdfPageAnnotations').put(original);
    await db.table('pdfScratchpads').put(original);
    await db.table('mistakes').put({ uuid: 'mistake' });
    await db.table('notes').put({ uuid: 'note' });
    await db.appSettings.put({ key: 'betaPenDiagnostics', value: true });
    const existing = cache();
    await existing.put(1, jpeg);
    const bundle = await collectParsedBundleFromDb({ sourceKind: 'zip_backup', includeOriginalFiles: true, targetDb: db });
    expect(bundle.data).not.toHaveProperty('pdfThumbnails');
    expect(Object.values(bundle.blobs)).toHaveLength(1);
    expect((await getThumbnailUsage(db)).bytes).toBe(jpeg.size);
    await clearThumbnailCache(db);
    expect(await existing.get(1)).toBeUndefined();
    await existing.put(2, jpeg);
    expect(await getThumbnailUsage(db)).toEqual({ count: 0, bytes: 0 });
    expect(await (await db.pdfDocuments.get(1))?.pdfBlob.text()).toBe('original');
    expect(await db.pdfPageAnnotations.get('a::1')).toEqual(original);
    expect(await db.pdfScratchpads.get('a::1')).toEqual(original);
    expect(await db.notes.count()).toBe(1);
    expect(await db.mistakes.count()).toBe(1);
    expect((await db.appSettings.get('betaPenDiagnostics'))?.value).toBe(true);
    await cache().put(1, jpeg);
    expect(await db.pdfThumbnails.count()).toBe(1);
  });

  it('removes only the deleted document’s previews, including writes completed after deletion', async () => {
    await db.pdfDocuments.bulkAdd([doc('a'), doc('b')]);
    const a = cache();
    await a.put(1, jpeg);
    await cache('b').put(1, jpeg);
    await deletePdfDocumentCascade('a', db);
    await a.put(2, jpeg);
    expect(await a.get(1)).toBeUndefined();
    expect(await db.pdfThumbnails.toCollection().primaryKeys()).toEqual(['b::1']);
    expect((await db.pdfDocuments.get(1))?.deletedAt).toBeTruthy();
    expect((await db.pdfDocuments.get(2))?.deletedAt).toBeFalsy();
  });

  it('purges thumbnails on relink or notebook reindex, even with unchanged byte size', async () => {
    const id = await db.pdfDocuments.add(doc('a'));
    const old = cache();
    await old.put(1, jpeg);
    await replaceDocumentSource(id, { pdfBlob: new Blob(['replaced']) }, db);
    await old.put(2, jpeg);
    expect(await old.get(1)).toBeUndefined();
    expect(await db.pdfThumbnails.count()).toBe(0);
    await cache().put(3, jpeg);
    await deleteNotebookPageCascade({
      docUuid: 'a', deletedPageNumber: 2, updatedBlob: new Blob(['edited']), nextPageCount: 619,
      nextFileSizeKB: 1, nextSectionLabels: [], targetDb: db,
    });
    expect(await db.pdfThumbnails.count()).toBe(0);
  });

  it('handles metadata merges, remote tombstones and overwrite restores without orphaning previews', async () => {
    await db.pdfDocuments.bulkAdd([doc('a'), doc('b')]);
    await cache().put(1, jpeg);
    const b = cache('b');
    await b.put(1, jpeg);
    const bundle = await collectParsedBundleFromDb({ sourceKind: 'cloud_sync', includeOriginalFiles: false, targetDb: db });
    bundle.data.pdfDocuments[0].deletedAt = 20;
    await applyBundleToDatabase(bundle, 'smart_merge', db);
    expect(await db.pdfThumbnails.toCollection().primaryKeys()).toEqual(['b::1']);
    await applyBundleToDatabase(bundle, 'overwrite_local', db);
    await b.put(2, jpeg);
    expect(await db.pdfThumbnails.count()).toBe(0);
  });
});
