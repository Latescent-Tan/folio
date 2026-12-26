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
 * 可插拔扩展位说明（开源后续只需新增实现 SyncProvider 的文件并注册至此即可，无需改业务代码）
 */
export const PLANNED_SYNC_EXTENSIONS: PlannedSyncExtension[] = [
  {
    id: 'onedrive',
    name: 'Microsoft OneDrive（扩展位）',
    stage: '开源后续可接入',
    description:
      '基于 Microsoft Graph API 的 AppFolder 专属目录同步，同样采用纯客户端 OAuth 2.0 PKCE 流程，无需自建服务器。',
    authHint: '实现 src/services/sync/providers/onedriveProvider.ts 并挂载到 SYNC_PROVIDERS 即可。',
  },
  {
    id: 's3_compatible',
    name: 'S3 兼容对象存储（OSS / COS / R2）',
    stage: '开源后续可接入',
    description:
      '支持阿里云 OSS、腾讯云 COS、Cloudflare R2 与 MinIO 等标准 S3 协议存储桶，适合极低成本的大容量课件与 PDF 原文件同步。',
    authHint: '实现 src/services/sync/providers/s3Provider.ts，通过 transport.ts 签名请求即可接入。',
  },
];
