import Dexie, { type Table } from 'dexie';
import { db, type StudyWorkbenchDB } from '../../db/database';
import type { SyncLocalConfig } from '../../db/types';
import { validateWebDavServerUrl } from './providers/webdavProvider';
import { createDefaultSyncLocalConfig } from './types';

export const WEBDAV_VAULT_DB_NAME = 'folio.webdav.vault';
const MASTER_KEY_ID = 'master';
const WEBDAV_SECRET_ID = 'webdav';

export type WebDavStorageMode = 'encrypted_local' | 'session_only';

interface VaultKeyRecord {
  id: string;
  key: CryptoKey;
}

interface VaultSecretRecord {
  id: string;
  binding: string;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
  updatedAt: number;
}

class WebDavVaultDB extends Dexie {
  keys!: Table<VaultKeyRecord, string>;
  secrets!: Table<VaultSecretRecord, string>;

  constructor(name = WEBDAV_VAULT_DB_NAME) {
    super(name);
    this.version(1).stores({
      keys: '&id',
      secrets: '&id',
    });
  }
}

interface SessionCredential {
  binding: string;
  password: string;
}

let sessionCredential: SessionCredential | null = null;

function utf8Encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function utf8Decode(bytes: ArrayBuffer): string {
  return new TextDecoder('utf-8').decode(bytes);
}

function toExactBuffer(view: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(view.byteLength);
  copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return copy.buffer;
}

function isWebCryptoAesGcmSupported(): boolean {
  const subtle = globalThis.crypto?.subtle;
  const secureOk =
    typeof window === 'undefined' ? true : window.isSecureContext !== false;
  return Boolean(
    secureOk &&
      typeof indexedDB !== 'undefined' &&
      subtle &&
      typeof subtle.generateKey === 'function' &&
      typeof subtle.encrypt === 'function' &&
      typeof subtle.decrypt === 'function' &&
      typeof globalThis.crypto?.getRandomValues === 'function',
  );
}

export function getWebDavCredentialStorageMode(): WebDavStorageMode {
  return isWebCryptoAesGcmSupported() ? 'encrypted_local' : 'session_only';
}

export function normalizeWebDavOrigin(serverUrl: string): string {
  const trimmed = serverUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return '';
    return parsed.origin.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * 将本地加密凭据严格绑定到规范化源地址（scheme + host + port）与用户名，
 * 避免更改服务器地址或账号时把旧密码发送到新站点或他人账号。
 */
export function buildWebDavCredentialBinding(serverUrl: string, username: string): string {
  const origin = normalizeWebDavOrigin(serverUrl);
  if (!origin || !username.trim()) return '';
  return `${origin}|${username}`;
}

/**
 * 清除 syncConfig 对象中的 webdav.password 并防御性剥离非法 WebDAV URL（绝不影响 googleDrive 或其他字段）。
 */
export function stripWebDavPassword(config: SyncLocalConfig): SyncLocalConfig {
  const defaults = createDefaultSyncLocalConfig();
  const rawServerUrl = typeof config.webdav?.serverUrl === 'string' ? config.webdav.serverUrl : '';
  const safeServerUrl =
    rawServerUrl.trim().length === 0 || validateWebDavServerUrl(rawServerUrl).ok
      ? rawServerUrl
      : '';
  return {
    ...defaults,
    ...config,
    googleDrive: {
      ...defaults.googleDrive,
      ...config.googleDrive,
    },
    webdav: {
      ...defaults.webdav,
      ...config.webdav,
      serverUrl: safeServerUrl,
      password: '',
    },
  };
}

/**
 * 所有写入 appSettings['syncConfig'] 的统一入口：始终剥离 webdav.password 明文与非法 WebDAV URL。
 */
export async function saveSyncConfigWithoutWebDavPassword(
  config: SyncLocalConfig,
  targetDb: StudyWorkbenchDB = db,
): Promise<SyncLocalConfig> {
  const cleaned = stripWebDavPassword(config);
  await targetDb.appSettings.put({ key: 'syncConfig', value: cleaned });
  return cleaned;
}

async function withVaultDb<T>(
  vaultDbName: string,
  task: (vault: WebDavVaultDB) => Promise<T>,
): Promise<T> {
  const vault = new WebDavVaultDB(vaultDbName);
  try {
    await vault.open();
    return await task(vault);
  } finally {
    vault.close();
  }
}

async function getOrCreateMasterKey(vault: WebDavVaultDB): Promise<CryptoKey> {
  const existing = await vault.keys.get(MASTER_KEY_ID);
  if (existing?.key) return existing.key;
  const generated = await globalThis.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false, // 严格不可导出
    ['encrypt', 'decrypt'],
  );
  await vault.keys.put({ id: MASTER_KEY_ID, key: generated });
  return generated;
}

export interface SaveWebDavCredentialResult {
  mode: WebDavStorageMode;
  persisted: boolean;
  binding: string;
}

export async function saveWebDavCredential(
  serverUrl: string,
  username: string,
  password: string,
  options?: { vaultDbName?: string },
): Promise<SaveWebDavCredentialResult> {
  const binding = buildWebDavCredentialBinding(serverUrl, username);
  const cleanPwd = password;
  if (!binding || !cleanPwd) {
    sessionCredential = null;
    return { mode: getWebDavCredentialStorageMode(), persisted: false, binding: '' };
  }

  sessionCredential = { binding, password: cleanPwd };

  if (!isWebCryptoAesGcmSupported()) {
    // 拒绝伪加密：不支持 WebCrypto AES-GCM + IndexedDB 时仅保留在当前会话内存
    return { mode: 'session_only', persisted: false, binding };
  }

  const vaultDbName = options?.vaultDbName ?? WEBDAV_VAULT_DB_NAME;
  try {
    await withVaultDb(vaultDbName, async (vault) => {
      const key = await getOrCreateMasterKey(vault);
      const iv = new Uint8Array(12);
      globalThis.crypto.getRandomValues(iv);
      const aad = toExactBuffer(utf8Encode(binding));
      const plaintext = toExactBuffer(utf8Encode(cleanPwd));
      const ciphertext = await globalThis.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: aad },
        key,
        plaintext,
      );
      await vault.secrets.put({
        id: WEBDAV_SECRET_ID,
        binding,
        iv,
        ciphertext,
        updatedAt: Date.now(),
      });
    });
    return { mode: 'encrypted_local', persisted: true, binding };
  } catch {
    return { mode: 'session_only', persisted: false, binding };
  }
}

export async function loadWebDavCredential(
  serverUrl: string,
  username: string,
  options?: { vaultDbName?: string },
): Promise<{ password: string; mode: WebDavStorageMode; binding: string }> {
  const binding = buildWebDavCredentialBinding(serverUrl, username);
  if (!binding) {
    return { password: '', mode: getWebDavCredentialStorageMode(), binding: '' };
  }

  if (sessionCredential && sessionCredential.binding === binding && sessionCredential.password) {
    return {
      password: sessionCredential.password,
      mode: getWebDavCredentialStorageMode(),
      binding,
    };
  }

  if (!isWebCryptoAesGcmSupported()) {
    return { password: '', mode: 'session_only', binding };
  }

  const vaultDbName = options?.vaultDbName ?? WEBDAV_VAULT_DB_NAME;
  try {
    const decrypted = await withVaultDb(vaultDbName, async (vault) => {
      const [keyRow, secretRow] = await Promise.all([
        vault.keys.get(MASTER_KEY_ID),
        vault.secrets.get(WEBDAV_SECRET_ID),
      ]);
      if (!keyRow?.key || !secretRow || secretRow.binding !== binding) {
        return '';
      }
      const ivBytes = new Uint8Array(secretRow.iv);
      const aad = toExactBuffer(utf8Encode(binding));
      const plainBuf = await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: ivBytes, additionalData: aad },
        keyRow.key,
        secretRow.ciphertext,
      );
      return utf8Decode(plainBuf);
    });
    if (decrypted) {
      sessionCredential = { binding, password: decrypted };
    }
    return { password: decrypted, mode: 'encrypted_local', binding };
  } catch {
    return { password: '', mode: 'session_only', binding };
  }
}

export async function clearWebDavCredential(options?: {
  vaultDbName?: string;
  throwOnError?: boolean;
}): Promise<void> {
  sessionCredential = null;
  if (typeof indexedDB === 'undefined') return;
  const vaultDbName = options?.vaultDbName ?? WEBDAV_VAULT_DB_NAME;
  try {
    await withVaultDb(vaultDbName, async (vault) => {
      await vault.secrets.delete(WEBDAV_SECRET_ID);
    });
  } catch (err) {
    if (options?.throwOnError) throw err;
    // 默认模式在存储受限时忽略删除异常，内存会话凭据已清空
  }
}

export function clearWebDavSessionMemory(): void {
  sessionCredential = null;
}

export interface MigratedSyncConfigResult {
  config: SyncLocalConfig;
  webdavPassword: string;
  storageMode: WebDavStorageMode;
  migratedFromLegacy: boolean;
  binding: string;
}

// 按 targetDb 去重并发迁移（兼容 React StrictMode 双挂载与跨页并发，无需 Web Locks）
const inFlightMigrationByDb = new WeakMap<
  StudyWorkbenchDB,
  Promise<MigratedSyncConfigResult>
>();

async function runLoadAndMigrateSyncConfig(options?: {
  targetDb?: StudyWorkbenchDB;
  vaultDbName?: string;
}): Promise<MigratedSyncConfigResult> {
  const targetDb = options?.targetDb ?? db;
  const defaults = createDefaultSyncLocalConfig();

  // 在读写事务内原子读取最新 syncConfig 并仅抹除旧明文 webdav.password，
  // 绝不覆盖并发写入的 Google Drive OAuth 令牌等设置。
  const txResult = await targetDb.transaction('rw', targetDb.appSettings, async () => {
    const row = await targetDb.appSettings.get('syncConfig');
    const raw = (row?.value as SyncLocalConfig | undefined) ?? defaults;
    const merged: SyncLocalConfig = {
      ...defaults,
      ...raw,
      googleDrive: { ...defaults.googleDrive, ...raw.googleDrive },
      webdav: { ...defaults.webdav, ...raw.webdav },
    };
    const legacyPassword =
      typeof merged.webdav.password === 'string' ? merged.webdav.password : '';
    const rawServerUrl =
      typeof merged.webdav.serverUrl === 'string' ? merged.webdav.serverUrl : '';
    const stripped = stripWebDavPassword(merged);
    if (legacyPassword.length > 0 || stripped.webdav.serverUrl !== rawServerUrl) {
      await targetDb.appSettings.put({ key: 'syncConfig', value: stripped });
    }
    return {
      stripped,
      legacyPassword,
      originalServerUrl: rawServerUrl,
      hasLegacyPlaintext: legacyPassword.length > 0,
    };
  });

  const { stripped, legacyPassword, originalServerUrl, hasLegacyPlaintext } = txResult;

  if (hasLegacyPlaintext) {
    if (
      stripped.webdav.serverUrl.trim() &&
      stripped.webdav.serverUrl === originalServerUrl &&
      stripped.webdav.username.trim()
    ) {
      const saved = await saveWebDavCredential(
        stripped.webdav.serverUrl,
        stripped.webdav.username,
        legacyPassword,
        { vaultDbName: options?.vaultDbName },
      );
      return {
        config: {
          ...stripped,
          webdav: { ...stripped.webdav, password: legacyPassword },
        },
        webdavPassword: legacyPassword,
        storageMode: saved.mode,
        migratedFromLegacy: true,
        binding: saved.binding,
      };
    }
    return {
      config: stripped,
      webdavPassword: '',
      storageMode: getWebDavCredentialStorageMode(),
      migratedFromLegacy: true,
      binding: '',
    };
  }

  const loaded = await loadWebDavCredential(
    stripped.webdav.serverUrl,
    stripped.webdav.username,
    { vaultDbName: options?.vaultDbName },
  );
  return {
    config: {
      ...stripped,
      webdav: { ...stripped.webdav, password: loaded.password },
    },
    webdavPassword: loaded.password,
    storageMode: loaded.mode,
    migratedFromLegacy: false,
    binding: loaded.binding,
  };
}

/**
 * 读取 syncConfig 并自动迁移旧版明文 webdav.password：
 * - 无论加密存储是否可用，都会立刻在原子事务内从 appSettings['syncConfig'] 擦除旧明文密码；
 * - 若当前环境支持不可导出 CryptoKey + AES-GCM + IndexedDB，则加密保存并绑定 (origin, username)；
 * - 否则仅在当前会话内存中保留，返回 storageMode: 'session_only' 供界面本地化提示。
 */
export function loadAndMigrateSyncConfig(options?: {
  targetDb?: StudyWorkbenchDB;
  vaultDbName?: string;
}): Promise<MigratedSyncConfigResult> {
  const targetDb = options?.targetDb ?? db;
  const active = inFlightMigrationByDb.get(targetDb);
  if (active) return active;
  const task = runLoadAndMigrateSyncConfig(options).finally(() => {
    if (inFlightMigrationByDb.get(targetDb) === task) {
      inFlightMigrationByDb.delete(targetDb);
    }
  });
  inFlightMigrationByDb.set(targetDb, task);
  return task;
}

/**
 * 应用启动早期幂等迁移入口：不依赖用户点开「云端接入」即可清除旧版明文 WebDAV 密码。
 */
export async function migrateLegacyWebDavPasswordIfPresent(options?: {
  targetDb?: StudyWorkbenchDB;
  vaultDbName?: string;
}): Promise<void> {
  try {
    await loadAndMigrateSyncConfig(options);
  } catch {
    // 启动迁移失败不阻断应用主界面加载，打开云端接入页时会再次重试
  }
}
