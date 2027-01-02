import { saveOrShareExportFile } from '../../platform/fileExport';
import { db, type StudyWorkbenchDB } from '../../db/database';
import { translate } from '../../i18n';
import {
  filterPublicPreferences,
  hasPrivateUrl,
  stripPrivateFields,
} from '../privacy/publicDataFilter';
import type {
  AppSetting,
  KnownBalanceSnapshot,
  MistakeRecord,
  PresetId,
  SlotConfig,
  SlotId,
  StudyNote,
  UsageLog,
} from '../../db/types';

const ALLOWED_SLOT_IDS = new Set<SlotId>(['vision', 'review', 'transcribe', 'fallback']);
const ALLOWED_PRESET_IDS = new Set<PresetId>([
  'deepseek',
  'kimi_cn',
  'kimi_global',
  'siliconflow_cn',
  'siliconflow_global',
  'openrouter',
  'custom',
]);

function sanitizeSafeUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (hasPrivateUrl(trimmed)) return '';
  return trimmed;
}

function sanitizeKnownBalance(raw: unknown): KnownBalanceSnapshot | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.amount !== 'number' ||
    !Number.isFinite(obj.amount) ||
    typeof obj.currency !== 'string' ||
    typeof obj.checkedAt !== 'number' ||
    !Number.isFinite(obj.checkedAt)
  ) {
    return undefined;
  }
  const snap: KnownBalanceSnapshot = {
    amount: obj.amount,
    currency: obj.currency,
    checkedAt: obj.checkedAt,
  };
  if (typeof obj.note === 'string') {
    snap.note = stripPrivateFields(obj.note);
  }
  return snap;
}

/**
 * 显式允许结构白名单清洗 SlotConfig：
 * - 强制置空 apiKey；
 * - 过滤含凭据/签名/userinfo 的敏感 baseUrl、rechargeUrl；
 * - 丢弃一切未声明的旧认证/自定义头部/私密扩展字段。
 */
export function sanitizeSlotConfigForBackup(raw: SlotConfig): SlotConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!ALLOWED_SLOT_IDS.has(raw.slotId)) return null;
  const balanceMode =
    raw.balanceMode === 'active_api' || raw.balanceMode === 'local_estimate'
      ? raw.balanceMode
      : 'local_estimate';
  const budgetCurrency =
    raw.budgetCurrency === 'CNY' || raw.budgetCurrency === 'USD'
      ? raw.budgetCurrency
      : 'USD';
  const cleanNum = (v: unknown, fallback = 0): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const lastKnownBalance = sanitizeKnownBalance(raw.lastKnownBalance);
  const cleaned: SlotConfig = {
    slotId: raw.slotId,
    presetId: ALLOWED_PRESET_IDS.has(raw.presetId) ? raw.presetId : 'custom',
    baseUrl: sanitizeSafeUrl(raw.baseUrl),
    apiKey: '',
    model: typeof raw.model === 'string' ? raw.model : '',
    rechargeUrl: sanitizeSafeUrl(raw.rechargeUrl),
    balanceMode,
    lowBalanceThreshold: cleanNum(raw.lowBalanceThreshold, 5),
    ...(lastKnownBalance ? { lastKnownBalance } : {}),
    budgetLimit: cleanNum(raw.budgetLimit, 10),
    budgetCurrency,
    inputPricePer1M: cleanNum(raw.inputPricePer1M, 0),
    outputPricePer1M: cleanNum(raw.outputPricePer1M, 0),
    usageResetAt: cleanNum(raw.usageResetAt, 0),
    updatedAt: cleanNum(raw.updatedAt, 0),
  };
  return { ...stripPrivateFields(cleaned), apiKey: '' };
}

export interface WorkbenchBackupPayload {
  schemaVersion: 1;
  appName: 'Folio' | 'StudyWorkbench';
  exportedAt: string;
  includesApiKeys: boolean;
  data: {
    mistakes: MistakeRecord[];
    notes: StudyNote[];
    slotConfigs?: SlotConfig[];
    usageLogs?: UsageLog[];
    appSettings?: AppSetting[];
  };
}

export async function buildBackupPayload(options: {
  includeApiKeys?: boolean;
  targetDb?: StudyWorkbenchDB;
}): Promise<WorkbenchBackupPayload> {
  // 安全铁律：即使调用方传入 includeApiKeys: true，离线 JSON 导出也强制排除所有 API Key 与敏感偏好
  const targetDb = options.targetDb ?? db;
  const [mistakes, notes, slotConfigs, usageLogs, appSettings] = await Promise.all([
    targetDb.mistakes.toArray(),
    targetDb.notes.toArray(),
    targetDb.slotConfigs.toArray(),
    targetDb.usageLogs.toArray(),
    targetDb.appSettings.toArray(),
  ]);

  const safeSlotConfigs = slotConfigs
    .map((cfg) => sanitizeSlotConfigForBackup(cfg))
    .filter((cfg): cfg is SlotConfig => cfg !== null);
  const safeAppSettings = filterPublicPreferences(appSettings);

  return {
    schemaVersion: 1,
    appName: 'Folio',
    exportedAt: new Date().toISOString(),
    includesApiKeys: false,
    data: {
      mistakes: stripPrivateFields(mistakes),
      notes: stripPrivateFields(notes),
      slotConfigs: safeSlotConfigs,
      usageLogs: stripPrivateFields(usageLogs),
      appSettings: safeAppSettings,
    },
  };
}

export async function exportBackupToFile(options: {
  includeApiKeys?: boolean;
}): Promise<{ fileName: string; sizeKB: number; mistakeCount: number; noteCount: number }> {
  const payload = await buildBackupPayload(options);
  const jsonText = JSON.stringify(payload, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const dateStamp = new Date().toISOString().slice(0, 10);
  const fileName = `folio-backup-${dateStamp}.json`;

  await saveOrShareExportFile({
    blob,
    fileName,
    mimeType: 'application/json',
    shareTitle: `Folio JSON 备份（${fileName}）`,
  });

  return {
    fileName,
    sizeKB: Math.max(1, Math.round(blob.size / 1024)),
    mistakeCount: payload.data.mistakes.length,
    noteCount: payload.data.notes.length,
  };
}

export type BackupValidationErrorCode =
  | 'invalid_json'
  | 'unsupported_version'
  | 'missing_tables';

export interface BackupValidationResult {
  valid: boolean;
  errorCode?: BackupValidationErrorCode;
  reason?: string;
  payload?: WorkbenchBackupPayload;
  summary?: {
    exportedAt: string;
    mistakeCount: number;
    noteCount: number;
    includesApiKeys: boolean;
  };
}

export function validateBackupPayload(raw: unknown): BackupValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      valid: false,
      errorCode: 'invalid_json',
      reason: translate('backup.err.invalid_json'),
    };
  }
  const obj = raw as Record<string, unknown>;
  if ((obj.appName !== 'Folio' && obj.appName !== 'StudyWorkbench') || obj.schemaVersion !== 1) {
    return {
      valid: false,
      errorCode: 'unsupported_version',
      reason: translate('backup.err.unsupported_version'),
    };
  }
  const data = obj.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== 'object' || !Array.isArray(data.mistakes) || !Array.isArray(data.notes)) {
    return {
      valid: false,
      errorCode: 'missing_tables',
      reason: translate('backup.err.missing_tables'),
    };
  }

  const payload = raw as WorkbenchBackupPayload;
  return {
    valid: true,
    payload,
    summary: {
      exportedAt: payload.exportedAt || '',
      mistakeCount: payload.data.mistakes.length,
      noteCount: payload.data.notes.length,
      includesApiKeys: Boolean(payload.includesApiKeys),
    },
  };
}

export async function importBackupPayload(
  payload: WorkbenchBackupPayload,
  mode: 'merge' | 'replace',
  targetDb: StudyWorkbenchDB = db,
): Promise<{ importedMistakes: number; importedNotes: number }> {
  let importedMistakes = 0;
  let importedNotes = 0;

  await targetDb.transaction(
    'rw',
    [targetDb.mistakes, targetDb.notes, targetDb.slotConfigs, targetDb.usageLogs, targetDb.appSettings],
    async () => {
      if (mode === 'replace') {
        await targetDb.mistakes.clear();
        await targetDb.notes.clear();
        await targetDb.usageLogs.clear();
        for (const item of payload.data.mistakes) {
          const { id: _id, ...rest } = stripPrivateFields(item);
          await targetDb.mistakes.add(rest);
          importedMistakes += 1;
        }
        for (const note of payload.data.notes) {
          const { id: _id, ...rest } = stripPrivateFields(note);
          await targetDb.notes.add(rest);
          importedNotes += 1;
        }
        if (Array.isArray(payload.data.usageLogs)) {
          for (const log of payload.data.usageLogs) {
            const { id: _id, ...rest } = stripPrivateFields(log);
            await targetDb.usageLogs.add(rest);
          }
        }
        // 【安全铁律】即使执行旧版 StudyWorkbench JSON 覆盖恢复，也绝不写入外部 API Key、
        // 绝不清空本机密钥，且绝不把本机已有密钥配上备份导入的陌生服务器地址或覆盖该连接！
        if (Array.isArray(payload.data.slotConfigs)) {
          for (const cfg of payload.data.slotConfigs) {
            const safeCfg = sanitizeSlotConfigForBackup(cfg);
            if (!safeCfg) continue;
            const existing = await targetDb.slotConfigs.get(safeCfg.slotId);
            if (existing?.apiKey?.trim()) {
              continue;
            }
            await targetDb.slotConfigs.put({
              ...safeCfg,
              apiKey: '',
            });
          }
        }
      } else {
        // 合并模式：按 uuid 去重，结合 updatedAt/deletedAt 防软删除复活
        for (const item of payload.data.mistakes) {
          const cleanItem = stripPrivateFields(item);
          const existing = await targetDb.mistakes.where('uuid').equals(cleanItem.uuid).first();
          if (!existing) {
            const { id: _id, ...rest } = cleanItem;
            await targetDb.mistakes.add(rest);
            importedMistakes += 1;
          } else {
            const itemTs = Math.max(cleanItem.updatedAt || 0, cleanItem.deletedAt || 0);
            const existTs = Math.max(existing.updatedAt || 0, existing.deletedAt || 0);
            if (
              (itemTs > existTs || (itemTs === existTs && cleanItem.deletedAt && !existing.deletedAt)) &&
              existing.id !== undefined
            ) {
              const { id: _id, ...rest } = cleanItem;
              await targetDb.mistakes.put({ ...rest, id: existing.id });
              importedMistakes += 1;
            }
          }
        }
        for (const note of payload.data.notes) {
          const cleanNote = stripPrivateFields(note);
          const existing = await targetDb.notes.where('uuid').equals(cleanNote.uuid).first();
          if (!existing) {
            const { id: _id, ...rest } = cleanNote;
            await targetDb.notes.add(rest);
            importedNotes += 1;
          } else {
            const noteTs = Math.max(cleanNote.updatedAt || 0, cleanNote.deletedAt || 0);
            const existTs = Math.max(existing.updatedAt || 0, existing.deletedAt || 0);
            if (
              (noteTs > existTs || (noteTs === existTs && cleanNote.deletedAt && !existing.deletedAt)) &&
              existing.id !== undefined
            ) {
              const { id: _id, ...rest } = cleanNote;
              await targetDb.notes.put({ ...rest, id: existing.id });
              importedNotes += 1;
            }
          }
        }
      }
    },
  );

  return { importedMistakes, importedNotes };
}
