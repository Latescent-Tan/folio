import { saveOrShareExportFile } from '../../platform/fileExport';
import {
  applyBundleToDatabase,
  buildZipBundleBlob,
  estimateSyncPayloadSize,
  parseAndValidateZipBundle,
} from '../sync/syncSerializer';
import type {
  ParsedSyncBundle,
  SyncEstimateStats,
  SyncMergeReport,
} from '../sync/types';

export { estimateSyncPayloadSize, parseAndValidateZipBundle };
export type { ParsedSyncBundle, SyncEstimateStats, SyncMergeReport };

export async function exportFullZipBackup(options: {
  includeOriginalFiles: boolean;
}): Promise<{
  fileName: string;
  sizeKB: number;
  manifest: ParsedSyncBundle['manifest'];
}> {
  const { blob, manifest, sizeKB } = await buildZipBundleBlob({
    includeOriginalFiles: options.includeOriginalFiles,
    sourceKind: 'zip_backup',
  });
  const dateStamp = new Date().toISOString().slice(0, 10);
  const suffix = options.includeOriginalFiles ? 'full' : 'notes';
  const fileName = `folio-${suffix}-backup-${dateStamp}.zip`;

  await saveOrShareExportFile({
    blob,
    fileName,
    mimeType: 'application/zip',
    shareTitle: `Folio 备份（${fileName}）`,
  });

  return { fileName, sizeKB, manifest };
}

export async function restoreFromZipBundle(
  bundle: ParsedSyncBundle,
  mode: 'smart_merge' | 'overwrite_local',
): Promise<SyncMergeReport> {
  return applyBundleToDatabase(bundle, mode);
}

export function formatSizeLabel(kb: number): string {
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(kb))} KB`;
}
