import type {
  PackAssetKind,
  PackAssetRecord,
  PackManifestType,
  PaperTemplateType,
} from '../../db/types';

export const PACK_FILE_EXTENSION = '.folio-pack';
export const PACK_FORMAT_ID = 'folio-pack';
export const PACK_FORMAT_VERSION = 1;

export const MAX_PACK_ZIP_BYTES = 32 * 1024 * 1024; // 32 MiB compressed
export const MAX_PACK_UNCOMPRESSED_BYTES = 64 * 1024 * 1024; // 64 MiB uncompressed
export const MAX_PACK_ASSET_BYTES = 8 * 1024 * 1024; // 8 MiB per asset
export const MAX_PACK_MANIFEST_BYTES = 64 * 1024; // 64 KiB manifest
export const MAX_PACK_ASSETS = 256;
export const MAX_PACK_ZIP_ENTRIES = MAX_PACK_ASSETS + 16;

export const MAX_IMAGE_DIMENSION = 4096;
export const MAX_IMAGE_PIXELS = 4096 * 4096;
export const MAX_SVG_ELEMENTS = 1000;
export const MAX_SVG_DEPTH = 32;
export const MAX_SVG_PATH_LENGTH = 32768;

export const MAX_PACK_NAME_LENGTH = 100;
export const MAX_PACK_AUTHOR_LENGTH = 100;
export const MAX_PACK_DESC_LENGTH = 500;
export const MAX_ASSET_NAME_LENGTH = 120;

export const PACK_ASSET_KINDS: readonly PackAssetKind[] = [
  'template',
  'elements',
  'cover',
] as const;

export const PACK_MANIFEST_TYPES: readonly PackManifestType[] = [
  'template',
  'elements',
  'cover',
  'mixed',
] as const;

export const BUILTIN_PAPER_TEMPLATES: readonly PaperTemplateType[] = [
  'lined',
  'grid',
  'dot',
  'cornell',
] as const;

export type PackConflictStrategy = 'skip' | 'keep_both';

export type PackConflictKind = 'none' | 'db' | 'pack';

export type PackErrorCode =
  | 'invalid_zip'
  | 'too_large'
  | 'too_many_assets'
  | 'unsupported_zip_feature'
  | 'unsafe_zip_entry'
  | 'unsafe_path'
  | 'duplicate_entry'
  | 'missing_manifest'
  | 'invalid_manifest'
  | 'manifest_mismatch'
  | 'ambiguous_kind'
  | 'unsupported_asset_type'
  | 'invalid_signature'
  | 'image_too_large'
  | 'invalid_json_template'
  | 'unsafe_svg'
  | 'svg_requires_dom'
  | 'prototype_pollution'
  | 'empty_selection'
  | 'name_conflict'
  | 'storage_error';

export class PackError extends Error {
  readonly code: PackErrorCode;
  readonly detail?: string;

  constructor(code: PackErrorCode, detail?: string) {
    super(detail ? `${code}:${detail}` : code);
    this.name = 'PackError';
    this.code = code;
    this.detail = detail;
  }
}

export interface PackManifestResource {
  path: string;
  kind: PackAssetKind;
  name: string;
}

export interface PackManifest {
  format: 'folio-pack';
  version: 1;
  name: string;
  author: string;
  description: string;
  type: PackManifestType;
  resources?: PackManifestResource[];
}

export interface PackPreviewItem {
  tempId: string;
  path: string;
  kind: PackAssetKind;
  name: string;
  normalizedName: string;
  mime: string;
  ext: string;
  sizeBytes: number;
  blob: Blob;
  width?: number;
  height?: number;
  builtinTemplate?: PaperTemplateType;
  conflict: PackConflictKind;
}

export interface PackPreview {
  manifest: PackManifest;
  items: PackPreviewItem[];
  totalUncompressedBytes: number;
  compressedBytes: number;
}

export interface PackImportResult {
  imported: number;
  skipped: number;
  renamed: number;
  assets: PackAssetRecord[];
}

export interface ExportAssetInput {
  kind: PackAssetKind;
  name: string;
  mime: string;
  blob: Blob;
  builtinTemplate?: PaperTemplateType;
}

export interface ExportPackResult {
  blob: Blob;
  fileName: string;
  manifest: PackManifest;
  assetCount: number;
  totalUncompressedBytes: number;
}
