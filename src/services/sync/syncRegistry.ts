import type { SyncProviderId } from '../../db/types';
import { googleDriveProvider } from './providers/googleDriveProvider';
import { webdavProvider } from './providers/webdavProvider';
import type { SyncProvider } from './types';

export const SYNC_PROVIDERS: Record<SyncProviderId, SyncProvider> = {
  google_drive: googleDriveProvider,
  webdav: webdavProvider,
};

export const SYNC_PROVIDER_LIST: SyncProvider[] = [
  googleDriveProvider,
  webdavProvider,
];

export interface PlannedSyncExtension {
  id: string;
  name: string;
  stage: string;
  description: string;
  authHint: string;
}

/**
 * 可插拔扩展位说明（OneDrive 与 S3 兼容对象存储已上线为独立同步卡片，后续新增服务商可按需挂载至此）
 */
export const PLANNED_SYNC_EXTENSIONS: PlannedSyncExtension[] = [];
