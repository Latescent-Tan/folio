import type { AppSetting } from '../../db/types';
import { SUPPORTED_LOCALES } from '../../i18n/types';
import type { ParsedSyncBundle, SyncBundleData } from '../sync/types';

const COLOR_HEX_PATTERN = /^#[\da-f]{6}$/i;

/**
 * AppSetting.value is opaque. Only accept allow-listed public preferences of the expected shape.
 * Excludes API keys, S3, OneDrive, Google Drive, WebDAV, diagnostics, deviceId, and snapshot config.
 */
export function isPublicPreference(row: AppSetting | null | undefined): boolean {
  if (!row || typeof row !== 'object') return false;
  const { key, value } = row;
  const isColor = (color: unknown) => typeof color === 'string' && COLOR_HEX_PATTERN.test(color);
  switch (key) {
    case 'appLocale':
      return SUPPORTED_LOCALES.some(({ code }) => value === code);
    case 'appTheme':
    case 'uiTheme':
      return value === 'system' || value === 'light' || value === 'dark';
    case 'aiFollowUiLanguage':
      return typeof value === 'boolean';
    case 'defaultSolveMode':
      return value === 'fast' || value === 'socratic';
    case 'pressureSensitivity':
      return value === 'light' || value === 'standard' || value === 'firm';
    case 'lastPenColor':
    case 'lastHighlighterColor':
      return isColor(value);
    case 'customSavedColors':
      return Array.isArray(value) && value.length <= 10 && value.every(isColor);
    default:
      return false;
  }
}

export function filterPublicPreferences(rows?: AppSetting[]): AppSetting[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter(isPublicPreference).map(({ key, value }) => ({
    key,
    value: Array.isArray(value) ? value.slice() : value,
  }));
}

// Older imports can carry extra properties. Leave note text and original files intact.
const PRIVATE_FIELD =
  /(?:apiKeys?|tokens?|passwords?|secrets?|credentials?|authorization|cookies?|clientId|codeVerifier|pkceVerifier|accessKey(?:Id)?|deviceId|syncConfig|syncHistory|s3SyncConfig|oneDriveSyncConfig|localSnapshotConfig|localSnapshotState|betaPenDiagnostics|slotConfigs|oauthPending|privateKeys?|secretKeys?|sessionKeys?|signingKeys?|encryptionKeys?|passphrase|bearer|sessionId|authorizationCode|authCode|cookieHeader|tempAuth)$/i;

const USAGE_NUMERIC_TOKEN_FIELDS = new Set([
  'prompttokens',
  'completiontokens',
  'totaltokens',
]);

function isAllowedUsageTokenField(normalizedKey: string, val: unknown): boolean {
  if (USAGE_NUMERIC_TOKEN_FIELDS.has(normalizedKey)) {
    return typeof val === 'number' && Number.isFinite(val) && val >= 0;
  }
  if (normalizedKey === 'isestimatedtokens') {
    return typeof val === 'boolean';
  }
  return false;
}

export function hasPrivateUrl(value: string): boolean {
  if (!/^(?:https?:)?\/\//i.test(value.trim())) return false;
  try {
    const url = new URL(value, 'https://local.invalid');
    if (url.username || url.password) return true;
    const credentials =
      /^(?:tempauth|sig|signature|access_token|refresh_token|id_token|authkey|api[_-]?key|apikey|token|secret|client[_-]?secret|password|passwd|auth|authorization|x-amz-(?:signature|security-token|credential)|x-goog-(?:signature|credential))$/i;
    for (const params of [url.searchParams, new URLSearchParams(url.hash.slice(1))]) {
      if (params.has('state') && params.has('code')) return true;
      for (const key of params.keys()) {
        if (credentials.test(key)) return true;
      }
    }
  } catch {
    return true;
  }
  return false;
}

export function stripPrivateFields<T>(value: T, depth = 0, urlContext = false): T {
  if (urlContext && typeof value === 'string' && hasPrivateUrl(value)) return '' as T;
  if (!value || typeof value !== 'object') return value;
  if (typeof Blob !== 'undefined' && value instanceof Blob) return value;
  if (depth > 32) throw new Error('invalidBackup');
  // Copy only branches containing a private field. In particular, do not duplicate ink points.
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    for (let i = 0; i < value.length; i += 1) {
      const next = stripPrivateFields(value[i], depth + 1, urlContext);
      if (next !== value[i]) (copy ??= value.slice())[i] = next;
    }
    return (copy ?? value) as T;
  }
  const record = value as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(record)) {
    const normalizedKey = key.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const rawVal = record[key];
    if (PRIVATE_FIELD.test(normalizedKey) && !isAllowedUsageTokenField(normalizedKey, rawVal)) {
      delete (copy ??= { ...record })[key];
    } else {
      const inRef = urlContext || /(?:url|uri|href|link|sourceRef)/i.test(key);
      const next = stripPrivateFields(rawVal, depth + 1, inRef);
      if (next !== rawVal) (copy ??= { ...record })[key] = next;
    }
  }
  return (copy ?? value) as T;
}

export function sanitizePublicBundle(bundle: ParsedSyncBundle): ParsedSyncBundle {
  const { data, manifest, blobs } = bundle;
  const safeData: SyncBundleData = {
    mistakes: data.mistakes,
    notes: data.notes,
    pdfDocuments: data.pdfDocuments,
    pdfPageAnnotations: data.pdfPageAnnotations,
    pdfScratchpads: data.pdfScratchpads,
    voiceNotes: data.voiceNotes,
    overviewCards: data.overviewCards,
    insightCards: data.insightCards,
    safeAppSettings: filterPublicPreferences(data.safeAppSettings),
  };
  return {
    manifest: { ...stripPrivateFields(manifest), includesApiKeys: false },
    data: stripPrivateFields(safeData),
    blobs,
  };
}
