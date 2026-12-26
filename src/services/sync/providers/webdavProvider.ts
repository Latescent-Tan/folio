import type { SyncLocalConfig } from '../../../db/types';
import { transportFetch } from '../../../platform/transport';
import {
  SYNC_BUNDLE_FILE_NAME,
  type SyncProvider,
  type SyncProviderCallResult,
} from '../types';

export function normalizeWebDavDirUrl(serverUrl: string, remotePath: string): string {
  const base = serverUrl.trim().replace(/\/+$/, '');
  if (!base) return '';
  const cleanedPath = remotePath
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return cleanedPath ? `${base}/${cleanedPath}/` : `${base}/`;
}

export function buildBasicAuthHeader(username: string, password: string): string {
  const raw = `${username}:${password}`;
  const bytes = new TextEncoder().encode(raw);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `Basic ${btoa(binary)}`;
}

export function classifyWebDavError(params: {
  error?: unknown;
  status?: number;
}): { message: string; isCorsBlocked: boolean } {
  const { error, status } = params;
  if (typeof status === 'number') {
    if (status === 401 || status === 403) {
      return {
        message: `WebDAV 账号校验未通过（HTTP ${status}），请确认用户名与「应用密码」填写正确（坚果云需使用第三方应用专用密码）。`,
        isCorsBlocked: false,
      };
    }
    if (status === 404) {
      return {
        message: '云端尚无同步目录或同步包（HTTP 404）。',
        isCorsBlocked: false,
      };
    }
    if (status === 507) {
      return {
        message: '网盘空间不足（HTTP 507），建议关闭「同步原文档文件」开关或清理网盘空间。',
        isCorsBlocked: false,
      };
    }
    return {
      message: `WebDAV 服务器返回异常（HTTP ${status}），请检查地址和权限设置。`,
      isCorsBlocked: false,
    };
  }

  const errName = (error as { name?: string })?.name ?? '';
  const errMsg = error instanceof Error ? error.message : String(error ?? '');
  if (errName === 'TimeoutError') {
    return { message: '连接 WebDAV 超时，请检查服务器地址与网络。', isCorsBlocked: false };
  }
  if (errName === 'TypeError' || /failed to fetch|networkerror|cors/i.test(errMsg)) {
    return {
      message:
        '这是浏览器安全限制（CORS）拦截了网页直连 WebDAV，打包成 V5 的 APK / EXE 原生应用后即可直接连通；目前在电脑浏览器里可先使用「完整 .zip 离线备份」中转。',
      isCorsBlocked: true,
    };
  }
  return {
    message: errMsg || 'WebDAV 请求失败，请检查网络或地址配置。',
    isCorsBlocked: false,
  };
}

function validateConfig(config: SyncLocalConfig): SyncProviderCallResult<{
  dirUrl: string;
  authHeader: string;
}> {
  const { serverUrl, username, password, remotePath } = config.webdav;
  if (!serverUrl.trim()) {
    return { ok: false, message: '请填写 WebDAV 服务器地址（如 https://dav.jianguoyun.com/dav/）。' };
  }
  try {
    const parsed = new URL(serverUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('protocol');
    }
  } catch {
    return { ok: false, message: 'WebDAV 地址格式不对，请以 https:// 或 http:// 开头。' };
  }
  if (!username.trim() || !password.trim()) {
    return { ok: false, message: '请填写 WebDAV 用户名与应用密码。' };
  }
  return {
    ok: true,
    message: 'ok',
    data: {
      dirUrl: normalizeWebDavDirUrl(serverUrl, remotePath || '/StudyWorkbench'),
      authHeader: buildBasicAuthHeader(username.trim(), password.trim()),
    },
  };
}

async function ensureWebDavDir(dirUrl: string, authHeader: string): Promise<void> {
  const resp = await transportFetch(dirUrl, {
    method: 'MKCOL',
    headers: { Authorization: authHeader },
    timeoutMs: 20000,
  });
  // 201 Created 或 405 Method Not Allowed（目录已存在）均视为正常
  if (resp.ok || resp.status === 405 || resp.status === 301 || resp.status === 302) {
    return;
  }
}

export const webdavProvider: SyncProvider = {
  id: 'webdav',
  name: '通用 WebDAV（坚果云 / NAS / Nextcloud）',
  shortName: 'WebDAV',
  description: '兼容坚果云、群晖/绿联 NAS、Nextcloud 及自建第三方网盘 WebDAV 桥接。',

  async testConnection(config) {
    const v = validateConfig(config);
    if (!v.ok || !v.data) return { ok: false, message: v.message };
    const { dirUrl, authHeader } = v.data;

    try {
      const resp = await transportFetch(dirUrl, {
        method: 'PROPFIND',
        headers: { Authorization: authHeader, Depth: '0' },
        timeoutMs: 20000,
      });
      if (resp.status === 404) {
        await ensureWebDavDir(dirUrl, authHeader);
        return { ok: true, message: 'WebDAV 连通正常，已尝试自动创建同步目录！' };
      }
      if (!resp.ok && resp.status !== 207) {
        const cls = classifyWebDavError({ status: resp.status });
        return { ok: false, httpStatus: resp.status, ...cls };
      }
      return { ok: true, message: 'WebDAV 连接测试通过，目录可正常访问！' };
    } catch (err) {
      return { ok: false, ...classifyWebDavError({ error: err }) };
    }
  },

  async pushBundle(config, bundleBlob, fileName = SYNC_BUNDLE_FILE_NAME) {
    const v = validateConfig(config);
    if (!v.ok || !v.data) return { ok: false, message: v.message };
    const { dirUrl, authHeader } = v.data;
    const fileUrl = `${dirUrl}${encodeURIComponent(fileName)}`;

    try {
      await ensureWebDavDir(dirUrl, authHeader).catch(() => undefined);
      const resp = await transportFetch(fileUrl, {
        method: 'PUT',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/zip',
        },
        body: bundleBlob,
        timeoutMs: 90000,
      });
      if (!resp.ok && resp.status !== 201 && resp.status !== 204) {
        const cls = classifyWebDavError({ status: resp.status });
        return { ok: false, httpStatus: resp.status, ...cls };
      }
      const sizeKB = Math.max(1, Math.round(bundleBlob.size / 1024));
      return {
        ok: true,
        message: `已上传到 WebDAV（约 ${sizeKB} KB）。`,
        data: { sizeKB, remotePath: fileUrl },
      };
    } catch (err) {
      return { ok: false, ...classifyWebDavError({ error: err }) };
    }
  },

  async pullBundle(config, fileName = SYNC_BUNDLE_FILE_NAME) {
    const v = validateConfig(config);
    if (!v.ok || !v.data) return { ok: false, message: v.message };
    const { dirUrl, authHeader } = v.data;
    const fileUrl = `${dirUrl}${encodeURIComponent(fileName)}`;

    try {
      const resp = await transportFetch(fileUrl, {
        method: 'GET',
        headers: { Authorization: authHeader },
        timeoutMs: 90000,
      });
      if (!resp.ok) {
        const cls = classifyWebDavError({ status: resp.status });
        return { ok: false, httpStatus: resp.status, ...cls };
      }
      const blob = await resp.blob();
      const sizeKB = Math.max(1, Math.round(blob.size / 1024));
      return {
        ok: true,
        message: `已从 WebDAV 拉取同步包（约 ${sizeKB} KB）。`,
        data: { blob, sizeKB },
      };
    } catch (err) {
      return { ok: false, ...classifyWebDavError({ error: err }) };
    }
  },
};
