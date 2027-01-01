import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StudyWorkbenchDB, createDefaultSlotConfigs } from '../../../db/database';
import { clearThumbnailCache } from '../../../features/pdf-studio/services/pdfThumbnailCache';
import { collectParsedBundleFromDb } from '../../sync/syncSerializer';
import {
  MAX_PACK_MANIFEST_BYTES,
  MAX_PACK_ZIP_BYTES,
  PackError,
  commitPackImport,
  createBuiltinTemplateExportInput,
  createLocalPackAsset,
  createNotebookWithPackAssets,
  deletePackAsset,
  exportPackBlob,
  exportPackFromDbIds,
  formatCollisionName,
  inspectPackFile,
  listPackAssets,
  normalizeAssetName,
  readPackZipDirectory,
  sanitizeAndValidateSvg,
} from '../index';
import { setRuntimeLocale, type AppLocale } from '../../../i18n';

// Valid 1x1 transparent PNG (67 bytes)
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function base64ToUint8(b64: string): Uint8Array {
  const buf = Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
}

function makeTinyPngBlob(byteTag?: number): Blob {
  const png = base64ToUint8(TINY_PNG_BASE64);
  if (byteTag !== undefined) {
    // Keep valid PNG signature & IHDR dimensions while producing distinct bytes
    const copy = new Uint8Array(png.byteLength + 1);
    copy.set(png);
    copy[png.byteLength] = byteTag;
    return new Blob([copy.buffer], { type: 'image/png' });
  }
  return new Blob([png.slice().buffer], { type: 'image/png' });
}

function makeOversizedPngBytes(width: number, height: number): Uint8Array {
  const png = base64ToUint8(TINY_PNG_BASE64);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  // Recompute IHDR chunk CRC (type + 13-byte data = bytes [12..29)) so the header is structurally valid
  view.setUint32(29, crc32(png.subarray(12, 29)), false);
  return png;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  let c = value;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = -1;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    c = (c >>> 8) ^ CRC_TABLE[(c ^ bytes[i]) & 255];
  }
  return (~c) >>> 0;
}

interface RawZipSpec {
  path: string;
  data: Uint8Array;
  flags?: number;
  method?: number;
  extra?: Uint8Array;
  extAttr?: number;
  overrideCrc?: number;
  overrideSize?: number;
}

/**
 * Hand-craft a raw ZIP32 archive so tests can inject exact path traversals, duplicate names,
 * extra fields, symlinks, encrypted flags, and forged CRC/sizes without JSZip sanitizing them away.
 */
function buildRawZip(entries: RawZipSpec[], opts?: { zip64Sentinel?: boolean }): ArrayBuffer {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const e of entries) {
    const nameBytes = enc.encode(e.path);
    const extra = e.extra ?? new Uint8Array(0);
    const flags = e.flags ?? 0;
    const method = e.method ?? 0;
    const crc = e.overrideCrc ?? crc32(e.data);
    const size = e.overrideSize ?? e.data.byteLength;
    const packed = e.data.byteLength;

    const lh = new ArrayBuffer(30 + nameBytes.byteLength + extra.byteLength);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, packed, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, extra.byteLength, true);
    new Uint8Array(lh, 30).set(nameBytes);
    new Uint8Array(lh, 30 + nameBytes.byteLength).set(extra);

    localParts.push(new Uint8Array(lh), e.data);

    const cd = new ArrayBuffer(46 + nameBytes.byteLength + extra.byteLength);
    const cv = new DataView(cd);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 0x0314, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, packed, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, extra.byteLength, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint32(38, e.extAttr ?? 0, true);
    cv.setUint32(42, localOffset, true);
    new Uint8Array(cd, 46).set(nameBytes);
    new Uint8Array(cd, 46 + nameBytes.byteLength).set(extra);
    cdParts.push(new Uint8Array(cd));

    localOffset += lh.byteLength + e.data.byteLength;
  }

  const cdStart = localOffset;
  const cdSize = cdParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, opts?.zip64Sentinel ? 0xffff : entries.length, true);
  ev.setUint16(10, opts?.zip64Sentinel ? 0xffff : entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);

  const totalLen = cdStart + cdSize + 22;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  for (const p of cdParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  out.set(new Uint8Array(eocd), pos);
  return out.buffer;
}

describe('Folio .folio-pack 素材库与安全校验', () => {
  let testDb: StudyWorkbenchDB;

  beforeEach(async () => {
    testDb = new StudyWorkbenchDB(`folio-pack-test-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await testDb.open();
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('导出再读入混合素材包（ASCII 路径 + 保留中文原名 + 零额外字段）', async () => {
    const exported = await exportPackBlob({
      name: '我的学习素材包',
      author: 'Latescent.Tan',
      description: '包含内置模板、贴纸与封面',
      assets: [
        createBuiltinTemplateExportInput('cornell', '康奈尔经典纸'),
        {
          kind: 'elements',
          name: '星标贴纸.png',
          mime: 'image/png',
          blob: makeTinyPngBlob(),
        },
        {
          kind: 'cover',
          name: '薄荷封面.png',
          mime: 'image/png',
          blob: makeTinyPngBlob(1),
        },
      ],
    });

    expect(exported.fileName).toBe('我的学习素材包.folio-pack');
    expect(exported.manifest.type).toBe('mixed');
    expect(exported.assetCount).toBe(3);

    // 原始 ZIP32 目录校验通过（证明 JSZip 生成的 ASCII 路径无 extra field）
    const rawBuf = await exported.blob.arrayBuffer();
    const dir = readPackZipDirectory(rawBuf);
    expect(dir.has('manifest.json')).toBe(true);
    expect(dir.has('assets/template/item-001.json')).toBe(true);
    expect(dir.has('assets/elements/item-002.png')).toBe(true);
    expect(dir.has('assets/cover/item-003.png')).toBe(true);

    // 仅预览不写库（取消行为）
    const preview = await inspectPackFile(exported.blob, testDb);
    expect(preview.items).toHaveLength(3);
    expect(preview.items.map((i) => i.name)).toEqual([
      '康奈尔经典纸',
      '星标贴纸.png',
      '薄荷封面.png',
    ]);
    expect(await testDb.packAssets.count()).toBe(0);

    // 正式提交事务导入
    const result = await commitPackImport(preview, 'keep_both', testDb);
    expect(result.imported).toBe(3);
    expect(result.skipped).toBe(0);
    expect(result.renamed).toBe(0);
    expect(await testDb.packAssets.count()).toBe(3);

    // 校验素材可实际生成笔记本 PDF（封面仅第 1 页），且删除素材不损坏已生成文档
    const stored = await listPackAssets(undefined, testDb);
    const tpl = stored.find((a) => a.kind === 'template')!;
    const cover = stored.find((a) => a.kind === 'cover')!;
    expect(tpl.builtinTemplate).toBe('cornell');

    const nb = await createNotebookWithPackAssets({
      baseTemplate: 'lined',
      templateAsset: tpl,
      coverAsset: cover,
      initialPages: 2,
    });
    expect(nb.pageCount).toBe(3); // 1 封面 + 2 正文
    expect(nb.sectionLabels[0]).toBe('封面');
    expect(nb.effectiveTemplate).toBe('cornell');

    await deletePackAsset(cover.id, testDb);
    await deletePackAsset(tpl.id, testDb);
    expect(await testDb.packAssets.count()).toBe(1);

    const parsedPdf = await PDFDocument.load(await nb.blob.arrayBuffer());
    expect(parsedPdf.getPageCount()).toBe(3);
  });

  it('图像模板创建笔记本并支持无清单映射的单类包/混合子目录包', async () => {
    const pngBytes = base64ToUint8(TINY_PNG_BASE64);
    const enc = new TextEncoder();

    // 单类包省略 resources 数组，按 manifest.type 归类
    const singleBuf = buildRawZip([
      {
        path: 'manifest.json',
        data: enc.encode(
          JSON.stringify({
            format: 'folio-pack',
            version: 1,
            name: 'Paper Only',
            author: '',
            description: 'Simple single-kind pack',
            type: 'template',
          }),
        ),
      },
      { path: 'assets/soft-paper.png', data: pngBytes },
    ]);

    const singlePreview = await inspectPackFile(singleBuf, testDb);
    expect(singlePreview.items).toHaveLength(1);
    expect(singlePreview.items[0].kind).toBe('template');
    expect(singlePreview.items[0].name).toBe('soft-paper.png');
    await commitPackImport(singlePreview, 'keep_both', testDb);

    const [tplAsset] = await listPackAssets('template', testDb);
    const nb = await createNotebookWithPackAssets({
      baseTemplate: 'grid',
      templateAsset: tplAsset,
      initialPages: 2,
    });
    expect(nb.pageCount).toBe(2);
    const pdf = await PDFDocument.load(await nb.blob.arrayBuffer());
    expect(pdf.getPageCount()).toBe(2);

    // 混合包无 resources 数组，按子目录判断
    const mixedBuf = buildRawZip([
      {
        path: 'manifest.json',
        data: enc.encode(
          JSON.stringify({
            format: 'folio-pack',
            version: 1,
            name: 'Mixed Subdirs',
            author: 'Author',
            description: '',
            type: 'mixed',
          }),
        ),
      },
      { path: 'assets/elements/dot.png', data: pngBytes },
      { path: 'assets/cover/front.png', data: pngBytes },
    ]);
    const mixedPreview = await inspectPackFile(mixedBuf, testDb);
    expect(mixedPreview.items.map((i) => i.kind).sort()).toEqual(['cover', 'elements']);
  });

  it('规范化重名冲突（同包 + 库内），skip 与 keep_both 两策略及事务内重检', async () => {
    expect(normalizeAssetName('  My  Sticker.PNG ')).toBe('mysticker.png');
    expect(formatCollisionName('sticker.png', 2)).toBe('sticker (2).png');
    expect(formatCollisionName('grid', 3)).toBe('grid (3)');

    // 先写入本机一条记录
    const first = await createLocalPackAsset({
      kind: 'elements',
      name: 'Star.png',
      file: makeTinyPngBlob(),
      targetDb: testDb,
    });
    expect(first.renamed).toBe(false);

    // 构造一个包含库内大小写/空格重名 + 同包重名的素材包
    const exported = await exportPackBlob({
      name: 'Conflict Pack',
      assets: [
        { kind: 'elements', name: '  star .png ', mime: 'image/png', blob: makeTinyPngBlob() },
        { kind: 'elements', name: 'STAR.PNG', mime: 'image/png', blob: makeTinyPngBlob() },
        { kind: 'elements', name: 'Unique.png', mime: 'image/png', blob: makeTinyPngBlob() },
      ],
    });

    const preview = await inspectPackFile(exported.blob, testDb);
    expect(preview.items[0].conflict).toBe('db');
    expect(preview.items[1].conflict).toBe('pack');
    expect(preview.items[2].conflict).toBe('none');

    // 策略 1：skip — 原有 Star.png 不变，仅新增 Unique.png
    const skipRes = await commitPackImport(preview, 'skip', testDb);
    expect(skipRes.imported).toBe(1);
    expect(skipRes.skipped).toBe(2);
    expect(await testDb.packAssets.count()).toBe(2);

    // 策略 2：keep_both — 事务内重检防覆盖，包括在预览后才写入本机的新同名项
    const freshPack = await exportPackBlob({
      name: 'Fresh Conflict',
      assets: [{ kind: 'elements', name: 'Fresh.png', mime: 'image/png', blob: makeTinyPngBlob() }],
    });
    const stalePreview = await inspectPackFile(freshPack.blob, testDb);
    expect(stalePreview.items[0].conflict).toBe('none');
    await createLocalPackAsset({
      kind: 'elements',
      name: 'Fresh.png',
      file: makeTinyPngBlob(),
      targetDb: testDb,
    });
    const staleKeep = await commitPackImport(stalePreview, 'keep_both', testDb);
    expect(staleKeep.imported).toBe(1);
    expect(staleKeep.renamed).toBe(1);
    expect(staleKeep.assets[0].name).toBe('Fresh (2).png');

    // 对原 conflict pack 再执行 keep_both
    const preview2 = await inspectPackFile(exported.blob, testDb);
    const keepRes = await commitPackImport(preview2, 'keep_both', testDb);
    expect(keepRes.imported).toBe(3);
    expect(keepRes.renamed).toBe(3);

    const names = (await listPackAssets('elements', testDb)).map((a) => a.name).sort();
    expect(names).toEqual(
      [
        'Fresh (2).png',
        'Fresh.png',
        'STAR (3).PNG',
        'Star.png',
        'Unique (2).png',
        'Unique.png',
        'star (2).png',
      ].sort(),
    );
    // Verify original record ID is preserved (never overwritten via put)
    expect(await testDb.packAssets.get(first.asset.id)).toBeDefined();
  });

  it('独立隔离：缩略图清理与公共备份/快照均不包含 packAssets', async () => {
    await createLocalPackAsset({
      kind: 'elements',
      name: 'KeepMe.png',
      file: makeTinyPngBlob(),
      targetDb: testDb,
    });
    await testDb.slotConfigs.bulkPut(createDefaultSlotConfigs());
    await testDb.slotConfigs.update('vision', { apiKey: 'sk-FAKE-DO-NOT-EXPORT' });
    await testDb.notes.add({
      uuid: 'note-secret-1',
      title: 'Private Note',
      subject: 'Math',
      tags: [],
      contentMarkdown: 'SECRET_NOTE_CONTENT',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      syncStatus: 'local',
    });
    await testDb.pdfThumbnails.put({
      pageKey: 'doc::1',
      docUuid: 'doc',
      pageNumber: 1,
      source: 's',
      image: makeTinyPngBlob(),
      byteSize: 67,
      lastAccessedAt: Date.now(),
    });

    // 清理缩略图不影响 packAssets
    await clearThumbnailCache(testDb);
    expect(await testDb.pdfThumbnails.count()).toBe(0);
    expect(await testDb.packAssets.count()).toBe(1);

    // 公共备份包不含 packAssets
    const bundle = await collectParsedBundleFromDb({
      includeOriginalFiles: false,
      sourceKind: 'zip_backup',
      targetDb: testDb,
    });
    expect(Object.keys(bundle.data)).not.toContain('packAssets');

    // 重导出素材包绝不包含笔记、错题或 API Key
    const assets = await listPackAssets(undefined, testDb);
    const reExported = await exportPackFromDbIds({
      name: 'Clean Export',
      assetIds: [assets[0].id],
      builtinTemplates: [{ template: 'grid', name: 'Grid' }],
      targetDb: testDb,
    });
    const zip = await JSZip.loadAsync(await reExported.blob.arrayBuffer());
    const manifestText = await zip.file('manifest.json')!.async('string');
    expect(manifestText).not.toContain('sk-FAKE-DO-NOT-EXPORT');
    expect(manifestText).not.toContain('SECRET_NOTE_CONTENT');
    expect(manifestText).not.toContain('Private Note');
    expect(Object.keys(zip.files).sort()).toEqual([
      'assets/elements/item-001.png',
      'assets/template/item-002.json',
      'manifest.json',
    ]);
  });

  it('拒绝越界路径、额外字段、符号链接、加密、ZIP64、重名、坏 CRC 与伪造清单（零写入）', async () => {
    const enc = new TextEncoder();
    const png = base64ToUint8(TINY_PNG_BASE64);
    const validManifest = enc.encode(
      JSON.stringify({
        format: 'folio-pack',
        version: 1,
        name: 'Test',
        author: '',
        description: '',
        type: 'elements',
      }),
    );

    const expectReject = async (buf: ArrayBuffer, expectedCode?: PackError['code']) => {
      try {
        await inspectPackFile(buf, testDb);
        expect.fail('Expected inspectPackFile to reject');
      } catch (err) {
        expect(err).toBeInstanceOf(PackError);
        if (expectedCode) expect((err as PackError).code).toBe(expectedCode);
      }
      expect(await testDb.packAssets.count()).toBe(0);
    };

    // 1. Path traversal ../
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'assets/../evil.png', data: png },
      ]),
      'unsafe_path',
    );

    // 2. Backslash
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'assets\\evil.png', data: png },
      ]),
      'unsafe_path',
    );

    // 3. Drive letter
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'C:/evil.png', data: png },
      ]),
      'unsafe_path',
    );

    // 4. Case-insensitive duplicate path
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'assets/a.png', data: png },
        { path: 'assets/A.png', data: png },
      ]),
      'duplicate_entry',
    );

    // 5. Extra field
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'assets/a.png', data: png, extra: new Uint8Array([0x55, 0x54, 0x01, 0x00]) },
      ]),
      'unsafe_zip_entry',
    );

    // 6. POSIX symlink
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'assets/a.png', data: png, extAttr: 0xa1ff0000 },
      ]),
      'unsafe_zip_entry',
    );

    // 7. Encrypted entry
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'assets/a.png', data: png, flags: 1 },
      ]),
      'unsupported_zip_feature',
    );

    // 8. ZIP64 sentinel
    await expectReject(
      buildRawZip(
        [
          { path: 'manifest.json', data: validManifest },
          { path: 'assets/a.png', data: png },
        ],
        { zip64Sentinel: true },
      ),
      'unsupported_zip_feature',
    );

    // 9. Bad CRC32
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'assets/a.png', data: png, overrideCrc: 0xdeadbeef },
      ]),
      'invalid_zip',
    );

    // 10. Forged declared size mismatch
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'assets/a.png', data: png, overrideSize: png.byteLength + 10 },
      ]),
      'invalid_zip',
    );

    // 11. Extra disallowed file outside assets/
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'assets/a.png', data: png },
        { path: 'notes/secret.txt', data: enc.encode('hi') },
      ]),
      'unsafe_path',
    );

    // 12. Prototype pollution in manifest.json
    await expectReject(
      buildRawZip([
        {
          path: 'manifest.json',
          data: enc.encode(
            '{"format":"folio-pack","version":1,"name":"X","author":"","description":"","type":"elements","__proto__":{"polluted":true}}',
          ),
        },
        { path: 'assets/a.png', data: png },
      ]),
      'prototype_pollution',
    );

    // 13. Oversized manifest > 64 KiB
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: new Uint8Array(MAX_PACK_MANIFEST_BYTES + 10) },
        { path: 'assets/a.png', data: png },
      ]),
      'too_large',
    );

    // 14. Mixed pack without subdirs (ambiguous kind)
    await expectReject(
      buildRawZip([
        {
          path: 'manifest.json',
          data: enc.encode(
            JSON.stringify({
              format: 'folio-pack',
              version: 1,
              name: 'Mixed',
              author: '',
              description: '',
              type: 'mixed',
            }),
          ),
        },
        { path: 'assets/ambiguous.png', data: png },
      ]),
      'ambiguous_kind',
    );

    // 15. Spoofed PNG signature
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'assets/fake.png', data: enc.encode('<script>alert(1)</script>') },
      ]),
      'invalid_signature',
    );

    // 16. Oversized image dimensions in PNG header
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        { path: 'assets/huge.png', data: makeOversizedPngBytes(5000, 5000) },
      ]),
      'image_too_large',
    );

    // 17. Invalid JSON template (disallowed field / executable text)
    await expectReject(
      buildRawZip([
        {
          path: 'manifest.json',
          data: enc.encode(
            JSON.stringify({
              format: 'folio-pack',
              version: 1,
              name: 'BadTpl',
              author: '',
              description: '',
              type: 'template',
            }),
          ),
        },
        { path: 'assets/bad.json', data: enc.encode('{"template":"grid","script":"x"}') },
      ]),
      'invalid_json_template',
    );

    // 18. Unsafe SVG with script / DOCTYPE (and without DOMParser fails safely)
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        {
          path: 'assets/evil.svg',
          data: enc.encode('<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
        },
      ]),
      'unsafe_svg',
    );

    // 19. Clean SVG fails safely when DOMParser is unavailable in Node test runtime
    await expectReject(
      buildRawZip([
        { path: 'manifest.json', data: validManifest },
        {
          path: 'assets/shape.svg',
          data: enc.encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'),
        },
      ]),
      'svg_requires_dom',
    );
  });

  it('拒绝仅 26 字节残缺 PNG / 截断 JPEG / 截断 GIF / 截断 WEBP / 坏 CRC PNG，并放行真实最小合法位图', async () => {
    const png = base64ToUint8(TINY_PNG_BASE64);
    // Real minimal valid GIF89a 1x1
    const validGif = base64ToUint8('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7');
    // Real minimal valid WEBP (VP8L 1x1)
    const validWebp = base64ToUint8('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==');
    // Real minimal valid JPEG 1x1 (contains SOI + SOF0 + SOS + EOI)
    const validJpeg = base64ToUint8(
      '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
    );

    const enc = new TextEncoder();
    const manifest = enc.encode(
      JSON.stringify({
        format: 'folio-pack',
        version: 1,
        name: 'Raster Check',
        author: '',
        description: '',
        type: 'elements',
      }),
    );

    // 1. All valid real minimal fixtures pass inspectPackFile
    const validPack = buildRawZip([
      { path: 'manifest.json', data: manifest },
      { path: 'assets/a.png', data: png },
      { path: 'assets/b.gif', data: validGif },
      { path: 'assets/c.webp', data: validWebp },
      { path: 'assets/d.jpg', data: validJpeg },
    ]);
    const okPreview = await inspectPackFile(validPack, testDb);
    expect(okPreview.items).toHaveLength(4);

    // 2. Truncated 26-byte PNG rejected in inspect, createLocal, and export
    const truncPng = png.slice(0, 26);
    await expect(
      inspectPackFile(
        buildRawZip([
          { path: 'manifest.json', data: manifest },
          { path: 'assets/trunc.png', data: truncPng },
        ]),
        testDb,
      ),
    ).rejects.toMatchObject({ code: 'invalid_signature' });
    await expect(
      createLocalPackAsset({
        kind: 'elements',
        name: 'trunc.png',
        file: new Blob([truncPng.buffer], { type: 'image/png' }),
        targetDb: testDb,
      }),
    ).rejects.toMatchObject({ code: 'invalid_signature' });
    await expect(
      exportPackBlob({
        name: 'Bad Export',
        assets: [
          {
            kind: 'elements',
            name: 'trunc.png',
            mime: 'image/png',
            blob: new Blob([truncPng.buffer], { type: 'image/png' }),
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'invalid_signature' });

    // 3. Corrupted PNG chunk CRC rejected
    const badCrcPng = png.slice();
    badCrcPng[badCrcPng.byteLength - 13] ^= 0x01;
    await expect(
      createLocalPackAsset({
        kind: 'elements',
        name: 'badcrc.png',
        file: new Blob([badCrcPng.buffer], { type: 'image/png' }),
        targetDb: testDb,
      }),
    ).rejects.toMatchObject({ code: 'invalid_signature' });

    // 4. Truncated JPEG / GIF / WEBP rejected
    for (const [name, mime, bytes] of [
      ['t.jpg', 'image/jpeg', validJpeg.slice(0, 24)],
      ['t.gif', 'image/gif', validGif.slice(0, 14)],
      ['t.webp', 'image/webp', validWebp.slice(0, 26)],
    ] as const) {
      await expect(
        createLocalPackAsset({
          kind: 'elements',
          name,
          file: new Blob([bytes.buffer], { type: mime }),
          targetDb: testDb,
        }),
      ).rejects.toMatchObject({ code: 'invalid_signature' });
    }

    // 5. Oversized input rejected BEFORE calling arrayBuffer()
    let readCalled = false;
    const hugeFakeBlob = {
      size: MAX_PACK_ZIP_BYTES + 1,
      arrayBuffer: async () => {
        readCalled = true;
        return new ArrayBuffer(0);
      },
    } as unknown as Blob;
    Object.setPrototypeOf(hugeFakeBlob, Blob.prototype);
    await expect(inspectPackFile(hugeFakeBlob, testDb)).rejects.toMatchObject({
      code: 'too_large',
    });
    expect(readCalled).toBe(false);
    expect(await testDb.packAssets.count()).toBe(0);
  });

  it('允许根节点精确标准 xmlns 的静态 SVG 往返，同时继续拒绝嵌套/异常命名空间/脚本/外链/事件', async () => {
    // Minimal stub DOMParser covering the exact static SVG & attack vectors in Node tests
    type MockAttr = { name: string; value: string; prefix: string | null };
    type MockNode = {
      nodeType: number;
      localName: string;
      prefix: string | null;
      namespaceURI: string | null;
      attributes: MockAttr[];
      childNodes: MockNode[];
      textContent: string;
      getAttribute: (name: string) => string | null;
    };
    const makeEl = (
      tag: string,
      attrs: Array<[string, string]>,
      children: MockNode[] = [],
      ns: string | null = 'http://www.w3.org/2000/svg',
    ): MockNode => ({
      nodeType: 1,
      localName: tag,
      prefix: null,
      namespaceURI: ns,
      attributes: attrs.map(([name, value]) => ({
        name,
        value,
        prefix: name.includes(':') ? name.split(':')[0] : null,
      })),
      childNodes: children,
      textContent: '',
      getAttribute: (n) => attrs.find(([k]) => k === n)?.[1] ?? null,
    });

    const origDOMParser = (globalThis as { DOMParser?: unknown }).DOMParser;
    (globalThis as { DOMParser?: unknown }).DOMParser = class {
      parseFromString(src: string) {
        const root =
          src.includes('evil-ns')
            ? makeEl('svg', [['xmlns', 'http://evil.example/svg'], ['width', '100'], ['height', '100']])
            : src.includes('nested-ns')
              ? makeEl(
                  'svg',
                  [['xmlns', 'http://www.w3.org/2000/svg'], ['width', '100'], ['height', '100']],
                  [makeEl('circle', [['xmlns', 'http://www.w3.org/2000/svg'], ['cx', '50'], ['cy', '50'], ['r', '10']])],
                )
              : src.includes('onclick')
                ? makeEl('svg', [['xmlns', 'http://www.w3.org/2000/svg'], ['width', '100'], ['height', '100'], ['onclick', 'alert(1)']])
                : src.includes('https://evil.example')
                  ? makeEl('svg', [['xmlns', 'http://www.w3.org/2000/svg'], ['width', '100'], ['height', '100']], [
                      makeEl('circle', [['fill', 'url(https://evil.example/x)'], ['cx', '50'], ['cy', '50'], ['r', '10']]),
                    ])
                  : makeEl(
                      'svg',
                      [
                        ['xmlns', 'http://www.w3.org/2000/svg'],
                        ['width', '100'],
                        ['height', '100'],
                        ['viewBox', '0 0 100 100'],
                      ],
                      [makeEl('circle', [['cx', '50'], ['cy', '50'], ['r', '38'], ['fill', '#00aaaa']])],
                    );
        return {
          documentElement: root,
          childNodes: [root],
          getElementsByTagName: () => [],
        };
      }
    };

    try {
      const enc = new TextEncoder();
      const goodSvg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><circle cx="50" cy="50" r="38" fill="#00aaaa"/></svg>';
      const clean = sanitizeAndValidateSvg(enc.encode(goodSvg));
      const cleanText = new TextDecoder().decode(clean.bytes);
      expect(cleanText).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(clean.width).toBe(100);
      expect(clean.height).toBe(100);

      // Export -> re-import round-trip works
      const exported = await exportPackBlob({
        name: 'SVG Pack',
        assets: [
          {
            kind: 'elements',
            name: 'teal-circle.svg',
            mime: 'image/svg+xml',
            blob: new Blob([enc.encode(goodSvg).buffer], { type: 'image/svg+xml' }),
          },
        ],
      });
      const preview = await inspectPackFile(exported.blob, testDb);
      expect(preview.items).toHaveLength(1);
      expect(preview.items[0].mime).toBe('image/svg+xml');

      // Attack vectors remain rejected
      for (const bad of [
        '<svg evil-ns/>',
        '<svg nested-ns/>',
        '<svg onclick="alert(1)"/>',
        '<svg href="https://evil.example"/>',
      ]) {
        expect(() => sanitizeAndValidateSvg(enc.encode(bad))).toThrow(PackError);
      }
    } finally {
      if (origDOMParser === undefined) {
        delete (globalThis as { DOMParser?: unknown }).DOMParser;
      } else {
        (globalThis as { DOMParser?: unknown }).DOMParser = origDOMParser;
      }
    }
  });

  it('rasterize 封面与页码标签遵循五语词典且外语零汉字', async () => {
    const coverBlob = makeTinyPngBlob();
    for (const loc of ['zh-CN', 'zh-TW', 'en', 'fr', 'ru'] as AppLocale[]) {
      setRuntimeLocale(loc);
      const nb = await createNotebookWithPackAssets({
        baseTemplate: 'grid',
        coverAsset: {
          id: `c-${loc}`,
          kind: 'cover',
          name: 'Cover',
          normalizedName: 'cover',
          mime: 'image/png',
          blob: coverBlob,
          createdAt: 1,
          width: 1,
          height: 1,
        },
        initialPages: 2,
      });
      expect(nb.sectionLabels).toHaveLength(3);
      if (loc === 'en' || loc === 'fr' || loc === 'ru') {
        for (const label of nb.sectionLabels) {
          expect(/[\u4e00-\u9fff]/.test(label), `${loc}: ${label}`).toBe(false);
        }
      }
    }
    setRuntimeLocale('zh-CN');
  });
});
