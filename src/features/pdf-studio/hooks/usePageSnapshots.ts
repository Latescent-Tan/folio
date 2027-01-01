import { useEffect, useMemo, useReducer, useRef } from 'react';
import { db, makePageKey } from '../../../db/database';
import type { PageOverlayElement, TapeMask, VectorStroke } from '../../../db/types';

export interface PageSnapshot {
  strokes: VectorStroke[];
  tapes: TapeMask[];
  elements: PageOverlayElement[];
}

export const EMPTY_PAGE: PageSnapshot = { strokes: [], tapes: [], elements: [] };

/**
 * Page-scoped ink. A delayed read for an old page must never replace the currently edited
 * snapshot. No editing surface is mounted until the corresponding IDB read has succeeded.
 */
export function usePageSnapshots(
  uuid: string | undefined, source: unknown, first: number, last: number, onError: () => void,
) {
  const [, redraw] = useReducer((value: number) => value + 1, 0);
  const fail = useRef(onError);
  fail.current = onError;
  const pages = useMemo(() => new Map<number, PageSnapshot>(), [uuid, source]);

  useEffect(() => {
    if (!uuid) return;
    let stale = false;
    for (const page of pages.keys()) if (page < first || page > last) pages.delete(page);
    const missing: number[] = [];
    for (let n = first; n <= last; n++) if (!pages.has(n)) missing.push(n);
    if (!missing.length) return;
    void db.pdfPageAnnotations.bulkGet(missing.map(n => makePageKey(uuid, n))).then(records => {
      if (stale) return;
      records.forEach((record, index) => {
        if (!pages.has(missing[index])) {
          pages.set(missing[index], !record || record.deletedAt ? EMPTY_PAGE : {
            strokes: record.strokes ?? [], tapes: record.tapes ?? [], elements: record.elements ?? [],
          });
        }
      });
      redraw();
    }).catch(() => { if (!stale) fail.current(); });
    return () => { stale = true; };
  }, [uuid, pages, first, last]);

  function update(page: number, snapshot: PageSnapshot, persist = true) {
    if (!uuid || !pages.has(page)) return;
    pages.set(page, snapshot);
    redraw();
    if (persist) {
      void db.pdfPageAnnotations.put({
        pageKey: makePageKey(uuid, page), docUuid: uuid, pageNumber: page, ...snapshot,
        updatedAt: Date.now(), syncStatus: 'local', deletedAt: null,
      }).catch(() => fail.current());
    }
  }
  return { pages, update };
}
