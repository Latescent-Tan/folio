import { MAX_SECTION_LOGICAL_HEIGHT } from './documentRegistry';

export interface SpreadsheetMergeSpan {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
}

export interface SpreadsheetSection {
  label: string;
  sheetName: string;
  pageIndexInSheet: number;
  totalPagesInSheet: number;
  /** 按该工作表实际列宽动态计算并锁定的逻辑基准宽度（px），绝不写死 1120px 挤成一团 */
  lockedWidth: number;
  height: number;
  columnPixelWidths: number[];
  headerRow: string[];
  rows: string[][];
  /** 当前分页的原始起始行索引（0-based，不含重复冻结的表头） */
  startRowIndex: number;
  /** 仅在未分页拆断的原始合并单元格内生效 */
  merges: SpreadsheetMergeSpan[];
}

export interface ParsedSpreadsheet {
  sections: SpreadsheetSection[];
  encoding?: string;
}

const ROWS_PER_PAGE = 32;
const ROW_HEIGHT_PX = 30;
const HEADER_HEIGHT_PX = 36;
const BANNER_HEIGHT_PX = 42;
const SHEET_PADDING_PX = 32;
const ROW_INDEX_GUTTER_PX = 46;

/**
 * 解码中文 CSV / 纯文本字节流：
 * 优先识别 BOM 与严格 UTF-8，若遇非法 UTF-8 序列则自动回退 GB18030 / GBK，
 * 避免国内 Windows / 教务系统导出的表格变乱码。
 */
export function decodeTextBuffer(bytes: Uint8Array): {
  text: string;
  encoding: string;
} {
  if (bytes.length === 0) return { text: '', encoding: 'utf-8' };

  // UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return {
      text: new TextDecoder('utf-8').decode(bytes.subarray(3)),
      encoding: 'utf-8-bom',
    };
  }
  // UTF-16 LE BOM
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      text: new TextDecoder('utf-16le').decode(bytes.subarray(2)),
      encoding: 'utf-16le',
    };
  }
  // UTF-16 BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      text: new TextDecoder('utf-16be').decode(bytes.subarray(2)),
      encoding: 'utf-16be',
    };
  }

  // 严格 UTF-8 试探
  try {
    const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text: utf8Text, encoding: 'utf-8' };
  } catch {
    // 回退到 GB18030（完整超集，兼容 GBK 与 GB2312）
    try {
      return {
        text: new TextDecoder('gb18030', { fatal: false }).decode(bytes),
        encoding: 'gb18030',
      };
    } catch {
      return {
        text: new TextDecoder('gbk', { fatal: false }).decode(bytes),
        encoding: 'gbk',
      };
    }
  }
}

export const decodeCsvBuffer = decodeTextBuffer;

/** RFC-4180 CSV 解析器（兼容引号转义、字段内逗号与换行） */
export function parseCsvText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // 去掉尾部完全空白的空行
  while (rows.length > 0 && rows[rows.length - 1].every((c) => c === '')) {
    rows.pop();
  }
  return rows;
}

/**
 * 稳妥格式化 ExcelJS 单元格值：
 * - 公式单元格有缓存结果时显示结果；无缓存结果时显示 `=公式` 或 `—`
 * - 富文本、超链接、日期、错误值均安全转为可读字符串，绝不出现 [object Object]
 */
export function formatExcelCellValue(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return '—';
    return raw.toISOString().slice(0, 10);
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if ('result' in obj && obj.result !== undefined && obj.result !== null) {
      return formatExcelCellValue(obj.result);
    }
    if ('formula' in obj || 'sharedFormula' in obj) {
      const f = typeof obj.formula === 'string' ? obj.formula.trim() : '';
      return f ? `=${f}` : '—';
    }
    if (Array.isArray(obj.richText)) {
      return obj.richText
        .map((part) =>
          part && typeof part === 'object' && 'text' in part
            ? String((part as { text?: unknown }).text ?? '')
            : '',
        )
        .join('');
    }
    if ('text' in obj && obj.text !== undefined) {
      return formatExcelCellValue(obj.text);
    }
    if ('error' in obj && obj.error !== undefined) {
      return String(obj.error);
    }
    if ('hyperlink' in obj && typeof obj.hyperlink === 'string') {
      return obj.hyperlink;
    }
    return '—';
  }
  return String(raw);
}

function getDisplayCharUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 255 ? 2 : 1;
  }
  return units;
}

/**
 * 按实际内容与列宽元数据动态计算并锁定该工作表的逻辑基准宽度，
 * 允许宽表格横向滚动，但不挤成一团且跨设备锁定不变。
 */
export function computeWorksheetLockedWidth(
  rows: string[][],
  hintColWidths?: Array<number | undefined>,
): { lockedWidth: number; columnPixelWidths: number[] } {
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 1);
  const columnPixelWidths: number[] = [];

  for (let c = 0; c < maxCols; c += 1) {
    let maxUnits = 6;
    const sampleLimit = Math.min(rows.length, 200);
    for (let r = 0; r < sampleLimit; r += 1) {
      const cell = rows[r]?.[c] ?? '';
      const firstLine = cell.split('\n')[0] ?? '';
      maxUnits = Math.max(maxUnits, Math.min(34, getDisplayCharUnits(firstLine)));
    }
    const contentPx = Math.round(maxUnits * 7.8 + 20);
    const hint = hintColWidths?.[c];
    const hintPx = typeof hint === 'number' && hint > 0 ? Math.round(hint * 8.2) : 0;
    const colPx = Math.max(78, Math.min(280, Math.max(contentPx, hintPx)));
    columnPixelWidths.push(colPx);
  }

  const totalContent = columnPixelWidths.reduce((s, w) => s + w, 0);
  const totalWithChrome = totalContent + ROW_INDEX_GUTTER_PX + SHEET_PADDING_PX;
  const lockedWidth = Math.max(760, Math.min(4800, totalWithChrome));
  return { lockedWidth, columnPixelWidths };
}

/**
 * 将长工作表按固定行数分段分页（后续页自动重复冻结表头行），确保单页高度 ≤ 1123px
 */
export function paginateWorksheetRows(params: {
  sheetName: string;
  allRows: string[][];
  hintColWidths?: Array<number | undefined>;
  merges?: SpreadsheetMergeSpan[];
  rowsPerPage?: number;
}): SpreadsheetSection[] {
  const { sheetName, allRows, hintColWidths, merges = [], rowsPerPage = ROWS_PER_PAGE } = params;
  const normalizedRows = allRows.length > 0 ? allRows : [['（空工作表）']];
  const { lockedWidth, columnPixelWidths } = computeWorksheetLockedWidth(
    normalizedRows,
    hintColWidths,
  );
  const headerRow = normalizedRows[0] ?? [];
  const dataRows = normalizedRows.slice(1);

  if (dataRows.length === 0) {
    return [
      {
        label: sheetName,
        sheetName,
        pageIndexInSheet: 1,
        totalPagesInSheet: 1,
        lockedWidth,
        height: Math.min(
          MAX_SECTION_LOGICAL_HEIGHT,
          Math.max(320, BANNER_HEIGHT_PX + HEADER_HEIGHT_PX + 180 + SHEET_PADDING_PX),
        ),
        columnPixelWidths,
        headerRow,
        rows: [],
        startRowIndex: 1,
        merges: [],
      },
    ];
  }

  const totalPages = Math.ceil(dataRows.length / rowsPerPage);
  const sections: SpreadsheetSection[] = [];

  for (let p = 0; p < totalPages; p += 1) {
    const startIdx = p * rowsPerPage;
    const slice = dataRows.slice(startIdx, startIdx + rowsPerPage);
    const height = Math.min(
      MAX_SECTION_LOGICAL_HEIGHT,
      Math.max(
        320,
        BANNER_HEIGHT_PX +
          HEADER_HEIGHT_PX +
          slice.length * ROW_HEIGHT_PX +
          SHEET_PADDING_PX,
      ),
    );
    const pageMerges = merges
      .filter(
        (m) =>
          m.row >= 1 + startIdx &&
          m.row + m.rowSpan - 1 < 1 + startIdx + slice.length,
      )
      .map((m) => ({
        ...m,
        row: m.row - (1 + startIdx),
      }));

    sections.push({
      label: totalPages > 1 ? `${sheetName} (${p + 1}/${totalPages})` : sheetName,
      sheetName,
      pageIndexInSheet: p + 1,
      totalPagesInSheet: totalPages,
      lockedWidth,
      height,
      columnPixelWidths,
      headerRow,
      rows: slice,
      startRowIndex: 1 + startIdx,
      merges: pageMerges,
    });
  }

  return sections;
}

/**
 * 解析 .csv 与 .xlsx 文件（ExcelJS 严格按需动态 import，绝不进入首屏包）
 */
export async function parseSpreadsheetDocument(
  blob: Blob,
  fileExtension: string,
): Promise<ParsedSpreadsheet> {
  const ext = fileExtension.toLowerCase();
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (ext === '.csv') {
    const decoded = decodeCsvBuffer(bytes);
    const rows = parseCsvText(decoded.text);
    const sections = paginateWorksheetRows({
      sheetName: 'CSV 数据表',
      allRows: rows,
    });
    return { sections, encoding: decoded.encoding };
  }

  // 动态按需加载 exceljs（MIT），隔离进 lazy-doc-exceljs 分包
  const ExcelModule = await import('exceljs');
  const ExcelJS = (ExcelModule.default ?? ExcelModule) as typeof import('exceljs');
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch (err) {
    throw new Error(
      `Excel (.xlsx) 解析失败，可能文件已损坏或带密码加密。建议在 Excel/WPS 中另存为无密码 .xlsx 或 PDF 后再导入。（${err instanceof Error ? err.message : '未知错误'}）`,
    );
  }

  const allSections: SpreadsheetSection[] = [];
  for (const ws of workbook.worksheets) {
    const rowCount = ws.rowCount;
    const colCount = Math.max(1, ws.columnCount || 1);
    const hintColWidths: Array<number | undefined> = [];
    for (let c = 1; c <= colCount; c += 1) {
      hintColWidths.push(ws.getColumn(c).width);
    }

    const matrix: string[][] = [];
    for (let r = 1; r <= rowCount; r += 1) {
      const row = ws.getRow(r);
      const vals: string[] = [];
      for (let c = 1; c <= colCount; c += 1) {
        vals.push(formatExcelCellValue(row.getCell(c).value));
      }
      matrix.push(vals);
    }

    // 解析合并单元格范围
    const merges: SpreadsheetMergeSpan[] = [];
    const mergeRefs = (ws.model as { merges?: string[] })?.merges ?? [];
    for (const ref of mergeRefs) {
      const match = ref.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/i);
      if (!match) continue;
      const colToIndex = (letters: string) => {
        let num = 0;
        for (const ch of letters.toUpperCase()) {
          num = num * 26 + (ch.charCodeAt(0) - 64);
        }
        return num - 1;
      };
      const c1 = colToIndex(match[1]);
      const r1 = parseInt(match[2], 10) - 1;
      const c2 = colToIndex(match[3]);
      const r2 = parseInt(match[4], 10) - 1;
      if (r2 >= r1 && c2 >= c1) {
        merges.push({
          row: r1,
          col: c1,
          rowSpan: r2 - r1 + 1,
          colSpan: c2 - c1 + 1,
        });
      }
    }

    const sheetSections = paginateWorksheetRows({
      sheetName: ws.name || `工作表 ${allSections.length + 1}`,
      allRows: matrix,
      hintColWidths,
      merges,
    });
    allSections.push(...sheetSections);
  }

  if (allSections.length === 0) {
    return {
      sections: paginateWorksheetRows({
        sheetName: '工作表 1',
        allRows: [['（该工作簿中没有可见工作表）']],
      }),
    };
  }

  return { sections: allSections };
}
