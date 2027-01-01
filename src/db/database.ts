import Dexie, { type Table } from 'dexie';
import {
  createUuid,
  type AppSetting,
  type InsightCardRecord,
  type LocalSnapshotPayloadRecord,
  type LocalSnapshotRecord,
  type MistakeRecord,
  type OverviewCardRecord,
  type PackAssetRecord,
  type PdfDocumentRecord,
  type PdfPageAnnotationRecord,
  type PdfScratchpadRecord,
  type PdfThumbnailRecord,
  type SlotConfig,
  type SlotId,
  type StudyNote,
  type UsageLog,
  type VoiceNoteRecord,
} from './types';

/**
 * 本地 IndexedDB 数据库（基于 Dexie.js，Apache 2.0）
 *
 * 版本升级规划：
 * - v1：错题档案、学习笔记、4 槽位模型配置、本地用量流水、全局偏好
 * - v2：新增 pdfDocuments / pdfPageAnnotations / pdfScratchpads（保留 v1 全部数据无损升级）
 * - v3：原地扩展 pdfDocuments 多格式字段与索引
 * - v4：新增 voiceNotes（听课语音记录）与 overviewCards（可编辑信息速览图）
 * - v5：新增 insightCards（福至心灵），全部业务表统一支持软删除 tombstone 防同步复活
 * - v6：仅增加可重建的本地 PDF 缩略图表，旧表和同步格式均不变
 * - v7：新增本机快照索引表 localSnapshots 与独立负载表 localSnapshotPayloads（绝不嵌套进备份/同步包）
 * - v8：新增独立 .folio-pack 素材库表 packAssets（不参与备份、同步、快照与缓存清理）
 */
export class StudyWorkbenchDB extends Dexie {
  mistakes!: Table<MistakeRecord, number>;
  notes!: Table<StudyNote, number>;
  slotConfigs!: Table<SlotConfig, SlotId>;
  usageLogs!: Table<UsageLog, number>;
  appSettings!: Table<AppSetting, string>;
  pdfDocuments!: Table<PdfDocumentRecord, number>;
  pdfPageAnnotations!: Table<PdfPageAnnotationRecord, string>;
  pdfScratchpads!: Table<PdfScratchpadRecord, string>;
  pdfThumbnails!: Table<PdfThumbnailRecord, string>;
  voiceNotes!: Table<VoiceNoteRecord, number>;
  overviewCards!: Table<OverviewCardRecord, number>;
  insightCards!: Table<InsightCardRecord, number>;
  localSnapshots!: Table<LocalSnapshotRecord, string>;
  localSnapshotPayloads!: Table<LocalSnapshotPayloadRecord, string>;
  packAssets!: Table<PackAssetRecord, string>;

  constructor(dbName = 'StudyWorkbenchDB') {
    super(dbName);
    this.version(1).stores({
      mistakes:
        '++id, &uuid, subject, *tags, errorReason, mastery, createdAt, updatedAt, syncStatus, deletedAt',
      notes:
        '++id, &uuid, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      slotConfigs: '&slotId, presetId, updatedAt',
      usageLogs: '++id, slotId, presetId, createdAt',
      appSettings: '&key',
    });
    this.version(2).stores({
      mistakes:
        '++id, &uuid, subject, *tags, errorReason, mastery, createdAt, updatedAt, syncStatus, deletedAt',
      notes:
        '++id, &uuid, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      slotConfigs: '&slotId, presetId, updatedAt',
      usageLogs: '++id, slotId, presetId, createdAt',
      appSettings: '&key',
      pdfDocuments:
        '++id, &uuid, title, updatedAt, createdAt, syncStatus, deletedAt',
      pdfPageAnnotations:
        '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      pdfScratchpads: '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
    });
    this.version(3)
      .stores({
        mistakes:
          '++id, &uuid, subject, *tags, errorReason, mastery, createdAt, updatedAt, syncStatus, deletedAt',
        notes:
          '++id, &uuid, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
        slotConfigs: '&slotId, presetId, updatedAt',
        usageLogs: '++id, slotId, presetId, createdAt',
        appSettings: '&key',
        pdfDocuments:
          '++id, &uuid, title, docType, subject, *tags, updatedAt, createdAt, syncStatus, deletedAt',
        pdfPageAnnotations:
          '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
        pdfScratchpads: '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      })
      .upgrade(async (tx) => {
        // 1. 为 V2a 已有的 PDF 文档原地补齐 V2b 多格式元字段（零搬迁、零丢数据）
        await tx
          .table('pdfDocuments')
          .toCollection()
          .modify((doc: Partial<PdfDocumentRecord>) => {
            if (!doc.docType) doc.docType = 'pdf';
            if (!doc.fileExtension) {
              const lower = (doc.fileName ?? '').toLowerCase();
              const dotIdx = lower.lastIndexOf('.');
              doc.fileExtension = dotIdx >= 0 ? lower.slice(dotIdx) : '.pdf';
            }
            if (!doc.mimeType) doc.mimeType = 'application/pdf';
            if (!doc.subject) doc.subject = '未分类';
            if (!Array.isArray(doc.tags)) doc.tags = [];
            if (typeof doc.lockedBaseWidth !== 'number' || doc.lockedBaseWidth <= 0) {
              doc.lockedBaseWidth = 595;
            }
            if (typeof doc.isExperimental !== 'boolean') doc.isExperimental = false;
            if (!Array.isArray(doc.sectionLabels) || doc.sectionLabels.length === 0) {
              const count = Math.max(1, Number(doc.pageCount) || 1);
              doc.sectionLabels = Array.from(
                { length: count },
                (_, idx) => `第 ${idx + 1} 页`,
              );
            }
            if (!doc.layerVisibility) {
              doc.layerVisibility = { base: true, lecture: true, review: true };
            }
            if (!doc.activeLayer) doc.activeLayer = 'lecture';
          });

        // 2. 校验已有批注记录的 pageKey 与数组字段完整性（严禁删除任何旧笔迹）
        await tx
          .table('pdfPageAnnotations')
          .toCollection()
          .modify((rec: Partial<PdfPageAnnotationRecord>) => {
            if (!rec.pageKey && rec.docUuid && rec.pageNumber !== undefined) {
              rec.pageKey = makePageKey(rec.docUuid, rec.pageNumber);
            }
            if (!Array.isArray(rec.strokes)) rec.strokes = [];
            if (!Array.isArray(rec.tapes)) rec.tapes = [];
            if (!Array.isArray(rec.elements)) rec.elements = [];
          });

        // 3. 校验已有草稿记录的 pageKey 与笔迹数组完整性
        await tx
          .table('pdfScratchpads')
          .toCollection()
          .modify((rec: Partial<PdfScratchpadRecord>) => {
            if (!rec.pageKey && rec.docUuid && rec.pageNumber !== undefined) {
              rec.pageKey = makePageKey(rec.docUuid, rec.pageNumber);
            }
            if (!Array.isArray(rec.strokes)) rec.strokes = [];
          });
      });

    this.version(4).stores({
      mistakes:
        '++id, &uuid, subject, *tags, errorReason, mastery, createdAt, updatedAt, syncStatus, deletedAt',
      notes:
        '++id, &uuid, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      slotConfigs: '&slotId, presetId, updatedAt',
      usageLogs: '++id, slotId, presetId, createdAt',
      appSettings: '&key',
      pdfDocuments:
        '++id, &uuid, title, docType, subject, *tags, updatedAt, createdAt, syncStatus, deletedAt',
      pdfPageAnnotations:
        '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      pdfScratchpads: '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      voiceNotes:
        '++id, &uuid, title, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      overviewCards:
        '++id, &uuid, sourceType, sourceUuid, subject, updatedAt, createdAt, syncStatus, deletedAt',
    });

    this.version(5).stores({
      mistakes:
        '++id, &uuid, subject, *tags, errorReason, mastery, createdAt, updatedAt, syncStatus, deletedAt',
      notes:
        '++id, &uuid, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      slotConfigs: '&slotId, presetId, updatedAt',
      usageLogs: '++id, slotId, presetId, createdAt',
      appSettings: '&key',
      pdfDocuments:
        '++id, &uuid, title, docType, subject, *tags, updatedAt, createdAt, syncStatus, deletedAt',
      pdfPageAnnotations:
        '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      pdfScratchpads: '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      voiceNotes:
        '++id, &uuid, title, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      overviewCards:
        '++id, &uuid, sourceType, sourceUuid, subject, updatedAt, createdAt, syncStatus, deletedAt',
      insightCards:
        '++id, &uuid, category, subject, createdAt, updatedAt, syncStatus, deletedAt',
    });
    this.version(6).stores({
      pdfThumbnails: '&pageKey, docUuid, lastAccessedAt, byteSize',
    });
    this.version(7).stores({
      localSnapshots: '&id, createdAt, reason',
      localSnapshotPayloads: '&id',
    });
    this.version(8).stores({
      packAssets: '&id, kind, normalizedName, createdAt, &[kind+normalizedName]',
    });
  }
}

export function makePageKey(docUuid: string, pageNumber: number): string {
  return `${docUuid}::${pageNumber}`;
}

export const makeSectionKey = makePageKey;

// A source can be replaced without changing UUID, byte length or page count. These local
// identities never enter the user's documents or sync payloads, and survive metadata edits.
const pdfSources = new WeakMap<StudyWorkbenchDB, Map<string, object>>();

export function pdfSourceIdentity(targetDb: StudyWorkbenchDB, docUuid: string): object {
  let sources = pdfSources.get(targetDb);
  if (!sources) {
    sources = new Map();
    pdfSources.set(targetDb, sources);
  }
  const identity = sources.get(docUuid);
  if (identity) return identity;
  const next = {};
  sources.set(docUuid, next);
  return next;
}

export async function invalidatePdfSource(targetDb: StudyWorkbenchDB, docUuid?: string) {
  const invalidate = () => {
    if (docUuid === undefined) pdfSources.delete(targetDb);
    else pdfSources.get(targetDb)?.delete(docUuid);
  };
  const tx = Dexie.currentTransaction;
  if (tx) tx.on('complete', invalidate);
  if (docUuid === undefined) await targetDb.pdfThumbnails.clear();
  else await targetDb.pdfThumbnails.where('docUuid').equals(docUuid).delete();
  if (!tx) invalidate();
}

/** Replacing a linked file or appending a notebook page changes the source under the same UUID. */
export async function replaceDocumentSource(
  id: number,
  changes: Partial<PdfDocumentRecord> & { pdfBlob: Blob },
  targetDb = db,
): Promise<void> {
  await targetDb.transaction('rw', targetDb.pdfDocuments, targetDb.pdfThumbnails, async () => {
    const doc = await targetDb.pdfDocuments.get(id);
    if (!doc || doc.deletedAt) return;
    await invalidatePdfSource(targetDb, doc.uuid);
    await targetDb.pdfDocuments.update(id, changes);
  });
}

/**
 * 软删除文档及其关联批注/草稿：
 * 清空大体积 pdfBlob 释放本地存储，同时保留 tombstone（deletedAt），防止云同步合并时旧记录复活。
 */
export async function deletePdfDocumentCascade(docUuid: string, targetDb = db): Promise<void> {
  const now = Date.now();
  await targetDb.transaction(
    'rw',
    [targetDb.pdfDocuments, targetDb.pdfPageAnnotations, targetDb.pdfScratchpads, targetDb.pdfThumbnails],
    async () => {
      await invalidatePdfSource(targetDb, docUuid);
      await targetDb.pdfDocuments.where('uuid').equals(docUuid).modify({
        deletedAt: now,
        updatedAt: now,
        syncStatus: 'local',
        pdfBlob: new Blob([]),
        fileSizeKB: 0,
      });
      await targetDb.pdfPageAnnotations.where('docUuid').equals(docUuid).modify({
        deletedAt: now,
        updatedAt: now,
        syncStatus: 'local',
      });
      await targetDb.pdfScratchpads.where('docUuid').equals(docUuid).modify({
        deletedAt: now,
        updatedAt: now,
        syncStatus: 'local',
      });
    },
  );
}

/**
 * 笔记本删页事务：删除目标页的批注与草稿，并将后续页码的 pageKey 安全前移一位（避免主键冲突）。
 * 支持传入自定义 targetDb 以便单元测试验证隔离数据库事务。
 */
export async function deleteNotebookPageCascade(params: {
  docUuid: string;
  deletedPageNumber: number;
  updatedBlob: Blob;
  nextPageCount: number;
  nextFileSizeKB: number;
  nextSectionLabels: string[];
  targetDb?: StudyWorkbenchDB;
}): Promise<void> {
  const {
    docUuid,
    deletedPageNumber,
    updatedBlob,
    nextPageCount,
    nextFileSizeKB,
    nextSectionLabels,
    targetDb = db,
  } = params;

  await targetDb.transaction(
    'rw',
    [targetDb.pdfDocuments, targetDb.pdfPageAnnotations, targetDb.pdfScratchpads, targetDb.pdfThumbnails],
    async () => {
      const doc = await targetDb.pdfDocuments.where('uuid').equals(docUuid).first();
      if (doc && doc.id !== undefined) {
        await invalidatePdfSource(targetDb, docUuid);
        await targetDb.pdfDocuments.update(doc.id, {
          pdfBlob: updatedBlob,
          pageCount: nextPageCount,
          fileSizeKB: nextFileSizeKB,
          sectionLabels: nextSectionLabels,
          lastOpenedPage: Math.min(Math.max(1, doc.lastOpenedPage), nextPageCount),
          updatedAt: Date.now(),
          syncStatus: 'local',
        });
      }

      const anns = await targetDb.pdfPageAnnotations
        .where('docUuid')
        .equals(docUuid)
        .toArray();
      const targetAnnKey = makePageKey(docUuid, deletedPageNumber);
      await targetDb.pdfPageAnnotations.delete(targetAnnKey);
      const laterAnns = anns
        .filter((a) => a.pageNumber > deletedPageNumber)
        .sort((a, b) => a.pageNumber - b.pageNumber);
      for (const item of laterAnns) {
        await targetDb.pdfPageAnnotations.delete(item.pageKey);
        const nextNum = item.pageNumber - 1;
        await targetDb.pdfPageAnnotations.put({
          ...item,
          pageNumber: nextNum,
          pageKey: makePageKey(docUuid, nextNum),
          updatedAt: Date.now(),
          syncStatus: 'local',
        });
      }

      const pads = await targetDb.pdfScratchpads
        .where('docUuid')
        .equals(docUuid)
        .toArray();
      await targetDb.pdfScratchpads.delete(targetAnnKey);
      const laterPads = pads
        .filter((p) => p.pageNumber > deletedPageNumber)
        .sort((a, b) => a.pageNumber - b.pageNumber);
      for (const item of laterPads) {
        await targetDb.pdfScratchpads.delete(item.pageKey);
        const nextNum = item.pageNumber - 1;
        await targetDb.pdfScratchpads.put({
          ...item,
          pageNumber: nextNum,
          pageKey: makePageKey(docUuid, nextNum),
          updatedAt: Date.now(),
          syncStatus: 'local',
        });
      }
    },
  );
}

export const db = new StudyWorkbenchDB();

export function createDefaultSlotConfigs(now = Date.now()): SlotConfig[] {
  return [
    {
      slotId: 'vision',
      presetId: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: '',
      model: '',
      rechargeUrl: 'https://openrouter.ai/credits',
      balanceMode: 'local_estimate',
      lowBalanceThreshold: 5,
      budgetLimit: 10,
      budgetCurrency: 'USD',
      inputPricePer1M: 1,
      outputPricePer1M: 3,
      usageResetAt: now,
      updatedAt: now,
    },
    {
      slotId: 'review',
      presetId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: '',
      rechargeUrl: 'https://platform.deepseek.com/top_up',
      balanceMode: 'active_api',
      lowBalanceThreshold: 5,
      budgetLimit: 30,
      budgetCurrency: 'CNY',
      inputPricePer1M: 2,
      outputPricePer1M: 8,
      usageResetAt: now,
      updatedAt: now,
    },
    {
      slotId: 'transcribe',
      presetId: 'siliconflow_cn',
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: '',
      model: '',
      rechargeUrl: 'https://cloud.siliconflow.cn/expensebill',
      balanceMode: 'local_estimate',
      lowBalanceThreshold: 5,
      budgetLimit: 20,
      budgetCurrency: 'CNY',
      inputPricePer1M: 1,
      outputPricePer1M: 1,
      usageResetAt: now,
      updatedAt: now,
    },
    {
      slotId: 'fallback',
      presetId: 'kimi_cn',
      baseUrl: 'https://api.moonshot.cn/v1',
      apiKey: '',
      model: '',
      rechargeUrl: 'https://platform.moonshot.cn/console/pay',
      balanceMode: 'active_api',
      lowBalanceThreshold: 5,
      budgetLimit: 30,
      budgetCurrency: 'CNY',
      inputPricePer1M: 4,
      outputPricePer1M: 12,
      usageResetAt: now,
      updatedAt: now,
    },
  ];
}

let initPromise: Promise<void> | null = null;

export function ensureDefaultConfigs(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      const defaults = createDefaultSlotConfigs();
      for (const cfg of defaults) {
        const existing = await db.slotConfigs.get(cfg.slotId);
        if (!existing) {
          await db.slotConfigs.put(cfg);
        }
      }
      const existingDevice = await db.appSettings.get('deviceId');
      if (!existingDevice) {
        await db.appSettings.put({ key: 'deviceId', value: createUuid() });
      }
      const existingMode = await db.appSettings.get('defaultSolveMode');
      if (!existingMode) {
        await db.appSettings.put({ key: 'defaultSolveMode', value: 'socratic' });
      }
      const existingDiag = await db.appSettings.get('betaPenDiagnostics');
      if (!existingDiag) {
        await db.appSettings.put({ key: 'betaPenDiagnostics', value: false });
      }
    })();
  }
  return initPromise;
}

export async function getDeviceId(): Promise<string> {
  const row = await db.appSettings.get('deviceId');
  if (row && typeof row.value === 'string' && row.value.length > 0) {
    return row.value;
  }
  const fresh = createUuid();
  await db.appSettings.put({ key: 'deviceId', value: fresh });
  return fresh;
}
