import { Browser } from '@capacitor/browser';
import { db } from '../../../db/database';
import type { SyncLocalConfig } from '../../../db/types';
import { isNativeAndroid, transportFetch } from '../../../platform/transport';
import {
  SYNC_BUNDLE_FILE_NAME,
  createDefaultSyncLocalConfig,
  type SyncProvider,
  type SyncProviderCallResult,
} from '../types';
import {
  saveSyncConfigWithoutWebDavPassword,
  stripWebDavPassword,
} from '../webdavCredentialStore';

/** Android OAuth 自定义回调协议：com.latescent.folio://oauth/callback */
export const ANDROID_OAUTH_REDIRECT_URI = 'com.latescent.folio://oauth/callback';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_DRIVE_API = 'https://www.googleapis.com/drive/v3';
const GOOGLE_DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const OAUTH_PENDING_KEY = 'googleDriveOAuthPending';

interface PendingOAuthState {
  state: string;
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * 检测浏览器是否处于可使用 Web Crypto PKCE 的安全上下文（https / localhost / 127.0.0.1）
 */
export function checkPkceEnvironment(): { ok: boolean; message?: string } {
  const hasCrypto = Boolean(
    globalThis.crypto && typeof globalThis.crypto.subtle?.digest === 'function',
  );
  const isSecure =
    typeof window === 'undefined' ? hasCrypto : Boolean(window.isSecureContext);
  if (!isSecure || !hasCrypto) {
    return {
      ok: false,
      message:
        '当前网页不是安全上下文（仅 https:// 或 http://localhost / http://127.0.0.1 支持 PKCE 加密登录）。请改用 localhost / 127.0.0.1 访问，或改用 Folio 原生客户端（Android / 桌面端）后使用。',
    };
  }
  return { ok: true };
}

export async function generatePkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
}> {
  const env = checkPkceEnvironment();
  if (!env.ok) {
    throw new Error(env.message ?? '当前环境不支持 PKCE。');
  }
  const randomBytes = new Uint8Array(48);
  globalThis.crypto.getRandomValues(randomBytes);
  const codeVerifier = bytesToBase64Url(randomBytes);
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(codeVerifier),
  );
  const codeChallenge = bytesToBase64Url(new Uint8Array(digest));
  return { codeVerifier, codeChallenge };
}

export function buildGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
}): string {
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set('client_id', params.clientId.trim());
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GOOGLE_DRIVE_SCOPE);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', params.state);
  return url.toString();
}

export async function startGoogleDriveOAuth(config: SyncLocalConfig): Promise<{
  ok: boolean;
  message: string;
}> {
  const env = checkPkceEnvironment();
  if (!env.ok) return { ok: false, message: env.message! };
  const clientId = config.googleDrive.clientId.trim();
  if (!clientId) {
    return { ok: false, message: '请先填入你自己在 Google Cloud Console 创建的 OAuth Client ID。' };
  }

  const { codeVerifier, codeChallenge } = await generatePkcePair();
  const stateBytes = new Uint8Array(18);
  globalThis.crypto.getRandomValues(stateBytes);
  const state = bytesToBase64Url(stateBytes);
  const useNative = isNativeAndroid();
  const redirectUri = useNative
    ? ANDROID_OAUTH_REDIRECT_URI
    : `${window.location.origin}${window.location.pathname}`;

  const pending: PendingOAuthState = {
    state,
    codeVerifier,
    redirectUri,
    createdAt: Date.now(),
  };
  await db.appSettings.put({ key: OAUTH_PENDING_KEY, value: pending });
  await saveSyncConfigWithoutWebDavPassword(config);

  const authUrl = buildGoogleAuthUrl({
    clientId,
    redirectUri,
    codeChallenge,
    state,
  });

  if (useNative) {
    // 安卓端必须拉起系统 Chrome Custom Tabs，绝不在普通 WebView 内登录 Google OAuth
    await Browser.open({ url: authUrl });
    return { ok: true, message: '已在系统浏览器打开 Google 授权页，完成后将自动跳回工作台…' };
  }

  window.location.href = authUrl;
  return { ok: true, message: '正在跳转至 Google 授权页面…' };
}

export async function exchangeGoogleAuthCode(params: {
  clientId: string;
  clientSecret?: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<{
  ok: boolean;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  message: string;
}> {
  const body = new URLSearchParams();
  body.set('grant_type', 'authorization_code');
  body.set('client_id', params.clientId.trim());
  body.set('code', params.code);
  body.set('code_verifier', params.codeVerifier);
  body.set('redirect_uri', params.redirectUri);
  // 可选：仅当用户在本机手动填了 Client Secret 时附带（绝不硬编码）
  if (params.clientSecret && params.clientSecret.trim()) {
    body.set('client_secret', params.clientSecret.trim());
  }

  try {
    const resp = await transportFetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      timeoutMs: 30000,
    });
    const text = await resp.text();
    if (!resp.ok) {
      return {
        ok: false,
        message: `Google 授权换取令牌失败（HTTP ${resp.status}）。如果是「client_secret is missing」，请展开填入可选的 Client Secret；若是测试模式过期请重新授权。`,
      };
    }
    const parsed = JSON.parse(text) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!parsed.access_token) {
      return { ok: false, message: 'Google 令牌响应中未包含 access_token。' };
    }
    return {
      ok: true,
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token,
      expiresIn: parsed.expires_in ?? 3600,
      message: 'Google Drive 授权成功！',
    };
  } catch {
    return {
      ok: false,
      message: '网络或跨域原因未能换取 Google 令牌，请确认网络畅通后重试。',
    };
  }
}

/**
 * 处理任意来源（网页地址栏或安卓 Custom URL Scheme appUrlOpen）的 Google OAuth 回调地址
 */
export async function handleGoogleOAuthCallbackUrl(rawUrl: string): Promise<{
  handled: boolean;
  ok?: boolean;
  message?: string;
}> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { handled: false };
  }
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const oauthErr = url.searchParams.get('error');
  if (!code && !oauthErr) return { handled: false };

  const pendingRow = await db.appSettings.get(OAUTH_PENDING_KEY);
  await db.appSettings.delete(OAUTH_PENDING_KEY);
  if (oauthErr) {
    return { handled: true, ok: false, message: `Google 授权已取消或失败：${oauthErr}` };
  }
  const pending = pendingRow?.value as PendingOAuthState | undefined;
  if (!pending || !state || pending.state !== state || !code) {
    return { handled: true, ok: false, message: '授权状态校验未通过，请重新发起 Google 授权。' };
  }

  const cfgRow = await db.appSettings.get('syncConfig');
  const cfg = (cfgRow?.value as SyncLocalConfig | undefined) ?? createDefaultSyncLocalConfig();
  const res = await exchangeGoogleAuthCode({
    clientId: cfg.googleDrive.clientId,
    clientSecret: cfg.googleDrive.clientSecret,
    code,
    codeVerifier: pending.codeVerifier,
    redirectUri: pending.redirectUri,
  });

  if (res.ok && res.accessToken) {
    await saveSyncConfigWithoutWebDavPassword(
      stripWebDavPassword({
        ...cfg,
        googleDrive: {
          ...cfg.googleDrive,
          accessToken: res.accessToken,
          refreshToken: res.refreshToken ?? cfg.googleDrive.refreshToken,
          tokenExpiresAt: Date.now() + (res.expiresIn ?? 3600) * 1000,
        },
      } satisfies SyncLocalConfig),
    );
  }
  return { handled: true, ok: res.ok, message: res.message };
}

export async function consumeGoogleOAuthCallbackIfPresent(): Promise<{
  handled: boolean;
  ok?: boolean;
  message?: string;
}> {
  if (typeof window === 'undefined') return { handled: false };
  const url = new URL(window.location.href);
  const code = url.searchParams.get('code');
  const oauthErr = url.searchParams.get('error');
  if (!code && !oauthErr) return { handled: false };

  const raw = window.location.href;
  // 立即清理地址栏中的一次性授权参数，防止泄露或刷新重放
  url.searchParams.delete('code');
  url.searchParams.delete('state');
  url.searchParams.delete('scope');
  url.searchParams.delete('error');
  window.history.replaceState({}, document.title, url.toString());

  return handleGoogleOAuthCallbackUrl(raw);
}

function getActiveToken(config: SyncLocalConfig): SyncProviderCallResult<string> {
  const token = config.googleDrive.accessToken?.trim();
  if (!token) {
    return {
      ok: false,
      needsAuth: true,
      message: '尚未完成 Google Drive 授权，请先填写 Client ID 并点击「授权连接 Google Drive」。',
    };
  }
  if (
    config.googleDrive.tokenExpiresAt &&
    Date.now() > config.googleDrive.tokenExpiresAt - 15000
  ) {
    return {
      ok: false,
      needsAuth: true,
      message:
        'Google Drive 登录令牌已过期（若 Google Cloud 处于测试模式，授权最长 7 天过期），请重新点击授权。',
    };
  }
  return { ok: true, message: 'ok', data: token };
}

async function ensureDriveFolder(
  token: string,
  folderName: string,
): Promise<SyncProviderCallResult<string>> {
  const safeName = folderName.trim().replace(/'/g, '') || 'Folio_Sync';
  const q = encodeURIComponent(
    `mimeType = 'application/vnd.google-apps.folder' and name = '${safeName}' and trashed = false`,
  );
  const findResp = await transportFetch(
    `${GOOGLE_DRIVE_API}/files?q=${q}&fields=files(id,name)&spaces=drive`,
    {
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 25000,
    },
  );
  if (findResp.status === 401) {
    return { ok: false, needsAuth: true, httpStatus: 401, message: 'Google 授权已失效，请重新授权。' };
  }
  if (!findResp.ok) {
    return { ok: false, httpStatus: findResp.status, message: `查询同步目录失败（HTTP ${findResp.status}）。` };
  }
  const found = (await findResp.json()) as { files?: Array<{ id: string }> };
  if (found.files && found.files[0]?.id) {
    return { ok: true, message: '已定位专属同步目录', data: found.files[0].id };
  }

  const createResp = await transportFetch(`${GOOGLE_DRIVE_API}/files`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: safeName,
      mimeType: 'application/vnd.google-apps.folder',
    }),
    timeoutMs: 25000,
  });
  if (!createResp.ok) {
    return { ok: false, httpStatus: createResp.status, message: `创建专属目录失败（HTTP ${createResp.status}）。` };
  }
  const created = (await createResp.json()) as { id: string };
  return { ok: true, message: `已创建专属目录 ${safeName}`, data: created.id };
}

async function findSyncFileId(
  token: string,
  folderId: string,
  fileName: string,
): Promise<string | null> {
  const safeName = fileName.replace(/'/g, '');
  const q = encodeURIComponent(
    `'${folderId}' in parents and name = '${safeName}' and trashed = false`,
  );
  const resp = await transportFetch(
    `${GOOGLE_DRIVE_API}/files?q=${q}&fields=files(id,name,modifiedTime,size)&spaces=drive`,
    { headers: { Authorization: `Bearer ${token}` }, timeoutMs: 25000 },
  );
  if (!resp.ok) return null;
  const parsed = (await resp.json()) as { files?: Array<{ id: string }> };
  return parsed.files?.[0]?.id ?? null;
}

export const googleDriveProvider: SyncProvider = {
  id: 'google_drive',
  name: 'Google Drive（官方 API · PKCE）',
  shortName: 'Google Drive',
  description: '仅申请最小 drive.file 权限，只读写本工作台创建的专属同步目录。',

  async testConnection(config) {
    const tokenRes = getActiveToken(config);
    if (!tokenRes.ok || !tokenRes.data) {
      return { ok: false, needsAuth: tokenRes.needsAuth, message: tokenRes.message };
    }
    try {
      const folder = await ensureDriveFolder(tokenRes.data, config.googleDrive.folderName);
      if (!folder.ok) {
        return {
          ok: false,
          needsAuth: folder.needsAuth,
          httpStatus: folder.httpStatus,
          message: folder.message,
        };
      }
      return {
        ok: true,
        message: `Google Drive 连通正常！专属目录「${config.googleDrive.folderName || 'Folio_Sync'}」已就绪。`,
      };
    } catch {
      return { ok: false, message: '连接 Google Drive 失败，请检查网络环境或代理状态。' };
    }
  },

  async pushBundle(config, bundleBlob, fileName = SYNC_BUNDLE_FILE_NAME) {
    const tokenRes = getActiveToken(config);
    if (!tokenRes.ok || !tokenRes.data) {
      return { ok: false, needsAuth: tokenRes.needsAuth, message: tokenRes.message };
    }
    const token = tokenRes.data;
    try {
      const folder = await ensureDriveFolder(token, config.googleDrive.folderName);
      if (!folder.ok || !folder.data) {
        return { ok: false, message: folder.message, needsAuth: folder.needsAuth };
      }
      const existingId = await findSyncFileId(token, folder.data, fileName);
      const metadata = existingId
        ? { name: fileName }
        : { name: fileName, parents: [folder.data] };
      const form = new FormData();
      form.append(
        'metadata',
        new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
      );
      form.append('file', bundleBlob, fileName);

      const endpoint = existingId
        ? `${GOOGLE_DRIVE_UPLOAD}/${existingId}?uploadType=multipart`
        : `${GOOGLE_DRIVE_UPLOAD}?uploadType=multipart`;
      const resp = await transportFetch(endpoint, {
        method: existingId ? 'PATCH' : 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        timeoutMs: 90000,
      });
      if (!resp.ok) {
        return {
          ok: false,
          httpStatus: resp.status,
          needsAuth: resp.status === 401,
          message: `上传到 Google Drive 失败（HTTP ${resp.status}）。`,
        };
      }
      const sizeKB = Math.max(1, Math.round(bundleBlob.size / 1024));
      return {
        ok: true,
        message: `已上传到 Google Drive 专属目录（约 ${sizeKB} KB）。`,
        data: { sizeKB, remotePath: `${config.googleDrive.folderName}/${fileName}` },
      };
    } catch {
      return { ok: false, message: '上传至 Google Drive 时网络中断，请稍后重试。' };
    }
  },

  async pullBundle(config, fileName = SYNC_BUNDLE_FILE_NAME) {
    const tokenRes = getActiveToken(config);
    if (!tokenRes.ok || !tokenRes.data) {
      return { ok: false, needsAuth: tokenRes.needsAuth, message: tokenRes.message };
    }
    const token = tokenRes.data;
    try {
      const folder = await ensureDriveFolder(token, config.googleDrive.folderName);
      if (!folder.ok || !folder.data) {
        return { ok: false, message: folder.message, needsAuth: folder.needsAuth };
      }
      const fileId = await findSyncFileId(token, folder.data, fileName);
      if (!fileId) {
        return { ok: false, message: 'Google Drive 专属目录里还没有同步包，请先在有数据的设备上执行一次「上传到云端」。' };
      }
      const resp = await transportFetch(`${GOOGLE_DRIVE_API}/files/${fileId}?alt=media`, {
        headers: { Authorization: `Bearer ${token}` },
        timeoutMs: 90000,
      });
      if (!resp.ok) {
        return {
          ok: false,
          httpStatus: resp.status,
          message: `从 Google Drive 拉取失败（HTTP ${resp.status}）。`,
        };
      }
      const blob = await resp.blob();
      const sizeKB = Math.max(1, Math.round(blob.size / 1024));
      return {
        ok: true,
        message: `已拉取云端同步包（约 ${sizeKB} KB）。`,
        data: { blob, sizeKB },
      };
    } catch {
      return { ok: false, message: '拉取 Google Drive 同步包失败，请检查网络连接。' };
    }
  },
};
