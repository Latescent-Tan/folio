import { DEFAULT_LOCKED_WIDTHS, MAX_SECTION_LOGICAL_HEIGHT } from './documentRegistry';
import { sanitizeDocumentHtml } from './htmlSanitizer';

export interface LegacyOfficeSection {
  label: string;
  svgHtml: string;
  width: number;
  height: number;
}

export interface ParsedLegacyOffice {
  sections: LegacyOfficeSection[];
}

/**
 * 懒加载 @p10node/office-engine（MIT，实验性预览，仅当用户实际点开
 * .doc / .xls / .ppt / .odt / .ods / .odp / .pages / .key / .numbers / .rtf 时动态加载），
 * 绝不拖慢首页或主力格式加载速度，并严格执行 XSS 过滤与分页尺寸保护。
 */
export async function parseLegacyOfficeDocument(
  blob: Blob,
  fileName: string,
  ext: string,
): Promise<ParsedLegacyOffice> {
  const lower = ext.toLowerCase();
  const core = await import('@p10node/office-engine/core');

  const engine = new core.Engine(() => {
    // 忽略后台增量事件，直接拉取页面列表
  });

  try {
    const file = new File([blob], fileName, { type: blob.type || 'application/octet-stream' });
    const openRes = await engine.open(file, { name: fileName });

    if (openRes.kind === 'pdf') {
      throw new Error('该文件实际为 PDF，请将扩展名改为 .pdf 后按主力 PDF 引擎打开。');
    }

    const rawPortable = (await engine.call('pages', [{}])) as Parameters<typeof core.fromPortable>[0];
    const pages = await core.fromPortable(rawPortable);

    if (!pages || pages.length === 0) {
      throw new Error('未能从该文档中提取出可预览页面。');
    }

    const targetDefaultWidth =
      lower === '.ppt' || lower === '.odp' || lower === '.key'
        ? DEFAULT_LOCKED_WIDTHS.ppt
        : lower === '.xls' || lower === '.ods' || lower === '.numbers'
          ? DEFAULT_LOCKED_WIDTHS.excel
          : DEFAULT_LOCKED_WIDTHS.legacy_office;

    const sections: LegacyOfficeSection[] = pages.slice(0, 120).map((page, idx) => {
      const rawSvg = core.pageToSvg(page, { images: true });
      const safeSvg = sanitizeDocumentHtml(rawSvg);
      const pw = Math.max(1, page.w || targetDefaultWidth);
      const ph = Math.max(1, page.h || MAX_SECTION_LOGICAL_HEIGHT);
      const lockedW = Math.max(680, Math.min(2400, targetDefaultWidth));
      const lockedH = Math.min(
        MAX_SECTION_LOGICAL_HEIGHT,
        Math.max(360, Math.round((lockedW * ph) / pw)),
      );
      return {
        label: `第 ${idx + 1} 页`,
        svgHtml: safeSvg,
        width: lockedW,
        height: lockedH,
      };
    });

    return { sections };
  } catch (err) {
    throw new Error(
      `实验性预览解析 ${lower.toUpperCase()} 失败：${err instanceof Error ? err.message : '未知错误'}。建议在 Word/Excel/PPT/WPS 或 Pages/Keynote 中「另存为 PDF」后导入，即可获得像素级稳定的批注与导出体验。`,
    );
  } finally {
    try {
      engine.dispose();
    } catch {
      // 忽略清理异常
    }
  }
}
