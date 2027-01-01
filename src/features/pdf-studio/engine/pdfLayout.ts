import type { RenderedPageInfo } from '../services/pdfRenderer';

export const PAPER_GAP = 16;

export interface PdfRow {
  page: number;
  top: number;
  height: number;
  width: number;
  size: RenderedPageInfo;
  measured: boolean;
}

export function layoutPdfPages(
  count: number,
  sizes: ReadonlyMap<number, RenderedPageInfo>,
  fallback: RenderedPageInfo,
  scale: number,
  marginRatio: number,
) {
  // Only geometry is retained for far pages. Use the first measured paper for unseen pages.
  const rows: PdfRow[] = [];
  let top = PAPER_GAP;
  for (let page = 1; page <= count; page++) {
    const known = sizes.get(page);
    const size = known ?? fallback;
    const margin = Math.round(size.width * marginRatio);
    const height = Math.max(1, Math.round(size.height * scale));
    const width = Math.max(1, Math.round((size.width + 2 * margin) * scale));
    rows.push({ page, top, height, width, size, measured: !!known });
    top += height + PAPER_GAP;
  }
  return { rows, height: top };
}

export function pdfWindow(rows: readonly PdfRow[], scrollTop: number, height: number) {
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (rows[mid].top + rows[mid].height <= scrollTop) low = mid + 1;
    else high = mid;
  }
  let end = low;
  let focus = low;
  const bottom = scrollTop + height;
  const middle = scrollTop + height / 2;
  while (end + 1 < rows.length && rows[end + 1].top < bottom) {
    end++;
    if (rows[end].top - PAPER_GAP / 2 <= middle) focus = end;
  }
  return { first: low + 1, last: end + 1, focus: focus + 1 };
}

/** Preserve the local position of a paper when its predecessors acquire exact dimensions. */
export function anchoredScrollTop(previous: readonly PdfRow[], next: readonly PdfRow[], y: number) {
  const index = pdfWindow(previous, y, 1).first - 1;
  const from = previous[index];
  const to = next[index];
  if (!from || !to) return y;
  const offset = y - from.top;
  return to.top + (offset > 0 ? offset * to.height / from.height : offset);
}

export const THUMB_ROW_HEIGHT = 152;

/** Half-open range. No decoding for thumbnails that lie outside the sidebar. */
export function thumbnailWindow(count: number, top: number, height: number) {
  const start = Math.max(0, Math.min(count, Math.floor(top / THUMB_ROW_HEIGHT)));
  const end = height > 0
    ? Math.max(start, Math.min(count, Math.ceil((top + height) / THUMB_ROW_HEIGHT)))
    : start;
  return { start, end };
}
