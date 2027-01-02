import { db, type StudyWorkbenchDB } from '../../db/database';
import {
  createUuid,
  type LocalSnapshotReason,
  type LocalSnapshotRecord,
  type LocalSnapshotSummary,
} from '../../db/types';
import {
  collectParsedBundleFromDb,
  encodeBundleToZipBlob,
} from '../sync/syncSerializer';

export const SNAPSHOT_CONFIG_KEY = 'localSnapshotConfig';
export const SNAPSHOT_STATE_KEY = 'localSnapshotState';
export const MAX_AUTO_SNAPSHOTS = 7;

export const SNAPSHOT_CONFIG_CHANGED_EVENT = 'folio:snapshot-config-changed';
export const DATA_RESTORED_EVENT = 'folio:data-restored';

export type SnapshotScheduleMode = 'daily' | 'before_cloud_restore';

export interface LocalSnapshotConfig {
  enabled: boolean;
  mode: SnapshotScheduleMode;
}

export interface LocalSnapshotState {
  lastAutoDate?: string;
  lastAutoSnapshotId?: string;
  lastAutoAttemptAt?: number;
  lastAutoError?: string;
}

export const DEFAULT_LOCAL_SNAPSHOT_CONFIG: LocalSnapshotConfig = {
  enabled: true,
  mode: 'daily',
};

export interface CreateSnapshotResult {
  created: boolean;
  snapshot: LocalSnapshotRecord;
  prunedIds: string[];
}

export interface DailyAutoSnapshotResult {
  created: boolean;
  snapshot?: LocalSnapshotRecord;
  skippedReason?: 'disabled' | 'already_exists' | 'error';
  error?: unknown;
}

let snapshotSeq = 0;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * 本机时区的日历日期键（YYYY-MM-DD），避免 UTC 跨日偏移导致每日快照漏触发或提前触发。
 */
export function getLocalDateKey(input: Date | number = Date.now()): string {
  const date = input instanceof Date ? input : new Date(input);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function compareSnapshotsAsc(
  a: LocalSnapshotRecord,
  b: LocalSnapshotRecord,
): number {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function makeSnapshotId(createdAt: number): string {
  snapshotSeq += 1;
  const seq = snapshotSeq.toString(36).padStart(4, '0');
  const suffix = createUuid().replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);
  return `snap-${createdAt}-${seq}-${suffix}`;
}

function normalizeSnapshotConfig(raw: unknown): LocalSnapshotConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_LOCAL_SNAPSHOT_CONFIG };
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_LOCAL_SNAPSHOT_CONFIG.enabled;
  const mode: SnapshotScheduleMode =
    obj.mode === 'before_cloud_restore' || obj.mode === 'daily'
      ? obj.mode
      : DEFAULT_LOCAL_SNAPSHOT_CONFIG.mode;
  return { enabled, mode };
}

function normalizeSnapshotState(raw: unknown): LocalSnapshotState {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  return {
    lastAutoDate: typeof obj.lastAutoDate === 'string' ? obj.lastAutoDate : undefined,
    lastAutoSnapshotId:
      typeof obj.lastAutoSnapshotId === 'string' ? obj.lastAutoSnapshotId : undefined,
    lastAutoAttemptAt:
      typeof obj.lastAutoAttemptAt === 'number' && Number.isFinite(obj.lastAutoAttemptAt)
        ? obj.lastAutoAttemptAt
        : undefined,
    lastAutoError: typeof obj.lastAutoError === 'string' ? obj.lastAutoError : undefined,
  };
}

export async function getLocalSnapshotConfig(
  targetDb: StudyWorkbenchDB = db,
): Promise<LocalSnapshotConfig> {
  const row = await targetDb.appSettings.get(SNAPSHOT_CONFIG_KEY);
  return normalizeSnapshotConfig(row?.value);
}

export async function saveLocalSnapshotConfig(
  next: LocalSnapshotConfig,
  targetDb: StudyWorkbenchDB = db,
): Promise<LocalSnapshotConfig> {
  const clean = normalizeSnapshotConfig(next);
  await targetDb.appSettings.put({ key: SNAPSHOT_CONFIG_KEY, value: clean });
  if (typeof window !== 'undefined' && targetDb === db) {
    window.dispatchEvent(new CustomEvent(SNAPSHOT_CONFIG_CHANGED_EVENT, { detail: clean }));
  }
  return clean;
}

export async function getLocalSnapshotState(
  targetDb: StudyWorkbenchDB = db,
): Promise<LocalSnapshotState> {
  const row = await targetDb.appSettings.get(SNAPSHOT_STATE_KEY);
  return normalizeSnapshotState(row?.value);
}

export function notifyDataRestored(source: 'local_snapshot' | 'cloud_sync'): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DATA_RESTORED_EVENT, { detail: { source } }));
  }
}

/**
 * 轻量列出全部快照元数据（按 createdAt、id 倒序）；绝不读取 localSnapshotPayloads 大文件表。
 */
export async function listLocalSnapshots(
  targetDb: StudyWorkbenchDB = db,
): Promise<LocalSnapshotRecord[]> {
  const all = await targetDb.localSnapshots.toArray();
  return all.sort((a, b) => -compareSnapshotsAsc(a, b));
}

export async function getSnapshotPayloadBlob(
  id: string,
  targetDb: StudyWorkbenchDB = db,
): Promise<{ meta: LocalSnapshotRecord; blob: Blob } | null> {
  const [meta, payloadRow] = await Promise.all([
    targetDb.localSnapshots.get(id),
    targetDb.localSnapshotPayloads.get(id),
  ]);
  if (!meta || !payloadRow || !payloadRow.payload) return null;
  return { meta, blob: payloadRow.payload };
}

export async function deleteLocalSnapshot(
  id: string,
  targetDb: StudyWorkbenchDB = db,
): Promise<void> {
  await targetDb.transaction(
    'rw',
    [targetDb.localSnapshots, targetDb.localSnapshotPayloads],
    async () => {
      await targetDb.localSnapshots.delete(id);
      await targetDb.localSnapshotPayloads.delete(id);
    },
  );
}

export function formatSnapshotExportFileName(meta: LocalSnapshotRecord): string {
  const d = new Date(meta.createdAt);
  const stamp = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  return `folio-snapshot-${meta.reason}-${stamp}.zip`;
}

// 兼容 WebView 70 的进程内串行互斥队列（不依赖 Web Locks）
const dbQueues = new WeakMap<StudyWorkbenchDB, Promise<void>>();

export function runWithSnapshotLock<T>(
  targetDb: StudyWorkbenchDB,
  task: () => Promise<T>,
): Promise<T> {
  const prev = dbQueues.get(targetDb) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  dbQueues.set(targetDb, tail);

  return prev.then(task).finally(() => {
    release();
    if (dbQueues.get(targetDb) === tail) {
      dbQueues.delete(targetDb);
    }
  });
}

// 按 (targetDb, localDateKey) 去重同日并发自动快照请求
const inFlightDailyByDb = new WeakMap<
  StudyWorkbenchDB,
  Map<string, Promise<DailyAutoSnapshotResult>>
>();

async function collectBundleConsistent(targetDb: StudyWorkbenchDB) {
  const readTables = [
    targetDb.mistakes,
    targetDb.notes,
    targetDb.pdfDocuments,
    targetDb.pdfPageAnnotations,
    targetDb.pdfScratchpads,
    targetDb.voiceNotes,
    targetDb.overviewCards,
    targetDb.insightCards,
    targetDb.appSettings,
  ];
  return targetDb.transaction('r', readTables, async () =>
    collectParsedBundleFromDb({
      includeOriginalFiles: true,
      sourceKind: 'zip_backup',
      targetDb,
    }),
  );
}

async function createSnapshotUnlocked(options: {
  reason: LocalSnapshotReason;
  targetDb: StudyWorkbenchDB;
  now: number;
  localDateKey?: string;
}): Promise<CreateSnapshotResult> {
  const { reason, targetDb, now, localDateKey } = options;

  // 1. 短只读事务采集全量业务数据（不含 localSnapshots/localSnapshotPayloads/pdfThumbnails，避免递归）
  const bundle = await collectBundleConsistent(targetDb);

  const summary: LocalSnapshotSummary = {
    docCount: bundle.data.pdfDocuments.filter((d) => !d.deletedAt).length,
    noteCount: bundle.data.notes.filter((n) => !n.deletedAt).length,
    mistakeCount: bundle.data.mistakes.filter((m) => !m.deletedAt).length,
  };

  // 2. 在事务外执行 ZIP 编码压缩，避免长时间占用 IndexedDB 事务
  const zipBlob = await encodeBundleToZipBlob(bundle);
  const id = makeSnapshotId(now);
  const record: LocalSnapshotRecord = {
    id,
    createdAt: now,
    reason,
    sizeBytes: zipBlob.size,
    summary,
    ...(reason === 'auto' && localDateKey ? { localDateKey } : {}),
  };

  // 3. 新增与自动淘汰置于同一读写事务；先写新记录，写入失败时 Dexie 自动回滚且绝不先删旧记录
  return targetDb.transaction(
    'rw',
    [targetDb.localSnapshots, targetDb.localSnapshotPayloads, targetDb.appSettings],
    async () => {
      if (reason === 'auto' && localDateKey) {
        const all = await targetDb.localSnapshots.toArray();
        const existingToday = all.find(
          (item) => item.reason === 'auto' && item.localDateKey === localDateKey,
        );
        if (existingToday) {
          return { created: false, snapshot: existingToday, prunedIds: [] };
        }
      }

      await targetDb.localSnapshotPayloads.put({ id, payload: zipBlob });
      await targetDb.localSnapshots.put(record);

      const prunedIds: string[] = [];
      if (reason !== 'manual') {
        const allMeta = await targetDb.localSnapshots.toArray();
        const autoMeta = allMeta.filter(
          (item) => item.reason === 'auto' || item.reason === 'pre-restore',
        );
        const excess = autoMeta.length - MAX_AUTO_SNAPSHOTS;
        if (excess > 0) {
          // 永远保护本次新提交的快照 id 不被自身淘汰（例如系统校时导致旧记录日期在未来）
          const evictionCandidates = autoMeta
            .filter((item) => item.id !== id)
            .sort(compareSnapshotsAsc);
          const toRemove = evictionCandidates.slice(0, excess);
          for (const item of toRemove) {
            prunedIds.push(item.id);
          }
          if (prunedIds.length > 0) {
            await targetDb.localSnapshots.bulkDelete(prunedIds);
            await targetDb.localSnapshotPayloads.bulkDelete(prunedIds);
          }
        }
      }

      if (reason === 'auto' && localDateKey) {
        await targetDb.appSettings.put({
          key: SNAPSHOT_STATE_KEY,
          value: {
            lastAutoDate: localDateKey,
            lastAutoSnapshotId: id,
            lastAutoAttemptAt: now,
          } satisfies LocalSnapshotState,
        });
      }

      return { created: true, snapshot: record, prunedIds };
    },
  );
}

export async function createLocalSnapshot(options: {
  reason: LocalSnapshotReason;
  targetDb?: StudyWorkbenchDB;
  now?: number;
  localDateKey?: string;
}): Promise<CreateSnapshotResult> {
  const targetDb = options.targetDb ?? db;
  const now = options.now ?? Date.now();
  return runWithSnapshotLock(targetDb, () =>
    createSnapshotUnlocked({
      reason: options.reason,
      targetDb,
      now,
      localDateKey: options.localDateKey,
    }),
  );
}

/**
 * 内部供恢复流程在已持有 snapshot lock 时复用，避免互斥锁重入死锁。
 */
export async function createSnapshotWithinLock(options: {
  reason: LocalSnapshotReason;
  targetDb: StudyWorkbenchDB;
  now?: number;
}): Promise<CreateSnapshotResult> {
  return createSnapshotUnlocked({
    reason: options.reason,
    targetDb: options.targetDb,
    now: options.now ?? Date.now(),
  });
}

/**
 * 每日本地日期首次前台空闲触发的幂等入口。
 * - 关闭或处于「每次云端恢复前」模式时直接跳过；
 * - 同日并发请求共享同一个 Promise，只写一份；
 * - 写入失败不记录 lastAutoDate，确保当天后续可重试。
 */
export function runDailyAutoSnapshotIfDue(options?: {
  targetDb?: StudyWorkbenchDB;
  now?: number;
}): Promise<DailyAutoSnapshotResult> {
  const targetDb = options?.targetDb ?? db;
  const now = options?.now ?? Date.now();
  const dateKey = getLocalDateKey(now);

  let map = inFlightDailyByDb.get(targetDb);
  if (!map) {
    map = new Map();
    inFlightDailyByDb.set(targetDb, map);
  }
  const existingPromise = map.get(dateKey);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<DailyAutoSnapshotResult> => {
    try {
      const cfg = await getLocalSnapshotConfig(targetDb);
      if (!cfg.enabled || cfg.mode !== 'daily') {
        return { created: false, skippedReason: 'disabled' };
      }

      const existing = (await targetDb.localSnapshots.toArray()).find(
        (item) => item.reason === 'auto' && item.localDateKey === dateKey,
      );
      if (existing) {
        return { created: false, skippedReason: 'already_exists', snapshot: existing };
      }

      const result = await createLocalSnapshot({
        reason: 'auto',
        targetDb,
        now,
        localDateKey: dateKey,
      });
      return {
        created: result.created,
        snapshot: result.snapshot,
        skippedReason: result.created ? undefined : 'already_exists',
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        const prevState = await getLocalSnapshotState(targetDb);
        await targetDb.appSettings.put({
          key: SNAPSHOT_STATE_KEY,
          value: {
            ...prevState,
            lastAutoAttemptAt: now,
            lastAutoError: message,
          } satisfies LocalSnapshotState,
        });
      } catch {
        // 存储不可用时忽略记录失败，保留原始错误返回
      }
      return { created: false, skippedReason: 'error', error };
    } finally {
      map?.delete(dateKey);
    }
  })();

  map.set(dateKey, task);
  return task;
}
