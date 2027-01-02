export const ERROR_REASONS = [
  '概念模糊',
  '公式记混',
  '审题漏条件',
  '计算粗心',
  '无思路',
] as const;

export type ErrorReason = (typeof ERROR_REASONS)[number];

export type MasteryStatus = 'unmastered' | 'fuzzy' | 'mastered';

export const MASTERY_LABELS: Record<MasteryStatus, string> = {
  unmastered: '未掌握',
  fuzzy: '模糊',
  mastered: '已掌握',
};

export type SlotId = 'vision' | 'review' | 'transcribe' | 'fallback';

export type PresetId =
  | 'deepseek'
  | 'kimi_cn'
  | 'kimi_global'
  | 'siliconflow_cn'
  | 'siliconflow_global'
  | 'openrouter'
  | 'custom';

export type SolveMode = 'fast' | 'socratic';

export type NavTabId =
  | 'snap'
  | 'pdf'
  | 'insights'
  | 'voice'
  | 'vault'
  | 'more'
  | 'settings'
  | 'sync';

export type SyncStatus = 'local' | 'pending' | 'synced';

export interface FollowUpMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

export interface MistakeImageMeta {
  width: number;
  height: number;
  sizeKB: number;
}

export interface SourceReference {
  module: 'snap' | 'manual' | 'pdf' | 'voice' | 'insights';
  refId?: string;
}

export interface MistakeRecord {
  id?: number;
  uuid: string;
  subject: string;
  tags: string[];
  errorReason: ErrorReason;
  mastery: MasteryStatus;
  imageDataUrl?: string;
  imageMeta?: MistakeImageMeta;
  questionText?: string;
  solveMode: SolveMode;
  analysisMarkdown: string;
  pitfall: string;
  personalNote: string;
  deepReviewMarkdown?: string;
  /** 启发引导模式下的多轮追问记录（V1 预留并支持保存回看） */
  followUpMessages?: FollowUpMessage[];
  createdAt: number;
  updatedAt: number;
  /** 以下字段为 V4–V5 多端云同步预留 */
  syncStatus: SyncStatus;
  deletedAt?: number | null;
  deviceId?: string;
  sourceRef?: SourceReference;
}

export interface StudyNote {
  id?: number;
  uuid: string;
  title: string;
  subject: string;
  tags: string[];
  contentMarkdown: string;
  createdAt: number;
  updatedAt: number;
  syncStatus: SyncStatus;
  deletedAt?: number | null;
  sourceRef?: SourceReference;
}

export interface KnownBalanceSnapshot {
  amount: number;
  currency: string;
  checkedAt: number;
  note?: string;
}

export interface SlotConfig {
  slotId: SlotId;
  presetId: PresetId;
  baseUrl: string;
  apiKey: string;
  model: string;
  rechargeUrl: string;
  balanceMode: 'active_api' | 'local_estimate';
  /** 主动精查模式下的低余额阈值 */
  lowBalanceThreshold: number;
  lastKnownBalance?: KnownBalanceSnapshot;
  /** 本地估算记账模式参数（仅为估算，以官方账单为准） */
  budgetLimit: number;
  budgetCurrency: 'CNY' | 'USD';
  inputPricePer1M: number;
  outputPricePer1M: number;
  usageResetAt: number;
  updatedAt: number;
}

export interface UsageLog {
  id?: number;
  slotId: SlotId;
  presetId: PresetId;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCost: number;
  currency: 'CNY' | 'USD';
  isEstimatedTokens: boolean;
  /** 可选备注（如音频转写接口未返回常规 Token 用量） */
  usageNote?: string;
  createdAt: number;
}

export interface AppSetting {
  key: string;
  value: unknown;
}

export function createUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

/* ==================== V2a：PDF 阅读与原笔迹手写批注 ==================== */

export type BrushType =
  | 'fountain'
  | 'ballpoint'
  | 'brush'
  | 'pencil'
  | 'highlighter';

export type LineStyle = 'solid' | 'dashed' | 'dotted';

export type AnnotationLayerId = 'lecture' | 'review';

/**
 * 原始笔迹点位 [x, y, pressure]（PDF 逻辑页面坐标系）：
 * - x ∈ [0, pageWidth] 为原稿区域
 * - x < 0 为左侧留白扩边区
 * - x > pageWidth 为右侧留白扩边区
 */
export type RawStrokePoint = [number, number, number];

export type ShapeVertex = [number, number];

export interface ShapeOverride {
  kind: 'line' | 'rect' | 'ellipse' | 'triangle';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** 三角形精确 3 顶点坐标，完整保留直角/钝角/锐角形态 */
  vertices?: ShapeVertex[];
}

export interface VectorStroke {
  id: string;
  layerId: AnnotationLayerId;
  brush: BrushType;
  lineStyle: LineStyle;
  color: string;
  size: number;
  opacity: number;
  /** 防抖/平滑强度 0..1（0 最贴近原始轨迹） */
  smoothing: number;
  points: RawStrokePoint[];
  shapeOverride?: ShapeOverride;
  /** 落笔或首次切割后烘焙锁定的真实中心线与压感标记 */
  isBaked?: boolean;
  /** 精准橡皮擦切口起点标记：渲染时强制关闭 start.taper */
  cutStart?: boolean;
  /** 精准橡皮擦切口终点标记：渲染时强制关闭 end.taper */
  cutEnd?: boolean;
  /** 铅笔等倾斜敏感笔刷的平均倾角（度） */
  avgTilt?: number;
  createdAt: number;
}

export interface TapeMask {
  id: string;
  layerId: AnnotationLayerId;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  revealed: boolean;
  createdAt: number;
}

export interface PageOverlayElement {
  id: string;
  kind: 'text' | 'image';
  layerId: AnnotationLayerId;
  x: number;
  y: number;
  width: number;
  height: number;
  locked: boolean;
  text?: string;
  fontSize?: number;
  color?: string;
  bgColor?: string;
  imageDataUrl?: string;
  createdAt: number;
}

export interface LayerVisibility {
  base: boolean;
  lecture: boolean;
  review: boolean;
}

export type DocumentFormatCategory =
  | 'pdf'
  | 'word'
  | 'excel'
  | 'ppt'
  | 'ebook'
  | 'markdown'
  | 'text'
  | 'image'
  | 'comic'
  | 'legacy_office';

export type PaperTemplateType = 'lined' | 'grid' | 'dot' | 'cornell';

export interface PdfDocumentRecord {
  id?: number;
  uuid: string;
  title: string;
  fileName: string;
  pageCount: number;
  fileSizeKB: number;
  pdfBlob: Blob;
  lastOpenedPage: number;
  marginExpansionEnabled: boolean;
  /** 左右扩边每侧占比（相对原页宽度的比例，如 0.35） */
  marginRatio: number;
  layerVisibility: LayerVisibility;
  activeLayer: AnnotationLayerId;
  createdAt: number;
  updatedAt: number;
  syncStatus: SyncStatus;
  deletedAt?: number | null;
  /* === V2b 多格式统一文档中心扩展字段（默认向后兼容 V2a PDF 记录） === */
  docType?: DocumentFormatCategory;
  fileExtension?: string;
  mimeType?: string;
  subject?: string;
  tags?: string[];
  /** 进入批注模式后锁定的逻辑基准宽度（px），跨设备仅等比缩放绝不重排 */
  lockedBaseWidth?: number;
  /** 各页/工作表独立锁定的逻辑基准宽度（多工作表宽表格用） */
  sectionWidths?: number[];
  /** 各页/工作表/章节的展示名称 */
  sectionLabels?: string[];
  /** 是否属于懒加载「实验性预览」旧版/扩展办公格式 */
  isExperimental?: boolean;
  /* === V3 空白手写笔记本纸张模板 === */
  notebookTemplate?: PaperTemplateType;
  /* === v8 素材包笔记本轻量元数据（绝不复制大体积 base64 进文档行） === */
  hasNotebookCover?: boolean;
  notebookTemplateIsImage?: boolean;
  notebookTemplateLabel?: string;
  /* === V4 同步缺原文件占位标志（仅同步了元信息与批注时为 true） === */
  missingOriginalBlob?: boolean;
}

export type DocumentRecord = PdfDocumentRecord;

/** Disposable, local-only previews. Never include these in a backup or sync bundle. */
export interface PdfThumbnailRecord {
  pageKey: string;
  docUuid: string;
  pageNumber: number;
  source: string;
  image: Blob;
  byteSize: number;
  lastAccessedAt: number;
}

/* ==================== v7：本机快照与公共恢复保护（绝不嵌套进备份/同步包） ==================== */

export type LocalSnapshotReason = 'manual' | 'auto' | 'pre-restore';

export interface LocalSnapshotSummary {
  docCount: number;
  noteCount: number;
  mistakeCount: number;
}

/** 轻量索引记录：打开设置页列表时绝不加载大体积 ZIP/PDF Blob */
export interface LocalSnapshotRecord {
  id: string;
  createdAt: number;
  reason: LocalSnapshotReason;
  sizeBytes: number;
  summary: LocalSnapshotSummary;
  /** 仅自动每日快照写入，格式为本机时区 YYYY-MM-DD */
  localDateKey?: string;
}

/** 与 localSnapshots 按 id 关联的独立负载表，存储标准全量 ZIP Blob */
export interface LocalSnapshotPayloadRecord {
  id: string;
  payload: Blob;
}

/* ==================== v8：.folio-pack 独立素材库（不参与备份、同步、快照与缓存清理） ==================== */

export type PackAssetKind = 'template' | 'elements' | 'cover';

export type PackManifestType = PackAssetKind | 'mixed';

export interface PackAssetRecord {
  id: string;
  kind: PackAssetKind;
  name: string;
  normalizedName: string;
  mime: string;
  blob: Blob;
  createdAt: number;
  sourcePackName?: string;
  width?: number;
  height?: number;
  /** 仅 JSON 静态内置模板描述使用 */
  builtinTemplate?: PaperTemplateType;
}

/* ==================== V4：福至心灵（跨笔记与错题关联洞察） ==================== */

export type InsightCategory =
  | 'repeated_pitfall'
  | 'cross_chapter'
  | 'priority_review';

export interface InsightReference {
  kind: 'mistake' | 'note';
  uuid: string;
  label: string;
}

export interface InsightCardRecord {
  id?: number;
  uuid: string;
  category: InsightCategory;
  title: string;
  subject: string;
  summary: string;
  actionAdvice: string;
  relatedTags: string[];
  refs: InsightReference[];
  isDemo?: boolean;
  createdAt: number;
  updatedAt: number;
  syncStatus: SyncStatus;
  deletedAt?: number | null;
}

export interface VaultJumpTarget {
  kind: 'mistake' | 'note';
  uuid: string;
  nonce: number;
}

/* ==================== V4：可插拔云同步本地配置（绝不上传云端） ==================== */

export type SyncProviderId = 'google_drive' | 'webdav';

export interface GoogleDriveLocalConfig {
  clientId: string;
  /** 可选：部分 Web/桌面端 OAuth 客户端即使启用 PKCE 仍需填写，仅存本机 */
  clientSecret?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  folderName: string;
}

export interface WebDavLocalConfig {
  serverUrl: string;
  username: string;
  password: string;
  remotePath: string;
}

export interface SyncLocalConfig {
  activeProvider: SyncProviderId;
  /** 默认关闭，避免大体积 PDF/PPT 挤爆小容量网盘 */
  includeOriginalFiles: boolean;
  googleDrive: GoogleDriveLocalConfig;
  webdav: WebDavLocalConfig;
  lastSyncAt?: number;
  lastSyncSummary?: string;
}

/* ==================== V3：AI 语音听课笔记与可编辑信息速览图 ==================== */

export interface VoiceTodoItem {
  id: string;
  text: string;
  done: boolean;
}

/** 语音听课记录（不长期塞入大体积音频 Blob，仅存元信息与文字） */
export interface VoiceNoteRecord {
  id?: number;
  uuid: string;
  title: string;
  subject: string;
  tags: string[];
  audioFileName: string;
  audioDurationSec?: number;
  audioSizeKB?: number;
  audioMimeType?: string;
  transcript: string;
  customInstruction?: string;
  keyPoints: string[];
  structuredMarkdown: string;
  examPoints: string[];
  todos: VoiceTodoItem[];
  savedNoteUuid?: string;
  createdAt: number;
  updatedAt: number;
  syncStatus: SyncStatus;
  deletedAt?: number | null;
}

export type OverviewCardTheme = 'forest' | 'warm_paper' | 'indigo';

export interface OverviewCardData {
  title: string;
  subject: string;
  subtitle: string;
  coreConcepts: string[];
  keyFormulasOrSteps: string[];
  pitfalls: string[];
  theme: OverviewCardTheme;
}

export interface OverviewCardRecord {
  id?: number;
  uuid: string;
  sourceType: 'note' | 'mistake' | 'voice';
  sourceUuid: string;
  subject: string;
  data: OverviewCardData;
  createdAt: number;
  updatedAt: number;
  syncStatus: SyncStatus;
  deletedAt?: number | null;
}

export interface PdfPageAnnotationRecord {
  pageKey: string;
  docUuid: string;
  pageNumber: number;
  strokes: VectorStroke[];
  tapes: TapeMask[];
  elements: PageOverlayElement[];
  updatedAt: number;
  syncStatus: SyncStatus;
  deletedAt?: number | null;
}

export interface PdfScratchpadRecord {
  pageKey: string;
  docUuid: string;
  pageNumber: number;
  strokes: VectorStroke[];
  updatedAt: number;
  syncStatus: SyncStatus;
  deletedAt?: number | null;
}

