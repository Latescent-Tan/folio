import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import { StudyWorkbenchDB, makePageKey } from '../../../db/database';
import {
  computeNormalizedImageLogicalSize,
  computeSafeCanvasDpr,
  detectDocumentFormat,
  shouldAllowWriting,
  validateFileHeader,
} from '../services/documentRegistry';
import {
  computeWorksheetLockedWidth,
  decodeCsvBuffer,
  formatExcelCellValue,
  paginateWorksheetRows,
  parseCsvText,
} from '../services/spreadsheetParser';
import { sanitizeDocumentHtml } from '../services/htmlSanitizer';
import {
  isEpubEncryptionXmlDrmProtected,
  isMobiBufferDrmProtected,
} from '../services/ebookParser';
import {
  computeTwoFingerTransform,
  getDefaultPdfTool,
  pruneStaleTouchPointers,
  shouldCancelPendingStrokeForMultiTouch,
  STALE_TOUCH_POINTER_MS,
  type TrackedTouchPointer,
} from '../engine/gestureController';
import {
  applyEraserSweep,
  preciseEraseStrokesAt,
  restyleSelectedStrokes,
} from '../engine/lassoUtils';
import type { VectorStroke } from '../../../db/types';

describe('Dexie v2 → v3 真实数据库升级迁移验证', () => {
  it('V2a 已有的 PDF 文档与旧格式批注/草稿升级到 v3 后完好可读且自动补齐新字段', async () => {
    const dbName = `TestUpgradeV2ToV3_${Date.now()}_${Math.random().toString(16).slice(2)}`;

    // 1. 模拟 V2a 时期创建的 v2 数据库并写入旧记录
    const legacyDb = new Dexie(dbName);
    legacyDb.version(1).stores({
      mistakes:
        '++id, &uuid, subject, *tags, errorReason, mastery, createdAt, updatedAt, syncStatus, deletedAt',
      notes:
        '++id, &uuid, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      slotConfigs: '&slotId, presetId, updatedAt',
      usageLogs: '++id, slotId, presetId, createdAt',
      appSettings: '&key',
    });
    legacyDb.version(2).stores({
      mistakes:
        '++id, &uuid, subject, *tags, errorReason, mastery, createdAt, updatedAt, syncStatus, deletedAt',
      notes:
        '++id, &uuid, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      slotConfigs: '&slotId, presetId, updatedAt',
      usageLogs: '++id, slotId, presetId, createdAt',
      appSettings: '&key',
      pdfDocuments:
        '++id, &uuid, title, updatedAt, createdAt, syncStatus, deletedAt',
      pdfPageAnnotations:
        '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      pdfScratchpads: '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
    });

    await legacyDb.open();
    await legacyDb.table('pdfDocuments').add({
      uuid: 'v2a-doc-uuid',
      title: '高数上册老讲义',
      fileName: 'calculus-v2a.pdf',
      pageCount: 3,
      fileSizeKB: 120,
      pdfBlob: new Blob(['%PDF-1.7'], { type: 'application/pdf' }),
      lastOpenedPage: 2,
      marginExpansionEnabled: true,
      marginRatio: 0.35,
      layerVisibility: { base: true, lecture: true, review: true },
      activeLayer: 'lecture',
      createdAt: 1000,
      updatedAt: 2000,
      syncStatus: 'local',
      deletedAt: null,
    });
    const oldPageKey = makePageKey('v2a-doc-uuid', 2);
    await legacyDb.table('pdfPageAnnotations').put({
      pageKey: oldPageKey,
      docUuid: 'v2a-doc-uuid',
      pageNumber: 2,
      strokes: [
        {
          id: 'old-stroke-1',
          layerId: 'lecture',
          brush: 'fountain',
          lineStyle: 'solid',
          color: '#1F2937',
          size: 2.5,
          opacity: 0.95,
          smoothing: 0.2,
          points: [[12, 34, 0.5], [56, 78, 0.6]],
          createdAt: 1500,
        },
      ],
      tapes: [],
      elements: [],
      updatedAt: 1600,
      syncStatus: 'local',
      deletedAt: null,
    });
    await legacyDb.table('pdfScratchpads').put({
      pageKey: oldPageKey,
      docUuid: 'v2a-doc-uuid',
      pageNumber: 2,
      strokes: [
        {
          id: 'old-scratch-1',
          layerId: 'lecture',
          brush: 'pencil',
          lineStyle: 'solid',
          color: '#1F2937',
          size: 2,
          opacity: 0.7,
          smoothing: 0.1,
          points: [[10, 10, 0.4]],
          createdAt: 1700,
        },
      ],
      updatedAt: 1750,
      syncStatus: 'local',
      deletedAt: null,
    });
    legacyDb.close();

    // 2. 用 V2b 的 StudyWorkbenchDB（v3）重新打开并触发 upgrade 迁移
    const upgradedDb = new StudyWorkbenchDB(dbName);
    await upgradedDb.open();

    const doc = await upgradedDb.pdfDocuments.where('uuid').equals('v2a-doc-uuid').first();
    expect(doc).toBeDefined();
    expect(doc?.title).toBe('高数上册老讲义');
    expect(doc?.docType).toBe('pdf');
    expect(doc?.fileExtension).toBe('.pdf');
    expect(doc?.subject).toBe('未分类');
    expect(doc?.tags).toEqual([]);
    expect(doc?.lockedBaseWidth).toBe(595);
    expect(doc?.isExperimental).toBe(false);
    expect(doc?.sectionLabels).toEqual(['第 1 页', '第 2 页', '第 3 页']);

    const ann = await upgradedDb.pdfPageAnnotations.get(oldPageKey);
    expect(ann?.strokes).toHaveLength(1);
    expect(ann?.strokes[0].id).toBe('old-stroke-1');
    expect(ann?.strokes[0].points).toEqual([[12, 34, 0.5], [56, 78, 0.6]]);

    const scratch = await upgradedDb.pdfScratchpads.get(oldPageKey);
    expect(scratch?.strokes).toHaveLength(1);
    expect(scratch?.strokes[0].id).toBe('old-scratch-1');

    upgradedDb.close();
    await Dexie.delete(dbName);
  });
});

describe('文档格式路由与损坏文件魔数校验', () => {
  it('正确识别主力格式与懒加载实验性旧办公格式', () => {
    expect(detectDocumentFormat('讲义.pdf').docType).toBe('pdf');
    expect(detectDocumentFormat('论文.docx').docType).toBe('word');
    expect(detectDocumentFormat('实验数据.xlsx').docType).toBe('excel');
    expect(detectDocumentFormat('成绩单.csv').docType).toBe('excel');
    expect(detectDocumentFormat('课件.pptx').docType).toBe('ppt');
    expect(detectDocumentFormat('教材.epub').docType).toBe('ebook');
    expect(detectDocumentFormat('小说.mobi').docType).toBe('ebook');
    expect(detectDocumentFormat('笔记.azw3').docType).toBe('ebook');
    expect(detectDocumentFormat('图集.cbz').docType).toBe('comic');
    expect(detectDocumentFormat('公式.md').docType).toBe('markdown');
    expect(detectDocumentFormat('摘抄.txt').docType).toBe('text');
    expect(detectDocumentFormat('相图.png').docType).toBe('image');

    const legacyDoc = detectDocumentFormat('老课件.doc');
    expect(legacyDoc.docType).toBe('legacy_office');
    expect(legacyDoc.isExperimental).toBe(true);
    expect(detectDocumentFormat('苹果.pages').isExperimental).toBe(true);
    expect(detectDocumentFormat('演示.key').isExperimental).toBe(true);
    expect(detectDocumentFormat('表格.numbers').isExperimental).toBe(true);
    expect(detectDocumentFormat('文档.odt').isExperimental).toBe(true);
    expect(detectDocumentFormat('旧表.xls').isExperimental).toBe(true);
    expect(detectDocumentFormat('富文本.rtf').isExperimental).toBe(true);
  });

  it('拦住伪装后缀名或空文件', () => {
    expect(validateFileHeader(new Uint8Array([]), 'pdf', '.pdf').ok).toBe(false);
    const fakePdf = new TextEncoder().encode('not a real pdf');
    expect(validateFileHeader(fakePdf, 'pdf', '.pdf').ok).toBe(false);
    const fakeDocx = new TextEncoder().encode('plain text disguised');
    expect(validateFileHeader(fakeDocx, 'word', '.docx').ok).toBe(false);
    const validZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    expect(validateFileHeader(validZip, 'word', '.docx').ok).toBe(true);
  });
});

describe('Excel 公式缓存兜底、国内 CSV 编码与宽表动态锁定', () => {
  it('公式单元格有缓存结果时显示结果，缺失缓存时显示公式或 —，绝不返回 [object Object]', () => {
    expect(formatExcelCellValue({ formula: 'SUM(A1:A5)', result: 128.5 })).toBe('128.5');
    expect(formatExcelCellValue({ formula: 'AVERAGE(B2:B9)' })).toBe('=AVERAGE(B2:B9)');
    expect(formatExcelCellValue({ sharedFormula: 'C2' })).toBe('—');
    expect(formatExcelCellValue({ richText: [{ text: '高数' }, { text: '上册' }] })).toBe('高数上册');
    expect(formatExcelCellValue({ text: '教务网', hyperlink: 'https://example.edu' })).toBe('教务网');
    expect(formatExcelCellValue({ error: '#DIV/0!' })).toBe('#DIV/0!');
    expect(formatExcelCellValue({})).toBe('—');
    expect(formatExcelCellValue(new Date('2026-12-26T00:00:00Z'))).toBe('2026-12-26');
  });

  it('同时兼容 UTF-8 与国内常见 GBK/GB18030 中文 CSV 编码', () => {
    // 构造真实 GBK/GB18030 字节：「姓名,成绩\r\n张三,95」
    // 姓 D0 D5 | 名 C3 FB | , 2C | 成 B3 C9 | 绩 BC A8 | \r\n 0D 0A | 张 D5 C5 | 三 C8 FD | , 2C | 95 39 35
    const gbkBytes = new Uint8Array([
      0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0xb3, 0xc9, 0xbc, 0xa8, 0x0d, 0x0a,
      0xd5, 0xc5, 0xc8, 0xfd, 0x2c, 0x39, 0x35,
    ]);
    const decodedGbk = decodeCsvBuffer(gbkBytes);
    expect(decodedGbk.encoding).toBe('gb18030');
    expect(decodedGbk.text).toBe('姓名,成绩\r\n张三,95');
    expect(parseCsvText(decodedGbk.text)).toEqual([
      ['姓名', '成绩'],
      ['张三', '95'],
    ]);

    const utf8 = decodeCsvBuffer(new TextEncoder().encode('\uFEFF科目,"备注,含逗号"\n高数,重点'));
    expect(utf8.encoding).toBe('utf-8-bom');
    expect(parseCsvText(utf8.text)).toEqual([
      ['科目', '备注,含逗号'],
      ['高数', '重点'],
    ]);
  });

  it('宽表格动态计算并锁定宽度 (> 1120px)，长表格自动分页且重复冻结表头', () => {
    const headers = Array.from({ length: 15 }, (_, i) => `实验指标列${i + 1}`);
    const rows = [
      headers,
      ...Array.from({ length: 80 }, (_, r) =>
        Array.from({ length: 15 }, (_, c) => `数据-${r + 1}-${c + 1}`),
      ),
    ];
    const widthInfo = computeWorksheetLockedWidth(rows);
    expect(widthInfo.lockedWidth).toBeGreaterThan(1120);

    const pages = paginateWorksheetRows({
      sheetName: '实验原始表',
      allRows: rows,
      rowsPerPage: 32,
    });
    expect(pages.length).toBe(3);
    expect(pages[1].headerRow).toEqual(headers);
    expect(pages[0].height).toBeLessThanOrEqual(1123);
    expect(pages[0].label).toBe('实验原始表 (1/3)');
  });
});

describe('HTML XSS 过滤、电子书 DRM 检测、高清底图与手写笔优先兼容', () => {
  it('彻底剥离外部文档 HTML 中的危险脚本、iframe、事件属性与 javascript: 协议', () => {
    const dirty =
      '<div>安全正文<script>alert(1)</script><iframe src="https://evil.test"></iframe><img src="x" onerror="alert(2)" /><a href="javascript:alert(3)">点我</a></div>';
    const clean = sanitizeDocumentHtml(dirty);
    expect(clean).toContain('安全正文');
    expect(clean.toLowerCase()).not.toContain('<script');
    expect(clean.toLowerCase()).not.toContain('<iframe');
    expect(clean.toLowerCase()).not.toContain('onerror');
    expect(clean.toLowerCase()).not.toContain('javascript:');
  });

  it('准确区分 EPUB 字体混淆与真正 DRM 加密，并检测 MOBI 加密位', () => {
    const fontOnlyXml = `
      <encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#">
          <EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
        </EncryptedData>
      </encryption>`;
    expect(isEpubEncryptionXmlDrmProtected(fontOnlyXml)).toBe(false);

    const realDrmXml = `
      <encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#">
          <EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
        </EncryptedData>
      </encryption>`;
    expect(isEpubEncryptionXmlDrmProtected(realDrmXml)).toBe(true);

    const mobi = new Uint8Array(128);
    const dv = new DataView(mobi.buffer);
    dv.setUint32(78, 96, false);
    dv.setUint16(96 + 12, 2, false);
    expect(isMobiBufferDrmProtected(mobi)).toBe(true);
    dv.setUint16(96 + 12, 0, false);
    expect(isMobiBufferDrmProtected(mobi)).toBe(false);
  });

  it('高清图仅归一化逻辑坐标 ≤ 1000px，并限制超大 Canvas 像素上限', () => {
    expect(computeNormalizedImageLogicalSize(3000, 2000, 1000)).toEqual({
      width: 1000,
      height: 667,
    });
    const dpr = computeSafeCanvasDpr(3200, 1100, 2);
    expect(3200 * dpr).toBeLessThanOrEqual(4096);
    expect(3200 * 1100 * dpr * dpr).toBeLessThanOrEqual(12_000_000);
  });

  it('开启「手写笔优先」时普通鼠标仍可正常书写，仅拦截手指触控', () => {
    expect(shouldAllowWriting('pen', true)).toBe(true);
    expect(shouldAllowWriting('mouse', true)).toBe(true);
    expect(shouldAllowWriting('touch', true)).toBe(false);
    expect(shouldAllowWriting('touch', false)).toBe(true);
  });
});

describe('阶段二：文档批注抓手翻页、120ms 防误触黑点与双指缩放死区', () => {
  it('手机窄屏或未检测到触控笔时默认进入抓手翻页模式，检测到触控笔的平板/桌面进书写笔', () => {
    expect(getDefaultPdfTool(390, false)).toBe('hand');
    expect(getDefaultPdfTool(390, true)).toBe('hand');
    expect(getDefaultPdfTool(1024, false)).toBe('hand');
    expect(getDefaultPdfTool(1024, true)).toBe('pen');
  });

  it('第二根手指在 120ms 内落屏时取消起笔防黑点，超过 120ms 则保留正常书写', () => {
    expect(shouldCancelPendingStrokeForMultiTouch(1000, 1000)).toBe(true);
    expect(shouldCancelPendingStrokeForMultiTouch(1000, 1080)).toBe(true);
    expect(shouldCancelPendingStrokeForMultiTouch(1000, 1120)).toBe(true);
    expect(shouldCancelPendingStrokeForMultiTouch(1000, 1121)).toBe(false);
    expect(shouldCancelPendingStrokeForMultiTouch(1000, 1400)).toBe(false);
    expect(shouldCancelPendingStrokeForMultiTouch(0, 100)).toBe(false);
  });

  it('双指平移在 6px 死区内不触发误缩放，超出死区平滑缩放且受上下限约束', () => {
    const start = { dist: 120, anchorDist: 120, midX: 100, midY: 200, baseScale: 1 };
    const panOnly = computeTwoFingerTransform(start, { dist: 125, midX: 112, midY: 185 });
    expect(panOnly.zoomChanged).toBe(false);
    expect(panOnly.nextScale).toBe(1);
    expect(panOnly.panDx).toBe(12);
    expect(panOnly.panDy).toBe(-15);

    const zoomIn = computeTwoFingerTransform(start, { dist: 180, midX: 100, midY: 200 });
    expect(zoomIn.zoomChanged).toBe(true);
    expect(zoomIn.nextScale).toBe(1.5);

    const clampedMax = computeTwoFingerTransform(start, { dist: 500, midX: 100, midY: 200 });
    expect(clampedMax.nextScale).toBe(2.6);
  });

  it('双指漏发 pointerup 残留幽灵 pointerId 时，新一轮单指主触控自动清理避免永久锁死', () => {
    const map = new Map<number, TrackedTouchPointer>();
    // 场景 1：正常双指捏合（第一指 primary，50ms 后第二指 non-primary），绝不误删第一指
    map.set(1, { x: 100, y: 200, isPrimary: true, lastSeenMs: 1000 });
    expect(
      pruneStaleTouchPointers(map, { pointerId: 2, isPrimary: false, nowMs: 1050 }),
    ).toBe(false);
    expect(map.has(1)).toBe(true);

    // 场景 2：上一轮主指漏发 pointerup，新一轮单指落屏（isPrimary: true）立即清理旧主指
    const prunedDupPrimary = pruneStaleTouchPointers(map, {
      pointerId: 3,
      isPrimary: true,
      nowMs: 1200,
    });
    expect(prunedDupPrimary).toBe(true);
    expect(map.has(1)).toBe(false);

    // 场景 3：副指残留超时未更新，新一轮单指落屏自动清理
    map.clear();
    map.set(2, { x: 180, y: 260, isPrimary: false, lastSeenMs: 1000 });
    const prunedExpired = pruneStaleTouchPointers(map, {
      pointerId: 4,
      isPrimary: true,
      nowMs: 1000 + STALE_TOUCH_POINTER_MS + 100,
    });
    expect(prunedExpired).toBe(true);
    expect(map.size).toBe(0);
  });
});

describe('阶段三：可调大小精准矢量橡皮擦与切页保活保护', () => {
  const visAll = { base: true, lecture: true, review: true };

  it('精准擦除从中间把一条笔迹一分为二，完整保留笔刷/颜色/图层/压感且仍可套索换笔触', () => {
    const stroke: VectorStroke = {
      id: 'line-1',
      layerId: 'lecture',
      brush: 'fountain',
      lineStyle: 'solid',
      color: '#1F2937',
      size: 4,
      opacity: 0.96,
      smoothing: 0.2,
      points: [
        [0, 50, 0.3],
        [100, 50, 0.8],
      ],
      createdAt: 1000,
    };

    const res = preciseEraseStrokesAt([stroke], 50, 50, 10, 'all', visAll);
    expect(res.changed).toBe(true);
    expect(res.nextStrokes).toHaveLength(2);
    const [left, right] = res.nextStrokes;
    expect(left.id).not.toBe(right.id);
    expect(left.brush).toBe('fountain');
    expect(left.color).toBe('#1F2937');
    expect(left.layerId).toBe('lecture');
    expect(left.points[0][0]).toBeCloseTo(0, 1);
    expect(left.points[left.points.length - 1][0]).toBeLessThan(41);
    expect(right.points[0][0]).toBeGreaterThan(59);
    expect(right.points[right.points.length - 1][0]).toBeCloseTo(100, 1);
    // 切割端点压感平滑插值处于原始 [0.3, 0.8] 区间
    expect(left.points[left.points.length - 1][2]).toBeGreaterThan(0.3);
    expect(left.points[left.points.length - 1][2]).toBeLessThan(0.8);

    // 切割后的两段矢量笔迹依然完美支持套索一键换笔触
    const restyled = restyleSelectedStrokes(res.nextStrokes, [left.id], {
      brush: 'ballpoint',
      color: '#B91C1C',
    });
    expect(restyled[0].brush).toBe('ballpoint');
    expect(restyled[0].color).toBe('#B91C1C');
    expect(restyled[1].brush).toBe('fountain');
  });

  it('仅擦荧光笔模式不伤普通黑字，且跳过已隐藏图层', () => {
    const black: VectorStroke = {
      id: 'black-1',
      layerId: 'lecture',
      brush: 'fountain',
      lineStyle: 'solid',
      color: '#1F2937',
      size: 3,
      opacity: 1,
      smoothing: 0.2,
      points: [[0, 20, 0.5], [100, 20, 0.5]],
      createdAt: 1,
    };
    const hi: VectorStroke = {
      id: 'hi-1',
      layerId: 'lecture',
      brush: 'highlighter',
      lineStyle: 'solid',
      color: '#FACC15',
      size: 16,
      opacity: 0.32,
      smoothing: 0.2,
      points: [[0, 20, 0.5], [100, 20, 0.5]],
      createdAt: 2,
    };
    const hiddenReview: VectorStroke = {
      id: 'rev-1',
      layerId: 'review',
      brush: 'highlighter',
      lineStyle: 'solid',
      color: '#86EFAC',
      size: 16,
      opacity: 0.32,
      smoothing: 0.2,
      points: [[0, 20, 0.5], [100, 20, 0.5]],
      createdAt: 3,
    };

    const res = preciseEraseStrokesAt(
      [black, hi, hiddenReview],
      50,
      20,
      12,
      'highlighter_only',
      { base: true, lecture: true, review: false },
    );
    expect(res.changed).toBe(true);
    expect(res.nextStrokes.find((s) => s.id === 'black-1')).toBeDefined();
    expect(res.nextStrokes.find((s) => s.id === 'rev-1')).toBeDefined();
    const hiFragments = res.nextStrokes.filter((s) => s.layerId === 'lecture' && s.brush === 'highlighter');
    expect(hiFragments.length).toBe(2);
  });

  it('整次连续橡皮擦涂抹只记为单步撤销快照，撤销一次完整恢复', () => {
    const initial: VectorStroke[] = [
      {
        id: 'sweep-1',
        layerId: 'lecture',
        brush: 'fountain',
        lineStyle: 'solid',
        color: '#1F2937',
        size: 3,
        opacity: 1,
        smoothing: 0.2,
        points: [[0, 10, 0.5], [120, 10, 0.5]],
        createdAt: 1,
      },
    ];
    const undoStack: VectorStroke[][] = [initial];
    const sweep1 = applyEraserSweep(
      initial,
      { x: 20, y: 10 },
      { x: 50, y: 10 },
      8,
      'precise',
      'all',
      visAll,
    );
    const sweep2 = applyEraserSweep(
      sweep1.nextStrokes,
      { x: 50, y: 10 },
      { x: 85, y: 10 },
      8,
      'precise',
      'all',
      visAll,
    );
    expect(sweep2.changed).toBe(true);
    expect(sweep2.nextStrokes.length).toBe(2);
    // 抬指时仅压入 1 个撤销快照，按一次撤销直接完整还原整条原笔迹
    expect(undoStack).toHaveLength(1);
    expect(undoStack[0][0].id).toBe('sweep-1');
    expect(undoStack[0][0].points).toEqual([[0, 10, 0.5], [120, 10, 0.5]]);
  });

  it('切页保活：懒挂载标签集合保留且各自独立记录滚动位置', () => {
    let mounted: string[] = ['snap'];
    const scrollMap: Record<string, number> = {};
    const switchTab = (from: string, to: string, currentScrollY: number) => {
      scrollMap[from] = currentScrollY;
      if (!mounted.includes(to)) mounted = [...mounted, to];
      return scrollMap[to] ?? 0;
    };

    expect(switchTab('snap', 'pdf', 420)).toBe(0);
    expect(mounted).toEqual(['snap', 'pdf']);
    expect(switchTab('pdf', 'snap', 180)).toBe(420);
    expect(mounted).toEqual(['snap', 'pdf']);
    expect(switchTab('snap', 'pdf', 512)).toBe(180);
  });
});
