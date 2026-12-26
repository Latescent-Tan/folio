import { DEFAULT_LOCKED_WIDTHS } from './documentRegistry';
import { sanitizeDomElement } from './htmlSanitizer';

export interface PptxController {
  slideCount: number;
  width: number;
  height: number;
  renderSlideInto: (container: HTMLElement, slideIndexZeroBased: number) => void;
  destroy: () => void;
}

/**
 * 懒加载 pptx-preview（ISC 协议，隔离在 lazy-doc-pptx 分包）：
 * 锁定演示画幅宽度 960px，按真实纵横比锁定高度，并对输出 DOM 执行安全净化防 XSS。
 */
export async function openPptxController(blob: Blob): Promise<PptxController> {
  if (typeof document === 'undefined') {
    throw new Error('当前环境不支持 PPTX 幻灯片渲染。');
  }

  const pptxPreview = await import('pptx-preview');
  const buffer = await blob.arrayBuffer();

  const lockedWidth = DEFAULT_LOCKED_WIDTHS.ppt;
  let slideHeight = 540;

  // 创建隐藏宿主用来读取页数与原始幻灯片比例
  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '-10000px';
  host.style.top = '0';
  host.style.width = `${lockedWidth}px`;
  host.style.height = `${slideHeight}px`;
  host.style.pointerEvents = 'none';
  host.style.visibility = 'hidden';
  document.body.appendChild(host);

  try {
    const previewer = pptxPreview.init(host, {
      width: lockedWidth,
      height: slideHeight,
      mode: 'slide',
    });

    const pptx = await previewer.load(buffer);
    const slideCount = Math.max(1, previewer.slideCount || 1);

    // 尝试从解析元数据读取真实画幅比例（如 16:9 / 4:3）
    const meta = pptx as unknown as {
      width?: number;
      height?: number;
      slideWidth?: number;
      slideHeight?: number;
    };
    const rawW = meta?.width ?? meta?.slideWidth ?? 0;
    const rawH = meta?.height ?? meta?.slideHeight ?? 0;
    if (rawW > 0 && rawH > 0) {
      slideHeight = Math.max(360, Math.min(1000, Math.round((lockedWidth * rawH) / rawW)));
    }

    const renderSlideInto = (container: HTMLElement, slideIndexZeroBased: number) => {
      container.innerHTML = '';
      // 重新把 previewer 的 wrapper 切到当前目标容器渲染单页
      const prevWrapperParent = previewer.wrapper?.parentElement;
      const safeIdx = Math.min(Math.max(0, slideIndexZeroBased), slideCount - 1);
      try {
        previewer.options.height = slideHeight;
        previewer.options.width = lockedWidth;
        if (previewer.wrapper) {
          previewer.wrapper.style.width = `${lockedWidth}px`;
          previewer.wrapper.style.height = `${slideHeight}px`;
        }
        previewer.renderSingleSlide(safeIdx);
        if (previewer.wrapper) {
          const cloned = previewer.wrapper.cloneNode(true) as HTMLElement;
          sanitizeDomElement(cloned);
          cloned.style.width = `${lockedWidth}px`;
          cloned.style.height = `${slideHeight}px`;
          cloned.style.margin = '0';
          cloned.style.overflow = 'hidden';
          cloned.style.pointerEvents = 'none';
          container.appendChild(cloned);
        }
      } catch {
        container.innerHTML =
          '<div style="padding:48px;text-align:center;color:#991B1B;">当前幻灯片渲染异常，建议在 PowerPoint / WPS 中另存为 PDF 后再批注。</div>';
      } finally {
        if (prevWrapperParent && previewer.wrapper && !prevWrapperParent.contains(previewer.wrapper)) {
          prevWrapperParent.appendChild(previewer.wrapper);
        }
      }
    };

    const destroy = () => {
      try {
        previewer.destroy();
      } catch {
        // 忽略重复销毁
      }
      if (host.parentElement) host.parentElement.removeChild(host);
    };

    return {
      slideCount,
      width: lockedWidth,
      height: slideHeight,
      renderSlideInto,
      destroy,
    };
  } catch (err) {
    if (host.parentElement) host.parentElement.removeChild(host);
    throw new Error(
      `PPT (.pptx) 解析失败，可能文件已损坏、含特殊加密或老旧格式。建议在 PowerPoint / WPS 中另存为 PDF 后再导入。（${err instanceof Error ? err.message : '未知错误'}）`,
    );
  }
}
