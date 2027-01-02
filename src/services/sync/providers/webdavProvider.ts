import type { SyncLocalConfig } from '../../../db/types';
import { getCurrentLocale, translate, type AppLocale } from '../../../i18n';
import { isNativeAndroid, transportFetch } from '../../../platform/transport';
import { readBlobAsArrayBuffer } from '../../backup/blobCompat';
import {
  SYNC_BUNDLE_FILE_NAME,
  type SyncProvider,
  type SyncProviderCallResult,
} from '../types';

export type WebDavErrorCode =
  | 'invalid_url'
  | 'insecure_http'
  | 'invalid_path'
  | 'missing_config'
  | 'missing_password'
  | 'auth_failed'
  | 'not_found'
  | 'insufficient_storage'
  | 'method_not_allowed'
  | 'redirect_blocked'
  | 'timeout'
  | 'too_large'
  | 'cors_blocked'
  | 'network_error'
  | 'http_error';

function hasDesktopNetRequest(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.folioDesktop?.netRequest === 'function'
  );
}

function toExactArrayBuffer(data: ArrayBuffer | Uint8Array | undefined): ArrayBuffer {
  if (!data) return new ArrayBuffer(0);
  if (data instanceof ArrayBuffer) return data;
  const copy = new Uint8Array(data.byteLength);
  copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return copy.buffer;
}

function isStrictLanIpv4(host: string, rawHost: string): boolean {
  if (rawHost !== host) return false;
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    nums.push(n);
  }
  const [a, b] = nums;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * 与 electron/network.ts 保持严格一致的局域网 HTTP 判定：
 * 仅允许标准十进制私网 IPv4（10/8、172.16/12、192.168/16）及 IPv6 ULA（fc00::/7），
 * 拒绝公网 HTTP、localhost、简写/八进制/十进制整数 IP 等绕过形式。
 */
export function isLanHttpUrl(url: URL, raw: string): boolean {
  if (url.protocol !== 'http:') return false;
  const authority = /^http:\/\/([^/?#]+)/i.exec(raw)?.[1] ?? '';
  const rawHost = authority.replace(/:\d+$/, '');
  if (isStrictLanIpv4(url.hostname, rawHost)) return true;
  return /^\[f[cd][0-9a-f]{2}:/i.test(url.hostname);
}

function validateAndEncodeSegment(rawSeg: string): string | null {
  if (!rawSeg) return '';
  if (rawSeg === '.' || rawSeg === '..') return null;
  if (/[\x00-\x1f\x7f\\?#]/.test(rawSeg)) return null;
  if (/%(?:2e|2f|5c|00)/i.test(rawSeg)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSeg);
  } catch {
    return null;
  }
  if (!decoded || decoded === '.' || decoded === '..') return null;
  if (/[/\\\x00-\x1f\x7f]/.test(decoded)) return null;
  return encodeURIComponent(decoded);
}

function validateAndEncodePathSegments(rawPath: string): string[] | null {
  if (rawPath.includes('\\') || rawPath.includes('?') || rawPath.includes('#')) {
    return null;
  }
  if (/[\x00-\x1f\x7f]/.test(rawPath)) return null;
  const encoded: string[] = [];
  for (const rawSeg of rawPath.split('/')) {
    if (!rawSeg) continue;
    const safe = validateAndEncodeSegment(rawSeg);
    if (safe === null) return null;
    encoded.push(safe);
  }
  return encoded;
}

export function validateWebDavServerUrl(rawInput: string):
  | { ok: true; baseUrl: string; origin: string; isLanHttp: boolean }
  | { ok: false; errorCode: WebDavErrorCode } {
  const raw = rawInput.trim();
  if (!raw) return { ok: false, errorCode: 'missing_config' };
  if (raw.length > 8192 || /[\x00-\x20\x7f\\]/.test(raw)) {
    return { ok: false, errorCode: 'invalid_url' };
  }
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)(.*)$/i.exec(raw);
  if (!match) return { ok: false, errorCode: 'invalid_url' };
  const [, schemeRaw, authority, rest] = match;
  const scheme = schemeRaw.toLowerCase();
  if (scheme !== 'https' && scheme !== 'http') {
    return { ok: false, errorCode: 'invalid_url' };
  }
  if (authority.includes('@')) {
    return { ok: false, errorCode: 'invalid_url' };
  }
  if (rest.includes('?') || rest.includes('#')) {
    return { ok: false, errorCode: 'invalid_url' };
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, errorCode: 'invalid_url' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, errorCode: 'invalid_url' };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, errorCode: 'invalid_url' };
  }

  const lanHttp = isLanHttpUrl(parsed, raw);
  if (parsed.protocol === 'http:' && !lanHttp) {
    return { ok: false, errorCode: 'insecure_http' };
  }

  const baseSegments = validateAndEncodePathSegments(rest);
  if (baseSegments === null) {
    return { ok: false, errorCode: 'invalid_path' };
  }

  const basePath = baseSegments.length > 0 ? `/${baseSegments.join('/')}` : '';
  return {
    ok: true,
    baseUrl: `${parsed.origin}${basePath}`,
    origin: parsed.origin,
    isLanHttp: lanHttp,
  };
}

export function validateWebDavFileName(fileName: string): string | null {
  const trimmed = fileName.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\')) return null;
  if (trimmed.includes('?') || trimmed.includes('#')) return null;
  return validateAndEncodeSegment(trimmed);
}

export function buildWebDavTargetUrls(
  serverUrl: string,
  remotePath: string,
  fileName?: string,
):
  | {
      ok: true;
      baseUrl: string;
      dirUrl: string;
      dirLevels: string[];
      fileUrl?: string;
      isLanHttp: boolean;
    }
  | { ok: false; errorCode: WebDavErrorCode } {
  const server = validateWebDavServerUrl(serverUrl);
  if (!server.ok) return server;

  const trimmedPath = (remotePath || '/Folio/').trim();
  const pathSegments = validateAndEncodePathSegments(trimmedPath);
  if (pathSegments === null) {
    return { ok: false, errorCode: 'invalid_path' };
  }

  const dirLevels: string[] = [];
  let acc = server.baseUrl;
  for (const seg of pathSegments) {
    acc = `${acc}/${seg}`;
    dirLevels.push(`${acc}/`);
  }
  const dirUrl = dirLevels.length > 0 ? dirLevels[dirLevels.length - 1] : `${server.baseUrl}/`;

  if (fileName !== undefined) {
    const safeFile = validateWebDavFileName(fileName);
    if (!safeFile) {
      return { ok: false, errorCode: 'invalid_path' };
    }
    return {
      ok: true,
      baseUrl: server.baseUrl,
      dirUrl,
      dirLevels,
      fileUrl: `${dirUrl}${safeFile}`,
      isLanHttp: server.isLanHttp,
    };
  }

  return {
    ok: true,
    baseUrl: server.baseUrl,
    dirUrl,
    dirLevels,
    isLanHttp: server.isLanHttp,
  };
}

export function normalizeWebDavDirUrl(serverUrl: string, remotePath: string): string {
  const res = buildWebDavTargetUrls(serverUrl, remotePath);
  if (!res.ok) return '';
  return res.dirUrl;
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

function getWebDavErrorMessage(
  code: WebDavErrorCode,
  status?: number,
  locale: AppLocale = getCurrentLocale(),
): string {
  const vars = status !== undefined ? { status } : undefined;
  return translate(`sync.wd.err.${code}` as Parameters<typeof translate>[0], vars, locale);
}

/**
 * 统一将 HTTP 状态码或底层异常映射为稳定错误码与五语本地化消息。
 * 严格禁止向消息或日志透出请求头、密码、响应正文或敏感 URL。
 */
export function classifyWebDavError(params: {
  error?: unknown;
  status?: number;
  locale?: AppLocale;
}): {
  errorCode: WebDavErrorCode;
  message: string;
  isCorsBlocked: boolean;
  needsAuth: boolean;
} {
  const { error, status, locale } = params;
  if (typeof status === 'number') {
    if (status >= 300 && status < 400) {
      return {
        errorCode: 'redirect_blocked',
        message: getWebDavErrorMessage('redirect_blocked', status, locale),
        isCorsBlocked: false,
        needsAuth: false,
      };
    }
    if (status === 401 || status === 403) {
      return {
        errorCode: 'auth_failed',
        message: getWebDavErrorMessage('auth_failed', status, locale),
        isCorsBlocked: false,
        needsAuth: true,
      };
    }
    if (status === 404) {
      return {
        errorCode: 'not_found',
        message: getWebDavErrorMessage('not_found', status, locale),
        isCorsBlocked: false,
        needsAuth: false,
      };
    }
    if (status === 405) {
      return {
        errorCode: 'method_not_allowed',
        message: getWebDavErrorMessage('method_not_allowed', status, locale),
        isCorsBlocked: false,
        needsAuth: false,
      };
    }
    if (status === 413) {
      return {
        errorCode: 'too_large',
        message: getWebDavErrorMessage('too_large', status, locale),
        isCorsBlocked: false,
        needsAuth: false,
      };
    }
    if (status === 507) {
      return {
        errorCode: 'insufficient_storage',
        message: getWebDavErrorMessage('insufficient_storage', status, locale),
        isCorsBlocked: false,
        needsAuth: false,
      };
    }
    return {
      errorCode: 'http_error',
      message: getWebDavErrorMessage('http_error', status, locale),
      isCorsBlocked: false,
      needsAuth: false,
    };
  }

  const errName = (error as { name?: string })?.name ?? '';
  const errMsg = error instanceof Error ? error.message : String(error ?? '');
  const desktop = hasDesktopNetRequest();
  const android = isNativeAndroid();

  if (/\bERR_URL$/.test(errMsg)) {
    return {
      errorCode: 'invalid_url',
      message: getWebDavErrorMessage('invalid_url', undefined, locale),
      isCorsBlocked: false,
      needsAuth: false,
    };
  }
  if (/\bERR_METHOD$/.test(errMsg)) {
    return {
      errorCode: 'method_not_allowed',
      message: getWebDavErrorMessage('method_not_allowed', undefined, locale),
      isCorsBlocked: false,
      needsAuth: false,
    };
  }
  if (/\bERR_SIZE$/.test(errMsg)) {
    return {
      errorCode: 'too_large',
      message: getWebDavErrorMessage('too_large', undefined, locale),
      isCorsBlocked: false,
      needsAuth: false,
    };
  }
  if (errName === 'TimeoutError' || /\bERR_TIMEOUT$/.test(errMsg)) {
    return {
      errorCode: 'timeout',
      message: getWebDavErrorMessage('timeout', undefined, locale),
      isCorsBlocked: false,
      needsAuth: false,
    };
  }
  if (/\bERR_NETWORK$/.test(errMsg)) {
    const isCors = !desktop && !android;
    const code: WebDavErrorCode = isCors ? 'cors_blocked' : 'network_error';
    return {
      errorCode: code,
      message: getWebDavErrorMessage(code, undefined, locale),
      isCorsBlocked: isCors,
      needsAuth: false,
    };
  }
  if (errName === 'TypeError' || /failed to fetch|networkerror|cors/i.test(errMsg)) {
    const isCors = !desktop && !android;
    const code: WebDavErrorCode = isCors ? 'cors_blocked' : 'network_error';
    return {
      errorCode: code,
      message: getWebDavErrorMessage(code, undefined, locale),
      isCorsBlocked: isCors,
      needsAuth: false,
    };
  }
  return {
    errorCode: 'network_error',
    message: getWebDavErrorMessage('network_error', undefined, locale),
    isCorsBlocked: false,
    needsAuth: false,
  };
}

interface WebDavRequestOptions {
  method: 'GET' | 'PUT' | 'PROPFIND' | 'MKCOL';
  headers: Record<string, string>;
  body?: Blob | Uint8Array;
  timeoutMs: number;
}

/**
 * 桌面端始终优先走 window.folioDesktop.netRequest，失败绝不回退 fetch 或重复写；
 * Android 走 NativeHttp（transportFetch）；网页端走 fetch 并强制 redirect: 'error' 与 credentials: 'omit'。
 */
async function webdavFetch(url: string, options: WebDavRequestOptions): Promise<Response> {
  if (hasDesktopNetRequest()) {
    let desktopBody: Uint8Array | undefined;
    if (options.method === 'PUT' && options.body !== undefined) {
      if (options.body instanceof Uint8Array) {
        desktopBody = options.body;
      } else {
        const buf = await readBlobAsArrayBuffer(options.body);
        desktopBody = new Uint8Array(buf);
      }
    }
    const resp = await window.folioDesktop!.netRequest({
      url,
      method: options.method,
      headers: options.headers,
      ...(desktopBody !== undefined ? { body: desktopBody } : {}),
      timeoutMs: options.timeoutMs,
    });
    const status = resp.status >= 200 && resp.status <= 599 ? resp.status : 500;
    const respHeaders = new Headers();
    for (const [k, v] of Object.entries(resp.headers ?? {})) {
      if (/^(content-length|content-encoding|transfer-encoding|set-cookie|set-cookie2)$/i.test(k)) {
        continue;
      }
      try {
        respHeaders.set(k, v);
      } catch {
        // 忽略非法响应头
      }
    }
    const isNullBody = status === 204 || status === 205 || status === 304;
    const bodyInit = isNullBody ? null : toExactArrayBuffer(resp.body);
    return new Response(bodyInit, {
      status,
      statusText: resp.statusText || '',
      headers: respHeaders,
    });
  }

  return transportFetch(url, {
    method: options.method,
    headers: options.headers,
    body: options.method === 'PUT' ? (options.body as BodyInit | undefined) : undefined,
    timeoutMs: options.timeoutMs,
    redirect: 'error',
    credentials: 'omit',
  });
}

function validateConfig(
  config: SyncLocalConfig,
  fileName?: string,
): SyncProviderCallResult<{
  baseUrl: string;
  dirUrl: string;
  dirLevels: string[];
  fileUrl?: string;
  authHeader: string;
  isLanHttp: boolean;
}> {
  const { serverUrl, username, password, remotePath } = config.webdav;
  const targets = buildWebDavTargetUrls(serverUrl, remotePath || '/Folio/', fileName);
  if (!targets.ok) {
    return {
      ok: false,
      errorCode: targets.errorCode,
      message: getWebDavErrorMessage(targets.errorCode),
    };
  }
  if (!username.trim()) {
    return {
      ok: false,
      errorCode: 'missing_config',
      message: getWebDavErrorMessage('missing_config'),
    };
  }
  if (!password) {
    return {
      ok: false,
      errorCode: 'missing_password',
      needsAuth: true,
      message: getWebDavErrorMessage('missing_password'),
    };
  }
  return {
    ok: true,
    message: 'ok',
    data: {
      baseUrl: targets.baseUrl,
      dirUrl: targets.dirUrl,
      dirLevels: targets.dirLevels,
      fileUrl: targets.fileUrl,
      authHeader: buildBasicAuthHeader(username, password),
      isLanHttp: targets.isLanHttp,
    },
  };
}

function isPropfindOk(status: number): boolean {
  return status === 207 || (status >= 200 && status < 300);
}

async function propfindDepth0(
  targetUrl: string,
  authHeader: string,
  timeoutMs = 20_000,
): Promise<{ status: number; ok: boolean }> {
  const resp = await webdavFetch(targetUrl, {
    method: 'PROPFIND',
    headers: { Authorization: authHeader, Depth: '0' },
    timeoutMs,
  });
  return { status: resp.status, ok: isPropfindOk(resp.status) };
}

/**
 * 逐级确认远端目录并在 404 时按需 MKCOL 创建：
 * - PROPFIND 207（或 2xx）视为可达；
 * - MKCOL 405 必须用 PROPFIND Depth 0 复查确认，禁止把 3xx/401/403/507/失败静默当成功。
 */
async function ensureWebDavDirHierarchy(
  dirUrl: string,
  dirLevels: string[],
  authHeader: string,
  knownMissingLeaf = false,
): Promise<SyncProviderCallResult<{ created: boolean }>> {
  const levelsToCheck = dirLevels.length > 0 ? dirLevels : [dirUrl];
  let createdAny = false;

  for (let i = 0; i < levelsToCheck.length; i += 1) {
    const levelUrl = levelsToCheck[i];
    const isLeaf = i === levelsToCheck.length - 1;
    if (!(knownMissingLeaf && isLeaf)) {
      const check = await propfindDepth0(levelUrl, authHeader);
      if (check.ok) continue;

      if (check.status !== 404) {
        const cls = classifyWebDavError({ status: check.status });
        return { ok: false, httpStatus: check.status, ...cls };
      }
    }

    const mkResp = await webdavFetch(levelUrl, {
      method: 'MKCOL',
      headers: { Authorization: authHeader },
      timeoutMs: 20_000,
    });
    if (mkResp.status === 201 || (mkResp.status >= 200 && mkResp.status < 300)) {
      createdAny = true;
      continue;
    }
    if (mkResp.status === 405) {
      const recheck = await propfindDepth0(levelUrl, authHeader);
      if (recheck.ok) {
        continue;
      }
      const cls = classifyWebDavError({ status: recheck.status });
      return { ok: false, httpStatus: recheck.status, ...cls };
    }
    const cls = classifyWebDavError({ status: mkResp.status });
    return { ok: false, httpStatus: mkResp.status, ...cls };
  }

  return { ok: true, message: 'ok', data: { created: createdAny } };
}

/**
 * 只读检查远端同步包是否已存在（PROPFIND Depth 0），用于覆盖已有文件前明确区分与确认。
 */
export async function checkWebDavRemoteFile(
  config: SyncLocalConfig,
  fileName = SYNC_BUNDLE_FILE_NAME,
): Promise<SyncProviderCallResult<{ exists: boolean }>> {
  const v = validateConfig(config, fileName);
  if (!v.ok || !v.data || !v.data.fileUrl) {
    return { ok: false, errorCode: v.errorCode, needsAuth: v.needsAuth, message: v.message };
  }
  try {
    const check = await propfindDepth0(v.data.fileUrl, v.data.authHeader);
    if (check.ok) {
      return { ok: true, message: 'ok', data: { exists: true } };
    }
    if (check.status === 404) {
      return { ok: true, message: 'ok', httpStatus: 404, data: { exists: false } };
    }
    const cls = classifyWebDavError({ status: check.status });
    return { ok: false, httpStatus: check.status, ...cls };
  } catch (err) {
    return { ok: false, ...classifyWebDavError({ error: err }) };
  }
}

export const webdavProvider: SyncProvider = {
  id: 'webdav',
  name: '通用 WebDAV（坚果云 / NAS / Nextcloud）',
  shortName: 'WebDAV',
  description: '兼容坚果云、群晖/绿联 NAS、Nextcloud 及自建第三方网盘 WebDAV 桥接。',

  async testConnection(config) {
    const v = validateConfig(config);
    if (!v.ok || !v.data) {
      return { ok: false, errorCode: v.errorCode, needsAuth: v.needsAuth, message: v.message };
    }
    const { dirUrl, dirLevels, authHeader } = v.data;

    try {
      const check = await propfindDepth0(dirUrl, authHeader);
      if (check.ok) {
        return { ok: true, message: translate('sync.wd.testOk') };
      }
      if (check.status === 404) {
        const ensured = await ensureWebDavDirHierarchy(dirUrl, dirLevels, authHeader, true);
        if (!ensured.ok) return { ok: false, httpStatus: ensured.httpStatus, errorCode: ensured.errorCode, isCorsBlocked: ensured.isCorsBlocked, needsAuth: ensured.needsAuth, message: ensured.message };
        return {
          ok: true,
          message: ensured.data?.created
            ? translate('sync.wd.testOkCreated')
            : translate('sync.wd.testOk'),
        };
      }
      const cls = classifyWebDavError({ status: check.status });
      return { ok: false, httpStatus: check.status, ...cls };
    } catch (err) {
      return { ok: false, ...classifyWebDavError({ error: err }) };
    }
  },

  async pushBundle(config, bundleBlob, fileName = SYNC_BUNDLE_FILE_NAME) {
    const v = validateConfig(config, fileName);
    if (!v.ok || !v.data || !v.data.fileUrl) {
      return { ok: false, errorCode: v.errorCode, needsAuth: v.needsAuth, message: v.message };
    }
    const { dirUrl, dirLevels, fileUrl, authHeader } = v.data;

    try {
      const ensured = await ensureWebDavDirHierarchy(dirUrl, dirLevels, authHeader);
      if (!ensured.ok) {
        return {
          ok: false,
          httpStatus: ensured.httpStatus,
          errorCode: ensured.errorCode,
          isCorsBlocked: ensured.isCorsBlocked,
          needsAuth: ensured.needsAuth,
          message: ensured.message,
        };
      }
      const resp = await webdavFetch(fileUrl, {
        method: 'PUT',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/zip',
        },
        body: bundleBlob,
        timeoutMs: 90_000,
      });
      if (resp.status !== 200 && resp.status !== 201 && resp.status !== 204) {
        const cls = classifyWebDavError({ status: resp.status });
        return { ok: false, httpStatus: resp.status, ...cls };
      }
      const sizeKB = Math.max(1, Math.round(bundleBlob.size / 1024));
      return {
        ok: true,
        message: translate('sync.wd.pushOk', { sizeKB }),
        data: { sizeKB, remotePath: fileUrl },
      };
    } catch (err) {
      return { ok: false, ...classifyWebDavError({ error: err }) };
    }
  },

  async pullBundle(config, fileName = SYNC_BUNDLE_FILE_NAME) {
    const v = validateConfig(config, fileName);
    if (!v.ok || !v.data || !v.data.fileUrl) {
      return { ok: false, errorCode: v.errorCode, needsAuth: v.needsAuth, message: v.message };
    }
    const { fileUrl, authHeader } = v.data;

    try {
      // 恢复路径严格只读 GET，绝不创建目录或修改远端
      const resp = await webdavFetch(fileUrl, {
        method: 'GET',
        headers: { Authorization: authHeader },
        timeoutMs: 90_000,
      });
      if (resp.status < 200 || resp.status >= 300 || resp.status === 204 || resp.status === 205) {
        const cls = classifyWebDavError({ status: resp.status });
        return { ok: false, httpStatus: resp.status, ...cls };
      }
      let blob: Blob;
      if (typeof resp.arrayBuffer === 'function') {
        const buf = await resp.arrayBuffer();
        blob = new Blob([buf], { type: 'application/zip' });
      } else {
        blob = await resp.blob();
      }
      const sizeKB = Math.max(1, Math.round(blob.size / 1024));
      return {
        ok: true,
        message: translate('sync.wd.pullOk', { sizeKB }),
        data: { blob, sizeKB },
      };
    } catch (err) {
      return { ok: false, ...classifyWebDavError({ error: err }) };
    }
  },
};
