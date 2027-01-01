import JSZip from 'jszip';
import { db, invalidatePdfSource, type StudyWorkbenchDB } from '../../db/database';
import { translate } from '../../i18n';
import { readBlobAsArrayBuffer } from '../backup/blobCompat';
import {
  filterPublicPreferences,
  isPublicPreference,
  sanitizePublicBundle,
} from '../privacy/publicDataFilter';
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

function isSafeBlobPath(path: string): boolean {
  return (
    path.length > 'blobs/'.length &&
    path.length <= 255 &&
    /^blobs\/[A-Za-z0-9_.-]+$/.test(path) &&
    !path.includes('..')
  );
}

function isIndexedBlobPath(path: string | undefined): path is string {
  return typeof path === 'string' && /^blobs\/folio-document-\d+\.bin$/.test(path);
}

function isSafeDirectBlobUuid(uuid: string, ext: string): boolean {
  if (!uuid || !/^[A-Za-z0-9_-]+$/.test(uuid)) return false;
  const candidate = `blobs/${uuid}${ext}`;
  return candidate.length <= 255 && isSafeBlobPath(candidate);
}

/**
 * 为整批文档分配安全且无冲突的 ZIP 原件路径：
 * - 若批内全部含原件文档的 uuid 均安全（纯 ASCII `[A-Za-z0-9_-]`）、无路径冲突且未占索引路径，沿用 `blobs/<uuid>.<ext>`；
 * - 若批内任一文档含旧 ID（非 ASCII、空格、斜线、点段、过长）、已使用索引路径或产生冲突，
 *   则整批统一按当前顺序映射为 `blobs/folio-document-<index>.bin`，避免新路径与旧 UUID 冲突。
 * 数据库中的 `doc.uuid` 与关联键绝不修改。
 */
export function assignSafeBlobPathsForBatch<
  T extends { uuid: string; fileExtension?: string; fileName?: string; deletedAt?: number | null },
>(
  entries: Array<{ doc: T; blob?: Blob | null; sourceBlobPath?: string }>,
): { useIndexed: boolean; paths: Array<string | undefined> } {
  const seenDirect = new Set<string>();
  let useIndexed = false;

  const directCandidates: Array<string | undefined> = entries.map((entry) => {
    if (entry.doc.deletedAt || !entry.blob || entry.blob.size <= 0) return undefined;
    if (isIndexedBlobPath(entry.sourceBlobPath)) {
      useIndexed = true;
      return undefined;
    }
    const ext = safeDocExt(entry.doc);
    if (!isSafeDirectBlobUuid(entry.doc.uuid, ext)) {
      useIndexed = true;
      return undefined;
    }
    const candidate = `blobs/${entry.doc.uuid}${ext}`;
    if (seenDirect.has(candidate)) {
      useIndexed = true;
      return undefined;
    }
    seenDirect.add(candidate);
    return candidate;
  });

  if (!useIndexed) {
    return { useIndexed: false, paths: directCandidates };
  }

  return {
    useIndexed: true,
    paths: entries.map((entry, idx) =>
      !entry.doc.deletedAt && entry.blob && entry.blob.size > 0
        ? `blobs/folio-document-${idx}.bin`
        : undefined,
    ),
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

  const safeAppSettings = filterPublicPreferences(allSettings);

  const blobEntries = pdfDocuments.map((doc) => {
    const hasValidBlob = Boolean(
      includeOriginalFiles &&
        !doc.deletedAt &&
        !doc.missingOriginalBlob &&
        doc.pdfBlob &&
        doc.pdfBlob.size > 0,
    );
    return {
      doc,
      blob: hasValidBlob ? doc.pdfBlob : null,
    };
  });
  const mappedPaths = assignSafeBlobPathsForBatch(blobEntries).paths;

  const blobs: Record<string, Blob> = {};
  const serializedDocs: SerializedPdfDocumentRecord[] = [];
  let blobBytesTotal = 0;

  for (let idx = 0; idx < pdfDocuments.length; idx += 1) {
    const doc = pdfDocuments[idx];
    const { pdfBlob, ...rest } = doc;
    const blobPath = mappedPaths[idx];
    if (blobPath && pdfBlob && pdfBlob.size > 0) {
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
        blobPath: undefined,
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

  return sanitizePublicBundle({ manifest, data, blobs });
}

/**
 * 校验原文件 ZIP 路径是否严格归属于指定文档 uuid（兼容 OneDrive 既有按索引命名的 blobs/folio-document-<idx>.bin），
 * 防止跨文档路径串用或伪造引用。
 */
function isBlobPathForDoc(
  blobPath: string | undefined,
  docUuid: string,
  docIndex?: number,
): blobPath is string {
  if (typeof blobPath !== 'string' || !isSafeBlobPath(blobPath)) return false;
  if (docIndex !== undefined && blobPath === `blobs/folio-document-${docIndex}.bin`) {
    return true;
  }
  if (!docUuid || docUuid.includes('/') || docUuid.includes('\\') || docUuid.includes('..')) {
    return false;
  }
  const prefix = `blobs/${docUuid}`;
  if (blobPath === prefix) return true;
  if (!blobPath.startsWith(`${prefix}.`)) return false;
  const ext = blobPath.slice(prefix.length);
  return /^\.[A-Za-z0-9]+$/.test(ext);
}

function getValidBlobFromSource(
  doc: SerializedPdfDocumentRecord | undefined,
  sourceBlobs: Record<string, Blob>,
  docIndex?: number,
): { blobPath: string; blob: Blob } | null {
  if (!doc || doc.deletedAt || !doc.hasBlob || !isBlobPathForDoc(doc.blobPath, doc.uuid, docIndex)) {
    return null;
  }
  const blob = sourceBlobs[doc.blobPath];
  if (!blob || blob.size <= 0) return null;
  return { blobPath: doc.blobPath, blob };
}

function buildCleanManifest(
  raw: Record<string, unknown>,
  data: SyncBundleData,
  blobs: Record<string, Blob>,
): SyncBundleManifest {
  const blobKeys = Object.keys(blobs);
  let blobBytesTotal = 0;
  for (const key of blobKeys) {
    blobBytesTotal += blobs[key]?.size ?? 0;
  }
  const jsonBytes = new Blob([JSON.stringify(data)]).size;
  const sourceKind =
    raw.sourceKind === 'zip_backup' || raw.sourceKind === 'cloud_sync'
      ? raw.sourceKind
      : 'zip_backup';
  const appName =
    raw.appName === 'StudyWorkbench' ? 'StudyWorkbench' : 'Folio';
  return {
    schemaVersion: SYNC_BUNDLE_SCHEMA_VERSION,
    appName,
    sourceKind,
    exportedAt:
      typeof raw.exportedAt === 'string' && raw.exportedAt
        ? raw.exportedAt
        : new Date().toISOString(),
    includesApiKeys: false,
    includesOriginalFiles: blobKeys.length > 0,
    counts: {
      mistakes: data.mistakes.length,
      notes: data.notes.length,
      pdfDocuments: data.pdfDocuments.length,
      originalBlobs: blobKeys.length,
      pdfPageAnnotations: data.pdfPageAnnotations.length,
      pdfScratchpads: data.pdfScratchpads.length,
      voiceNotes: data.voiceNotes.length,
      overviewCards: data.overviewCards.length,
      insightCards: data.insightCards.length,
    },
    totalBytesEstimate: jsonBytes + blobBytesTotal,
  };
}

export async function encodeBundleToZipBlob(bundle: ParsedSyncBundle): Promise<Blob> {
  const sanitized = sanitizePublicBundle(bundle);
  const resolvedEntries: Array<{
    doc: SerializedPdfDocumentRecord;
    blob: Blob | null;
    sourceBlobPath?: string;
  }> = sanitized.data.pdfDocuments.map((doc, idx) => {
    if (!doc.deletedAt && doc.hasBlob) {
      if (!isBlobPathForDoc(doc.blobPath, doc.uuid, idx)) {
        throw new Error(translate('sync.zip.err.invalid_blob_path'));
      }
      const sourceBlob = sanitized.blobs[doc.blobPath];
      if (!sourceBlob || sourceBlob.size <= 0) {
        throw new Error(translate('sync.zip.err.missing_blob'));
      }
      return { doc, blob: sourceBlob, sourceBlobPath: doc.blobPath };
    }
    return { doc, blob: null };
  });

  // Preserve already-valid explicit paths when possible; safely remap the entire batch if any path collides or uses indexed naming.
  const mappedPaths = assignSafeBlobPathsForBatch(resolvedEntries).paths;
  const liveBlobs: Record<string, Blob> = {};
  const seenPaths = new Set<string>();
  const liveDocs: SerializedPdfDocumentRecord[] = resolvedEntries.map((entry, idx) => {
    const { doc, blob } = entry;
    if (blob) {
      const targetPath = mappedPaths[idx];
      if (!targetPath || !isBlobPathForDoc(targetPath, doc.uuid, idx) || seenPaths.has(targetPath)) {
        throw new Error(translate('sync.zip.err.invalid_blob_path'));
      }
      seenPaths.add(targetPath);
      liveBlobs[targetPath] = blob;
      return {
        ...doc,
        blobPath: targetPath,
        hasBlob: true,
        missingOriginalBlob: false,
      };
    }
    return {
      ...doc,
      blobPath: undefined,
      hasBlob: false,
      missingOriginalBlob: !doc.deletedAt,
    };
  });
  const liveData: SyncBundleData = {
    ...sanitized.data,
    pdfDocuments: liveDocs,
  };
  const liveManifest = buildCleanManifest(
    sanitized.manifest as unknown as Record<string, unknown>,
    liveData,
    liveBlobs,
  );

  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(liveManifest, null, 2));
  zip.file('data/database.json', JSON.stringify(liveData));
  for (const [path, blob] of Object.entries(liveBlobs)) {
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

export type ZipValidationErrorCode =
  | 'missing_entries'
  | 'invalid_manifest'
  | 'incompatible_version'
  | 'invalid_database'
  | 'missing_table'
  | 'invalid_settings'
  | 'invalid_doc'
  | 'invalid_blob_path'
  | 'missing_blob'
  | 'empty_blob'
  | 'extra_blob'
  | 'count_mismatch'
  | 'blob_count_mismatch'
  | 'corrupted_entry'
  | 'parse_failed';

export interface ZipValidationResult {
  valid: boolean;
  errorCode?: ZipValidationErrorCode;
  reason?: string;
  bundle?: ParsedSyncBundle;
}

const REQUIRED_BUNDLE_TABLES = [
  'mistakes',
  'notes',
  'pdfDocuments',
  'pdfPageAnnotations',
  'pdfScratchpads',
  'voiceNotes',
  'overviewCards',
  'insightCards',
] as const;

export async function parseAndValidateZipBundle(
  input: Blob | ArrayBuffer | Uint8Array,
): Promise<ZipValidationResult> {
  try {
    const zipBytes = await readBlobAsArrayBuffer(input);
    const zip = await JSZip.loadAsync(zipBytes, { checkCRC32: true });
    const manifestEntry = zip.file('manifest.json');
    const dbEntry = zip.file('data/database.json');
    if (!manifestEntry || !dbEntry) {
      return {
        valid: false,
        errorCode: 'missing_entries',
        reason: translate('sync.zip.err.missing_entries'),
      };
    }

    const manifestRaw = JSON.parse(await manifestEntry.async('string')) as unknown;
    if (!manifestRaw || typeof manifestRaw !== 'object' || Array.isArray(manifestRaw)) {
      return {
        valid: false,
        errorCode: 'invalid_manifest',
        reason: translate('sync.zip.err.invalid_manifest'),
      };
    }
    const manifestObj = manifestRaw as Record<string, unknown>;
    if (
      (manifestObj.appName !== 'Folio' && manifestObj.appName !== 'StudyWorkbench') ||
      manifestObj.schemaVersion !== SYNC_BUNDLE_SCHEMA_VERSION
    ) {
      return {
        valid: false,
        errorCode: 'incompatible_version',
        reason: translate('sync.zip.err.incompatible_version'),
      };
    }

    const dataRawUnknown = JSON.parse(await dbEntry.async('string')) as unknown;
    if (!dataRawUnknown || typeof dataRawUnknown !== 'object' || Array.isArray(dataRawUnknown)) {
      return {
        valid: false,
        errorCode: 'invalid_database',
        reason: translate('sync.zip.err.invalid_database'),
      };
    }
    const dataRaw = dataRawUnknown as Record<string, unknown>;
    for (const table of REQUIRED_BUNDLE_TABLES) {
      if (!Array.isArray(dataRaw[table])) {
        return {
          valid: false,
          errorCode: 'missing_table',
          reason: translate('sync.zip.err.missing_table', { table }),
        };
      }
    }
    if (dataRaw.safeAppSettings !== undefined && !Array.isArray(dataRaw.safeAppSettings)) {
      return {
        valid: false,
        errorCode: 'invalid_settings',
        reason: translate('sync.zip.err.invalid_settings'),
      };
    }

    const docs = dataRaw.pdfDocuments as SerializedPdfDocumentRecord[];
    const blobs: Record<string, Blob> = {};
    const referencedBlobPaths = new Set<string>();
    for (let docIdx = 0; docIdx < docs.length; docIdx += 1) {
      const doc = docs[docIdx];
      if (!doc || typeof doc !== 'object' || typeof doc.uuid !== 'string' || !doc.uuid.trim()) {
        return {
          valid: false,
          errorCode: 'invalid_doc',
          reason: translate('sync.zip.err.invalid_doc'),
        };
      }
      if (doc.hasBlob) {
        if (
          doc.deletedAt ||
          typeof doc.blobPath !== 'string' ||
          !isBlobPathForDoc(doc.blobPath, doc.uuid, docIdx) ||
          referencedBlobPaths.has(doc.blobPath)
        ) {
          return {
            valid: false,
            errorCode: 'invalid_blob_path',
            reason: translate('sync.zip.err.invalid_blob_path'),
          };
        }
        const fileEntry = zip.file(doc.blobPath);
        if (!fileEntry || fileEntry.dir) {
          return {
            valid: false,
            errorCode: 'missing_blob',
            reason: translate('sync.zip.err.missing_blob'),
          };
        }
        const arr = await fileEntry.async('uint8array');
        if (arr.byteLength === 0) {
          return {
            valid: false,
            errorCode: 'empty_blob',
            reason: translate('sync.zip.err.empty_blob'),
          };
        }
        referencedBlobPaths.add(doc.blobPath);
        blobs[doc.blobPath] = new Blob([arr as BlobPart], {
          type: doc.mimeType || 'application/octet-stream',
        });
      }
    }

    // 拒绝夹带未被引用的多余原文件（如被删除或替换后残留的 Blob）
    for (const [entryName, entry] of Object.entries(zip.files)) {
      if (!entry.dir && entryName.startsWith('blobs/') && !referencedBlobPaths.has(entryName)) {
        return {
          valid: false,
          errorCode: 'extra_blob',
          reason: translate('sync.zip.err.extra_blob'),
        };
      }
    }

    const counts = manifestObj.counts as Record<string, unknown> | undefined;
    if (counts && typeof counts === 'object' && !Array.isArray(counts)) {
      for (const table of REQUIRED_BUNDLE_TABLES) {
        const expected = counts[table];
        const actual = (dataRaw[table] as unknown[]).length;
        if (typeof expected === 'number' && expected !== actual) {
          return {
            valid: false,
            errorCode: 'count_mismatch',
            reason: translate('sync.zip.err.count_mismatch', { table }),
          };
        }
      }
      if (
        typeof counts.originalBlobs === 'number' &&
        counts.originalBlobs !== Object.keys(blobs).length
      ) {
        return {
          valid: false,
          errorCode: 'blob_count_mismatch',
          reason: translate('sync.zip.err.blob_count_mismatch'),
        };
      }
    }

    const data: SyncBundleData = {
      mistakes: dataRaw.mistakes as MistakeRecord[],
      notes: dataRaw.notes as StudyNote[],
      pdfDocuments: docs,
      pdfPageAnnotations: dataRaw.pdfPageAnnotations as PdfPageAnnotationRecord[],
      pdfScratchpads: dataRaw.pdfScratchpads as PdfScratchpadRecord[],
      voiceNotes: dataRaw.voiceNotes as VoiceNoteRecord[],
      overviewCards: dataRaw.overviewCards as OverviewCardRecord[],
      insightCards: dataRaw.insightCards as InsightCardRecord[],
      safeAppSettings: filterPublicPreferences(dataRaw.safeAppSettings as SyncBundleData['safeAppSettings']),
    };

    const sanitized = sanitizePublicBundle({
      manifest: buildCleanManifest(manifestObj, data, blobs),
      data,
      blobs,
    });

    return {
      valid: true,
      bundle: sanitized,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/crc32|corrupt/i.test(msg)) {
      return {
        valid: false,
        errorCode: 'corrupted_entry',
        reason: translate('sync.zip.err.corrupted_entry'),
      };
    }
    return {
      valid: false,
      errorCode: 'parse_failed',
      reason: translate('sync.zip.err.parse_failed'),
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
 * 在内存中智能合并两个同步包（用于「合并上传」，避免覆盖另一台设备的新笔记/软删除）：
 * - 严格按时间仲裁获胜方并从获胜方来源读取原件 Blob（避免同路径覆盖错误）；
 * - 仅当获胜方存活且未带原件时，才按同一 uuid 从另一侧补齐；
 * - 软删除墓碑、替换后过期原件与更换扩展名后的旧路径 Blob 一律丢弃，保证 counts 与压缩包自洽可读。
 */
export function mergeBundlesInMemory(
  localBundle: ParsedSyncBundle,
  remoteBundle: ParsedSyncBundle,
): ParsedSyncBundle {
  const localDocMap = new Map<string, { doc: SerializedPdfDocumentRecord; index: number }>();
  const remoteDocMap = new Map<string, { doc: SerializedPdfDocumentRecord; index: number }>();
  const allUuids: string[] = [];
  const seenUuids = new Set<string>();

  remoteBundle.data.pdfDocuments.forEach((doc, index) => {
    remoteDocMap.set(doc.uuid, { doc, index });
    if (!seenUuids.has(doc.uuid)) {
      seenUuids.add(doc.uuid);
      allUuids.push(doc.uuid);
    }
  });
  localBundle.data.pdfDocuments.forEach((doc, index) => {
    localDocMap.set(doc.uuid, { doc, index });
    if (!seenUuids.has(doc.uuid)) {
      seenUuids.add(doc.uuid);
      allUuids.push(doc.uuid);
    }
  });

  const pendingMerged: Array<{
    doc: SerializedPdfDocumentRecord;
    blob: Blob | null;
    sourceBlobPath?: string;
  }> = [];

  for (const uuid of allUuids) {
    const localEntry = localDocMap.get(uuid);
    const remoteEntry = remoteDocMap.get(uuid);

    let winner: SerializedPdfDocumentRecord;
    let winnerIndex: number;
    let winnerBlobs: Record<string, Blob>;
    let loserDoc: SerializedPdfDocumentRecord | undefined;
    let loserIndex: number | undefined;
    let loserBlobs: Record<string, Blob> | undefined;

    if (localEntry && remoteEntry) {
      winner = mergeTimestampedRecord(remoteEntry.doc, localEntry.doc);
      const winnerIsLocal = winner === localEntry.doc;
      winnerIndex = winnerIsLocal ? localEntry.index : remoteEntry.index;
      winnerBlobs = winnerIsLocal ? localBundle.blobs : remoteBundle.blobs;
      loserDoc = winnerIsLocal ? remoteEntry.doc : localEntry.doc;
      loserIndex = winnerIsLocal ? remoteEntry.index : localEntry.index;
      loserBlobs = winnerIsLocal ? remoteBundle.blobs : localBundle.blobs;
    } else if (localEntry) {
      winner = localEntry.doc;
      winnerIndex = localEntry.index;
      winnerBlobs = localBundle.blobs;
    } else {
      winner = remoteEntry!.doc;
      winnerIndex = remoteEntry!.index;
      winnerBlobs = remoteBundle.blobs;
    }

    if (winner.deletedAt) {
      pendingMerged.push({ doc: winner, blob: null });
      continue;
    }

    const chosenBlob =
      getValidBlobFromSource(winner, winnerBlobs, winnerIndex) ??
      (loserDoc && loserBlobs ? getValidBlobFromSource(loserDoc, loserBlobs, loserIndex) : null);

    pendingMerged.push({
      doc: winner,
      blob: chosenBlob ? chosenBlob.blob : null,
      sourceBlobPath: chosenBlob?.blobPath,
    });
  }

  const mappedMergedPaths = assignSafeBlobPathsForBatch(pendingMerged).paths;
  const mergedBlobs: Record<string, Blob> = {};
  const mergedDocs: SerializedPdfDocumentRecord[] = pendingMerged.map((entry, idx) => {
    const { doc, blob } = entry;
    if (doc.deletedAt) {
      return {
        ...doc,
        blobPath: undefined,
        hasBlob: false,
        missingOriginalBlob: false,
      };
    }
    const finalPath = mappedMergedPaths[idx];
    if (blob && finalPath) {
      mergedBlobs[finalPath] = blob;
      return {
        ...doc,
        blobPath: finalPath,
        hasBlob: true,
        missingOriginalBlob: false,
      };
    }
    return {
      ...doc,
      blobPath: undefined,
      hasBlob: false,
      missingOriginalBlob: true,
    };
  });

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
    safeAppSettings: filterPublicPreferences(localBundle.data.safeAppSettings),
  };

  return sanitizePublicBundle({
    manifest: buildCleanManifest(
      {
        ...localBundle.manifest,
        exportedAt: new Date().toISOString(),
        includesApiKeys: false,
      } as Record<string, unknown>,
      data,
      mergedBlobs,
    ),
    data,
    blobs: mergedBlobs,
  });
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
        for (let docIdx = 0; docIdx < bundle.data.pdfDocuments.length; docIdx += 1) {
          const sDoc = bundle.data.pdfDocuments[docIdx];
          const { blobPath, hasBlob, id: _id, ...rest } = sDoc;
          const packedBlob =
            !rest.deletedAt && hasBlob && isBlobPathForDoc(blobPath, sDoc.uuid, docIdx)
              ? bundle.blobs[blobPath]
              : undefined;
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
        for (let docIdx = 0; docIdx < bundle.data.pdfDocuments.length; docIdx += 1) {
          const sDoc = bundle.data.pdfDocuments[docIdx];
          const { blobPath, hasBlob, id: _id, ...rest } = sDoc;
          const packedBlob =
            !rest.deletedAt && hasBlob && isBlobPathForDoc(blobPath, sDoc.uuid, docIdx)
              ? bundle.blobs[blobPath]
              : undefined;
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
            const incomingCandidate = {
              ...rest,
              pdfBlob: existing.pdfBlob,
            } as PdfDocumentRecord;
            const mergedMeta = mergeTimestampedRecord(existing, incomingCandidate);
            const incomingWon = mergedMeta === incomingCandidate;
            const hasExistingBlob =
              !existing.missingOriginalBlob && existing.pdfBlob && existing.pdfBlob.size > 0;
            const hasPackedBlob = Boolean(packedBlob && packedBlob.size > 0);
            let nextBlob: Blob;
            if (mergedMeta.deletedAt) {
              nextBlob = new Blob([]);
            } else if (incomingWon) {
              // 仅当远端胜出且自带有效原件时替换本机原件；未带原件则保留本机同 uuid 原件
              nextBlob = hasPackedBlob
                ? packedBlob!
                : hasExistingBlob
                  ? existing.pdfBlob
                  : new Blob([]);
            } else {
              // 本机更新胜出：保留本机有效原件，仅在本机缺原件时才用远端同 uuid 原件补齐
              nextBlob = hasExistingBlob
                ? existing.pdfBlob
                : hasPackedBlob
                  ? packedBlob!
                  : new Blob([]);
            }
            const missing = Boolean(!mergedMeta.deletedAt && nextBlob.size === 0);
            if (missing) report.missingBlobDocs += 1;
            if (existing.id !== undefined) {
              const shouldInvalidate = Boolean(
                mergedMeta.deletedAt ||
                  missing ||
                  (incomingWon && hasPackedBlob) ||
                  (!incomingWon && !hasExistingBlob && hasPackedBlob),
              );
              if (shouldInvalidate) {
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

      // 仅合并经过白名单与形状校验的公共偏好（绝不覆盖密钥、云配置、设备 ID、诊断或快照配置）
      if (Array.isArray(bundle.data.safeAppSettings)) {
        for (const setting of bundle.data.safeAppSettings) {
          if (!isPublicPreference(setting)) continue;
          const cleanSetting = {
            key: setting.key,
            value: Array.isArray(setting.value) ? setting.value.slice() : setting.value,
          };
          if (mode === 'overwrite_local') {
            await targetDb.appSettings.put(cleanSetting);
          } else {
            const exist = await targetDb.appSettings.get(cleanSetting.key);
            if (!exist) await targetDb.appSettings.put(cleanSetting);
          }
        }
      }
    },
  );

  return report;
}
