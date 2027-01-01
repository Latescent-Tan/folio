import type {
  AppSetting,
  InsightCardRecord,
  MistakeRecord,
  OverviewCardRecord,
  PdfDocumentRecord,
  PdfPageAnnotationRecord,
  PdfScratchpadRecord,
  StudyNote,
  SyncLocalConfig,
  SyncProviderId,
  VoiceNoteRecord,
} from '../../db/types';

export const SYNC_BUNDLE_SCHEMA_VERSION = 2;
export const SYNC_BUNDLE_FILE_NAME = 'folio-sync-v2.zip';
export const LARGE_SYNC_BUNDLE_WARN_KB = 51200; // 50 MB

/**
 * 严格仅留存本机的设置键名（严禁进入任何云同步包或默认离线备份包）
 */
export const LOCAL_ONLY_SETTING_KEYS = new Set<string>([
  'syncConfig',
  'syncHistory',
  's3SyncConfig',
  'oneDriveSyncConfig',
  'deviceId',
  'betaPenDiagnostics',
  'googleDriveOAuthPending',
  'localSnapshotConfig',
  'localSnapshotState',
]);

export type SerializedPdfDocumentRecord = Omit<PdfDocumentRecord, 'pdfBlob'> & {
  blobPath?: string;
  hasBlob: boolean;
};

export interface SyncBundleCounts {
  mistakes: number;
  notes: number;
  pdfDocuments: number;
  originalBlobs: number;
  pdfPageAnnotations: number;
  pdfScratchpads: number;
  voiceNotes: number;
  overviewCards: number;
  insightCards: number;
}

export interface SyncBundleManifest {
  schemaVersion: typeof SYNC_BUNDLE_SCHEMA_VERSION;
  appName: 'Folio' | 'StudyWorkbench';
  sourceKind: 'zip_backup' | 'cloud_sync';
  exportedAt: string;
  includesApiKeys: false;
  includesOriginalFiles: boolean;
  counts: SyncBundleCounts;
  totalBytesEstimate: number;
}

export interface SyncBundleData {
  mistakes: MistakeRecord[];
  notes: StudyNote[];
  pdfDocuments: SerializedPdfDocumentRecord[];
  pdfPageAnnotations: PdfPageAnnotationRecord[];
  pdfScratchpads: PdfScratchpadRecord[];
  voiceNotes: VoiceNoteRecord[];
  overviewCards: OverviewCardRecord[];
  insightCards: InsightCardRecord[];
  /** 仅包含非敏感公共偏好（已严格过滤 LOCAL_ONLY_SETTING_KEYS） */
  safeAppSettings?: AppSetting[];
}

export interface ParsedSyncBundle {
  manifest: SyncBundleManifest;
  data: SyncBundleData;
  /** uuid -> 原文档 Blob（仅当包内携带原文件时存在） */
  blobs: Record<string, Blob>;
}

export interface SyncEstimateStats {
  textAndAnnotationsKB: number;
  originalFilesKB: number;
  totalEstimatedKB: number;
  isLargeBundle: boolean;
  aliveDocCount: number;
  docsWithLocalBlobCount: number;
  counts: SyncBundleCounts;
}

export interface SyncMergeReport {
  mode: 'smart_merge' | 'overwrite_local';
  mistakesApplied: number;
  notesApplied: number;
  documentsApplied: number;
  annotationsApplied: number;
  scratchpadsApplied: number;
  voiceNotesApplied: number;
  overviewCardsApplied: number;
  insightCardsApplied: number;
  missingBlobDocs: number;
  preservedLocalSecrets: true;
}

export interface SyncProviderCallResult<T = void> {
  ok: boolean;
  message: string;
  data?: T;
  isCorsBlocked?: boolean;
  needsAuth?: boolean;
  httpStatus?: number;
  errorCode?: string;
}

export interface SyncProvider {
  id: SyncProviderId;
  name: string;
  shortName: string;
  description: string;
  testConnection: (config: SyncLocalConfig) => Promise<SyncProviderCallResult>;
  pushBundle: (
    config: SyncLocalConfig,
    bundleBlob: Blob,
    fileName?: string,
  ) => Promise<SyncProviderCallResult<{ sizeKB: number; remotePath: string }>>;
  pullBundle: (
    config: SyncLocalConfig,
    fileName?: string,
  ) => Promise<SyncProviderCallResult<{ blob: Blob; sizeKB: number }>>;
}

export function createDefaultSyncLocalConfig(): SyncLocalConfig {
  return {
    activeProvider: 'google_drive',
    includeOriginalFiles: false,
    googleDrive: {
      clientId: '',
      clientSecret: '',
      folderName: 'Folio_Sync',
    },
    webdav: {
      serverUrl: '',
      username: '',
      password: '',
      remotePath: '/Folio/',
    },
  };
}
