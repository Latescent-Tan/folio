import JSZip from 'jszip';
import { db, type StudyWorkbenchDB } from '../../db/database';
import {
  createUuid,
  type PackAssetKind,
  type PackAssetRecord,
  type PackManifestType,
  type PaperTemplateType,
} from '../../db/types';
import { readBlobAsArrayBuffer } from '../backup/blobCompat';
import {
  MAX_ASSET_NAME_LENGTH,
  MAX_PACK_ASSETS,
  MAX_PACK_ASSET_BYTES,
  MAX_PACK_AUTHOR_LENGTH,
  MAX_PACK_DESC_LENGTH,
  MAX_PACK_MANIFEST_BYTES,
  MAX_PACK_NAME_LENGTH,
  MAX_PACK_UNCOMPRESSED_BYTES,
  MAX_PACK_ZIP_BYTES,
  PACK_FILE_EXTENSION,
  PACK_FORMAT_ID,
  PACK_FORMAT_VERSION,
  PackError,
  type ExportAssetInput,
  type ExportPackResult,
  type PackConflictStrategy,
  type PackImportResult,
  type PackManifest,
  type PackManifestResource,
  type PackPreview,
  type PackPreviewItem,
} from './types';
import {
  decodeUtf8Strict,
  extForMime,
  getBaseNameFromPath,
  getExtensionFromPath,
  normalizeAssetName,
  resolveUniqueAssetName,
  sniffImageExtension,
  validateAssetBytes,
  validatePackManifest,
  verifyAssetImageDecodable,
} from './validators';
import { extractVerifiedPackZip } from './zipGuard';

function inferKindFromPath(path: string, manifestType: PackManifestType): PackAssetKind {
  const parts = path.split('/');
  if (manifestType !== 'mixed') {
    if (parts.length === 3 && parts[1] !== manifestType) {
      throw new PackError('manifest_mismatch', `subdir-mismatch:${path}`);
    }
    return manifestType;
  }
  if (parts.length !== 3) {
    throw new PackError('ambiguous_kind', path);
  }
  const sub = parts[1];
  if (sub === 'template' || sub === 'elements' || sub === 'cover') {
    return sub;
  }
  throw new PackError('ambiguous_kind', path);
}

function makePackFileName(name: string): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .slice(0, 64);
  return `${cleaned || 'folio-pack'}${PACK_FILE_EXTENSION}`;
}

export async function listPackAssets(
  kind?: PackAssetKind,
  targetDb: StudyWorkbenchDB = db,
): Promise<PackAssetRecord[]> {
  if (kind) {
    return targetDb.packAssets.where('kind').equals(kind).reverse().sortBy('createdAt');
  }
  const all = await targetDb.packAssets.orderBy('createdAt').reverse().toArray();
  return all;
}

export async function deletePackAsset(
  id: string,
  targetDb: StudyWorkbenchDB = db,
): Promise<void> {
  // Never touches pdfDocuments, pdfPageAnnotations, or snapshots.
  await targetDb.packAssets.delete(id);
}

/**
 * Verify, unpack, validate every file, and detect conflicts WITHOUT writing anything to IndexedDB.
 */
export async function inspectPackFile(
  input: Blob | File | ArrayBuffer | Uint8Array,
  targetDb: StudyWorkbenchDB = db,
): Promise<PackPreview> {
  const inputSize = input instanceof Blob ? input.size : input.byteLength;
  if (inputSize <= 0) {
    throw new PackError('invalid_zip', 'empty');
  }
  if (inputSize > MAX_PACK_ZIP_BYTES) {
    throw new PackError('too_large', 'zip');
  }
  const buffer = await readBlobAsArrayBuffer(input);
  if (buffer.byteLength > MAX_PACK_ZIP_BYTES) {
    throw new PackError('too_large', 'zip');
  }

  const fileMap = await extractVerifiedPackZip(buffer);
  const manifestBytes = fileMap.get('manifest.json');
  if (!manifestBytes) {
    throw new PackError('missing_manifest');
  }
  const manifestText = decodeUtf8Strict(manifestBytes, 'invalid_manifest');
  const manifest = validatePackManifest(manifestText);

  const assetPaths: string[] = [];
  for (const path of fileMap.keys()) {
    if (path !== 'manifest.json') assetPaths.push(path);
  }
  if (assetPaths.length === 0) {
    throw new PackError('invalid_manifest', 'no-assets');
  }
  if (assetPaths.length > MAX_PACK_ASSETS) {
    throw new PackError('too_many_assets', String(assetPaths.length));
  }

  // Build strict 1-to-1 mapping between manifest resources and actual files
  const entriesToValidate: Array<{ path: string; kind: PackAssetKind; name: string }> = [];
  if (manifest.resources) {
    const fileSet = new Set(assetPaths);
    if (manifest.resources.length !== fileSet.size) {
      throw new PackError('manifest_mismatch', 'count');
    }
    for (const res of manifest.resources) {
      if (!fileSet.has(res.path)) {
        throw new PackError('manifest_mismatch', `missing:${res.path}`);
      }
      fileSet.delete(res.path);
      entriesToValidate.push({
        path: res.path,
        kind: res.kind,
        name: res.name,
      });
    }
    if (fileSet.size > 0) {
      throw new PackError('manifest_mismatch', 'extra');
    }
  } else {
    assetPaths.sort();
    for (const path of assetPaths) {
      const kind = inferKindFromPath(path, manifest.type);
      const rawName = getBaseNameFromPath(path).slice(0, MAX_ASSET_NAME_LENGTH);
      entriesToValidate.push({ path, kind, name: rawName });
    }
  }

  // Validate content strictly before checking DB conflicts
  const existingByKind: Record<PackAssetKind, Set<string>> = {
    template: new Set(),
    elements: new Set(),
    cover: new Set(),
  };
  const existingRows = await targetDb.packAssets.toArray();
  for (const row of existingRows) {
    existingByKind[row.kind].add(row.normalizedName);
  }

  const seenInPack: Record<PackAssetKind, Set<string>> = {
    template: new Set(),
    elements: new Set(),
    cover: new Set(),
  };

  const items: PackPreviewItem[] = [];
  let totalUncompressedBytes = manifestBytes.byteLength;

  for (const meta of entriesToValidate) {
    const bytes = fileMap.get(meta.path);
    if (!bytes) throw new PackError('manifest_mismatch', meta.path);
    const ext = getExtensionFromPath(meta.path);
    const validated = validateAssetBytes(bytes, ext, meta.kind);
    await verifyAssetImageDecodable(validated);
    const normalizedName = normalizeAssetName(meta.name);
    if (!normalizedName) throw new PackError('invalid_manifest', 'empty-asset-name');

    let conflict: PackPreviewItem['conflict'] = 'none';
    if (seenInPack[meta.kind].has(normalizedName)) {
      conflict = 'pack';
    } else if (existingByKind[meta.kind].has(normalizedName)) {
      conflict = 'db';
    }
    seenInPack[meta.kind].add(normalizedName);
    totalUncompressedBytes += validated.blob.size;
    if (totalUncompressedBytes > MAX_PACK_UNCOMPRESSED_BYTES) {
      throw new PackError('too_large', 'uncompressed');
    }

    items.push({
      tempId: createUuid(),
      path: meta.path,
      kind: meta.kind,
      name: meta.name,
      normalizedName,
      mime: validated.mime,
      ext: validated.ext,
      sizeBytes: validated.blob.size,
      blob: validated.blob,
      width: validated.width,
      height: validated.height,
      builtinTemplate: validated.builtinTemplate,
      conflict,
    });
  }

  return {
    manifest,
    items,
    totalUncompressedBytes,
    compressedBytes: buffer.byteLength,
  };
}

/**
 * Commit a verified preview in ONE rw transaction.
 * Re-queries existing normalized names inside the transaction and uses `add` (never `put`)
 * so silent overwrites are impossible.
 */
export async function commitPackImport(
  preview: PackPreview,
  strategy: PackConflictStrategy,
  targetDb: StudyWorkbenchDB = db,
): Promise<PackImportResult> {
  if (!preview.items.length) {
    throw new PackError('empty_selection');
  }

  let imported = 0;
  let skipped = 0;
  let renamed = 0;
  const createdAssets: PackAssetRecord[] = [];
  const now = Date.now();

  await targetDb.transaction('rw', targetDb.packAssets, async () => {
    const takenByKind: Record<PackAssetKind, Set<string>> = {
      template: new Set(),
      elements: new Set(),
      cover: new Set(),
    };
    const existing = await targetDb.packAssets.toArray();
    for (const row of existing) {
      takenByKind[row.kind].add(row.normalizedName);
    }

    for (let i = 0; i < preview.items.length; i += 1) {
      const item = preview.items[i];
      const taken = takenByKind[item.kind];
      const baseNorm = normalizeAssetName(item.name);

      let finalName = item.name;
      let finalNorm = baseNorm;

      if (taken.has(baseNorm)) {
        if (strategy === 'skip') {
          skipped += 1;
          continue;
        }
        const unique = resolveUniqueAssetName(item.name, taken);
        finalName = unique.name;
        finalNorm = unique.normalizedName;
        if (unique.renamed) renamed += 1;
      }

      taken.add(finalNorm);
      const record: PackAssetRecord = {
        id: createUuid(),
        kind: item.kind,
        name: finalName,
        normalizedName: finalNorm,
        mime: item.mime,
        blob: item.blob,
        createdAt: now + i,
        sourcePackName: preview.manifest.name,
        ...(item.width !== undefined ? { width: item.width } : {}),
        ...(item.height !== undefined ? { height: item.height } : {}),
        ...(item.builtinTemplate ? { builtinTemplate: item.builtinTemplate } : {}),
      };
      await targetDb.packAssets.add(record);
      createdAssets.push(record);
      imported += 1;
    }
  });

  return {
    imported,
    skipped,
    renamed,
    assets: createdAssets,
  };
}

/**
 * Create a single asset locally from a user-selected image file (or JSON template)
 * using the exact same validation and no-overwrite transaction rules.
 */
export async function createLocalPackAsset(params: {
  kind: PackAssetKind;
  name: string;
  file: Blob | File;
  strategy?: PackConflictStrategy;
  targetDb?: StudyWorkbenchDB;
}): Promise<{ asset: PackAssetRecord; renamed: boolean }> {
  const targetDb = params.targetDb ?? db;
  const strategy = params.strategy ?? 'keep_both';
  if (params.file.size <= 0 || params.file.size > MAX_PACK_ASSET_BYTES) {
    throw new PackError('too_large', 'asset');
  }
  const buffer = await readBlobAsArrayBuffer(params.file);
  const bytes = new Uint8Array(buffer);
  const fileName = 'name' in params.file && typeof params.file.name === 'string'
    ? params.file.name
    : params.name;

  let ext = extForMime(params.file.type || '', fileName);
  if (ext !== '.svg' && ext !== '.json') {
    const sniffed = sniffImageExtension(bytes);
    if (sniffed) ext = sniffed;
  }

  const validated = validateAssetBytes(bytes, ext, params.kind);
  await verifyAssetImageDecodable(validated);
  const cleanName = params.name.normalize('NFC').trim().slice(0, MAX_ASSET_NAME_LENGTH);
  if (!cleanName) throw new PackError('invalid_manifest', 'empty-asset-name');

  let saved: PackAssetRecord | null = null;
  let renamed = false;

  await targetDb.transaction('rw', targetDb.packAssets, async () => {
    const existing = await targetDb.packAssets
      .where('kind')
      .equals(params.kind)
      .toArray();
    const taken = new Set(existing.map((r) => r.normalizedName));
    const baseNorm = normalizeAssetName(cleanName);
    if (taken.has(baseNorm) && strategy === 'skip') {
      throw new PackError('name_conflict', cleanName);
    }
    const resolved = resolveUniqueAssetName(cleanName, taken);
    renamed = resolved.renamed;
    const record: PackAssetRecord = {
      id: createUuid(),
      kind: params.kind,
      name: resolved.name,
      normalizedName: resolved.normalizedName,
      mime: validated.mime,
      blob: validated.blob,
      createdAt: Date.now(),
      ...(validated.width !== undefined ? { width: validated.width } : {}),
      ...(validated.height !== undefined ? { height: validated.height } : {}),
      ...(validated.builtinTemplate ? { builtinTemplate: validated.builtinTemplate } : {}),
    };
    await targetDb.packAssets.add(record);
    saved = record;
  });

  if (!saved) throw new PackError('storage_error');
  return { asset: saved, renamed };
}

export function createBuiltinTemplateExportInput(
  template: PaperTemplateType,
  displayName: string,
): ExportAssetInput {
  const payload = JSON.stringify({ template }, null, 2);
  const bytes = new TextEncoder().encode(payload);
  return {
    kind: 'template',
    name: displayName.normalize('NFC').trim().slice(0, MAX_ASSET_NAME_LENGTH) || template,
    mime: 'application/json',
    blob: new Blob([bytes.slice().buffer], { type: 'application/json' }),
    builtinTemplate: template,
  };
}

/**
 * Export ONLY the explicitly provided assets (never reads user notes, mistakes, docs, keys, or snapshots).
 * Writes pure ASCII internal ZIP paths with zero extra fields while keeping original display names in manifest.json.
 */
export async function exportPackBlob(params: {
  name: string;
  author?: string;
  description?: string;
  assets: ExportAssetInput[];
}): Promise<ExportPackResult> {
  if (!params.assets.length) {
    throw new PackError('empty_selection');
  }
  if (params.assets.length > MAX_PACK_ASSETS) {
    throw new PackError('too_many_assets', String(params.assets.length));
  }

  const packName = params.name.normalize('NFC').trim().slice(0, MAX_PACK_NAME_LENGTH);
  const packAuthor = (params.author ?? '').normalize('NFC').trim().slice(0, MAX_PACK_AUTHOR_LENGTH);
  const packDesc = (params.description ?? '').normalize('NFC').trim().slice(0, MAX_PACK_DESC_LENGTH);
  if (!packName) {
    throw new PackError('invalid_manifest', 'name');
  }

  const kindSet = new Set<PackAssetKind>(params.assets.map((a) => a.kind));
  const manifestType: PackManifestType =
    kindSet.size === 1 ? Array.from(kindSet)[0] : 'mixed';

  const zip = new JSZip();
  const resources: PackManifestResource[] = [];
  let totalUncompressedBytes = 0;

  for (let i = 0; i < params.assets.length; i += 1) {
    const item = params.assets[i];
    if (item.blob.size <= 0 || item.blob.size > MAX_PACK_ASSET_BYTES) {
      throw new PackError('too_large', item.name);
    }
    const buf = await readBlobAsArrayBuffer(item.blob);
    const bytes = new Uint8Array(buf);
    const ext = item.builtinTemplate
      ? '.json'
      : extForMime(item.mime, item.name) || sniffImageExtension(bytes) || '';
    const validated = validateAssetBytes(bytes, ext, item.kind);
    await verifyAssetImageDecodable(validated);
    const cleanBytes = new Uint8Array(await readBlobAsArrayBuffer(validated.blob));
    totalUncompressedBytes += cleanBytes.byteLength;
    if (totalUncompressedBytes > MAX_PACK_UNCOMPRESSED_BYTES) {
      throw new PackError('too_large', 'uncompressed');
    }

    const paddedIndex = String(i + 1).padStart(3, '0');
    const asciiPath = `assets/${item.kind}/item-${paddedIndex}${validated.ext}`;
    const displayName =
      item.name.normalize('NFC').trim().slice(0, MAX_ASSET_NAME_LENGTH) ||
      `item-${paddedIndex}${validated.ext}`;

    zip.file(asciiPath, cleanBytes, {
      binary: true,
      createFolders: false,
    });
    resources.push({
      path: asciiPath,
      kind: item.kind,
      name: displayName,
    });
  }

  const manifest: PackManifest = {
    format: PACK_FORMAT_ID,
    version: PACK_FORMAT_VERSION,
    name: packName,
    author: packAuthor,
    description: packDesc,
    type: manifestType,
    resources,
  };

  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  if (manifestBytes.byteLength > MAX_PACK_MANIFEST_BYTES) {
    throw new PackError('too_large', 'manifest');
  }
  totalUncompressedBytes += manifestBytes.byteLength;
  if (totalUncompressedBytes > MAX_PACK_UNCOMPRESSED_BYTES) {
    throw new PackError('too_large', 'uncompressed');
  }

  zip.file('manifest.json', manifestBytes, {
    binary: true,
    createFolders: false,
  });

  const outBytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    platform: 'UNIX',
  });

  if (outBytes.byteLength > MAX_PACK_ZIP_BYTES) {
    throw new PackError('too_large', 'zip');
  }

  return {
    blob: new Blob([outBytes.slice().buffer], { type: 'application/zip' }),
    fileName: makePackFileName(packName),
    manifest,
    assetCount: resources.length,
    totalUncompressedBytes,
  };
}

export async function exportPackFromDbIds(params: {
  name: string;
  author?: string;
  description?: string;
  assetIds: string[];
  builtinTemplates?: Array<{ template: PaperTemplateType; name: string }>;
  targetDb?: StudyWorkbenchDB;
}): Promise<ExportPackResult> {
  const targetDb = params.targetDb ?? db;
  const inputs: ExportAssetInput[] = [];

  if (params.assetIds.length > 0) {
    const rows = await targetDb.packAssets.bulkGet(params.assetIds);
    for (const row of rows) {
      if (!row) continue;
      inputs.push({
        kind: row.kind,
        name: row.name,
        mime: row.mime,
        blob: row.blob,
        builtinTemplate: row.builtinTemplate,
      });
    }
  }

  if (params.builtinTemplates) {
    for (const tpl of params.builtinTemplates) {
      inputs.push(createBuiltinTemplateExportInput(tpl.template, tpl.name));
    }
  }

  return exportPackBlob({
    name: params.name,
    author: params.author,
    description: params.description,
    assets: inputs,
  });
}
