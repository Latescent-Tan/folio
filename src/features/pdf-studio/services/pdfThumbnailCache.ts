import { db, makePageKey, pdfSourceIdentity, type StudyWorkbenchDB } from '../../../db/database';

export const MAX_THUMBNAILS = 500;
export const MEMORY_THUMBNAILS = 32;

export async function getThumbnailUsage(targetDb = db) {
  // Read the index only. Listing all records would load up to 500 image Blobs.
  const sizes = await targetDb.pdfThumbnails.orderBy('byteSize').keys() as number[];
  return { count: sizes.length, bytes: sizes.reduce((sum, size) => sum + size, 0) };
}

// An open reader may still have a JPEG encoding in flight when the user clears the cache.
const generations = new WeakMap<StudyWorkbenchDB, number>();

// Resolve equal/reversed clock ticks using just the newest index key. All calls run
// inside the same write transaction as the access, including across reader tabs.
async function accessTime(table: StudyWorkbenchDB['pdfThumbnails']) {
  const [latest] = await table.orderBy('lastAccessedAt').reverse().limit(1).keys();
  return Math.max(Date.now(), Number(latest ?? 0) + 1);
}

export const ACCESS_FLUSH_MS = 5_000;

interface MemoryAccess {
  source: string;
  identity: object;
}

// Deduplicate by page across all open readers in this database. Only keys and
// source identities are retained, never images or references to the reader.
interface AccessBatch {
  pages: Map<string, MemoryAccess>;
  timer: ReturnType<typeof setTimeout>;
}
const pending = new WeakMap<StudyWorkbenchDB, AccessBatch>();

function markAccess(targetDb: StudyWorkbenchDB, key: string, access: MemoryAccess) {
  let batch = pending.get(targetDb);
  if (!batch) {
    batch = {
      pages: new Map(),
      timer: setTimeout(() => { void flushThumbnailAccesses(targetDb); }, ACCESS_FLUSH_MS),
    };
    pending.set(targetDb, batch);
  }
  batch.pages.delete(key);
  batch.pages.set(key, access);
}

function takeBatch(targetDb: StudyWorkbenchDB) {
  const batch = pending.get(targetDb);
  if (batch) {
    pending.delete(targetDb);
    clearTimeout(batch.timer);
  }
  return batch?.pages;
}

// Must be called inside a write transaction. Use last-hit order, even when the
// wall clock does not advance. modify() cannot recreate a deleted record.
async function applyAccesses(targetDb: StudyWorkbenchDB) {
  const pages = takeBatch(targetDb);
  if (!pages?.size) return;
  const table = targetDb.pdfThumbnails;
  let stamp = await accessTime(table);
  const stamps = new Map<string, number>();
  for (const key of pages.keys()) stamps.set(key, stamp++);
  await table.where(':id').anyOf([...pages.keys()]).modify(row => {
    const touch = pages.get(row.pageKey);
    if (!touch || row.source !== touch.source || pdfSourceIdentity(targetDb, row.docUuid) !== touch.identity) {
      return false;
    }
    row.lastAccessedAt = stamps.get(row.pageKey)!;
  });
}

export async function flushThumbnailAccesses(targetDb = db) {
  if (!pending.has(targetDb)) return;
  try {
    await targetDb.transaction('rw', targetDb.pdfThumbnails, () => applyAccesses(targetDb));
  } catch {
    // An optional recency update must never interrupt reading.
  }
}

export async function clearThumbnailCache(targetDb = db) {
  takeBatch(targetDb);
  generations.set(targetDb, (generations.get(targetDb) ?? 0) + 1);
  await targetDb.pdfThumbnails.clear();
}

/** One bounded L1 per open document. Source is independent of reading position and ink edits. */
export class PdfThumbnailCache {
  private readonly memory = new Map<number, Blob>();
  private readonly generation: number;
  private readonly identity: object;

  constructor(
    private readonly docUuid: string,
    private readonly source: string,
    private readonly targetDb = db,
  ) {
    this.generation = generations.get(targetDb) ?? 0;
    this.identity = pdfSourceIdentity(targetDb, docUuid);
  }

  private current(signal?: AbortSignal) {
    return !signal?.aborted && this.generation === (generations.get(this.targetDb) ?? 0)
      && this.identity === pdfSourceIdentity(this.targetDb, this.docUuid);
  }

  private remember(page: number, image: Blob) {
    this.memory.delete(page);
    this.memory.set(page, image);
    if (this.memory.size > MEMORY_THUMBNAILS) {
      const oldest = this.memory.keys().next().value;
      if (oldest !== undefined) this.memory.delete(oldest);
    }
  }

  async get(page: number, signal?: AbortSignal): Promise<Blob | undefined> {
    if (!this.current(signal)) return;
    const key = makePageKey(this.docUuid, page);
    let image = this.memory.get(page);
    const fromMemory = !!image;
    if (!image) {
      const table = this.targetDb.pdfThumbnails;
      try {
        // Rapid scrolling generates many misses. A miss needs no write lock.
        const row = await table.get(key);
        if (!row || !this.current(signal)) return;
        const stale = (value: typeof row) =>
          value.source !== this.source || !value.image?.size || value.image.type !== 'image/jpeg';
        if (stale(row)) {
          // Recheck under the write lock in case a new source won the race.
          await table.where(':id').equals(key)
            .and(value => this.current(signal) && value.source === row.source && stale(value)).delete();
          return;
        }
        image = row.image;
      } catch {
        return;
      }
    }

    this.remember(page, image);
    markAccess(this.targetDb, key, { source: this.source, identity: this.identity });
    // The first disk hit records recency immediately. Later memory hits share
    // the timer and are also drained before eviction or leaving the reader.
    if (!fromMemory) await flushThumbnailAccesses(this.targetDb);
    return this.current(signal) ? image : undefined;
  }

  async put(page: number, image: Blob, signal?: AbortSignal): Promise<void> {
    if (!this.current(signal) || !image.size || image.type !== 'image/jpeg') return;
    const { docUuid, source, targetDb } = this;
    const table = targetDb.pdfThumbnails;
    this.remember(page, image);
    try {
      await targetDb.transaction('rw', targetDb.pdfDocuments, table, async () => {
        // Serialize with the delete transaction. A late encode must never revive a deleted preview.
        const owner = await targetDb.pdfDocuments.where('uuid').equals(docUuid).first();
        if (!this.current(signal) || !owner || owner.deletedAt || owner.missingOriginalBlob) return;
        // Persist earlier memory hits before choosing a victim in this transaction.
        await applyAccesses(targetDb);
        await table.put({
          pageKey: makePageKey(docUuid, page), docUuid, pageNumber: page, source,
          image, byteSize: image.size, lastAccessedAt: await accessTime(table),
        });
        const excess = (await table.count()) - MAX_THUMBNAILS;
        if (excess > 0) {
          const keys = await table.orderBy('lastAccessedAt').limit(excess).primaryKeys();
          await table.bulkDelete(keys);
        }
      });
    } catch {
      // Best effort only. Keep the in-memory result when the quota is too small.
    }
  }
}
