import { saveOrShareExportFile } from '../../platform/fileExport';
import { db, type StudyWorkbenchDB } from '../../db/database';
import { LOCAL_ONLY_SETTING_KEYS } from '../sync/types';
import type {
  AppSetting,
  MistakeRecord,
  SlotConfig,
  StudyNote,
  UsageLog,
} from '../../db/types';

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
  const includeApiKeys = Boolean(options.includeApiKeys);
  const targetDb = options.targetDb ?? db;
  const [mistakes, notes, slotConfigs, usageLogs, appSettings] = await Promise.all([
    targetDb.mistakes.toArray(),
    targetDb.notes.toArray(),
    targetDb.slotConfigs.toArray(),
    targetDb.usageLogs.toArray(),
    targetDb.appSettings.toArray(),
  ]);

  const safeSlotConfigs = includeApiKeys
    ? slotConfigs
    : slotConfigs.map((cfg) => ({ ...cfg, apiKey: '' }));
  const safeAppSettings = appSettings.filter(
    (row) => !LOCAL_ONLY_SETTING_KEYS.has(row.key),
  );

  return {
    schemaVersion: 1,
    appName: 'Folio',
    exportedAt: new Date().toISOString(),
    includesApiKeys: includeApiKeys,
    data: {
      mistakes,
      notes,
      slotConfigs: safeSlotConfigs,
      usageLogs,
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

export interface BackupValidationResult {
  valid: boolean;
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
  if (!raw || typeof raw !== 'object') {
    return { valid: false, reason: '文件内容不是合法的 JSON 对象。' };
  }
  const obj = raw as Record<string, unknown>;
  if ((obj.appName !== 'Folio' && obj.appName !== 'StudyWorkbench') || obj.schemaVersion !== 1) {
    return { valid: false, reason: '不是 Folio 支持的 V1 备份文件，已拒绝导入以防数据损坏。' };
  }
  const data = obj.data as Record<string, unknown> | undefined;
  if (!data || !Array.isArray(data.mistakes) || !Array.isArray(data.notes)) {
    return { valid: false, reason: '备份文件缺少必要的错题或笔记数据列表。' };
  }

  const payload = raw as WorkbenchBackupPayload;
  return {
    valid: true,
    payload,
    summary: {
      exportedAt: payload.exportedAt || '未知时间',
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
          const { id: _id, ...rest } = item;
          await targetDb.mistakes.add(rest);
          importedMistakes += 1;
        }
        for (const note of payload.data.notes) {
          const { id: _id, ...rest } = note;
          await targetDb.notes.add(rest);
          importedNotes += 1;
        }
        if (Array.isArray(payload.data.usageLogs)) {
          for (const log of payload.data.usageLogs) {
            const { id: _id, ...rest } = log;
            await targetDb.usageLogs.add(rest);
          }
        }
        // 【安全铁律】即使执行旧版 JSON 覆盖恢复，也绝不清空本机已填写的 API Key 或网盘配置！
        if (Array.isArray(payload.data.slotConfigs)) {
          for (const cfg of payload.data.slotConfigs) {
            const existing = await targetDb.slotConfigs.get(cfg.slotId);
            const keepKey = existing?.apiKey?.trim()
              ? existing.apiKey
              : payload.includesApiKeys
                ? cfg.apiKey
                : '';
            await targetDb.slotConfigs.put({
              ...cfg,
              apiKey: keepKey,
            });
          }
        }
      } else {
        // 合并模式：按 uuid 去重，结合 updatedAt/deletedAt 防软删除复活
        for (const item of payload.data.mistakes) {
          const existing = await targetDb.mistakes.where('uuid').equals(item.uuid).first();
          if (!existing) {
            const { id: _id, ...rest } = item;
            await targetDb.mistakes.add(rest);
            importedMistakes += 1;
          } else {
            const itemTs = Math.max(item.updatedAt || 0, item.deletedAt || 0);
            const existTs = Math.max(existing.updatedAt || 0, existing.deletedAt || 0);
            if (
              (itemTs > existTs || (itemTs === existTs && item.deletedAt && !existing.deletedAt)) &&
              existing.id !== undefined
            ) {
              const { id: _id, ...rest } = item;
              await targetDb.mistakes.put({ ...rest, id: existing.id });
              importedMistakes += 1;
            }
          }
        }
        for (const note of payload.data.notes) {
          const existing = await targetDb.notes.where('uuid').equals(note.uuid).first();
          if (!existing) {
            const { id: _id, ...rest } = note;
            await targetDb.notes.add(rest);
            importedNotes += 1;
          } else {
            const noteTs = Math.max(note.updatedAt || 0, note.deletedAt || 0);
            const existTs = Math.max(existing.updatedAt || 0, existing.deletedAt || 0);
            if (
              (noteTs > existTs || (noteTs === existTs && note.deletedAt && !existing.deletedAt)) &&
              existing.id !== undefined
            ) {
              const { id: _id, ...rest } = note;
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
