import { DEFAULT_LOCKED_WIDTHS, MAX_SECTION_LOGICAL_HEIGHT } from './documentRegistry';
import { sanitizeDomElement } from './htmlSanitizer';

export interface DocxPageSection {
  label: string;
  html: string;
  styleCss: string;
  width: number;
  height: number;
  /** 当单段内容超过 MAX_SECTION_LOGICAL_HEIGHT 时，用垂直视口切片防止超高 Canvas 白屏 */
  offsetY: number;
  totalVirtualHeight: number;
}

export interface ParsedDocx {
  sections: DocxPageSection[];
}

/**
 * 在浏览器端用 docx-preview（Apache 2.0，按需动态加载）渲染 .docx 文件，
 * 锁定 A4 标准基准宽 794px，经 DOMPurify/DOM 净化防 XSS，并按固定页高分段防止爆显存。
 */
export async function parseDocxDocument(blob: Blob): Promise<ParsedDocx> {
  if (typeof document === 'undefined') {
    throw new Error('当前环境不支持 Word 文档排版渲染。');
  }

  const docxPreview = await import('docx-preview');
  const buffer = await blob.arrayBuffer();
  const lockedWidth = DEFAULT_LOCKED_WIDTHS.word;

  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '-10000px';
  host.style.top = '0';
  host.style.width = `${lockedWidth}px`;
  host.style.pointerEvents = 'none';
  host.style.visibility = 'hidden';

  const bodyHost = document.createElement('div');
  bodyHost.style.width = `${lockedWidth}px`;
  const styleHost = document.createElement('div');
  host.appendChild(styleHost);
  host.appendChild(bodyHost);
  document.body.appendChild(host);

  try {
    await docxPreview.renderAsync(buffer, bodyHost, styleHost, {
      inWrapper: false,
      ignoreWidth: true,
      ignoreHeight: true,
      ignoreFonts: false,
      breakPages: true,
      useBase64URL: true,
      experimental: false,
      renderHeaders: true,
      renderFooters: true,
      renderFootnotes: true,
    });

    // 安全过滤：清除脚本、iframe、危险事件属性与 javascript: 协议
    sanitizeDomElement(bodyHost);

    // 收集 docx-preview 生成的局部样式，并注入统一字体回退链
    const styleTags = Array.from(styleHost.querySelectorAll('style'));
    const rawCss = styleTags.map((el) => el.textContent ?? '').join('\n');
    // 防止 style 内容逃逸或引用恶意脚本
    const safeCss = rawCss
      .replace(/<\/style/gi, '')
      .replace(/expression\s*\(|javascript:/gi, '');
    const fontOverrideCss = `
      .docx-section-host, .docx-section-host * {
        box-sizing: border-box;
        font-family: "Google Sans", "PingFang SC", "PingFang TC", "Microsoft YaHei", "Microsoft JhengHei", "Roboto", "Noto Sans SC", "Noto Sans TC", system-ui, sans-serif;
      }
      .docx-section-host section.docx {
        width: ${lockedWidth}px !important;
        min-height: auto !important;
        margin: 0 !important;
        padding: 48px 56px !important;
        box-shadow: none !important;
        background: #ffffff !important;
      }
      .docx-section-host img {
        max-width: 100%;
        height: auto;
      }
    `;
    const styleCss = `${safeCss}\n${fontOverrideCss}`;

    const rawSections = Array.from(bodyHost.querySelectorAll('section'));
    const candidates = rawSections.length > 0 ? rawSections : [bodyHost];
    const sections: DocxPageSection[] = [];

    for (let i = 0; i < candidates.length; i += 1) {
      const node = candidates[i];
      const measuredH = Math.max(
        380,
        Math.ceil(node.getBoundingClientRect().height || node.scrollHeight || 960),
      );
      const html = node.outerHTML;
      if (measuredH <= MAX_SECTION_LOGICAL_HEIGHT) {
        sections.push({
          label: `第 ${sections.length + 1} 页`,
          html,
          styleCss,
          width: lockedWidth,
          height: measuredH,
          offsetY: 0,
          totalVirtualHeight: measuredH,
        });
      } else {
        // 超高连续章节按固定页高垂直切片，绝不生成超高单块 Canvas
        const sliceCount = Math.ceil(measuredH / MAX_SECTION_LOGICAL_HEIGHT);
        for (let k = 0; k < sliceCount; k += 1) {
          const offsetY = k * MAX_SECTION_LOGICAL_HEIGHT;
          const remaining = measuredH - offsetY;
          sections.push({
            label: `第 ${sections.length + 1} 页`,
            html,
            styleCss,
            width: lockedWidth,
            height: Math.min(MAX_SECTION_LOGICAL_HEIGHT, Math.max(240, remaining)),
            offsetY,
            totalVirtualHeight: measuredH,
          });
        }
      }
    }

    if (sections.length === 0) {
      sections.push({
        label: '第 1 页',
        html: '<div style="padding:48px;color:#57606A;">（该 Word 文档暂无可显示正文内容）</div>',
        styleCss: fontOverrideCss,
        width: lockedWidth,
        height: 460,
        offsetY: 0,
        totalVirtualHeight: 460,
      });
    }

    return { sections };
  } catch (err) {
    throw new Error(
      `Word (.docx) 解析失败，可能文件已损坏或设置了打开密码。建议在 Word/WPS 中另存为 PDF 后再导入。（${err instanceof Error ? err.message : '未知错误'}）`,
    );
  } finally {
    document.body.removeChild(host);
  }
}
