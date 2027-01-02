import type { PackAssetKind, PaperTemplateType } from '../../db/types';
import {
  BUILTIN_PAPER_TEMPLATES,
  MAX_ASSET_NAME_LENGTH,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  MAX_PACK_ASSETS,
  MAX_PACK_ASSET_BYTES,
  MAX_PACK_AUTHOR_LENGTH,
  MAX_PACK_DESC_LENGTH,
  MAX_PACK_NAME_LENGTH,
  MAX_SVG_DEPTH,
  MAX_SVG_ELEMENTS,
  MAX_SVG_PATH_LENGTH,
  PACK_ASSET_KINDS,
  PACK_FORMAT_ID,
  PACK_FORMAT_VERSION,
  PACK_MANIFEST_TYPES,
  PackError,
  type PackManifest,
  type PackManifestResource,
} from './types';

const PNG_CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  let c = value;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return c >>> 0;
});

function crc32Slice(bytes: Uint8Array, start: number, end: number): number {
  let c = -1;
  for (let i = start; i < end; i += 1) {
    c = (c >>> 8) ^ PNG_CRC_TABLE[(c ^ bytes[i]) & 255];
  }
  return (~c) >>> 0;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const ALLOWED_MANIFEST_KEYS = new Set([
  'format',
  'version',
  'name',
  'author',
  'description',
  'type',
  'resources',
]);

const ALLOWED_RESOURCE_KEYS = new Set(['path', 'kind', 'name']);

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'title',
  'desc',
]);

const COMMON_SVG_ATTRS = new Set([
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'opacity',
  'transform',
]);

const TAG_SVG_ATTRS: Record<string, Set<string>> = {
  svg: new Set(['xmlns', 'viewBox', 'width', 'height', 'preserveAspectRatio']),
  g: new Set([]),
  path: new Set(['d']),
  rect: new Set(['x', 'y', 'width', 'height', 'rx', 'ry']),
  circle: new Set(['cx', 'cy', 'r']),
  ellipse: new Set(['cx', 'cy', 'rx', 'ry']),
  line: new Set(['x1', 'y1', 'x2', 'y2']),
  polyline: new Set(['points']),
  polygon: new Set(['points']),
  title: new Set([]),
  desc: new Set([]),
};

const COLOR_ATTRS = new Set(['fill', 'stroke']);
const SAFE_COLOR_NAME_RE = /^[a-z]{3,20}$/i;
const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const SAFE_RGB_COLOR_RE = /^rgba?\(\s*\d{1,3}(?:\.\d+)?%?\s*,\s*\d{1,3}(?:\.\d+)?%?\s*,\s*\d{1,3}(?:\.\d+)?%?(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i;
const SAFE_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const SAFE_LENGTH_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:px)?$/i;
const SAFE_NUMBER_LIST_RE = /^[0-9.,+\-eE\s]+$/;
const SAFE_PATH_D_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-eE\s]+$/;
const SAFE_TRANSFORM_RE = /^(?:\s*(?:translate|scale|rotate|matrix|skewX|skewY)\(\s*[0-9.,+\-eE\s]+\s*\)\s*)+$/;
const SAFE_PRESERVE_AR_RE = /^(?:none|(?:xMin|xMid|xMax)(?:YMin|YMid|YMax)(?:\s+(?:meet|slice))?)$/;
const SAFE_LINECAP_RE = /^(?:butt|round|square)$/;
const SAFE_LINEJOIN_RE = /^(?:miter|round|bevel)$/;
const SAFE_FILL_RULE_RE = /^(?:nonzero|evenodd)$/;
const DANGEROUS_ATTR_VALUE_RE = /(?:url\s*\(|expression\s*\(|javascript:|vbscript:|data:|https?:|\/\/|@import|behavior:|\\|[\u0000-\u0008\u000b\u000c\u000e-\u001f])/i;

const SVG_NS = 'http://www.w3.org/2000/svg';

function assertPack(condition: unknown, code: PackError['code'], detail?: string): asserts condition {
  if (!condition) throw new PackError(code, detail);
}

export function normalizeAssetName(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, '').toLowerCase();
}

export function formatCollisionName(originalName: string, counter: number): string {
  const trimmed = originalName.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < trimmed.length - 1) {
    const base = trimmed.slice(0, dotIdx).trimEnd();
    const ext = trimmed.slice(dotIdx);
    return `${base} (${counter})${ext}`;
  }
  return `${trimmed} (${counter})`;
}

export function resolveUniqueAssetName(
  originalName: string,
  takenNormalized: Set<string>,
): { name: string; normalizedName: string; renamed: boolean } {
  const baseNorm = normalizeAssetName(originalName);
  if (!takenNormalized.has(baseNorm)) {
    return { name: originalName, normalizedName: baseNorm, renamed: false };
  }
  for (let n = 2; n < 10000; n += 1) {
    const candidate = formatCollisionName(originalName, n);
    const norm = normalizeAssetName(candidate);
    if (!takenNormalized.has(norm)) {
      return { name: candidate, normalizedName: norm, renamed: true };
    }
  }
  throw new PackError('name_conflict', originalName);
}

export function decodeUtf8Strict(bytes: Uint8Array, errorCode: PackError['code']): string {
  try {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
  } catch {
    throw new PackError(errorCode, 'invalid-utf8');
  }
  throw new PackError(errorCode, 'no-text-decoder');
}

function checkNoPrototypePollution(value: unknown, depth = 0): void {
  if (depth > 16) throw new PackError('invalid_manifest', 'depth');
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      checkNoPrototypePollution(value[i], depth + 1);
    }
    return;
  }
  const keys = Object.getOwnPropertyNames(value);
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new PackError('prototype_pollution', key);
    }
    checkNoPrototypePollution((value as Record<string, unknown>)[key], depth + 1);
  }
}

export function parseJsonSafe(rawText: string, errorCode: PackError['code']): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText, (key, val: unknown) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new PackError('prototype_pollution', key);
      }
      return val;
    });
  } catch (err) {
    if (err instanceof PackError) throw err;
    throw new PackError(errorCode, 'json-syntax');
  }
  checkNoPrototypePollution(parsed);
  return parsed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  errorCode: PackError['code'],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new PackError(errorCode, `unknown-key:${key}`);
    }
  }
}

export function validatePackManifest(rawText: string): PackManifest {
  const parsed = parseJsonSafe(rawText, 'invalid_manifest');
  assertPack(isPlainObject(parsed), 'invalid_manifest', 'not-object');
  checkAllowedKeys(parsed, ALLOWED_MANIFEST_KEYS, 'invalid_manifest');

  assertPack(parsed.format === PACK_FORMAT_ID, 'invalid_manifest', 'format');
  assertPack(parsed.version === PACK_FORMAT_VERSION, 'invalid_manifest', 'version');

  assertPack(
    typeof parsed.name === 'string' &&
      parsed.name.trim().length > 0 &&
      parsed.name.length <= MAX_PACK_NAME_LENGTH,
    'invalid_manifest',
    'name',
  );
  assertPack(
    typeof parsed.author === 'string' && parsed.author.length <= MAX_PACK_AUTHOR_LENGTH,
    'invalid_manifest',
    'author',
  );
  assertPack(
    typeof parsed.description === 'string' && parsed.description.length <= MAX_PACK_DESC_LENGTH,
    'invalid_manifest',
    'description',
  );
  assertPack(
    typeof parsed.type === 'string' &&
      (PACK_MANIFEST_TYPES as readonly string[]).includes(parsed.type),
    'invalid_manifest',
    'type',
  );

  let resources: PackManifestResource[] | undefined;
  if (parsed.resources !== undefined) {
    assertPack(Array.isArray(parsed.resources), 'invalid_manifest', 'resources-not-array');
    assertPack(parsed.resources.length <= MAX_PACK_ASSETS, 'too_many_assets', 'manifest');
    const seenPaths = new Set<string>();
    resources = parsed.resources.map((item) => {
      assertPack(isPlainObject(item), 'invalid_manifest', 'resource-not-object');
      checkAllowedKeys(item, ALLOWED_RESOURCE_KEYS, 'invalid_manifest');
      assertPack(
        typeof item.path === 'string' && item.path.length > 0 && item.path.length <= 240,
        'invalid_manifest',
        'resource-path',
      );
      assertPack(!seenPaths.has(item.path.toLowerCase()), 'manifest_mismatch', item.path);
      seenPaths.add(item.path.toLowerCase());
      assertPack(
        typeof item.kind === 'string' &&
          (PACK_ASSET_KINDS as readonly string[]).includes(item.kind),
        'invalid_manifest',
        'resource-kind',
      );
      if (parsed.type !== 'mixed') {
        assertPack(item.kind === parsed.type, 'manifest_mismatch', 'kind-type-conflict');
      }
      assertPack(
        typeof item.name === 'string' &&
          item.name.trim().length > 0 &&
          item.name.length <= MAX_ASSET_NAME_LENGTH,
        'invalid_manifest',
        'resource-name',
      );
      return {
        path: item.path,
        kind: item.kind as PackAssetKind,
        name: item.name.normalize('NFC').trim(),
      };
    });
  }

  return {
    format: 'folio-pack',
    version: 1,
    name: parsed.name.normalize('NFC').trim(),
    author: parsed.author.normalize('NFC').trim(),
    description: parsed.description.normalize('NFC').trim(),
    type: parsed.type as PackManifest['type'],
    ...(resources ? { resources } : {}),
  };
}

export function validateJsonTemplate(bytes: Uint8Array): PaperTemplateType {
  const text = decodeUtf8Strict(bytes, 'invalid_json_template');
  const parsed = parseJsonSafe(text, 'invalid_json_template');
  assertPack(isPlainObject(parsed), 'invalid_json_template', 'not-object');
  const keys = Object.keys(parsed);
  assertPack(keys.length === 1 && keys[0] === 'template', 'invalid_json_template', 'keys');
  const tpl = parsed.template;
  assertPack(
    typeof tpl === 'string' && (BUILTIN_PAPER_TEMPLATES as readonly string[]).includes(tpl),
    'invalid_json_template',
    'enum',
  );
  return tpl as PaperTemplateType;
}

function assertImageBounds(width: number, height: number): void {
  assertPack(
    Number.isInteger(width) &&
      Number.isInteger(height) &&
      width > 0 &&
      height > 0 &&
      width <= MAX_IMAGE_DIMENSION &&
      height <= MAX_IMAGE_DIMENSION &&
      width * height <= MAX_IMAGE_PIXELS,
    'image_too_large',
    `${width}x${height}`,
  );
}

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 33) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i += 1) {
    if (bytes[i] !== sig[i]) return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let hasIhdr = false;
  let hasIdat = false;
  let hasIend = false;

  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4;
    if (chunkEnd > bytes.byteLength) return null;

    // Verify ASCII chunk type bytes
    for (let i = 0; i < 4; i += 1) {
      const ch = bytes[offset + 4 + i];
      const isAlpha = (ch >= 0x41 && ch <= 0x5a) || (ch >= 0x61 && ch <= 0x7a);
      if (!isAlpha) return null;
    }
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );

    const expectedCrc = view.getUint32(dataEnd, false);
    const actualCrc = crc32Slice(bytes, offset + 4, dataEnd);
    if (actualCrc !== expectedCrc) return null;

    if (!hasIhdr) {
      if (type !== 'IHDR' || length !== 13) return null;
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      const bitDepth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9];
      if (!width || !height || !bitDepth || colorType > 6) return null;
      hasIhdr = true;
    } else if (type === 'IHDR') {
      return null;
    } else if (type === 'IDAT') {
      if (length > 0) hasIdat = true;
    } else if (type === 'IEND') {
      if (length !== 0) return null;
      hasIend = true;
      break;
    }
    offset = chunkEnd;
  }

  if (!hasIhdr || !hasIdat || !hasIend) return null;
  return { width, height };
}

function skipGifSubBlocks(bytes: Uint8Array, start: number): number {
  let pos = start;
  while (pos < bytes.byteLength) {
    const blockSize = bytes[pos];
    pos += 1;
    if (blockSize === 0) return pos;
    if (pos + blockSize > bytes.byteLength) return -1;
    pos += blockSize;
  }
  return -1;
}

function readGifDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 14) return null;
  const isGif87 =
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    bytes[4] === 0x37 &&
    bytes[5] === 0x61;
  const isGif89 =
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    bytes[4] === 0x39 &&
    bytes[5] === 0x61;
  if (!isGif87 && !isGif89) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint16(6, true);
  const height = view.getUint16(8, true);
  if (!width || !height) return null;

  let pos = 13;
  const packed = bytes[10];
  if ((packed & 0x80) !== 0) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1));
    if (pos + gctSize > bytes.byteLength) return null;
    pos += gctSize;
  }

  let hasImage = false;
  let hasTrailer = false;
  while (pos < bytes.byteLength) {
    const introducer = bytes[pos];
    pos += 1;
    if (introducer === 0x3b) {
      hasTrailer = true;
      break;
    }
    if (introducer === 0x21) {
      if (pos >= bytes.byteLength) return null;
      pos += 1; // skip extension label
      pos = skipGifSubBlocks(bytes, pos);
      if (pos < 0) return null;
      continue;
    }
    if (introducer === 0x2c) {
      if (pos + 9 > bytes.byteLength) return null;
      const imgPacked = bytes[pos + 8];
      pos += 9;
      if ((imgPacked & 0x80) !== 0) {
        const lctSize = 3 * (1 << ((imgPacked & 0x07) + 1));
        if (pos + lctSize > bytes.byteLength) return null;
        pos += lctSize;
      }
      if (pos >= bytes.byteLength) return null;
      const lzwMin = bytes[pos];
      if (lzwMin > 12) return null;
      pos += 1;
      pos = skipGifSubBlocks(bytes, pos);
      if (pos < 0) return null;
      hasImage = true;
      continue;
    }
    return null;
  }

  if (!hasImage || !hasTrailer) return null;
  return { width, height };
}

function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  let width = 0;
  let height = 0;
  let hasSof = false;
  let hasSos = false;
  let hasEoi = false;

  while (offset + 2 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) break;
    const marker = bytes[offset];
    offset += 1;
    if (marker === 0xd9) {
      hasEoi = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.byteLength) return null;
    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) return null;
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (segmentLength < 7) return null;
      height = view.getUint16(offset + 3, false);
      width = view.getUint16(offset + 5, false);
      if (width > 0 && height > 0) hasSof = true;
    }
    offset += segmentLength;
    if (marker === 0xda) {
      hasSos = true;
      // Scan entropy-coded payload for EOI marker (0xFF 0xD9)
      if (offset >= bytes.byteLength - 1) return null;
      for (let i = offset; i + 1 < bytes.byteLength; i += 1) {
        if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) {
          hasEoi = true;
          break;
        }
      }
      break;
    }
  }

  if (!hasSof || !hasSos || !hasEoi) return null;
  return { width, height };
}

function readWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 20) return null;
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = view.getUint32(4, true);
  if (riffSize < 12 || riffSize + 8 > bytes.byteLength) return null;
  const end = riffSize + 8;

  let offset = 12;
  let width = 0;
  let height = 0;
  let hasFrame = false;

  while (offset + 8 <= end) {
    const chunk = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3],
    );
    const chunkSize = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkSize;
    if (dataEnd > end) return null;

    if (chunk === 'VP8X' && chunkSize >= 10) {
      width = 1 + (bytes[dataStart + 4] | (bytes[dataStart + 5] << 8) | (bytes[dataStart + 6] << 16));
      height = 1 + (bytes[dataStart + 7] | (bytes[dataStart + 8] << 8) | (bytes[dataStart + 9] << 16));
    } else if (chunk === 'VP8L' && chunkSize >= 5 && bytes[dataStart] === 0x2f) {
      const bits = view.getUint32(dataStart + 1, true);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
      if (chunkSize > 5) hasFrame = true;
    } else if (chunk === 'VP8 ' && chunkSize >= 10) {
      if (bytes[dataStart + 3] !== 0x9d || bytes[dataStart + 4] !== 0x01 || bytes[dataStart + 5] !== 0x2a) {
        return null;
      }
      width = view.getUint16(dataStart + 6, true) & 0x3fff;
      height = view.getUint16(dataStart + 8, true) & 0x3fff;
      if (chunkSize > 10) hasFrame = true;
    }

    offset = dataEnd + (chunkSize & 1);
  }

  if (!width || !height || !hasFrame) return null;
  return { width, height };
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function validateSvgAttrValue(name: string, rawValue: string): string {
  const value = rawValue.trim();
  assertPack(value.length <= MAX_SVG_PATH_LENGTH, 'unsafe_svg', `attr-too-long:${name}`);

  // Allow exact standard SVG namespace before generic URL/protocol blocking
  if (name === 'xmlns') {
    assertPack(value === SVG_NS, 'unsafe_svg', 'xmlns');
    return SVG_NS;
  }

  assertPack(!DANGEROUS_ATTR_VALUE_RE.test(value), 'unsafe_svg', `dangerous-attr:${name}`);
  if (COLOR_ATTRS.has(name)) {
    assertPack(
      value === 'none' ||
        value === 'currentColor' ||
        SAFE_HEX_COLOR_RE.test(value) ||
        SAFE_RGB_COLOR_RE.test(value) ||
        SAFE_COLOR_NAME_RE.test(value),
      'unsafe_svg',
      `color:${name}`,
    );
    return value;
  }
  if (name === 'd') {
    assertPack(SAFE_PATH_D_RE.test(value), 'unsafe_svg', 'path-d');
    return value;
  }
  if (name === 'points' || name === 'viewBox' || name === 'stroke-dasharray') {
    assertPack(value === 'none' || SAFE_NUMBER_LIST_RE.test(value), 'unsafe_svg', name);
    return value;
  }
  if (name === 'transform') {
    assertPack(SAFE_TRANSFORM_RE.test(value), 'unsafe_svg', 'transform');
    return value;
  }
  if (name === 'preserveAspectRatio') {
    assertPack(SAFE_PRESERVE_AR_RE.test(value), 'unsafe_svg', 'preserveAspectRatio');
    return value;
  }
  if (name === 'stroke-linecap') {
    assertPack(SAFE_LINECAP_RE.test(value), 'unsafe_svg', 'stroke-linecap');
    return value;
  }
  if (name === 'stroke-linejoin') {
    assertPack(SAFE_LINEJOIN_RE.test(value), 'unsafe_svg', 'stroke-linejoin');
    return value;
  }
  if (name === 'fill-rule') {
    assertPack(SAFE_FILL_RULE_RE.test(value), 'unsafe_svg', 'fill-rule');
    return value;
  }
  if (name === 'width' || name === 'height') {
    assertPack(SAFE_LENGTH_RE.test(value), 'unsafe_svg', name);
    return value;
  }
  if (name === 'opacity' || name === 'fill-opacity' || name === 'stroke-opacity') {
    assertPack(SAFE_NUMBER_RE.test(value), 'unsafe_svg', name);
    const num = Number(value);
    assertPack(Number.isFinite(num) && num >= 0 && num <= 1, 'unsafe_svg', name);
    return value;
  }
  assertPack(SAFE_NUMBER_RE.test(value), 'unsafe_svg', name);
  const num = Number(value);
  assertPack(Number.isFinite(num) && Math.abs(num) <= 100000, 'unsafe_svg', name);
  return value;
}

function parsePositiveLength(raw: string | null): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/px$/i, '');
  if (!SAFE_NUMBER_RE.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? Math.ceil(num) : null;
}

/**
 * Strictly validate and re-serialize an SVG using the browser DOMParser.
 * In environments without DOMParser (e.g., plain Node tests), SVG validation fails safely.
 */
export function sanitizeAndValidateSvg(rawBytes: Uint8Array): {
  bytes: Uint8Array;
  width: number;
  height: number;
} {
  const rawText = decodeUtf8Strict(rawBytes, 'unsafe_svg');
  // Pre-reject DOCTYPE, ENTITY, CDATA, processing instructions before DOM parsing
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  assertPack(trimmed.length > 0 && trimmed.length <= 2 * 1024 * 1024, 'unsafe_svg', 'size');
  assertPack(!/<!/i.test(trimmed), 'unsafe_svg', 'declaration');
  assertPack(!/<\?/i.test(trimmed), 'unsafe_svg', 'processing-instruction');

  if (typeof DOMParser === 'undefined') {
    throw new PackError('svg_requires_dom');
  }

  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(trimmed, 'image/svg+xml');
  } catch {
    throw new PackError('unsafe_svg', 'parse-error');
  }

  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new PackError('unsafe_svg', 'parsererror');
  }

  // Reject any non-element root children such as comments or PIs
  for (let i = 0; i < doc.childNodes.length; i += 1) {
    const child = doc.childNodes[i];
    assertPack(child.nodeType === 1, 'unsafe_svg', 'root-node-type');
  }

  const root = doc.documentElement;
  assertPack(
    root && root.localName === 'svg' && !root.prefix && (root.namespaceURI === SVG_NS || root.namespaceURI === null),
    'unsafe_svg',
    'root-tag',
  );

  // Determine dimensions from width/height or viewBox
  let width = parsePositiveLength(root.getAttribute('width'));
  let height = parsePositiveLength(root.getAttribute('height'));
  const vbRaw = root.getAttribute('viewBox');
  if (vbRaw) {
    const nums = vbRaw.trim().split(/[\s,]+/).map(Number);
    assertPack(
      nums.length === 4 && nums.every((n) => Number.isFinite(n)) && nums[2] > 0 && nums[3] > 0,
      'unsafe_svg',
      'viewBox',
    );
    if (!width) width = Math.ceil(nums[2]);
    if (!height) height = Math.ceil(nums[3]);
  }
  assertPack(width !== null && height !== null, 'unsafe_svg', 'missing-dimensions');
  assertImageBounds(width, height);

  let elementCount = 0;

  const serializeNode = (el: Element, depth: number, isRoot: boolean): string => {
    elementCount += 1;
    assertPack(elementCount <= MAX_SVG_ELEMENTS, 'unsafe_svg', 'too-many-elements');
    assertPack(depth <= MAX_SVG_DEPTH, 'unsafe_svg', 'too-deep');

    const tag = el.localName;
    assertPack(
      !el.prefix && ALLOWED_SVG_TAGS.has(tag) && (el.namespaceURI === SVG_NS || el.namespaceURI === null),
      'unsafe_svg',
      `tag:${tag}`,
    );

    const tagAllowed = TAG_SVG_ATTRS[tag];
    const serializedAttrs: string[] = [];
    let hasXmlns = false;

    for (let i = 0; i < el.attributes.length; i += 1) {
      const attr = el.attributes[i];
      const attrName = attr.name;
      // Block all event handlers and namespace-prefixed attributes (xlink:href, xml:base, etc.)
      assertPack(!/^on/i.test(attrName), 'unsafe_svg', `event:${attrName}`);
      assertPack(!attr.prefix && !attrName.includes(':'), 'unsafe_svg', `ns-attr:${attrName}`);
      if (attrName === 'xmlns') {
        assertPack(isRoot && !hasXmlns, 'unsafe_svg', 'nested-xmlns');
        hasXmlns = true;
      } else {
        assertPack(
          tagAllowed.has(attrName) || COMMON_SVG_ATTRS.has(attrName),
          'unsafe_svg',
          `attr:${tag}.${attrName}`,
        );
      }
      const cleanVal = validateSvgAttrValue(attrName, attr.value);
      serializedAttrs.push(
        attrName === 'xmlns' ? `xmlns="${SVG_NS}"` : `${attrName}="${escapeXml(cleanVal)}"`,
      );
    }

    if (isRoot && !hasXmlns) {
      serializedAttrs.unshift(`xmlns="${SVG_NS}"`);
    }

    const attrPart = serializedAttrs.length > 0 ? ` ${serializedAttrs.join(' ')}` : '';
    const innerParts: string[] = [];
    for (let i = 0; i < el.childNodes.length; i += 1) {
      const child = el.childNodes[i];
      if (child.nodeType === 1) {
        innerParts.push(serializeNode(child as Element, depth + 1, false));
      } else if (child.nodeType === 3) {
        const text = child.textContent ?? '';
        if (tag === 'title' || tag === 'desc') {
          innerParts.push(escapeXml(text));
        } else {
          assertPack(text.trim().length === 0, 'unsafe_svg', 'unexpected-text');
        }
      } else {
        // Reject comments, CDATA, PIs, entity references, etc.
        throw new PackError('unsafe_svg', 'disallowed-node');
      }
    }

    if (innerParts.length === 0) {
      return `<${tag}${attrPart}/>`;
    }
    return `<${tag}${attrPart}>${innerParts.join('')}</${tag}>`;
  };

  const cleanSvg = serializeNode(root, 0, true);
  const encoder = new TextEncoder();
  return {
    bytes: encoder.encode(cleanSvg),
    width,
    height,
  };
}

export interface ValidatedAssetPayload {
  mime: string;
  ext: string;
  blob: Blob;
  width?: number;
  height?: number;
  builtinTemplate?: PaperTemplateType;
}

export function getExtensionFromPath(path: string): string {
  const base = path.split('/').pop() ?? path;
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot).toLowerCase() : '';
}

export function getBaseNameFromPath(path: string): string {
  return path.split('/').pop() ?? path;
}

/**
 * Validate asset content strictly by magic bytes / structure (never trusting extension or MIME).
 */
export function validateAssetBytes(
  bytes: Uint8Array,
  extHint: string,
  kind: PackAssetKind,
): ValidatedAssetPayload {
  assertPack(bytes.byteLength > 0 && bytes.byteLength <= MAX_PACK_ASSET_BYTES, 'too_large', 'asset');
  const ext = extHint.toLowerCase();

  if (ext === '.json') {
    assertPack(kind === 'template', 'unsupported_asset_type', 'json-only-template');
    const tpl = validateJsonTemplate(bytes);
    const copy = bytes.slice();
    return {
      mime: 'application/json',
      ext: '.json',
      blob: new Blob([copy.buffer], { type: 'application/json' }),
      builtinTemplate: tpl,
    };
  }

  if (ext === '.png') {
    const dim = readPngDimensions(bytes);
    assertPack(dim !== null, 'invalid_signature', 'png');
    assertImageBounds(dim.width, dim.height);
    const copy = bytes.slice();
    return {
      mime: 'image/png',
      ext: '.png',
      blob: new Blob([copy.buffer], { type: 'image/png' }),
      width: dim.width,
      height: dim.height,
    };
  }

  if (ext === '.jpg' || ext === '.jpeg') {
    const dim = readJpegDimensions(bytes);
    assertPack(dim !== null, 'invalid_signature', 'jpeg');
    assertImageBounds(dim.width, dim.height);
    const copy = bytes.slice();
    return {
      mime: 'image/jpeg',
      ext: '.jpg',
      blob: new Blob([copy.buffer], { type: 'image/jpeg' }),
      width: dim.width,
      height: dim.height,
    };
  }

  if (ext === '.gif') {
    const dim = readGifDimensions(bytes);
    assertPack(dim !== null, 'invalid_signature', 'gif');
    assertImageBounds(dim.width, dim.height);
    const copy = bytes.slice();
    return {
      mime: 'image/gif',
      ext: '.gif',
      blob: new Blob([copy.buffer], { type: 'image/gif' }),
      width: dim.width,
      height: dim.height,
    };
  }

  if (ext === '.webp') {
    const dim = readWebpDimensions(bytes);
    assertPack(dim !== null, 'invalid_signature', 'webp');
    assertImageBounds(dim.width, dim.height);
    const copy = bytes.slice();
    return {
      mime: 'image/webp',
      ext: '.webp',
      blob: new Blob([copy.buffer], { type: 'image/webp' }),
      width: dim.width,
      height: dim.height,
    };
  }

  if (ext === '.svg') {
    const clean = sanitizeAndValidateSvg(bytes);
    return {
      mime: 'image/svg+xml',
      ext: '.svg',
      blob: new Blob([clean.bytes.slice().buffer], { type: 'image/svg+xml' }),
      width: clean.width,
      height: clean.height,
    };
  }

  throw new PackError('unsupported_asset_type', ext || 'unknown');
}

/**
 * In browser environments, verify that a validated raster/SVG image blob actually decodes
 * via an isolated Image element (sequentially, always revoking its object URL).
 * Size and dimension bounds MUST be checked before calling this function.
 */
export async function verifyAssetImageDecodable(payload: ValidatedAssetPayload): Promise<void> {
  if (payload.mime === 'application/json') return;
  assertPack(
    payload.blob.size > 0 && payload.blob.size <= MAX_PACK_ASSET_BYTES,
    'too_large',
    'asset',
  );
  if (payload.width !== undefined && payload.height !== undefined) {
    assertImageBounds(payload.width, payload.height);
  }
  if (
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return;
  }

  const objectUrl = URL.createObjectURL(payload.blob);
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      timer = setTimeout(() => {
        reject(new PackError('invalid_signature', 'image-decode-timeout'));
      }, 10_000);
      el.onload = () => resolve(el);
      el.onerror = () => reject(new PackError('invalid_signature', 'image-decode'));
      el.src = objectUrl;
    });
    if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
      throw new PackError('invalid_signature', 'image-empty-dims');
    }
    assertImageBounds(img.naturalWidth, img.naturalHeight);
  } finally {
    if (timer !== null) clearTimeout(timer);
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      // Ignore revoke errors
    }
  }
}

export function extForMime(mime: string, fallbackName: string): string {
  const m = mime.toLowerCase().trim();
  if (m === 'image/png') return '.png';
  if (m === 'image/jpeg' || m === 'image/jpg') return '.jpg';
  if (m === 'image/webp') return '.webp';
  if (m === 'image/gif') return '.gif';
  if (m === 'image/svg+xml') return '.svg';
  if (m === 'application/json') return '.json';
  return getExtensionFromPath(fallbackName);
}

/**
 * Infer asset extension from raw magic bytes when creating from a local file whose extension might differ.
 */
export function sniffImageExtension(bytes: Uint8Array): string | null {
  if (readPngDimensions(bytes)) return '.png';
  if (readJpegDimensions(bytes)) return '.jpg';
  if (readGifDimensions(bytes)) return '.gif';
  if (readWebpDimensions(bytes)) return '.webp';
  return null;
}
