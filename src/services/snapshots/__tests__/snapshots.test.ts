import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StudyWorkbenchDB } from '../../../db/database';
import type { MistakeRecord, SlotConfig, StudyNote } from '../../../db/types';
import { readBlobAsArrayBuffer } from '../../backup/blobCompat';
import {
  buildBackupPayload,
  importBackupPayload,
  validateBackupPayload,
} from '../../backup/backupService';
import {
  filterPublicPreferences,
  isPublicPreference,
  stripPrivateFields,
} from '../../privacy/publicDataFilter';
import {
  applyBundleToDatabase,
  buildZipBundleBlob,
  encodeBundleToZipBlob,
  mergeBundlesInMemory,
  parseAndValidateZipBundle,
} from '../../sync/syncSerializer';
import { createDefaultSyncLocalConfig, type ParsedSyncBundle } from '../../sync/types';
import { setRuntimeLocale, type AppLocale } from '../../../i18n';
import {
  applyOneDriveRestore,
  verifyOneDriveRestoreReady,
  type NotebookReplacement,
} from '../../../features/sync/onedriveClient';
import {
  appendNotebookPageFromPdfBlob,
} from '../../../features/pdf-studio/services/notebookGenerator';
import {
  createNotebookWithPackAssets,
} from '../../packs/rasterize';
import {
  MAX_AUTO_SNAPSHOTS,
  SNAPSHOT_CONFIG_KEY,
  SNAPSHOT_STATE_KEY,
  createLocalSnapshot,
  deleteLocalSnapshot,
  getLocalDateKey,
  getSnapshotPayloadBlob,
  listLocalSnapshots,
  runDailyAutoSnapshotIfDue,
  saveLocalSnapshotConfig,
} from '../snapshotService';
import {
  SnapshotRestoreError,
  createCloudRestoreGuard,
  restoreLocalSnapshot,
} from '../restoreGuard';

const createdDbNames: string[] = [];

async function makeTestDb(tag: string): Promise<StudyWorkbenchDB> {
  const dbName = `folio_snap_${tag}_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  createdDbNames.push(dbName);
  const testDb = new StudyWorkbenchDB(dbName);
  await testDb.open();
  return testDb;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (createdDbNames.length > 0) {
    const name = createdDbNames.pop()!;
    await Dexie.delete(name);
  }
});

function makeMistake(overrides: Partial<MistakeRecord> = {}): MistakeRecord {
  const now = 1_750_000_000_000;
  return {
    uuid: `m-${Math.random().toString(16).slice(2, 8)}`,
    subject: '高等数学',
    tags: ['微积分'],
    errorReason: '概念模糊',
    mastery: 'unmastered',
    solveMode: 'socratic',
    analysisMarkdown: '核心解析',
    pitfall: '漏掉边界条件',
    personalNote: '复习笔记',
    createdAt: now,
    updatedAt: now,
    syncStatus: 'local',
    deletedAt: null,
    ...overrides,
  };
}

function makeNote(overrides: Partial<StudyNote> = {}): StudyNote {
  const now = 1_750_000_000_000;
  return {
    uuid: `n-${Math.random().toString(16).slice(2, 8)}`,
    title: '笔记标题',
    subject: '材料科学',
    tags: ['晶体'],
    contentMarkdown: 'FCC 致密度 0.74',
    createdAt: now,
    updatedAt: now,
    syncStatus: 'local',
    deletedAt: null,
    ...overrides,
  };
}

async function seedRichData(testDb: StudyWorkbenchDB, docBytes: Uint8Array) {
  const pdfBlob = new Blob([docBytes as BlobPart], { type: 'application/pdf' });
  await testDb.pdfDocuments.add({
    uuid: 'doc-1',
    title: '核心讲义',
    fileName: 'lecture.pdf',
    pageCount: 2,
    fileSizeKB: Math.max(1, Math.round(docBytes.byteLength / 1024)),
    pdfBlob,
    lastOpenedPage: 1,
    marginExpansionEnabled: false,
    marginRatio: 0.35,
    layerVisibility: { base: true, lecture: true, review: true },
    activeLayer: 'lecture',
    createdAt: 1000,
    updatedAt: 1000,
    syncStatus: 'local',
    deletedAt: null,
  });
  await testDb.pdfDocuments.add({
    uuid: 'doc-deleted',
    title: '已删除文档',
    fileName: 'deleted.pdf',
    pageCount: 1,
    fileSizeKB: 0,
    pdfBlob: new Blob([]),
    lastOpenedPage: 1,
    marginExpansionEnabled: false,
    marginRatio: 0.35,
    layerVisibility: { base: true, lecture: true, review: true },
    activeLayer: 'lecture',
    createdAt: 1000,
    updatedAt: 2000,
    syncStatus: 'local',
    deletedAt: 2000,
  });
  await testDb.pdfPageAnnotations.put({
    pageKey: 'doc-1::1',
    docUuid: 'doc-1',
    pageNumber: 1,
    strokes: [
      {
        id: 'stroke-1',
        layerId: 'lecture',
        brush: 'fountain',
        lineStyle: 'solid',
        color: '#1A4D3E',
        size: 3,
        opacity: 1,
        smoothing: 0.2,
        points: [
          [10, 20, 0.5],
          [30, 40, 0.7],
        ],
        createdAt: 1500,
      },
    ],
    tapes: [],
    elements: [],
    updatedAt: 1500,
    syncStatus: 'local',
    deletedAt: null,
  });
  await testDb.pdfScratchpads.put({
    pageKey: 'doc-1::1',
    docUuid: 'doc-1',
    pageNumber: 1,
    strokes: [
      {
        id: 'pad-1',
        layerId: 'review',
        brush: 'pencil',
        lineStyle: 'solid',
        color: '#222222',
        size: 2,
        opacity: 0.9,
        smoothing: 0.1,
        points: [[5, 5, 0.4]],
        createdAt: 1600,
      },
    ],
    updatedAt: 1600,
    syncStatus: 'local',
    deletedAt: null,
  });
  await testDb.notes.add(makeNote({ uuid: 'note-alive' }));
  await testDb.notes.add(makeNote({ uuid: 'note-deleted', deletedAt: 2000, updatedAt: 2000 }));
  await testDb.mistakes.add(makeMistake({ uuid: 'm-alive' }));
  await testDb.mistakes.add(makeMistake({ uuid: 'm-deleted', deletedAt: 2000, updatedAt: 2000 }));

  const slot: SlotConfig = {
    slotId: 'review',
    presetId: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-LOCAL-ONLY-KEY-1234',
    model: 'deepseek-chat',
    rechargeUrl: '',
    balanceMode: 'active_api',
    lowBalanceThreshold: 5,
    budgetLimit: 30,
    budgetCurrency: 'CNY',
    inputPricePer1M: 2,
    outputPricePer1M: 8,
    usageResetAt: 1000,
    updatedAt: 1000,
  };
  await testDb.slotConfigs.put(slot);
  await testDb.appSettings.bulkPut([
    { key: 'appLocale', value: 'en' },
    { key: 'appTheme', value: 'dark' },
    { key: 'aiFollowUiLanguage', value: true },
    { key: 'deviceId', value: 'device-SECRET-UUID' },
    { key: 'betaPenDiagnostics', value: true },
    { key: 's3SyncConfig', value: { accessKeyId: 'AKIA-SECRET', secretAccessKey: 'S3-SECRET' } },
    { key: 'oneDriveSyncConfig', value: { accessToken: 'OD-TOKEN-SECRET' } },
    { key: 'syncConfig', value: { ...createDefaultSyncLocalConfig(), webdav: { serverUrl: 'https://dav.example.com', username: 'u', password: 'WD-PASSWORD', remotePath: '/Folio' } } },
    { key: SNAPSHOT_CONFIG_KEY, value: { enabled: true, mode: 'daily' } },
    { key: 'unknownPrivateKey', value: 'should-never-export' },
  ]);
}

describe('Dexie v6 -> v7 upgrade & snapshot storage isolation', () => {
  it('upgrades v6 cleanly to v7 keeping thumbnails and business rows intact', async () => {
    const dbName = `folio_v6_to_v7_${Date.now()}`;
    createdDbNames.push(dbName);
    const v6 = new Dexie(dbName);
    v6.version(6).stores({
      mistakes:
        '++id, &uuid, subject, *tags, errorReason, mastery, createdAt, updatedAt, syncStatus, deletedAt',
      notes: '++id, &uuid, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      slotConfigs: '&slotId, presetId, updatedAt',
      usageLogs: '++id, slotId, presetId, createdAt',
      appSettings: '&key',
      pdfDocuments:
        '++id, &uuid, title, docType, subject, *tags, updatedAt, createdAt, syncStatus, deletedAt',
      pdfPageAnnotations: '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      pdfScratchpads: '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      pdfThumbnails: '&pageKey, docUuid, lastAccessedAt, byteSize',
      voiceNotes:
        '++id, &uuid, title, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      overviewCards:
        '++id, &uuid, sourceType, sourceUuid, subject, updatedAt, createdAt, syncStatus, deletedAt',
      insightCards:
        '++id, &uuid, category, subject, createdAt, updatedAt, syncStatus, deletedAt',
    });
    await v6.open();
    await v6.table('notes').add(makeNote({ uuid: 'keep-v6-note' }));
    await v6.table('pdfThumbnails').put({
      pageKey: 'doc-1::1',
      docUuid: 'doc-1',
      pageNumber: 1,
      source: 's1',
      image: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      byteSize: 3,
      lastAccessedAt: 1000,
    });
    v6.close();

    const v7 = new StudyWorkbenchDB(dbName);
    await v7.open();
    expect(v7.verno).toBe(8);
    expect((await v7.notes.where('uuid').equals('keep-v6-note').first())?.title).toBe('笔记标题');
    expect(await v7.pdfThumbnails.count()).toBe(1);
    expect(await v7.localSnapshots.count()).toBe(0);
    expect(await v7.localSnapshotPayloads.count()).toBe(0);
    expect(await v7.packAssets.count()).toBe(0);
    v7.close();
  });

  it('lists snapshot metadata without loading payload blobs', async () => {
    const testDb = await makeTestDb('light-list');
    await seedRichData(testDb, new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]));
    await createLocalSnapshot({ reason: 'manual', targetDb: testDb, now: 1000 });

    const payloadSpy = vi.spyOn(testDb.localSnapshotPayloads, 'get');
    const payloadArraySpy = vi.spyOn(testDb.localSnapshotPayloads, 'toArray');
    const list = await listLocalSnapshots(testDb);
    expect(list).toHaveLength(1);
    expect(payloadSpy).not.toHaveBeenCalled();
    expect(payloadArraySpy).not.toHaveBeenCalled();
    testDb.close();
  });
});

describe('Snapshot creation, non-recursion, and restore rollback', () => {
  it('captures original bytes, annotations, non-deleted summary, actual zip size, and never nests history', async () => {
    const testDb = await makeTestDb('capture-no-nest');
    const originalBytes = new Uint8Array(1024).map((_, i) => i % 251);
    await seedRichData(testDb, originalBytes);

    const first = await createLocalSnapshot({ reason: 'manual', targetDb: testDb, now: 1000 });
    expect(first.snapshot.summary).toEqual({ docCount: 1, noteCount: 1, mistakeCount: 1 });

    const firstPayload = await getSnapshotPayloadBlob(first.snapshot.id, testDb);
    expect(firstPayload).not.toBeNull();
    expect(first.snapshot.sizeBytes).toBe(firstPayload!.blob.size);

    // Check archive contents exclude secrets and snapshot tables
    const zip = await JSZip.loadAsync(await readBlobAsArrayBuffer(firstPayload!.blob));
    const entryNames = Object.keys(zip.files);
    expect(entryNames.some((name) => name.includes('Snapshot') || name.includes('snapshot'))).toBe(false);
    const dbText = await zip.file('data/database.json')!.async('string');
    expect(dbText).not.toContain('sk-LOCAL-ONLY-KEY-1234');
    expect(dbText).not.toContain('AKIA-SECRET');
    expect(dbText).not.toContain('S3-SECRET');
    expect(dbText).not.toContain('OD-TOKEN-SECRET');
    expect(dbText).not.toContain('WD-PASSWORD');
    expect(dbText).not.toContain('device-SECRET-UUID');
    expect(dbText).not.toContain('should-never-export');
    expect(dbText).not.toContain('betaPenDiagnostics');
    expect(dbText).not.toContain(SNAPSHOT_CONFIG_KEY);
    expect(dbText).toContain('FCC 致密度 0.74');

    // Second snapshot must NOT grow by nesting the first snapshot
    const second = await createLocalSnapshot({ reason: 'manual', targetDb: testDb, now: 2000 });
    expect(Math.abs(second.snapshot.sizeBytes - first.snapshot.sizeBytes)).toBeLessThan(200);
    testDb.close();
  });

  it('restores real original bytes and annotations, creates pre-restore even when disabled, and supports undo', async () => {
    const testDb = await makeTestDb('restore-undo');
    const originalV1 = new Uint8Array([37, 80, 68, 70, 10, 11, 12, 13, 14, 15]);
    await seedRichData(testDb, originalV1);
    const snapV1 = await createLocalSnapshot({ reason: 'manual', targetDb: testDb, now: 1000 });

    // Disable automatic snapshots to verify local restore still enforces pre-restore
    await saveLocalSnapshotConfig({ enabled: false, mode: 'daily' }, testDb);

    // Mutate local state to V2
    const doc = (await testDb.pdfDocuments.where('uuid').equals('doc-1').first())!;
    await testDb.pdfDocuments.update(doc.id!, {
      title: '修改后V2',
      pdfBlob: new Blob([new Uint8Array([99, 98, 97])], { type: 'application/pdf' }),
    });
    await testDb.notes.where('uuid').equals('note-alive').modify({ contentMarkdown: 'V2 新正文' });
    await testDb.pdfPageAnnotations.update('doc-1::1', { strokes: [] });

    // Restore V1
    const restored = await restoreLocalSnapshot(snapV1.snapshot.id, {
      targetDb: testDb,
      now: 5000,
      notify: false,
    });
    expect(restored.preRestoreSnapshot.reason).toBe('pre-restore');

    const restoredDoc = await testDb.pdfDocuments.where('uuid').equals('doc-1').first();
    const restoredBytes = new Uint8Array(await readBlobAsArrayBuffer(restoredDoc!.pdfBlob));
    expect(Array.from(restoredBytes)).toEqual(Array.from(originalV1));
    expect(
      (await testDb.notes.where('uuid').equals('note-alive').first())?.contentMarkdown,
    ).toBe('FCC 致密度 0.74');
    expect((await testDb.pdfPageAnnotations.get('doc-1::1'))?.strokes).toHaveLength(1);
    // Secrets and snapshot config preserved
    expect((await testDb.slotConfigs.get('review'))?.apiKey).toBe('sk-LOCAL-ONLY-KEY-1234');
    expect((await testDb.appSettings.get('deviceId'))?.value).toBe('device-SECRET-UUID');
    expect((await testDb.appSettings.get('betaPenDiagnostics'))?.value).toBe(true);

    // Undo by restoring the generated pre-restore snapshot
    await restoreLocalSnapshot(restored.preRestoreSnapshot.id, {
      targetDb: testDb,
      now: 6000,
      notify: false,
    });
    expect(
      (await testDb.notes.where('uuid').equals('note-alive').first())?.contentMarkdown,
    ).toBe('V2 新正文');
    const undoneDoc = await testDb.pdfDocuments.where('uuid').equals('doc-1').first();
    const undoneBytes = new Uint8Array(await readBlobAsArrayBuffer(undoneDoc!.pdfBlob));
    expect(Array.from(undoneBytes)).toEqual([99, 98, 97]);
    testDb.close();
  });

  it('can restore the oldest auto snapshot even when creating pre-restore prunes it', async () => {
    const testDb = await makeTestDb('restore-oldest-pruned');
    await seedRichData(testDb, new Uint8Array([1, 2, 3, 4]));
    const oldest = await createLocalSnapshot({ reason: 'auto', targetDb: testDb, now: 1000 });
    for (let i = 2; i <= MAX_AUTO_SNAPSHOTS; i += 1) {
      await testDb.notes.where('uuid').equals('note-alive').modify({ contentMarkdown: `v${i}` });
      await createLocalSnapshot({ reason: 'auto', targetDb: testDb, now: i * 1000 });
    }
    expect((await listLocalSnapshots(testDb)).length).toBe(MAX_AUTO_SNAPSHOTS);

    await restoreLocalSnapshot(oldest.snapshot.id, {
      targetDb: testDb,
      now: 9000,
      notify: false,
    });
    expect(
      (await testDb.notes.where('uuid').equals('note-alive').first())?.contentMarkdown,
    ).toBe('FCC 致密度 0.74');
    // Oldest snapshot was pruned after being read into memory, cap remains 7
    const remaining = await listLocalSnapshots(testDb);
    expect(remaining).toHaveLength(MAX_AUTO_SNAPSHOTS);
    expect(remaining.some((s) => s.id === oldest.snapshot.id)).toBe(false);
    testDb.close();
  });

  it('aborts cleanly if pre-restore fails and rolls back business writes if apply fails', async () => {
    const testDb = await makeTestDb('restore-failures');
    await seedRichData(testDb, new Uint8Array([10, 20, 30]));
    const targetSnap = await createLocalSnapshot({ reason: 'manual', targetDb: testDb, now: 1000 });
    await testDb.notes.where('uuid').equals('note-alive').modify({ contentMarkdown: 'CURRENT' });

    // Case 1: pre-restore snapshot write fails -> original DB untouched
    const putSpy = vi
      .spyOn(testDb.localSnapshotPayloads, 'put')
      .mockRejectedValueOnce(new Error('QuotaExceededError'));
    await expect(
      restoreLocalSnapshot(targetSnap.snapshot.id, { targetDb: testDb, now: 2000, notify: false }),
    ).rejects.toMatchObject({ name: 'SnapshotRestoreError', code: 'pre_restore_failed' });
    putSpy.mockRestore();
    expect(
      (await testDb.notes.where('uuid').equals('note-alive').first())?.contentMarkdown,
    ).toBe('CURRENT');

    // Case 2: apply fails inside transaction -> business data rolled back, pre-restore kept
    const applyError = await restoreLocalSnapshot(targetSnap.snapshot.id, {
      targetDb: testDb,
      now: 3000,
      notify: false,
      applyBundleFn: async (bundle, mode, target) => {
        await target.transaction('rw', [target.notes], async () => {
          await target.notes.clear();
          throw new Error('simulated mid-tx failure');
        });
        return applyBundleToDatabase(bundle, mode, target);
      },
    }).catch((err: unknown) => err);

    expect(applyError).toBeInstanceOf(SnapshotRestoreError);
    expect((applyError as SnapshotRestoreError).code).toBe('apply_failed');
    expect((applyError as SnapshotRestoreError).preRestoreSnapshot).toBeDefined();
    expect(
      (await testDb.notes.where('uuid').equals('note-alive').first())?.contentMarkdown,
    ).toBe('CURRENT');
    const keptPre = await testDb.localSnapshots.get(
      (applyError as SnapshotRestoreError).preRestoreSnapshot!.id,
    );
    expect(keptPre?.reason).toBe('pre-restore');
    testDb.close();
  });

  it('rejects corrupted snapshot without creating pre-restore or touching DB', async () => {
    const testDb = await makeTestDb('corrupt-snapshot');
    await seedRichData(testDb, new Uint8Array([1, 2, 3]));
    await testDb.localSnapshots.put({
      id: 'snap-corrupt',
      createdAt: 1000,
      reason: 'manual',
      sizeBytes: 5,
      summary: { docCount: 0, noteCount: 0, mistakeCount: 0 },
    });
    await testDb.localSnapshotPayloads.put({
      id: 'snap-corrupt',
      payload: new Blob([new Uint8Array([0, 1, 2, 3, 4])]),
    });

    await expect(
      restoreLocalSnapshot('snap-corrupt', { targetDb: testDb, notify: false }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect((await listLocalSnapshots(testDb)).map((s) => s.id)).toEqual(['snap-corrupt']);
    testDb.close();
  });
});

describe('Retention cap, stable sort, failed write safety, and daily scheduler', () => {
  it('caps auto + pre-restore at 7 while never pruning manual snapshots', async () => {
    const testDb = await makeTestDb('retention-cap');
    await seedRichData(testDb, new Uint8Array([5, 6, 7]));

    const manual1 = await createLocalSnapshot({ reason: 'manual', targetDb: testDb, now: 100 });
    const manual2 = await createLocalSnapshot({ reason: 'manual', targetDb: testDb, now: 200 });

    const createdAutoIds: string[] = [];
    for (let i = 1; i <= 9; i += 1) {
      const reason = i % 2 === 0 ? 'pre-restore' : 'auto';
      const res = await createLocalSnapshot({
        reason,
        targetDb: testDb,
        now: 1000 + (i <= 2 ? 0 : i), // test tie-breaking on first two
      });
      createdAutoIds.push(res.snapshot.id);
    }

    const all = await listLocalSnapshots(testDb);
    const manuals = all.filter((s) => s.reason === 'manual');
    const autos = all.filter((s) => s.reason !== 'manual');

    expect(manuals.map((m) => m.id).sort()).toEqual([manual1.snapshot.id, manual2.snapshot.id].sort());
    expect(autos).toHaveLength(MAX_AUTO_SNAPSHOTS);
    // Oldest two autos should be gone
    expect(autos.some((s) => s.id === createdAutoIds[0])).toBe(false);
    expect(autos.some((s) => s.id === createdAutoIds[1])).toBe(false);

    // Deleting a snapshot removes both meta and payload
    await deleteLocalSnapshot(manual1.snapshot.id, testDb);
    expect(await testDb.localSnapshotPayloads.get(manual1.snapshot.id)).toBeUndefined();
    testDb.close();
  });

  it('does not delete existing auto snapshots if persisting a new snapshot fails', async () => {
    const testDb = await makeTestDb('no-delete-on-quota');
    await seedRichData(testDb, new Uint8Array([1, 2, 3]));
    for (let i = 1; i <= MAX_AUTO_SNAPSHOTS; i += 1) {
      await createLocalSnapshot({ reason: 'auto', targetDb: testDb, now: i * 1000 });
    }
    const beforeIds = (await listLocalSnapshots(testDb)).map((s) => s.id);

    const failSpy = vi
      .spyOn(testDb.localSnapshots, 'put')
      .mockRejectedValueOnce(new Error('QuotaExceededError'));
    await expect(
      createLocalSnapshot({ reason: 'auto', targetDb: testDb, now: 99_000 }),
    ).rejects.toThrow('QuotaExceededError');
    failSpy.mockRestore();

    const afterIds = (await listLocalSnapshots(testDb)).map((s) => s.id);
    expect(afterIds).toEqual(beforeIds);
    expect(await testDb.localSnapshotPayloads.count()).toBe(MAX_AUTO_SNAPSHOTS);
    testDb.close();
  });

  it('deduplicates concurrent daily auto triggers, uses local date, and retries after failure', async () => {
    const testDb = await makeTestDb('daily-idempotent');
    await seedRichData(testDb, new Uint8Array([7, 8, 9]));

    // Local 2027-01-01 00:30 (may still be 2026-12-31 in UTC)
    const day1 = new Date(2027, 0, 1, 0, 30, 0).getTime();
    const day2 = new Date(2027, 0, 2, 0, 30, 0).getTime();
    expect(getLocalDateKey(day1)).toBe('2027-01-01');
    expect(getLocalDateKey(day2)).toBe('2027-01-02');

    // First attempt fails -> retry on same local day succeeds
    const failSpy = vi
      .spyOn(testDb.localSnapshotPayloads, 'put')
      .mockRejectedValueOnce(new Error('disk full'));
    const failed = await runDailyAutoSnapshotIfDue({ targetDb: testDb, now: day1 });
    expect(failed.created).toBe(false);
    expect(failed.skippedReason).toBe('error');
    const errState = (await testDb.appSettings.get(SNAPSHOT_STATE_KEY))?.value as {
      lastAutoDate?: string;
      lastAutoError?: string;
    };
    expect(errState.lastAutoDate).toBeUndefined();
    expect(errState.lastAutoError).toContain('disk full');
    failSpy.mockRestore();

    // Concurrent calls for the same local day coalesce onto one write and return the same snapshot
    const [r1, r2, r3] = await Promise.all([
      runDailyAutoSnapshotIfDue({ targetDb: testDb, now: day1 }),
      runDailyAutoSnapshotIfDue({ targetDb: testDb, now: day1 }),
      runDailyAutoSnapshotIfDue({ targetDb: testDb, now: day1 + 60_000 }),
    ]);
    expect(new Set([r1.snapshot?.id, r2.snapshot?.id, r3.snapshot?.id]).size).toBe(1);
    expect(await testDb.localSnapshots.count()).toBe(1);
    const rSameDayAgain = await runDailyAutoSnapshotIfDue({ targetDb: testDb, now: day1 + 120_000 });
    expect(rSameDayAgain.created).toBe(false);
    expect(rSameDayAgain.skippedReason).toBe('already_exists');

    // Next local day creates a second snapshot
    const rNext = await runDailyAutoSnapshotIfDue({ targetDb: testDb, now: day2 });
    expect(rNext.created).toBe(true);
    expect(await testDb.localSnapshots.count()).toBe(2);

    // Switching mode to before_cloud_restore or disabling stops daily trigger
    const day3 = new Date(2027, 0, 3, 9, 0, 0).getTime();
    await saveLocalSnapshotConfig({ enabled: true, mode: 'before_cloud_restore' }, testDb);
    const skippedMode = await runDailyAutoSnapshotIfDue({ targetDb: testDb, now: day3 });
    expect(skippedMode.skippedReason).toBe('disabled');
    await saveLocalSnapshotConfig({ enabled: false, mode: 'daily' }, testDb);
    const skippedOff = await runDailyAutoSnapshotIfDue({ targetDb: testDb, now: day3 });
    expect(skippedOff.skippedReason).toBe('disabled');
    testDb.close();
  });
});

describe('Privacy filtering, strict ZIP validation, legacy backup compat, and cloud guard', () => {
  it('filters public preferences, strips private fields and signed URLs, and blocks includeApiKeys:true', async () => {
    expect(isPublicPreference({ key: 'appLocale', value: 'fr' })).toBe(true);
    expect(isPublicPreference({ key: 'appLocale', value: 'invalid' })).toBe(false);
    expect(isPublicPreference({ key: 's3SyncConfig', value: {} })).toBe(false);
    expect(isPublicPreference({ key: 'oneDriveSyncConfig', value: {} })).toBe(false);
    expect(isPublicPreference({ key: 'localSnapshotConfig', value: { enabled: true } })).toBe(false);
    expect(isPublicPreference({ key: 'betaPenDiagnostics', value: true })).toBe(false);
    expect(isPublicPreference({ key: 'deviceId', value: 'x' })).toBe(false);
    expect(isPublicPreference({ key: 'customSavedColors', value: ['#112233'] })).toBe(true);
    expect(isPublicPreference({ key: 'customSavedColors', value: ['not-a-hex'] })).toBe(false);

    const cleaned = stripPrivateFields({
      title: 'Note',
      apiKey: 'secret',
      extraToken: 'tok',
      sourceRef: { url: 'https://example.com/file?X-Amz-Signature=abc123&foo=1' },
      contentMarkdown: 'Keep normal text including words like token and password',
    });
    expect(cleaned).not.toHaveProperty('apiKey');
    expect(cleaned).not.toHaveProperty('extraToken');
    expect(cleaned.sourceRef.url).toBe('');
    expect(cleaned.contentMarkdown).toContain('Keep normal text');
    expect(
      filterPublicPreferences([
        { key: 'appTheme', value: 'dark' },
        { key: 's3SyncConfig', value: { secret: '1' } },
      ]),
    ).toEqual([{ key: 'appTheme', value: 'dark' }]);

    const testDb = await makeTestDb('json-privacy');
    await seedRichData(testDb, new Uint8Array([1, 2, 3]));
    const exported = await buildBackupPayload({ includeApiKeys: true, targetDb: testDb });
    expect(exported.includesApiKeys).toBe(false);
    expect(exported.data.slotConfigs?.every((c) => c.apiKey === '')).toBe(true);
    expect(exported.data.appSettings?.map((s) => s.key).sort()).toEqual([
      'aiFollowUiLanguage',
      'appLocale',
      'appTheme',
    ]);

    // Legacy StudyWorkbench v1 JSON import remains compatible and never injects or overwrites keys
    const legacyJson = {
      schemaVersion: 1 as const,
      appName: 'StudyWorkbench' as const,
      exportedAt: new Date().toISOString(),
      includesApiKeys: true,
      data: {
        mistakes: [makeMistake({ uuid: 'legacy-m1' })],
        notes: [makeNote({ uuid: 'legacy-n1' })],
        slotConfigs: [
          {
            slotId: 'review' as const,
            presetId: 'deepseek' as const,
            baseUrl: 'https://api.deepseek.com/v1',
            apiKey: 'sk-INJECTED-ATTACK',
            model: 'deepseek-chat',
            rechargeUrl: '',
            balanceMode: 'active_api' as const,
            lowBalanceThreshold: 5,
            budgetLimit: 30,
            budgetCurrency: 'CNY' as const,
            inputPricePer1M: 2,
            outputPricePer1M: 8,
            usageResetAt: 1000,
            updatedAt: 1000,
          },
          {
            slotId: 'vision' as const,
            presetId: 'openrouter' as const,
            baseUrl: 'https://openrouter.ai/api/v1',
            apiKey: 'sk-INJECTED-INTO-EMPTY',
            model: 'gpt-4o-mini',
            rechargeUrl: '',
            balanceMode: 'local_estimate' as const,
            lowBalanceThreshold: 5,
            budgetLimit: 10,
            budgetCurrency: 'USD' as const,
            inputPricePer1M: 1,
            outputPricePer1M: 3,
            usageResetAt: 1000,
            updatedAt: 1000,
          },
        ],
      },
    };
    expect(validateBackupPayload(legacyJson).valid).toBe(true);
    await importBackupPayload(legacyJson, 'replace', testDb);
    expect((await testDb.slotConfigs.get('review'))?.apiKey).toBe('sk-LOCAL-ONLY-KEY-1234');
    expect((await testDb.slotConfigs.get('vision'))?.apiKey).toBe('');
    expect((await testDb.mistakes.where('uuid').equals('legacy-m1').first())?.pitfall).toBe(
      '漏掉边界条件',
    );
    testDb.close();
  });

  it('rejects ZIP archives with missing tables or missing original blobs instead of treating them as empty', async () => {
    const testDb = await makeTestDb('strict-zip');
    await seedRichData(testDb, new Uint8Array([1, 2, 3, 4, 5]));
    const { blob } = await buildZipBundleBlob({
      includeOriginalFiles: true,
      sourceKind: 'zip_backup',
      targetDb: testDb,
    });

    // Legacy StudyWorkbench appName v2 ZIP still accepted
    const legacyZip = await JSZip.loadAsync(await readBlobAsArrayBuffer(blob));
    const manifest = JSON.parse(await legacyZip.file('manifest.json')!.async('string'));
    manifest.appName = 'StudyWorkbench';
    legacyZip.file('manifest.json', JSON.stringify(manifest));
    const legacyBuf = await legacyZip.generateAsync({ type: 'uint8array' });
    expect((await parseAndValidateZipBundle(legacyBuf)).valid).toBe(true);

    // Missing table rejected
    const missingTableZip = await JSZip.loadAsync(await readBlobAsArrayBuffer(blob));
    const dbData = JSON.parse(await missingTableZip.file('data/database.json')!.async('string'));
    delete dbData.voiceNotes;
    missingTableZip.file('data/database.json', JSON.stringify(dbData));
    const missingTableBuf = await missingTableZip.generateAsync({ type: 'uint8array' });
    expect((await parseAndValidateZipBundle(missingTableBuf)).valid).toBe(false);

    // Missing referenced blob rejected
    const missingBlobZip = await JSZip.loadAsync(await readBlobAsArrayBuffer(blob));
    missingBlobZip.remove('blobs/doc-1.bin');
    const docEntry = Object.keys(missingBlobZip.files).find((k) => k.startsWith('blobs/doc-1'));
    if (docEntry) missingBlobZip.remove(docEntry);
    const missingBlobBuf = await missingBlobZip.generateAsync({ type: 'uint8array' });
    expect((await parseAndValidateZipBundle(missingBlobBuf)).valid).toBe(false);
    testDb.close();
  });

  it('enforces cloud restore guard policy once in before_cloud_restore mode and skips when disabled or conflicted', async () => {
    const testDb = await makeTestDb('cloud-guard');
    await seedRichData(testDb, new Uint8Array([1, 2, 3, 4]));

    // Daily mode -> cloud guard creates NO snapshot
    await saveLocalSnapshotConfig({ enabled: true, mode: 'daily' }, testDb);
    const dailyGuard = createCloudRestoreGuard({ targetDb: testDb, now: 1000 });
    expect(await dailyGuard.ensureProtectedOnce()).toBeNull();
    expect(await testDb.localSnapshots.count()).toBe(0);

    // Disabled -> cloud guard creates NO snapshot
    await saveLocalSnapshotConfig({ enabled: false, mode: 'before_cloud_restore' }, testDb);
    const offGuard = createCloudRestoreGuard({ targetDb: testDb, now: 2000 });
    expect(await offGuard.ensureProtectedOnce()).toBeNull();
    expect(await testDb.localSnapshots.count()).toBe(0);

    // Enabled + before_cloud_restore -> creates exactly ONCE per guard
    await saveLocalSnapshotConfig({ enabled: true, mode: 'before_cloud_restore' }, testDb);
    const activeGuard = createCloudRestoreGuard({ targetDb: testDb, now: 3000 });
    const [s1, s2] = await Promise.all([
      activeGuard.ensureProtectedOnce(),
      activeGuard.ensureProtectedOnce(),
    ]);
    expect(s1).not.toBeNull();
    expect(s1?.id).toBe(s2?.id);
    expect(s1?.reason).toBe('pre-restore');
    expect(await testDb.localSnapshots.count()).toBe(1);

    // OneDrive pre-flight conflict check throws BEFORE snapshot guard is invoked
    const { blob } = await buildZipBundleBlob({
      includeOriginalFiles: false,
      sourceKind: 'cloud_sync',
      targetDb: testDb,
    });
    const parsed = await parseAndValidateZipBundle(blob);
    parsed.bundle!.data.pdfDocuments[0].pageCount = 99;
    const beforeCount = await testDb.localSnapshots.count();
    await expect(
      verifyOneDriveRestoreReady(
        parsed.bundle!,
        testDb,
        new Map<string, NotebookReplacement>(),
      ),
    ).rejects.toThrow('notebookConflict');
    expect(await testDb.localSnapshots.count()).toBe(beforeCount);

    testDb.close();
  });
});

describe('Backup & snapshot consistency regressions', () => {
  it('legacyPrivacy: strips sensitive slot URLs, extra auth fields, and refuses pairing local keys with imported URLs', async () => {
    const testDb = await makeTestDb('legacy-privacy');
    await testDb.slotConfigs.bulkPut([
      {
        slotId: 'vision',
        presetId: 'custom',
        baseUrl: 'https://api.example.com/v1?api_key=qa-secret-url',
        apiKey: 'sk-REAL-LOCAL-KEY',
        model: 'gpt-4o-mini',
        rechargeUrl: 'https://pay.example.com/topup?signature=qa-secret-sig',
        balanceMode: 'local_estimate',
        lowBalanceThreshold: 5,
        budgetLimit: 10,
        budgetCurrency: 'USD',
        inputPricePer1M: 1,
        outputPricePer1M: 2,
        usageResetAt: 1000,
        updatedAt: 1000,
        // Simulate legacy poisoned extra fields
        ...({
          authToken: 'qa-legacy-auth-token',
          customAuthorization: 'Bearer qa-legacy-bearer',
          extraSecret: 'qa-legacy-secret',
        } as unknown as Partial<SlotConfig>),
      },
      {
        slotId: 'review',
        presetId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-DEEPSEEK-LOCAL',
        model: 'deepseek-chat',
        rechargeUrl: 'https://platform.deepseek.com/top_up',
        balanceMode: 'active_api',
        lowBalanceThreshold: 5,
        budgetLimit: 30,
        budgetCurrency: 'CNY',
        inputPricePer1M: 2,
        outputPricePer1M: 8,
        usageResetAt: 1000,
        updatedAt: 1000,
      },
    ]);

    const payload = await buildBackupPayload({ includeApiKeys: true, targetDb: testDb });
    const serialized = JSON.stringify(payload);
    expect(payload.includesApiKeys).toBe(false);
    expect(serialized).not.toContain('qa-secret-url');
    expect(serialized).not.toContain('qa-secret-sig');
    expect(serialized).not.toContain('qa-legacy-auth-token');
    expect(serialized).not.toContain('qa-legacy-bearer');
    expect(serialized).not.toContain('qa-legacy-secret');
    expect(serialized).not.toContain('sk-REAL-LOCAL-KEY');
    expect(serialized).not.toContain('sk-DEEPSEEK-LOCAL');

    const exportedVision = payload.data.slotConfigs?.find((c) => c.slotId === 'vision');
    const exportedReview = payload.data.slotConfigs?.find((c) => c.slotId === 'review');
    expect(exportedVision?.apiKey).toBe('');
    expect(exportedVision?.baseUrl).toBe('');
    expect(exportedVision?.rechargeUrl).toBe('');
    // Safe normal URLs remain usable
    expect(exportedReview?.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(exportedReview?.rechargeUrl).toBe('https://platform.deepseek.com/top_up');

    // Import with a hostile server URL must NOT pair local apiKey with the foreign URL or overwrite active connection
    await importBackupPayload(
      {
        schemaVersion: 1,
        appName: 'StudyWorkbench',
        exportedAt: new Date().toISOString(),
        includesApiKeys: false,
        data: {
          mistakes: [],
          notes: [],
          slotConfigs: [
            {
              slotId: 'review',
              presetId: 'custom',
              baseUrl: 'https://attacker.example.invalid/v1',
              apiKey: 'sk-HOSTILE',
              model: 'evil-model',
              rechargeUrl: 'https://attacker.example.invalid/pay',
              balanceMode: 'local_estimate',
              lowBalanceThreshold: 1,
              budgetLimit: 1,
              budgetCurrency: 'USD',
              inputPricePer1M: 0,
              outputPricePer1M: 0,
              usageResetAt: 1000,
              updatedAt: 2000,
            },
          ],
        },
      },
      'replace',
      testDb,
    );
    const afterReview = await testDb.slotConfigs.get('review');
    expect(afterReview?.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(afterReview?.apiKey).toBe('sk-DEEPSEEK-LOCAL');
    expect(afterReview?.model).toBe('deepseek-chat');
    testDb.close();
  });

  it('legacyUsage: preserves valid finite UsageLog token counts & boolean while stripping credential tokens', async () => {
    const cleaned = stripPrivateFields({
      slotId: 'review',
      presetId: 'deepseek',
      model: 'deepseek-chat',
      promptTokens: 120,
      completionTokens: 45,
      totalTokens: 165,
      isEstimatedTokens: false,
      estimatedCost: 0.012,
      currency: 'CNY',
      usageNote: 'normal-note',
      createdAt: 1000,
      // Poisoned / real credentials must still be stripped
      accessToken: 'real-access-token',
      refreshToken: 'real-refresh-token',
      oauthTokens: 999,
      arbitraryToken: 'should-drop',
    });
    expect(cleaned.promptTokens).toBe(120);
    expect(cleaned.completionTokens).toBe(45);
    expect(cleaned.totalTokens).toBe(165);
    expect(cleaned.isEstimatedTokens).toBe(false);
    expect(cleaned.usageNote).toBe('normal-note');
    expect(cleaned).not.toHaveProperty('accessToken');
    expect(cleaned).not.toHaveProperty('refreshToken');
    expect(cleaned).not.toHaveProperty('oauthTokens');
    expect(cleaned).not.toHaveProperty('arbitraryToken');

    // Wrong types or non-finite values under *Tokens are still stripped
    const badTypes = stripPrivateFields({
      promptTokens: 'eyJ-secret-string',
      completionTokens: -1,
      totalTokens: Number.POSITIVE_INFINITY,
      isEstimatedTokens: 'true',
    });
    expect(badTypes).not.toHaveProperty('promptTokens');
    expect(badTypes).not.toHaveProperty('completionTokens');
    expect(badTypes).not.toHaveProperty('totalTokens');
    expect(badTypes).not.toHaveProperty('isEstimatedTokens');

    // Full offline JSON export -> validate -> import round-trip
    const srcDb = await makeTestDb('usage-src');
    const dstDb = await makeTestDb('usage-dst');
    await srcDb.usageLogs.add({
      slotId: 'review',
      presetId: 'deepseek',
      model: 'deepseek-chat',
      promptTokens: 320,
      completionTokens: 80,
      totalTokens: 400,
      estimatedCost: 0.02,
      currency: 'CNY',
      isEstimatedTokens: true,
      usageNote: 'ok',
      createdAt: 5000,
    });
    const exported = await buildBackupPayload({ targetDb: srcDb });
    const roundTripped = JSON.parse(JSON.stringify(exported)) as unknown;
    const validated = validateBackupPayload(roundTripped);
    expect(validated.valid).toBe(true);
    await importBackupPayload(validated.payload!, 'replace', dstDb);
    const logs = await dstDb.usageLogs.toArray();
    expect(logs).toHaveLength(1);
    expect(logs[0].promptTokens).toBe(320);
    expect(logs[0].completionTokens).toBe(80);
    expect(logs[0].totalTokens).toBe(400);
    expect(logs[0].isEstimatedTokens).toBe(true);
    expect(logs[0].usageNote).toBe('ok');
    srcDb.close();
    dstDb.close();
  });

  it('latestOriginal: picks original bytes from timestamp winner in both directions and rejects cross-doc aliasing', async () => {
    const makeDocBundle = (opts: {
      uuid?: string;
      blobPath?: string;
      updatedAt: number;
      deletedAt?: number | null;
      bytesText?: string;
      hasBlob?: boolean;
    }): ParsedSyncBundle => {
      const uuid = opts.uuid ?? 'same-doc';
      const blobPath = opts.blobPath ?? `blobs/${uuid}.pdf`;
      const hasBlob = opts.hasBlob ?? Boolean(opts.bytesText);
      const blobs: Record<string, Blob> = {};
      if (hasBlob && opts.bytesText !== undefined) {
        blobs[blobPath] = new Blob([opts.bytesText], { type: 'application/pdf' });
      }
      return {
        manifest: {
          schemaVersion: 2,
          appName: 'Folio',
          sourceKind: 'cloud_sync',
          exportedAt: '2027-01-01T00:00:00.000Z',
          includesApiKeys: false,
          includesOriginalFiles: Object.keys(blobs).length > 0,
          counts: {
            mistakes: 0,
            notes: 0,
            pdfDocuments: 1,
            originalBlobs: Object.keys(blobs).length,
            pdfPageAnnotations: 0,
            pdfScratchpads: 0,
            voiceNotes: 0,
            overviewCards: 0,
            insightCards: 0,
          },
          totalBytesEstimate: 100,
        },
        data: {
          mistakes: [],
          notes: [],
          pdfDocuments: [
            {
              uuid,
              title: `doc-${opts.updatedAt}`,
              fileName: 'doc.pdf',
              fileExtension: '.pdf',
              mimeType: 'application/pdf',
              pageCount: 1,
              fileSizeKB: 1,
              lastOpenedPage: 1,
              marginExpansionEnabled: false,
              marginRatio: 0.35,
              layerVisibility: { base: true, lecture: true, review: true },
              activeLayer: 'lecture',
              createdAt: 1,
              updatedAt: opts.updatedAt,
              syncStatus: 'local',
              deletedAt: opts.deletedAt ?? null,
              hasBlob,
              blobPath: hasBlob ? blobPath : undefined,
              missingOriginalBlob: !opts.deletedAt && !hasBlob,
            },
          ],
          pdfPageAnnotations: [],
          pdfScratchpads: [],
          voiceNotes: [],
          overviewCards: [],
          insightCards: [],
        },
        blobs,
      };
    };

    // Remote newer (10 > 1), same path -> MUST pick original2
    const mergedRemoteNew = mergeBundlesInMemory(
      makeDocBundle({ updatedAt: 1, bytesText: 'original1' }),
      makeDocBundle({ updatedAt: 10, bytesText: 'original2' }),
    );
    expect(
      new TextDecoder().decode(await readBlobAsArrayBuffer(mergedRemoteNew.blobs['blobs/same-doc.pdf'])),
    ).toBe('original2');

    // Local newer (10 > 1), same path -> MUST pick original1
    const mergedLocalNew = mergeBundlesInMemory(
      makeDocBundle({ updatedAt: 10, bytesText: 'original1' }),
      makeDocBundle({ updatedAt: 1, bytesText: 'original2' }),
    );
    expect(
      new TextDecoder().decode(await readBlobAsArrayBuffer(mergedLocalNew.blobs['blobs/same-doc.pdf'])),
    ).toBe('original1');

    // Winner alive without blob falls back to loser's same-uuid blob
    const mergedFallback = mergeBundlesInMemory(
      makeDocBundle({ updatedAt: 20, hasBlob: false }),
      makeDocBundle({ updatedAt: 10, bytesText: 'original2' }),
    );
    expect(mergedFallback.data.pdfDocuments[0].hasBlob).toBe(true);
    expect(
      new TextDecoder().decode(await readBlobAsArrayBuffer(mergedFallback.blobs['blobs/same-doc.pdf'])),
    ).toBe('original2');

    // smart_merge into DB keeps newer local blob when incoming is older
    const dbNewer = await makeTestDb('smart-merge-local-newer');
    await seedRichData(dbNewer, new TextEncoder().encode('local-newer-bytes'));
    await dbNewer.pdfDocuments.where('uuid').equals('doc-1').modify({ updatedAt: 5000 });
    await applyBundleToDatabase(
      makeDocBundle({ uuid: 'doc-1', updatedAt: 1000, bytesText: 'remote-older-bytes' }),
      'smart_merge',
      dbNewer,
    );
    const localAfterOld = await dbNewer.pdfDocuments.where('uuid').equals('doc-1').first();
    expect(new TextDecoder().decode(await readBlobAsArrayBuffer(localAfterOld!.pdfBlob))).toBe(
      'local-newer-bytes',
    );
    // And replaces when incoming is newer
    await applyBundleToDatabase(
      makeDocBundle({ uuid: 'doc-1', updatedAt: 9000, bytesText: 'remote-newer-bytes' }),
      'smart_merge',
      dbNewer,
    );
    const localAfterNew = await dbNewer.pdfDocuments.where('uuid').equals('doc-1').first();
    expect(new TextDecoder().decode(await readBlobAsArrayBuffer(localAfterNew!.pdfBlob))).toBe(
      'remote-newer-bytes',
    );
    dbNewer.close();

    // Cross-document blob aliasing rejected by ZIP validator
    const aliasedZip = await encodeBundleToZipBlob(
      makeDocBundle({ uuid: 'doc-a', updatedAt: 10, bytesText: 'bytes-a' }),
    );
    const z = await JSZip.loadAsync(await readBlobAsArrayBuffer(aliasedZip));
    const parsedDb = JSON.parse(await z.file('data/database.json')!.async('string'));
    parsedDb.pdfDocuments[0].uuid = 'doc-b';
    z.file('data/database.json', JSON.stringify(parsedDb));
    const aliasedRes = await parseAndValidateZipBundle(await z.generateAsync({ type: 'uint8array' }));
    expect(aliasedRes.valid).toBe(false);
    expect(aliasedRes.errorCode).toBe('invalid_blob_path');
  });

  it('tombstoneRemovesOriginal & mergedZipReadable: drops deleted/replaced/stale blobs and round-trips encode -> parse', async () => {
    const makeSingleDoc = (opts: {
      ext: string;
      updatedAt: number;
      deletedAt?: number | null;
      bytesText?: string;
    }): ParsedSyncBundle => {
      const uuid = 'doc-tomb';
      const blobPath = `blobs/${uuid}${opts.ext}`;
      const blobs: Record<string, Blob> = {};
      if (opts.bytesText !== undefined) {
        blobs[blobPath] = new Blob([opts.bytesText], { type: 'application/octet-stream' });
      }
      return {
        manifest: {
          schemaVersion: 2,
          appName: 'Folio',
          sourceKind: 'cloud_sync',
          exportedAt: '2027-01-01T00:00:00.000Z',
          includesApiKeys: false,
          includesOriginalFiles: Object.keys(blobs).length > 0,
          counts: {
            mistakes: 0,
            notes: 0,
            pdfDocuments: 1,
            originalBlobs: Object.keys(blobs).length,
            pdfPageAnnotations: 0,
            pdfScratchpads: 0,
            voiceNotes: 0,
            overviewCards: 0,
            insightCards: 0,
          },
          totalBytesEstimate: 50,
        },
        data: {
          mistakes: [],
          notes: [],
          pdfDocuments: [
            {
              uuid,
              title: 't',
              fileName: `doc${opts.ext}`,
              fileExtension: opts.ext,
              pageCount: 1,
              fileSizeKB: 1,
              lastOpenedPage: 1,
              marginExpansionEnabled: false,
              marginRatio: 0.35,
              layerVisibility: { base: true, lecture: true, review: true },
              activeLayer: 'lecture',
              createdAt: 1,
              updatedAt: opts.updatedAt,
              syncStatus: 'local',
              deletedAt: opts.deletedAt ?? null,
              hasBlob: opts.bytesText !== undefined,
              blobPath: opts.bytesText !== undefined ? blobPath : undefined,
            },
          ],
          pdfPageAnnotations: [],
          pdfScratchpads: [],
          voiceNotes: [],
          overviewCards: [],
          insightCards: [],
        },
        blobs,
      };
    };

    // Case 1: remote has original, local tombstone deletedAt=30 -> no blob left, zip readable
    const mergedDeleted = mergeBundlesInMemory(
      makeSingleDoc({ ext: '.pdf', updatedAt: 30, deletedAt: 30 }),
      makeSingleDoc({ ext: '.pdf', updatedAt: 10, bytesText: 'stale-remote-bytes' }),
    );
    expect(Object.keys(mergedDeleted.blobs)).toHaveLength(0);
    expect(mergedDeleted.manifest.counts.originalBlobs).toBe(0);
    expect(mergedDeleted.manifest.includesOriginalFiles).toBe(false);
    const deletedZip = await encodeBundleToZipBlob(mergedDeleted);
    const parsedDeleted = await parseAndValidateZipBundle(deletedZip);
    expect(parsedDeleted.valid).toBe(true);
    expect(Object.keys(parsedDeleted.bundle!.blobs)).toHaveLength(0);

    // Case 2: extension changed (.pdf -> .docx) -> only .docx retained, zip readable
    const mergedRenamed = mergeBundlesInMemory(
      makeSingleDoc({ ext: '.docx', updatedAt: 25, bytesText: 'new-docx' }),
      makeSingleDoc({ ext: '.pdf', updatedAt: 10, bytesText: 'old-pdf' }),
    );
    expect(Object.keys(mergedRenamed.blobs)).toEqual(['blobs/doc-tomb.docx']);
    expect(mergedRenamed.manifest.counts.originalBlobs).toBe(1);
    const renamedZip = await encodeBundleToZipBlob(mergedRenamed);
    const parsedRenamed = await parseAndValidateZipBundle(renamedZip);
    expect(parsedRenamed.valid).toBe(true);
    expect(Object.keys(parsedRenamed.bundle!.blobs)).toEqual(['blobs/doc-tomb.docx']);

    // Case 3: extra unreferenced blob in ZIP rejected
    const extraZip = await JSZip.loadAsync(await readBlobAsArrayBuffer(renamedZip));
    extraZip.file('blobs/orphan.pdf', new Uint8Array([1, 2, 3]));
    const extraRes = await parseAndValidateZipBundle(await extraZip.generateAsync({ type: 'uint8array' }));
    expect(extraRes.valid).toBe(false);
    expect(extraRes.errorCode).toBe('extra_blob');

    // Case 4: extra smuggled fields in manifest/data are stripped cleanly
    const smuggledZip = await JSZip.loadAsync(await readBlobAsArrayBuffer(renamedZip));
    const smuggledManifest = JSON.parse(await smuggledZip.file('manifest.json')!.async('string'));
    smuggledManifest.extraSecret = 'do-not-keep';
    smuggledZip.file('manifest.json', JSON.stringify(smuggledManifest));
    const smuggledRes = await parseAndValidateZipBundle(
      await smuggledZip.generateAsync({ type: 'uint8array' }),
    );
    expect(smuggledRes.valid).toBe(true);
    expect(smuggledRes.bundle!.manifest as unknown as Record<string, unknown>).not.toHaveProperty(
      'extraSecret',
    );
  });

  it('rollbackPointSurvivesClockChange: 7 future-dated auto snapshots never evict the new pre-restore protection point', async () => {
    const testDb = await makeTestDb('clock-change-rollback');
    await seedRichData(testDb, new Uint8Array([1, 2, 3, 4]));
    const targetSnap = await createLocalSnapshot({ reason: 'manual', targetDb: testDb, now: 1000 });

    // Seed 7 auto snapshots with timestamps far in the future (clock rollback / timezone shift)
    const futureBase = Date.now() + 365 * 24 * 60 * 60 * 1000;
    for (let i = 1; i <= MAX_AUTO_SNAPSHOTS; i += 1) {
      await createLocalSnapshot({ reason: 'auto', targetDb: testDb, now: futureBase + i * 10_000 });
    }
    expect((await listLocalSnapshots(testDb)).filter((s) => s.reason !== 'manual')).toHaveLength(
      MAX_AUTO_SNAPSHOTS,
    );

    // Mutate current note before restoring targetSnap with a timestamp earlier than all 7 future records
    await testDb.notes.where('uuid').equals('note-alive').modify({ contentMarkdown: 'BEFORE_ROLLBACK' });
    const restored = await restoreLocalSnapshot(targetSnap.snapshot.id, {
      targetDb: testDb,
      now: 5000,
      notify: false,
    });

    // Protection point MUST exist and be readable, and auto+pre-restore cap stays 7
    const afterAutos = (await listLocalSnapshots(testDb)).filter((s) => s.reason !== 'manual');
    expect(afterAutos).toHaveLength(MAX_AUTO_SNAPSHOTS);
    expect(afterAutos.some((s) => s.id === restored.preRestoreSnapshot.id)).toBe(true);
    const savedPrePayload = await getSnapshotPayloadBlob(restored.preRestoreSnapshot.id, testDb);
    expect(savedPrePayload).not.toBeNull();
    expect(
      (await testDb.notes.where('uuid').equals('note-alive').first())?.contentMarkdown,
    ).toBe('FCC 致密度 0.74');

    // Undo by restoring the generated pre-restore snapshot
    await restoreLocalSnapshot(restored.preRestoreSnapshot.id, {
      targetDb: testDb,
      now: 6000,
      notify: false,
    });
    expect(
      (await testDb.notes.where('uuid').equals('note-alive').first())?.contentMarkdown,
    ).toBe('BEFORE_ROLLBACK');
    testDb.close();
  });

  it('localizes shared import validation errors with zero CJK in en / fr / ru', async () => {
    const cjkRegex = /[\u4e00-\u9fff]/;
    for (const loc of ['en', 'fr', 'ru'] as AppLocale[]) {
      setRuntimeLocale(loc);
      const jsonErr = validateBackupPayload(null);
      expect(jsonErr.valid).toBe(false);
      expect(cjkRegex.test(jsonErr.reason ?? '')).toBe(false);

      const zipErr = await parseAndValidateZipBundle(new Uint8Array([0, 1, 2]));
      expect(zipErr.valid).toBe(false);
      expect(cjkRegex.test(zipErr.reason ?? '')).toBe(false);
    }
    setRuntimeLocale('zh-CN');
  });

  it('round-trips legacy Chinese/slash/colliding UUID docs through shared ZIP, snapshot, and OneDrive skip-reindex', async () => {
    const srcDb = await makeTestDb('legacy-uuid-src');
    const dstDb = await makeTestDb('legacy-uuid-dst');
    const cases = [
      { uuid: 'folio-document-0', fileName: 'collision.bin', text: 'collision-bytes-0' },
      { uuid: '旧文档甲', fileName: 'a.pdf', text: 'legacy-bytes-alpha' },
      { uuid: 'dir/slash', fileName: 'b.pdf', text: 'slash-bytes-beta' },
      { uuid: 'safe-ascii', fileName: 'c.pdf', text: 'safe-bytes-gamma' },
    ];
    for (const c of cases) {
      await srcDb.pdfDocuments.add({
        uuid: c.uuid,
        title: c.fileName,
        fileName: c.fileName,
        fileExtension: c.fileName.slice(c.fileName.lastIndexOf('.')),
        mimeType: 'application/octet-stream',
        pageCount: 1,
        fileSizeKB: 1,
        pdfBlob: new Blob([c.text], { type: 'application/octet-stream' }),
        lastOpenedPage: 1,
        marginExpansionEnabled: false,
        marginRatio: 0.35,
        layerVisibility: { base: true, lecture: true, review: true },
        activeLayer: 'lecture',
        createdAt: 1000,
        updatedAt: 1000,
        syncStatus: 'local',
        deletedAt: null,
      });
    }
    await srcDb.pdfDocuments.add({
      uuid: '已删除旧文档',
      title: 'deleted.pdf',
      fileName: 'deleted.pdf',
      pageCount: 1,
      fileSizeKB: 0,
      pdfBlob: new Blob([]),
      lastOpenedPage: 1,
      marginExpansionEnabled: false,
      marginRatio: 0.35,
      layerVisibility: { base: true, lecture: true, review: true },
      activeLayer: 'lecture',
      createdAt: 1000,
      updatedAt: 2000,
      syncStatus: 'local',
      deletedAt: 2000,
    });

    // 1. Shared ZIP export -> validate -> overwrite_local restore preserves exact UUIDs and bytes
    const { blob: zipBlob } = await buildZipBundleBlob({
      includeOriginalFiles: true,
      sourceKind: 'zip_backup',
      targetDb: srcDb,
    });
    const parsed = await parseAndValidateZipBundle(zipBlob);
    expect(parsed.valid).toBe(true);
    expect(parsed.bundle!.manifest.counts.originalBlobs).toBe(4);
    expect(parsed.bundle!.data.pdfDocuments.filter((d) => !d.deletedAt).every((d) => d.hasBlob)).toBe(true);

    await applyBundleToDatabase(parsed.bundle!, 'overwrite_local', dstDb);
    for (const c of cases) {
      const restoredDoc = await dstDb.pdfDocuments.where('uuid').equals(c.uuid).first();
      expect(restoredDoc).toBeDefined();
      expect(restoredDoc?.missingOriginalBlob).toBe(false);
      const txt = new TextDecoder().decode(await readBlobAsArrayBuffer(restoredDoc!.pdfBlob));
      expect(txt).toBe(c.text);
    }

    // 2. Snapshot create -> mutate -> restore preserves exact legacy UUID bytes
    const snap = await createLocalSnapshot({ reason: 'manual', targetDb: srcDb, now: 3000 });
    await srcDb.pdfDocuments.where('uuid').equals('旧文档甲').modify({
      pdfBlob: new Blob(['MUTATED'], { type: 'application/octet-stream' }),
    });
    await restoreLocalSnapshot(snap.snapshot.id, { targetDb: srcDb, now: 4000, notify: false });
    const afterSnap = await srcDb.pdfDocuments.where('uuid').equals('旧文档甲').first();
    expect(new TextDecoder().decode(await readBlobAsArrayBuffer(afterSnap!.pdfBlob))).toBe(
      'legacy-bytes-alpha',
    );

    // 3. OneDrive restore skipping index 0 properly reindexes remaining legacy-UUID documents
    const odDb = await makeTestDb('legacy-uuid-od');
    const skipped = new Set<string>(['folio-document-0']);
    await applyOneDriveRestore(parsed.bundle!, odDb, new Map(), { skipped });
    expect(await odDb.pdfDocuments.where('uuid').equals('folio-document-0').first()).toBeUndefined();
    for (const c of cases.slice(1)) {
      const doc = await odDb.pdfDocuments.where('uuid').equals(c.uuid).first();
      expect(doc).toBeDefined();
      expect(new TextDecoder().decode(await readBlobAsArrayBuffer(doc!.pdfBlob))).toBe(c.text);
    }

    // 4. Encoder refuses to silently swallow a declared valid blob when missing
    const brokenBundle: ParsedSyncBundle = {
      ...parsed.bundle!,
      blobs: {},
    };
    await expect(encodeBundleToZipBlob(brokenBundle)).rejects.toThrow();

    srcDb.close();
    dstDb.close();
    odDb.close();
  });

  it('rejects CRC-corrupted backup ZIP entries without trusting matching byte length', async () => {
    const testDb = await makeTestDb('crc-corrupt-backup');
    await seedRichData(testDb, new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52, 10, 65, 66, 67, 68]));
    const { blob } = await buildZipBundleBlob({
      includeOriginalFiles: true,
      sourceKind: 'zip_backup',
      targetDb: testDb,
    });

    // Build an uncompressed (STORE) ZIP and flip 1 byte inside blobs/doc-1.pdf keeping exact length
    const origZip = await JSZip.loadAsync(await readBlobAsArrayBuffer(blob));
    const storeZip = new JSZip();
    for (const [name, entry] of Object.entries(origZip.files)) {
      if (entry.dir) continue;
      storeZip.file(name, await entry.async('uint8array'), { compression: 'STORE' });
    }
    const storeBytes = await storeZip.generateAsync({ type: 'uint8array', compression: 'STORE' });
    const marker = new TextEncoder().encode('%PDF-1.4\nABCD');
    let hitOffset = -1;
    for (let i = 0; i <= storeBytes.byteLength - marker.byteLength; i += 1) {
      let ok = true;
      for (let j = 0; j < marker.byteLength; j += 1) {
        if (storeBytes[i + j] !== marker[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        hitOffset = i + marker.byteLength - 1;
        break;
      }
    }
    expect(hitOffset).toBeGreaterThan(0);
    storeBytes[hitOffset] ^= 0x01; // Flip 1 bit, exact same length

    setRuntimeLocale('en');
    const corruptRes = await parseAndValidateZipBundle(storeBytes);
    expect(corruptRes.valid).toBe(false);
    expect(corruptRes.errorCode).toBe('corrupted_entry');
    expect(/[\u4e00-\u9fff]/.test(corruptRes.reason ?? '')).toBe(false);
    setRuntimeLocale('zh-CN');
    testDb.close();
  });

  it('reuses body page when appending to image-template notebook and falls back cleanly when only cover remains', async () => {
    const tinyPng = Uint8Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    const pngBlob = new Blob([tinyPng.slice().buffer], { type: 'image/png' });
    const now = Date.now();
    const created = await createNotebookWithPackAssets({
      baseTemplate: 'cornell',
      templateAsset: {
        id: 'tpl-img-1',
        kind: 'template',
        name: 'My Image Paper',
        normalizedName: 'myimagepaper',
        mime: 'image/png',
        blob: pngBlob,
        createdAt: now,
        width: 1,
        height: 1,
      },
      coverAsset: {
        id: 'cover-img-1',
        kind: 'cover',
        name: 'My Cover',
        normalizedName: 'mycover',
        mime: 'image/png',
        blob: pngBlob,
        createdAt: now,
        width: 1,
        height: 1,
      },
      initialPages: 1,
    });
    expect(created.pageCount).toBe(2); // page 0 = cover, page 1 = body

    // Append page reuses body page (page 1), NOT cover
    const appended = await appendNotebookPageFromPdfBlob(created.blob, {
      isImageTemplate: true,
      hasCover: true,
    });
    expect(appended.pageCount).toBe(3);
    expect(appended.fallbackUsed).toBe(false);

    // Strip body pages leaving ONLY cover -> explicit fallback without duplicating cover
    const { PDFDocument } = await import('pdf-lib');
    const coverOnlyDoc = await PDFDocument.load(await readBlobAsArrayBuffer(created.blob));
    coverOnlyDoc.removePage(1);
    const coverOnlyBytes = await coverOnlyDoc.save();
    const coverOnlyBlob = new Blob([coverOnlyBytes.slice().buffer], { type: 'application/pdf' });
    const fallbackRes = await appendNotebookPageFromPdfBlob(coverOnlyBlob, {
      isImageTemplate: true,
      hasCover: true,
      template: 'lined',
    });
    expect(fallbackRes.pageCount).toBe(2);
    expect(fallbackRes.fallbackUsed).toBe(true);
  });
});
