import { Component, useEffect, useRef, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { SafeMathMarkdown } from '../../../components/SafeMathMarkdown';
import type { SpreadsheetSection } from '../services/spreadsheetParser';
import type { PptxController } from '../services/pptxParser';

export interface RenderableSectionPayload {
  kind:
    | 'markdown'
    | 'text'
    | 'image'
    | 'spreadsheet'
    | 'docx'
    | 'pptx'
    | 'ebook_html'
    | 'legacy_svg';
  label: string;
  width: number;
  height: number;
  textContent?: string;
  html?: string;
  styleCss?: string;
  imageUrl?: string;
  offsetY?: number;
  spreadsheet?: SpreadsheetSection;
  pptxController?: PptxController;
  pptxSlideIndex?: number;
}

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class DocumentRenderErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || '文档底图渲染遇到未知异常。',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // 已在 UI 层友好提示，不触发整站白屏
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-6 text-center text-xs text-[#991B1B]">
          <AlertTriangle className="h-6 w-6" />
          <p className="font-semibold">当前页面渲染异常，已为您保护应用不白屏</p>
          <p className="max-w-md text-[#7F1D1D]">{this.state.message}</p>
          <p className="text-[11px] text-[#991B1B]/80">
            建议切换至其他页面查看，或在原办公软件中「另存为 PDF」后重新导入。
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

interface DocumentBaseLayerProps {
  section: RenderableSectionPayload | null;
  scale: number;
  baseDomRef: React.MutableRefObject<HTMLDivElement | null>;
  opacity: number;
}

/**
 * 统一非 PDF 底图渲染层：
 * 内部内容永远按锁定的逻辑尺寸 (width × height) 排版，
 * 外层仅做 CSS `transform: scale(scale)` 整体等比缩放，
 * 确保在 1280px 电脑 / 800px 平板 / 390px 手机上零重排、零笔迹漂移！
 */
export function DocumentBaseLayer({
  section,
  scale,
  baseDomRef,
  opacity,
}: DocumentBaseLayerProps) {
  const pptxMountRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!section || section.kind !== 'pptx' || !section.pptxController) return;
    const host = pptxMountRef.current;
    if (!host) return;
    section.pptxController.renderSlideInto(host, section.pptxSlideIndex ?? 0);
  }, [section]);

  if (!section) return null;

  const offsetY = section.offsetY ?? 0;

  return (
    <DocumentRenderErrorBoundary resetKey={`${section.kind}-${section.label}`}>
      <div
        className="pointer-events-none select-none overflow-hidden rounded-sm bg-white shadow-xs"
        style={{
          width: section.width * scale,
          height: section.height * scale,
          opacity,
        }}
      >
        <div
          ref={baseDomRef}
          style={{
            width: section.width,
            height: section.height,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
            backgroundColor: '#FFFFFF',
            overflow: 'hidden',
            position: 'relative',
          }}
        >
          {section.kind === 'markdown' && (
            <div
              className="h-full w-full overflow-hidden bg-white px-10 py-8"
              style={{
                width: section.width,
                minHeight: section.height,
                fontFamily:
                  '"Google Sans", "PingFang SC", "PingFang TC", "Microsoft YaHei", "Microsoft JhengHei", "Roboto", "Noto Sans SC", "Noto Sans TC", system-ui, sans-serif',
              }}
            >
              <SafeMathMarkdown content={section.textContent ?? ''} />
            </div>
          )}

          {section.kind === 'text' && (
            <pre
              className="m-0 h-full w-full whitespace-pre-wrap break-words bg-white px-10 py-8 text-[14px] text-[#1F2937]"
              style={{
                lineHeight: '26px',
                fontFamily:
                  '"Google Sans", "Noto Sans SC", "PingFang SC", "Roboto", "Microsoft YaHei", ui-monospace, monospace',
              }}
            >
              {section.textContent ?? ''}
            </pre>
          )}

          {section.kind === 'image' && section.imageUrl && (
            <img
              src={section.imageUrl}
              alt={section.label}
              draggable={false}
              className="block h-full w-full object-contain bg-white"
            />
          )}

          {section.kind === 'spreadsheet' && section.spreadsheet && (
            <SpreadsheetSectionView sheet={section.spreadsheet} />
          )}

          {section.kind === 'docx' && (
            <div className="docx-section-host h-full w-full overflow-hidden bg-white">
              {section.styleCss && (
                <style dangerouslySetInnerHTML={{ __html: section.styleCss }} />
              )}
              <div
                style={{
                  transform: offsetY > 0 ? `translateY(-${offsetY}px)` : undefined,
                  width: section.width,
                }}
                dangerouslySetInnerHTML={{ __html: section.html ?? '' }}
              />
            </div>
          )}

          {section.kind === 'pptx' && (
            <div
              ref={pptxMountRef}
              className="h-full w-full overflow-hidden bg-white"
              style={{ width: section.width, height: section.height }}
            />
          )}

          {section.kind === 'ebook_html' && (
            <div className="h-full w-full overflow-hidden bg-[#FFFEFA]">
              <div
                style={{
                  transform: offsetY > 0 ? `translateY(-${offsetY}px)` : undefined,
                  width: section.width,
                }}
                dangerouslySetInnerHTML={{ __html: section.html ?? '' }}
              />
            </div>
          )}

          {section.kind === 'legacy_svg' && (
            <div
              className="flex h-full w-full items-center justify-center overflow-hidden bg-white [&>svg]:h-full [&>svg]:w-full"
              dangerouslySetInnerHTML={{ __html: section.html ?? '' }}
            />
          )}
        </div>
      </div>
    </DocumentRenderErrorBoundary>
  );
}

function SpreadsheetSectionView({ sheet }: { sheet: SpreadsheetSection }) {
  // 计算被合并单元格覆盖跳过的位置
  const skipSet = new Set<string>();
  const spanMap = new Map<string, { rowSpan: number; colSpan: number }>();
  for (const m of sheet.merges) {
    spanMap.set(`${m.row}:${m.col}`, { rowSpan: m.rowSpan, colSpan: m.colSpan });
    for (let r = m.row; r < m.row + m.rowSpan; r += 1) {
      for (let c = m.col; c < m.col + m.colSpan; c += 1) {
        if (r === m.row && c === m.col) continue;
        skipSet.add(`${r}:${c}`);
      }
    }
  }

  return (
    <div
      className="h-full w-full bg-white p-4"
      style={{
        width: sheet.lockedWidth,
        fontFamily:
          '"Google Sans", "PingFang SC", "PingFang TC", "Microsoft YaHei", "Microsoft JhengHei", "Roboto", "Noto Sans SC", "Noto Sans TC", system-ui, sans-serif',
      }}
    >
      <div className="mb-2 flex items-center justify-between rounded-lg bg-[#EAF3F0] px-3 py-1.5 text-xs text-[#184439]">
        <span className="font-semibold">工作表：{sheet.sheetName}</span>
        <span>
          共 {sheet.columnPixelWidths.length} 列 · 锁定宽 {sheet.lockedWidth}px · 第{' '}
          {sheet.pageIndexInSheet}/{sheet.totalPagesInSheet} 页（可横向滑动查看）
        </span>
      </div>

      <table
        className="border-collapse border border-[#D6D2C4] text-[12px] text-[#1F2937]"
        style={{ tableLayout: 'fixed', width: 'max-content' }}
      >
        <colgroup>
          <col style={{ width: 46 }} />
          {sheet.columnPixelWidths.map((w, idx) => (
            <col key={idx} style={{ width: w }} />
          ))}
        </colgroup>
        <thead>
          <tr className="bg-[#F3F1EA]" style={{ height: 36 }}>
            <th className="border border-[#D6D2C4] px-1.5 text-center text-[11px] font-medium text-[#6B7280]">
              #
            </th>
            {sheet.columnPixelWidths.map((_, cIdx) => (
              <th
                key={cIdx}
                className="truncate border border-[#D6D2C4] px-2 text-left font-semibold text-[#184439]"
                title={sheet.headerRow[cIdx] ?? ''}
              >
                {sheet.headerRow[cIdx] ?? ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sheet.rows.map((row, rIdx) => (
            <tr
              key={rIdx}
              className={rIdx % 2 === 1 ? 'bg-[#FCFBF7]' : 'bg-white'}
              style={{ height: 30 }}
            >
              <td className="border border-[#E6E4DB] px-1 text-center text-[11px] text-[#9CA3AF]">
                {sheet.startRowIndex + rIdx + 1}
              </td>
              {sheet.columnPixelWidths.map((_, cIdx) => {
                const key = `${rIdx}:${cIdx}`;
                if (skipSet.has(key)) return null;
                const span = spanMap.get(key);
                const val = row[cIdx] ?? '';
                return (
                  <td
                    key={cIdx}
                    rowSpan={span?.rowSpan}
                    colSpan={span?.colSpan}
                    className="truncate border border-[#E6E4DB] px-2 text-[#1F2937]"
                    title={val}
                  >
                    {val}
                  </td>
                );
              })}
            </tr>
          ))}
          {sheet.rows.length === 0 && (
            <tr>
              <td
                colSpan={sheet.columnPixelWidths.length + 1}
                className="border border-[#E6E4DB] py-8 text-center text-xs text-[#6B7280]"
              >
                （该工作表暂无数据行）
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
