import JSZip from 'jszip';
import { db, invalidatePdfSource, type StudyWorkbenchDB } from '../../db/database';
import type {
  InsightCardRecord,
  MistakeRecord,
  OverviewCardRecord,
  PdfDocumentRecord,
  PdfPageAnnotationRecord,
  PdfScratchpadRecord,
  StudyNote,
  VoiceNoteRecord,
} from '../../db/types';
import {
  LARGE_SYNC_BUNDLE_WARN_KB,
  LOCAL_ONLY_SETTING_KEYS,
  SYNC_BUNDLE_SCHEMA_VERSION,
  type ParsedSyncBundle,
  type SerializedPdfDocumentRecord,
  type SyncBundleCounts,
  type SyncBundleData,
  type SyncBundleManifest,
  type SyncEstimateStats,
  type SyncMergeReport,
} from './types';

function effectiveTimestamp(rec: { updatedAt?: number; deletedAt?: number | null }): number {
  return Math.max(Number(rec.updatedAt || 0), Number(rec.deletedAt || 0));
}

/**
 * 软删除防复活合并函数：
 * - 较新的有效时间戳（max(updatedAt, deletedAt)）胜出；
 * - 若时间戳完全相等，带 deletedAt 墓碑标记的记录胜出，防止已删除数据被旧副本复活。
 */
export function mergeTimestampedRecord<
  T extends { updatedAt?: number; deletedAt?: number | null },
>(local: T, incoming: T): T {
  const localTs = effectiveTimestamp(local);
  const incomingTs = effectiveTimestamp(incoming);
  if (incomingTs > localTs) return incoming;
  if (incomingTs < localTs) return local;
  if (incoming.deletedAt && !local.deletedAt) return incoming;
  if (local.deletedAt && !incoming.deletedAt) return local;
  return incoming;
}

function safeDocExt(doc: { fileExtension?: string; fileName?: string }): string {
  if (doc.fileExtension && /^\.[a-zA-Z0-9]+$/.test(doc.fileExtension)) {
    return doc.fileExtension.toLowerCase();
  }
  const lower = (doc.fileName ?? '').toLowerCase();
  const idx = lower.lastIndexOf('.');
  if (idx >= 0) {
    const ext = lower.slice(idx);
    if (/^\.[a-zA-Z0-9]+$/.test(ext)) return ext;
  }
  return '.bin';
}

export async function estimateSyncPayloadSize(
  includeOriginalFiles: boolean,
  targetDb: StudyWorkbenchDB = db,
): Promise<SyncEstimateStats> {
  const [
    mistakes,
    notes,
    pdfDocuments,
    pdfPageAnnotations,
    pdfScratchpads,
    voiceNotes,
    overviewCards,
    insightCards,
  ] = await Promise.all([
    targetDb.mistakes.toArray(),
    targetDb.notes.toArray(),
    targetDb.pdfDocuments.toArray(),
    targetDb.pdfPageAnnotations.toArray(),
    targetDb.pdfScratchpads.toArray(),
    targetDb.voiceNotes.toArray(),
    targetDb.overviewCards.toArray(),
    targetDb.insightCards.toArray(),
  ]);

  const docsWithoutBlob = pdfDocuments.map(({ pdfBlob: _blob, ...rest }) => rest);
  const jsonSample = JSON.stringify({
    mistakes,
    notes,
    pdfDocuments: docsWithoutBlob,
    pdfPageAnnotations,
    pdfScratchpads,
    voiceNotes,
    overviewCards,
    insightCards,
  });
  const textBytes = new Blob([jsonSample]).size;

  const aliveDocs = pdfDocuments.filter((d) => !d.deletedAt);
  let originalBytes = 0;
  let docsWithLocalBlobCount = 0;
  for (const doc of aliveDocs) {
    if (doc.pdfBlob && doc.pdfBlob.size > 0 && !doc.missingOriginalBlob) {
      originalBytes += doc.pdfBlob.size;
      docsWithLocalBlobCount += 1;
    }
  }

  const textAndAnnotationsKB = Math.max(1, Math.round(textBytes / 1024));
  const originalFilesKB = Math.round(originalBytes / 1024);
  const totalEstimatedKB =
    textAndAnnotationsKB + (includeOriginalFiles ? originalFilesKB : 0);

  return {
    textAndAnnotationsKB,
    originalFilesKB,
    totalEstimatedKB,
    isLargeBundle: includeOriginalFiles && totalEstimatedKB > LARGE_SYNC_BUNDLE_WARN_KB,
    aliveDocCount: aliveDocs.length,
    docsWithLocalBlobCount,
    counts: {
      mistakes: mistakes.filter((r) => !r.deletedAt).length,
      notes: notes.filter((r) => !r.deletedAt).length,
      pdfDocuments: aliveDocs.length,
      originalBlobs: includeOriginalFiles ? docsWithLocalBlobCount : 0,
      pdfPageAnnotations: pdfPageAnnotations.filter((r) => !r.deletedAt).length,
      pdfScratchpads: pdfScratchpads.filter((r) => !r.deletedAt).length,
      voiceNotes: voiceNotes.filter((r) => !r.deletedAt).length,
      overviewCards: overviewCards.filter((r) => !r.deletedAt).length,
      insightCards: insightCards.filter((r) => !r.deletedAt).length,
    },
  };
}

export async function collectParsedBundleFromDb(options: {
  includeOriginalFiles: boolean;
  sourceKind: 'zip_backup' | 'cloud_sync';
  targetDb?: StudyWorkbenchDB;
}): Promise<ParsedSyncBundle> {
  const { includeOriginalFiles, sourceKind, targetDb = db } = options;
  const [
    mistakes,
    notes,
    pdfDocuments,
    pdfPageAnnotations,
    pdfScratchpads,
    voiceNotes,
    overviewCards,
    insightCards,
    allSettings,
  ] = await Promise.all([
    targetDb.mistakes.toArray(),
    targetDb.notes.toArray(),
    targetDb.pdfDocuments.toArray(),
    targetDb.pdfPageAnnotations.toArray(),
    targetDb.pdfScratchpads.toArray(),
    targetDb.voiceNotes.toArray(),
    targetDb.overviewCards.toArray(),
    targetDb.insightCards.toArray(),
    targetDb.appSettings.toArray(),
  ]);

  const safeAppSettings = allSettings.filter(
    (row) => !LOCAL_ONLY_SETTING_KEYS.has(row.key),
  );

  const blobs: Record<string, Blob> = {};
  const serializedDocs: SerializedPdfDocumentRecord[] = [];
  let blobBytesTotal = 0;

  for (const doc of pdfDocuments) {
    const { pdfBlob, ...rest } = doc;
    const hasValidBlob = Boolean(
      !doc.deletedAt && !doc.missingOriginalBlob && pdfBlob && pdfBlob.size > 0,
    );
    if (includeOriginalFiles && hasValidBlob) {
      const ext = safeDocExt(doc);
      const blobPath = `blobs/${doc.uuid}${ext}`;
      blobs[blobPath] = pdfBlob;
      blobBytesTotal += pdfBlob.size;
      serializedDocs.push({
        ...rest,
        blobPath,
        hasBlob: true,
        missingOriginalBlob: false,
      });
    } else {
      serializedDocs.push({
        ...rest,
        hasBlob: false,
        missingOriginalBlob: !doc.deletedAt,
      });
    }
  }

  const data: SyncBundleData = {
    mistakes,
    notes,
    pdfDocuments: serializedDocs,
    pdfPageAnnotations,
    pdfScratchpads,
    voiceNotes,
    overviewCards,
    insightCards,
    safeAppSettings,
  };

  const jsonBytes = new Blob([JSON.stringify(data)]).size;
  const counts: SyncBundleCounts = {
    mistakes: mistakes.length,
    notes: notes.length,
    pdfDocuments: serializedDocs.length,
    originalBlobs: Object.keys(blobs).length,
    pdfPageAnnotations: pdfPageAnnotations.length,
    pdfScratchpads: pdfScratchpads.length,
    voiceNotes: voiceNotes.length,
    overviewCards: overviewCards.length,
    insightCards: insightCards.length,
  };

  const manifest: SyncBundleManifest = {
    schemaVersion: SYNC_BUNDLE_SCHEMA_VERSION,
    appName: 'Folio',
    sourceKind,
    exportedAt: new Date().toISOString(),
    includesApiKeys: false,
    includesOriginalFiles: includeOriginalFiles,
    counts,
    totalBytesEstimate: jsonBytes + blobBytesTotal,
  };

  return { manifest, data, blobs };
}

export async function encodeBundleToZipBlob(bundle: ParsedSyncBundle): Promise<Blob> {
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(bundle.manifest, null, 2));
  zip.file('data/database.json', JSON.stringify(bundle.data));
  for (const [path, blob] of Object.entries(bundle.blobs)) {
    zip.file(path, blob);
  }
  return zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

/**
 * 构建完整 .zip 备份/同步包（严格不含 API Key、网盘密码或本地私有 Token）
 */
export async function buildZipBundleBlob(options: {
  includeOriginalFiles: boolean;
  sourceKind: 'zip_backup' | 'cloud_sync';
  targetDb?: StudyWorkbenchDB;
}): Promise<{ blob: Blob; manifest: SyncBundleManifest; sizeKB: number }> {
  const bundle = await collectParsedBundleFromDb(options);
  const blob = await encodeBundleToZipBlob(bundle);
  return {
    blob,
    manifest: bundle.manifest,
    sizeKB: Math.max(1, Math.round(blob.size / 1024)),
  };
}

export interface ZipValidationResult {
  valid: boolean;
  reason?: string;
  bundle?: ParsedSyncBundle;
}

export async function parseAndValidateZipBundle(
  input: Blob | ArrayBuffer | Uint8Array,
): Promise<ZipValidationResult> {
  try {
    const zip = await JSZip.loadAsync(input);
    const manifestEntry = zip.file('manifest.json');
    const dbEntry = zip.file('data/database.json');
    if (!manifestEntry || !dbEntry) {
      return {
        valid: false,
        reason: '压缩包缺少 manifest.json 或 data/database.json，不是本工作台生成的 .zip 备份包。',
      };
    }

    const manifestRaw = JSON.parse(await manifestEntry.async('string')) as Record<string, unknown>;
    if (
      (manifestRaw.appName !== 'Folio' && manifestRaw.appName !== 'StudyWorkbench') ||
      manifestRaw.schemaVersion !== SYNC_BUNDLE_SCHEMA_VERSION
    ) {
      return {
        valid: false,
        reason: '备份包版本与当前工作台不兼容，已拒绝导入以防损坏本地数据。',
      };
    }

    const dataRaw = JSON.parse(await dbEntry.async('string')) as Partial<SyncBundleData>;
    if (!Array.isArray(dataRaw.mistakes) || !Array.isArray(dataRaw.notes)) {
      return {
        valid: false,
        reason: '备份包数据不完整（缺少错题或笔记表）。',
      };
    }

    const docs = Array.isArray(dataRaw.pdfDocuments) ? dataRaw.pdfDocuments : [];
    const blobs: Record<string, Blob> = {};
    for (const doc of docs) {
      if (doc.hasBlob && doc.blobPath) {
        const fileEntry = zip.file(doc.blobPath);
        if (fileEntry) {
          const arr = await fileEntry.async('uint8array');
          blobs[doc.blobPath] = new Blob([arr as BlobPart], {
            type: doc.mimeType || 'application/octet-stream',
          });
        }
      }
    }

    const data: SyncBundleData = {
      mistakes: dataRaw.mistakes,
      notes: dataRaw.notes,
      pdfDocuments: docs,
      pdfPageAnnotations: Array.isArray(dataRaw.pdfPageAnnotations) ? dataRaw.pdfPageAnnotations : [],
      pdfScratchpads: Array.isArray(dataRaw.pdfScratchpads) ? dataRaw.pdfScratchpads : [],
      voiceNotes: Array.isArray(dataRaw.voiceNotes) ? dataRaw.voiceNotes : [],
      overviewCards: Array.isArray(dataRaw.overviewCards) ? dataRaw.overviewCards : [],
      insightCards: Array.isArray(dataRaw.insightCards) ? dataRaw.insightCards : [],
      safeAppSettings: Array.isArray(dataRaw.safeAppSettings)
        ? dataRaw.safeAppSettings.filter((s) => !LOCAL_ONLY_SETTING_KEYS.has(s.key))
        : [],
    };

    return {
      valid: true,
      bundle: {
        manifest: manifestRaw as unknown as SyncBundleManifest,
        data,
        blobs,
      },
    };
  } catch {
    return {
      valid: false,
      reason: '无法解析该 .zip 文件，请确认文件未损坏且确为本工作台导出包。',
    };
  }
}

function mergeByKey<T extends { updatedAt?: number; deletedAt?: number | null }>(
  localList: T[],
  remoteList: T[],
  keyOf: (item: T) => string,
): T[] {
  const map = new Map<string, T>();
  for (const item of localList) {
    map.set(keyOf(item), item);
  }
  for (const incoming of remoteList) {
    const key = keyOf(incoming);
    const prev = map.get(key);
    map.set(key, prev ? mergeTimestampedRecord(prev, incoming) : incoming);
  }
  return [...map.values()];
}

/**
 * 在内存中智能合并两个同步包（用于「合并上传」，避免覆盖另一台设备的新笔记/软删除）
 */
export function mergeBundlesInMemory(
  localBundle: ParsedSyncBundle,
  remoteBundle: ParsedSyncBundle,
): ParsedSyncBundle {
  const mergedBlobs: Record<string, Blob> = { ...remoteBundle.blobs, ...localBundle.blobs };
  const docMap = new Map<string, SerializedPdfDocumentRecord>();

  for (const doc of remoteBundle.data.pdfDocuments) {
    docMap.set(doc.uuid, doc);
  }
  for (const localDoc of localBundle.data.pdfDocuments) {
    const remoteDoc = docMap.get(localDoc.uuid);
    if (!remoteDoc) {
      docMap.set(localDoc.uuid, localDoc);
      continue;
    }
    const winner = mergeTimestampedRecord(remoteDoc, localDoc);
    // 若胜出方未带 blobPath 但另一方带了，保留有效 Blob 引用
    if (!winner.deletedAt && !winner.hasBlob) {
      if (localDoc.hasBlob && localDoc.blobPath && mergedBlobs[localDoc.blobPath]) {
        docMap.set(localDoc.uuid, {
          ...winner,
          hasBlob: true,
          blobPath: localDoc.blobPath,
          missingOriginalBlob: false,
        });
        continue;
      }
      if (remoteDoc.hasBlob && remoteDoc.blobPath && mergedBlobs[remoteDoc.blobPath]) {
        docMap.set(localDoc.uuid, {
          ...winner,
          hasBlob: true,
          blobPath: remoteDoc.blobPath,
          missingOriginalBlob: false,
        });
        continue;
      }
    }
    docMap.set(localDoc.uuid, winner);
  }

  const mergedDocs = [...docMap.values()];
  const data: SyncBundleData = {
    mistakes: mergeByKey(localBundle.data.mistakes, remoteBundle.data.mistakes, (r) => r.uuid),
    notes: mergeByKey(localBundle.data.notes, remoteBundle.data.notes, (r) => r.uuid),
    pdfDocuments: mergedDocs,
    pdfPageAnnotations: mergeByKey(
      localBundle.data.pdfPageAnnotations,
      remoteBundle.data.pdfPageAnnotations,
      (r) => r.pageKey,
    ),
    pdfScratchpads: mergeByKey(
      localBundle.data.pdfScratchpads,
      remoteBundle.data.pdfScratchpads,
      (r) => r.pageKey,
    ),
    voiceNotes: mergeByKey(localBundle.data.voiceNotes, remoteBundle.data.voiceNotes, (r) => r.uuid),
    overviewCards: mergeByKey(
      localBundle.data.overviewCards,
      remoteBundle.data.overviewCards,
      (r) => r.uuid,
    ),
    insightCards: mergeByKey(
      localBundle.data.insightCards,
      remoteBundle.data.insightCards,
      (r) => r.uuid,
    ),
    safeAppSettings: localBundle.data.safeAppSettings,
  };

  return {
    manifest: {
      ...localBundle.manifest,
      exportedAt: new Date().toISOString(),
      includesApiKeys: false,
      includesOriginalFiles: Object.keys(mergedBlobs).length > 0,
      counts: {
        mistakes: data.mistakes.length,
        notes: data.notes.length,
        pdfDocuments: data.pdfDocuments.length,
        originalBlobs: Object.keys(mergedBlobs).length,
        pdfPageAnnotations: data.pdfPageAnnotations.length,
        pdfScratchpads: data.pdfScratchpads.length,
        voiceNotes: data.voiceNotes.length,
        overviewCards: data.overviewCards.length,
        insightCards: data.insightCards.length,
      },
    },
    data,
    blobs: mergedBlobs,
  };
}

/**
 * 将同步/备份包写入本地 IndexedDB：
 * - 【铁律】无论 smart_merge 还是 overwrite_local，均绝对保留 slotConfigs（API Key）
 *   以及 appSettings 中 syncConfig / syncHistory / deviceId / betaPenDiagnostics 等本机敏感配置！
 */
export async function applyBundleToDatabase(
  bundle: ParsedSyncBundle,
  mode: 'smart_merge' | 'overwrite_local',
  targetDb: StudyWorkbenchDB = db,
): Promise<SyncMergeReport> {
  const report: SyncMergeReport = {
    mode,
    mistakesApplied: 0,
    notesApplied: 0,
    documentsApplied: 0,
    annotationsApplied: 0,
    scratchpadsApplied: 0,
    voiceNotesApplied: 0,
    overviewCardsApplied: 0,
    insightCardsApplied: 0,
    missingBlobDocs: 0,
    preservedLocalSecrets: true,
  };

  await targetDb.transaction(
    'rw',
    [
      targetDb.mistakes,
      targetDb.notes,
      targetDb.pdfDocuments,
      targetDb.pdfThumbnails,
      targetDb.pdfPageAnnotations,
      targetDb.pdfScratchpads,
      targetDb.voiceNotes,
      targetDb.overviewCards,
      targetDb.insightCards,
      targetDb.appSettings,
    ],
    async () => {
      const stripId = <T extends { id?: number }>(obj: T): Omit<T, 'id'> => {
        const { id: _id, ...rest } = obj;
        return rest;
      };

      const mergeUuidTable = async <
        T extends { id?: number; uuid: string; updatedAt?: number; deletedAt?: number | null },
      >(
        table: {
          clear: () => Promise<void>;
          add: (item: Omit<T, 'id'>) => Promise<unknown>;
          put: (item: T) => Promise<unknown>;
          where: (index: string) => { equals: (val: string) => { first: () => Promise<T | undefined> } };
        },
        incomingList: T[],
      ): Promise<number> => {
        let count = 0;
        if (mode === 'overwrite_local') {
          await table.clear();
          for (const item of incomingList) {
            await table.add(stripId(item));
            count += 1;
          }
          return count;
        }
        for (const item of incomingList) {
          const existing = await table.where('uuid').equals(item.uuid).first();
          if (!existing) {
            await table.add(stripId(item));
            count += 1;
          } else {
            const winner = mergeTimestampedRecord(existing, item);
            if (winner === item && existing.id !== undefined) {
              await table.put({ ...stripId(item), id: existing.id } as T);
              count += 1;
            }
          }
        }
        return count;
      };

      report.mistakesApplied = await mergeUuidTable<MistakeRecord>(
        targetDb.mistakes,
        bundle.data.mistakes,
      );
      report.notesApplied = await mergeUuidTable<StudyNote>(
        targetDb.notes,
        bundle.data.notes,
      );
      report.voiceNotesApplied = await mergeUuidTable<VoiceNoteRecord>(
        targetDb.voiceNotes,
        bundle.data.voiceNotes,
      );
      report.overviewCardsApplied = await mergeUuidTable<OverviewCardRecord>(
        targetDb.overviewCards,
        bundle.data.overviewCards,
      );
      report.insightCardsApplied = await mergeUuidTable<InsightCardRecord>(
        targetDb.insightCards,
        bundle.data.insightCards,
      );

      // 处理文档表（保留本机已有原文档 Blob，缺失时标记 missingOriginalBlob: true）
      if (mode === 'overwrite_local') {
        // 先记住本机按 uuid 对应的有效原 Blob（可选复用：若覆盖包没带原文件但仍想提示缺文件，则标 missingOriginalBlob: true）
        const localDocs = await targetDb.pdfDocuments.toArray();
        const localBlobMap = new Map<string, Blob>();
        for (const d of localDocs) {
          if (!d.deletedAt && !d.missingOriginalBlob && d.pdfBlob && d.pdfBlob.size > 0) {
            localBlobMap.set(d.uuid, d.pdfBlob);
          }
        }
        await targetDb.pdfDocuments.clear();
        await invalidatePdfSource(targetDb);
        for (const sDoc of bundle.data.pdfDocuments) {
          const { blobPath, hasBlob, id: _id, ...rest } = sDoc;
          const packedBlob = hasBlob && blobPath ? bundle.blobs[blobPath] : undefined;
          const reusedBlob = !rest.deletedAt ? packedBlob ?? localBlobMap.get(rest.uuid) : undefined;
          const missing = Boolean(!rest.deletedAt && (!reusedBlob || reusedBlob.size === 0));
          if (missing) report.missingBlobDocs += 1;
          await targetDb.pdfDocuments.add({
            ...rest,
            pdfBlob: reusedBlob ?? new Blob([]),
            fileSizeKB: reusedBlob ? Math.max(1, Math.round(reusedBlob.size / 1024)) : 0,
            missingOriginalBlob: missing,
          } as Omit<PdfDocumentRecord, 'id'>);
          report.documentsApplied += 1;
        }
      } else {
        for (const sDoc of bundle.data.pdfDocuments) {
          const { blobPath, hasBlob, id: _id, ...rest } = sDoc;
          const packedBlob = hasBlob && blobPath ? bundle.blobs[blobPath] : undefined;
          const existing = await targetDb.pdfDocuments.where('uuid').equals(sDoc.uuid).first();
          if (!existing) {
            const missing = Boolean(!rest.deletedAt && (!packedBlob || packedBlob.size === 0));
            if (missing) report.missingBlobDocs += 1;
            await targetDb.pdfDocuments.add({
              ...rest,
              pdfBlob: packedBlob ?? new Blob([]),
              fileSizeKB: packedBlob ? Math.max(1, Math.round(packedBlob.size / 1024)) : 0,
              missingOriginalBlob: missing,
            } as Omit<PdfDocumentRecord, 'id'>);
            report.documentsApplied += 1;
          } else {
            const mergedMeta = mergeTimestampedRecord(existing, {
              ...rest,
              pdfBlob: existing.pdfBlob,
            } as PdfDocumentRecord);
            const hasExistingBlob =
              !existing.missingOriginalBlob && existing.pdfBlob && existing.pdfBlob.size > 0;
            const nextBlob = mergedMeta.deletedAt
              ? new Blob([])
              : packedBlob ?? (hasExistingBlob ? existing.pdfBlob : new Blob([]));
            const missing = Boolean(!mergedMeta.deletedAt && nextBlob.size === 0);
            if (missing) report.missingBlobDocs += 1;
            if (existing.id !== undefined) {
              if (packedBlob || mergedMeta.deletedAt || missing) {
                await invalidatePdfSource(targetDb, sDoc.uuid);
              }
              await targetDb.pdfDocuments.put({
                ...mergedMeta,
                id: existing.id,
                pdfBlob: nextBlob,
                fileSizeKB: nextBlob.size > 0 ? Math.max(1, Math.round(nextBlob.size / 1024)) : 0,
                missingOriginalBlob: missing,
              });
              report.documentsApplied += 1;
            }
          }
        }
      }

      // 合并批注表与草稿表（主键 pageKey）
      const mergePageKeyTable = async <
        T extends { pageKey: string; updatedAt?: number; deletedAt?: number | null },
      >(
        table: {
          clear: () => Promise<void>;
          get: (key: string) => Promise<T | undefined>;
          put: (item: T) => Promise<unknown>;
        },
        incomingList: T[],
      ): Promise<number> => {
        let count = 0;
        if (mode === 'overwrite_local') {
          await table.clear();
          for (const item of incomingList) {
            await table.put(item);
            count += 1;
          }
          return count;
        }
        for (const item of incomingList) {
          const existing = await table.get(item.pageKey);
          if (!existing) {
            await table.put(item);
            count += 1;
          } else {
            const winner = mergeTimestampedRecord(existing, item);
            if (winner === item) {
              await table.put(item);
              count += 1;
            }
          }
        }
        return count;
      };

      report.annotationsApplied = await mergePageKeyTable<PdfPageAnnotationRecord>(
        targetDb.pdfPageAnnotations,
        bundle.data.pdfPageAnnotations,
      );
      report.scratchpadsApplied = await mergePageKeyTable<PdfScratchpadRecord>(
        targetDb.pdfScratchpads,
        bundle.data.pdfScratchpads,
      );

      // 仅合并非敏感公共偏好（绝不覆盖 syncConfig / deviceId / betaPenDiagnostics）
      if (Array.isArray(bundle.data.safeAppSettings)) {
        for (const setting of bundle.data.safeAppSettings) {
          if (LOCAL_ONLY_SETTING_KEYS.has(setting.key)) continue;
          if (mode === 'overwrite_local') {
            await targetDb.appSettings.put(setting);
          } else {
            const exist = await targetDb.appSettings.get(setting.key);
            if (!exist) await targetDb.appSettings.put(setting);
          }
        }
      }
    },
  );

  return report;
}
