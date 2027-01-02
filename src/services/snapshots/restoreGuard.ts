import { db, type StudyWorkbenchDB } from '../../db/database';
import type { LocalSnapshotRecord } from '../../db/types';
import { readBlobAsArrayBuffer } from '../backup/blobCompat';
import {
  applyBundleToDatabase,
  parseAndValidateZipBundle,
} from '../sync/syncSerializer';
import type { ParsedSyncBundle, SyncMergeReport } from '../sync/types';
import {
  createLocalSnapshot,
  createSnapshotWithinLock,
  getLocalSnapshotConfig,
  notifyDataRestored,
  runWithSnapshotLock,
} from './snapshotService';

export class SnapshotRestoreError extends Error {
  readonly code: 'not_found' | 'invalid' | 'pre_restore_failed' | 'apply_failed';
  readonly preRestoreSnapshot?: LocalSnapshotRecord;

  constructor(
    code: 'not_found' | 'invalid' | 'pre_restore_failed' | 'apply_failed',
    message: string,
    preRestoreSnapshot?: LocalSnapshotRecord,
  ) {
    super(message);
    this.name = 'SnapshotRestoreError';
    this.code = code;
    this.preRestoreSnapshot = preRestoreSnapshot;
  }
}

export interface RestoreLocalSnapshotResult {
  restoredFrom: LocalSnapshotRecord;
  preRestoreSnapshot: LocalSnapshotRecord;
  report: SyncMergeReport;
}

/**
 * 恢复本机快照（无论自动快照开关是否启用，均强制执行）：
 * 1. 先读取并严格校验目标快照负载到内存（即使它是最旧且本次会被淘汰的一项，也已安全读出）；
 * 2. 创建并持久化一份 pre-restore 保护快照，失败则立即终止且不改写原库；
 * 3. 在原子业务事务中执行 applyBundleToDatabase(..., 'overwrite_local')，失败则业务事务回滚且保留保护点；
 * 4. 绝不清空 localSnapshots / localSnapshotPayloads，也绝不覆盖本机密钥/云配置/诊断开关。
 */
export async function restoreLocalSnapshot(
  snapshotId: string,
  options?: {
    targetDb?: StudyWorkbenchDB;
    now?: number;
    notify?: boolean;
    /** 仅用于故障注入单测 */
    applyBundleFn?: (
      bundle: ParsedSyncBundle,
      mode: 'smart_merge' | 'overwrite_local',
      targetDb: StudyWorkbenchDB,
    ) => Promise<SyncMergeReport>;
  },
): Promise<RestoreLocalSnapshotResult> {
  const targetDb = options?.targetDb ?? db;
  const applyFn = options?.applyBundleFn ?? applyBundleToDatabase;

  const result = await runWithSnapshotLock(targetDb, async () => {
    const [meta, payloadRow] = await Promise.all([
      targetDb.localSnapshots.get(snapshotId),
      targetDb.localSnapshotPayloads.get(snapshotId),
    ]);
    if (!meta || !payloadRow || !payloadRow.payload) {
      throw new SnapshotRestoreError('not_found', 'SNAPSHOT_NOT_FOUND');
    }

    let parsedBundle: ParsedSyncBundle;
    try {
      const buffer = await readBlobAsArrayBuffer(payloadRow.payload);
      const checked = await parseAndValidateZipBundle(buffer);
      if (!checked.valid || !checked.bundle) {
        throw new SnapshotRestoreError('invalid', checked.reason || 'SNAPSHOT_INVALID');
      }
      parsedBundle = checked.bundle;
    } catch (err) {
      if (err instanceof SnapshotRestoreError) throw err;
      throw new SnapshotRestoreError(
        'invalid',
        err instanceof Error ? err.message : 'SNAPSHOT_INVALID',
      );
    }

    let preRestoreSnapshot: LocalSnapshotRecord;
    try {
      const created = await createSnapshotWithinLock({
        reason: 'pre-restore',
        targetDb,
        now: options?.now,
      });
      preRestoreSnapshot = created.snapshot;
      // 写入后立即二次校验保护点元数据与非空负载存在，绝不允许在无可用回滚点时覆盖本地
      const [savedMeta, savedPayload] = await Promise.all([
        targetDb.localSnapshots.get(preRestoreSnapshot.id),
        targetDb.localSnapshotPayloads.get(preRestoreSnapshot.id),
      ]);
      if (!savedMeta || !savedPayload?.payload || savedPayload.payload.size <= 0) {
        throw new Error('SNAPSHOT_PRE_RESTORE_MISSING');
      }
    } catch (err) {
      throw new SnapshotRestoreError(
        'pre_restore_failed',
        err instanceof Error ? err.message : 'SNAPSHOT_PRE_RESTORE_FAILED',
      );
    }

    let report: SyncMergeReport;
    try {
      report = await applyFn(parsedBundle, 'overwrite_local', targetDb);
    } catch (err) {
      throw new SnapshotRestoreError(
        'apply_failed',
        err instanceof Error ? err.message : 'SNAPSHOT_APPLY_FAILED',
        preRestoreSnapshot,
      );
    }

    return {
      restoredFrom: meta,
      preRestoreSnapshot,
      report,
    };
  });

  if (options?.notify !== false && targetDb === db) {
    notifyDataRestored('local_snapshot');
  }
  return result;
}

export interface CloudRestoreGuard {
  /**
   * 仅当快照已启用且模式为 before_cloud_restore 时，在本次云端恢复流程第一次改写本地前创建一次 pre-restore 快照。
   * 同一 guard 实例多次调用最多创建一次。
   */
  ensureProtectedOnce(): Promise<LocalSnapshotRecord | null>;
  readonly snapshot: LocalSnapshotRecord | null;
}

export function createCloudRestoreGuard(options?: {
  targetDb?: StudyWorkbenchDB;
  now?: number;
}): CloudRestoreGuard {
  const targetDb = options?.targetDb ?? db;
  let completed = false;
  let createdSnapshot: LocalSnapshotRecord | null = null;
  let pending: Promise<LocalSnapshotRecord | null> | null = null;

  return {
    get snapshot() {
      return createdSnapshot;
    },
    ensureProtectedOnce(): Promise<LocalSnapshotRecord | null> {
      if (completed) return Promise.resolve(createdSnapshot);
      if (pending) return pending;

      pending = (async () => {
        const cfg = await getLocalSnapshotConfig(targetDb);
        if (!cfg.enabled || cfg.mode !== 'before_cloud_restore') {
          completed = true;
          createdSnapshot = null;
          return null;
        }
        const res = await createLocalSnapshot({
          reason: 'pre-restore',
          targetDb,
          now: options?.now,
        });
        completed = true;
        createdSnapshot = res.snapshot;
        return createdSnapshot;
      })().finally(() => {
        pending = null;
      });

      return pending;
    },
  };
}
