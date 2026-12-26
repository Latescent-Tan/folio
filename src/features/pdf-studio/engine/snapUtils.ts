export interface SnapRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SnapGuide {
  axis: 'x' | 'y';
  pos: number;
}

export interface SnapResult {
  x: number;
  y: number;
  guides: SnapGuide[];
}

/**
 * 基础对齐辅助线计算：
 * 拖动未锁定的图片或文本框时，自动吸附页面中心线以及其他元素的边缘/中心。
 */
export function computeElementSnap(
  moving: SnapRect,
  others: SnapRect[],
  pageWidth: number,
  pageHeight: number,
  threshold = 8,
): SnapResult {
  const xTargets = [pageWidth / 2];
  const yTargets = [pageHeight / 2];

  for (const rect of others) {
    xTargets.push(rect.x, rect.x + rect.width / 2, rect.x + rect.width);
    yTargets.push(rect.y, rect.y + rect.height / 2, rect.y + rect.height);
  }

  let bestDx = Infinity;
  let snappedX = moving.x;
  let guideX: number | null = null;

  const movingXEdges = [
    { offset: 0, pos: moving.x },
    { offset: moving.width / 2, pos: moving.x + moving.width / 2 },
    { offset: moving.width, pos: moving.x + moving.width },
  ];

  for (const target of xTargets) {
    for (const edge of movingXEdges) {
      const diff = target - edge.pos;
      if (Math.abs(diff) <= threshold && Math.abs(diff) < Math.abs(bestDx)) {
        bestDx = diff;
        snappedX = target - edge.offset;
        guideX = target;
      }
    }
  }

  let bestDy = Infinity;
  let snappedY = moving.y;
  let guideY: number | null = null;

  const movingYEdges = [
    { offset: 0, pos: moving.y },
    { offset: moving.height / 2, pos: moving.y + moving.height / 2 },
    { offset: moving.height, pos: moving.y + moving.height },
  ];

  for (const target of yTargets) {
    for (const edge of movingYEdges) {
      const diff = target - edge.pos;
      if (Math.abs(diff) <= threshold && Math.abs(diff) < Math.abs(bestDy)) {
        bestDy = diff;
        snappedY = target - edge.offset;
        guideY = target;
      }
    }
  }

  const guides: SnapGuide[] = [];
  if (guideX !== null) guides.push({ axis: 'x', pos: guideX });
  if (guideY !== null) guides.push({ axis: 'y', pos: guideY });

  return { x: snappedX, y: snappedY, guides };
}
