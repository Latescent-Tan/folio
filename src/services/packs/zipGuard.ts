import JSZip from 'jszip';
import {
  MAX_PACK_ASSETS,
  MAX_PACK_ASSET_BYTES,
  MAX_PACK_MANIFEST_BYTES,
  MAX_PACK_UNCOMPRESSED_BYTES,
  MAX_PACK_ZIP_BYTES,
  MAX_PACK_ZIP_ENTRIES,
  PackError,
} from './types';

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

const ALLOWED_DIR_ENTRIES = new Set([
  'assets/',
  'assets/template/',
  'assets/elements/',
  'assets/cover/',
]);

const SAFE_ASCII_PATH_RE = /^[A-Za-z0-9._\-/]+$/;

const ZIP_CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  let c = value;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return c >>> 0;
});

export interface VerifiedZipEntry {
  path: string;
  size: number;
  crc: number;
  isDir: boolean;
}

function assertPack(condition: unknown, code: PackError['code'], detail?: string): asserts condition {
  if (!condition) throw new PackError(code, detail);
}

function readAsciiSlice(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    const ch = bytes[start + i];
    assertPack(ch >= 0x20 && ch <= 0x7e, 'unsafe_path', 'non-ascii');
    out += String.fromCharCode(ch);
  }
  return out;
}

export function validateRawPackPath(rawPath: string): { isDir: boolean } {
  assertPack(rawPath.length > 0 && rawPath.length <= 240, 'unsafe_path', 'length');
  assertPack(SAFE_ASCII_PATH_RE.test(rawPath), 'unsafe_path', rawPath);
  assertPack(!rawPath.startsWith('/'), 'unsafe_path', 'leading-slash');
  assertPack(!rawPath.includes('\\'), 'unsafe_path', 'backslash');
  assertPack(!rawPath.includes(':'), 'unsafe_path', 'drive-or-colon');
  assertPack(!rawPath.includes('//'), 'unsafe_path', 'double-slash');

  if (rawPath.endsWith('/')) {
    assertPack(ALLOWED_DIR_ENTRIES.has(rawPath), 'unsafe_path', rawPath);
    return { isDir: true };
  }

  const parts = rawPath.split('/');
  for (const part of parts) {
    assertPack(part.length > 0 && part !== '.' && part !== '..', 'unsafe_path', rawPath);
  }

  if (rawPath === 'manifest.json') {
    return { isDir: false };
  }

  // Only allow assets/<file> or assets/<kind>/<file>
  assertPack(parts[0] === 'assets', 'unsafe_path', rawPath);
  assertPack(parts.length === 2 || parts.length === 3, 'unsafe_path', rawPath);
  if (parts.length === 3) {
    assertPack(
      parts[1] === 'template' || parts[1] === 'elements' || parts[1] === 'cover',
      'unsafe_path',
      rawPath,
    );
  }
  return { isDir: false };
}

/**
 * Inspect raw ZIP32 central directory and local file headers BEFORE handing bytes to JSZip.
 * JSZip silently strips `../` and folds duplicate names, so all structural/path defenses run here first.
 */
export function readPackZipDirectory(buffer: ArrayBuffer): Map<string, VerifiedZipEntry> {
  assertPack(buffer.byteLength <= MAX_PACK_ZIP_BYTES, 'too_large', 'zip');
  assertPack(buffer.byteLength >= 22, 'invalid_zip', 'truncated');

  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);

  const end = buffer.byteLength - 22;
  assertPack(u32(end) === EOCD_SIG, 'invalid_zip', 'eocd');
  assertPack(u16(end + 4) === 0 && u16(end + 6) === 0, 'unsupported_zip_feature', 'multidisk');
  assertPack(u16(end + 20) === 0, 'unsafe_zip_entry', 'archive-comment');

  if (end >= 20 && u32(end - 20) === ZIP64_LOCATOR_SIG) {
    throw new PackError('unsupported_zip_feature', 'zip64');
  }

  const diskCount = u16(end + 8);
  const count = u16(end + 10);
  const cdSize = u32(end + 12);
  const cdStart = u32(end + 16);

  if (diskCount === 0xffff || count === 0xffff || cdSize === 0xffffffff || cdStart === 0xffffffff) {
    throw new PackError('unsupported_zip_feature', 'zip64');
  }
  assertPack(diskCount === count && count > 0, 'invalid_zip', 'count');
  assertPack(count <= MAX_PACK_ZIP_ENTRIES, 'too_many_assets', String(count));
  assertPack(cdStart <= end && cdStart + cdSize === end, 'invalid_zip', 'cd-bounds');

  const files = new Map<string, VerifiedZipEntry>();
  const lowerNames = new Set<string>();
  let offset = cdStart;
  let local = 0;
  let assetCount = 0;
  let totalUncompressed = 0;

  for (let i = 0; i < count; i += 1) {
    assertPack(offset + 46 <= end, 'invalid_zip', 'cd-entry-bounds');
    assertPack(u32(offset) === CD_SIG, 'invalid_zip', 'cd-sig');

    const flags = u16(offset + 8);
    const method = u16(offset + 10);
    const crc = u32(offset + 16);
    const packed = u32(offset + 20);
    const size = u32(offset + 24);
    const nameLen = u16(offset + 28);
    const extraLen = u16(offset + 30);
    const commentLen = u16(offset + 32);
    const diskStart = u16(offset + 34);
    const extAttr = u32(offset + 38);
    const localOffset = u32(offset + 42);

    if ((flags & 1) !== 0) throw new PackError('unsupported_zip_feature', 'encrypted');
    if ((flags & 8) !== 0) throw new PackError('unsupported_zip_feature', 'data-descriptor');
    if ((flags & ~0x0800) !== 0) throw new PackError('unsupported_zip_feature', 'flags');
    if (method !== 0 && method !== 8) throw new PackError('unsupported_zip_feature', 'method');
    if (packed === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff || diskStart === 0xffff) {
      throw new PackError('unsupported_zip_feature', 'zip64');
    }
    assertPack(diskStart === 0, 'unsupported_zip_feature', 'multidisk-entry');
    assertPack(extraLen === 0, 'unsafe_zip_entry', 'extra-field');
    assertPack(commentLen === 0, 'unsafe_zip_entry', 'comment');

    // Reject symlinks and special POSIX file types when upper 16 bits are populated
    const posixType = (extAttr >>> 16) & 0xf000;
    if (posixType === 0xa000) throw new PackError('unsafe_zip_entry', 'symlink');
    if (posixType !== 0 && posixType !== 0x8000 && posixType !== 0x4000) {
      throw new PackError('unsafe_zip_entry', 'special-file');
    }

    assertPack(nameLen > 0 && offset + 46 + nameLen <= end, 'unsafe_path', 'name-bounds');
    const path = readAsciiSlice(bytes, offset + 46, nameLen);
    const { isDir } = validateRawPackPath(path);

    const lowerPath = path.toLowerCase();
    assertPack(!files.has(path) && !lowerNames.has(lowerPath), 'duplicate_entry', path);
    lowerNames.add(lowerPath);

    assertPack(localOffset === local, 'invalid_zip', 'local-offset');
    assertPack(local + 30 + nameLen <= cdStart, 'invalid_zip', 'local-bounds');
    assertPack(u32(local) === LOCAL_SIG, 'invalid_zip', 'local-sig');
    assertPack(u16(local + 6) === flags, 'invalid_zip', 'local-flags');
    assertPack(u16(local + 8) === method, 'invalid_zip', 'local-method');
    assertPack(u32(local + 14) === crc, 'invalid_zip', 'local-crc');
    assertPack(u32(local + 18) === packed, 'invalid_zip', 'local-packed');
    assertPack(u32(local + 22) === size, 'invalid_zip', 'local-size');
    assertPack(u16(local + 26) === nameLen, 'invalid_zip', 'local-name-len');
    assertPack(u16(local + 28) === 0, 'unsafe_zip_entry', 'local-extra-field');

    const localPath = readAsciiSlice(bytes, local + 30, nameLen);
    assertPack(localPath === path, 'invalid_zip', 'name-mismatch');

    if (isDir) {
      assertPack(posixType !== 0x8000, 'unsafe_zip_entry', 'dir-mode-mismatch');
      assertPack(size === 0 && packed === 0, 'invalid_zip', 'dir-not-empty');
    } else {
      assertPack(posixType !== 0x4000, 'unsafe_zip_entry', 'file-mode-mismatch');
      assertPack(size > 0, 'invalid_zip', 'empty-entry');
      if (path === 'manifest.json') {
        assertPack(size <= MAX_PACK_MANIFEST_BYTES, 'too_large', 'manifest');
      } else {
        assertPack(size <= MAX_PACK_ASSET_BYTES, 'too_large', path);
        assetCount += 1;
        assertPack(assetCount <= MAX_PACK_ASSETS, 'too_many_assets', String(assetCount));
      }
      totalUncompressed += size;
      assertPack(totalUncompressed <= MAX_PACK_UNCOMPRESSED_BYTES, 'too_large', 'uncompressed');
    }

    files.set(path, { path, size, crc, isDir });
    offset += 46 + nameLen;
    local += 30 + nameLen + packed;
    assertPack(local <= cdStart, 'invalid_zip', 'local-overflow');
  }

  assertPack(offset === end && local === cdStart, 'invalid_zip', 'trailing-data');
  assertPack(files.has('manifest.json'), 'missing_manifest');
  assertPack(assetCount > 0, 'invalid_manifest', 'no-assets');

  return files;
}

/**
 * Inflate a single JSZip entry via internalStream while enforcing exact declared byte length,
 * cumulative uncompressed limit, and CRC32 checksum.
 */
function readZipEntryBounded(
  entry: JSZip.JSZipObject,
  expectedSize: number,
  expectedCrc: number,
  remainingTotal: number,
): Promise<Uint8Array> {
  const source = entry as JSZip.JSZipObject & {
    internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>;
  };
  return new Promise((resolve, reject) => {
    const out = new Uint8Array(expectedSize);
    let written = 0;
    let checksum = -1;
    let failed = false;

    const fail = (err: PackError) => {
      if (failed) return;
      failed = true;
      try {
        stream.pause();
      } catch {
        // Ignore pause errors on finished stream
      }
      reject(err);
    };

    const stream = source.internalStream('uint8array');
    stream
      .on('data', (chunk: Uint8Array) => {
        if (failed) return;
        const nextWritten = written + chunk.byteLength;
        if (nextWritten > remainingTotal) {
          fail(new PackError('too_large', 'uncompressed'));
          return;
        }
        if (nextWritten > expectedSize) {
          fail(new PackError('invalid_zip', 'size-overflow'));
          return;
        }
        out.set(chunk, written);
        for (let i = 0; i < chunk.byteLength; i += 1) {
          checksum = (checksum >>> 8) ^ ZIP_CRC_TABLE[(checksum ^ chunk[i]) & 255];
        }
        written = nextWritten;
      })
      .on('error', () => {
        fail(new PackError('invalid_zip', 'inflate-error'));
      })
      .on('end', () => {
        if (failed) return;
        const computedCrc = (~checksum) >>> 0;
        if (written !== expectedSize || computedCrc !== expectedCrc) {
          fail(new PackError('invalid_zip', 'crc-or-size-mismatch'));
          return;
        }
        resolve(out);
      })
      .resume();
  });
}

export async function extractVerifiedPackZip(
  buffer: ArrayBuffer,
): Promise<Map<string, Uint8Array>> {
  const directory = readPackZipDirectory(buffer);
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
  } catch {
    throw new PackError('invalid_zip', 'jszip-load');
  }

  const contents = new Map<string, Uint8Array>();
  let remainingTotal = MAX_PACK_UNCOMPRESSED_BYTES;

  for (const [path, meta] of directory) {
    if (meta.isDir) continue;
    const entry = zip.file(path);
    assertPack(entry && entry.unsafeOriginalName === path, 'invalid_zip', 'entry-mismatch');
    const data = await readZipEntryBounded(entry, meta.size, meta.crc, remainingTotal);
    remainingTotal -= data.byteLength;
    contents.set(path, data);
  }

  return contents;
}
