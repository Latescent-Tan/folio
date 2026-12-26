import {
  getStroke,
  getStrokeOutlinePoints,
  getStrokePoints,
  type StrokePoint,
} from 'perfect-freehand';
import type {
  BrushType,
  RawStrokePoint,
  VectorStroke,
} from '../../../db/types';
import {
  computePencilTiltAdjustment,
  isRealHardwarePressure,
  mapHardwarePressure,
  type PressureSensitivity,
} from './stylusEngine';
export { detectGeometricShape } from './shapeRecognizer';

export interface BrushPreset {
  id: BrushType;
  label: string;
  description: string;
  defaultSize: number;
  defaultOpacity: number;
  thinning: number;
  taperStart: number;
  taperEnd: number;
  defaultColor: string;
}

export const BRUSH_PRESETS: Record<BrushType, BrushPreset> = {
  fountain: {
    id: 'fountain',
    label: '钢笔',
    description: '自然灵敏硬件压感与轻微出锋',
    defaultSize: 3.2,
    defaultOpacity: 0.97,
    thinning: 0.62,
    taperStart: 3,
    taperEnd: 10,
    defaultColor: '#111111',
  },
  ballpoint: {
    id: 'ballpoint',
    label: '圆珠笔',
    description: '粗细稳定极干脆，刷题演算主力',
    defaultSize: 2.6,
    defaultOpacity: 0.98,
    thinning: 0.08,
    taperStart: 0,
    taperEnd: 0,
    defaultColor: '#1D4ED8',
  },
  brush: {
    id: 'brush',
    label: '毛笔',
    description: '强压感，锋芒变化鲜明',
    defaultSize: 6.5,
    defaultOpacity: 0.95,
    thinning: 0.86,
    taperStart: 8,
    taperEnd: 16,
    defaultColor: '#111111',
  },
  pencil: {
    id: 'pencil',
    label: '铅笔',
    description: '支持倾角加宽与柔和石墨质感',
    defaultSize: 3.0,
    defaultOpacity: 0.8,
    thinning: 0.42,
    taperStart: 2,
    taperEnd: 4,
    defaultColor: '#374151',
  },
  highlighter: {
    id: 'highlighter',
    label: '荧光笔',
    description: '平头半透明叠底，不遮盖原字',
    defaultSize: 18,
    defaultOpacity: 0.32,
    thinning: 0.02,
    taperStart: 0,
    taperEnd: 0,
    defaultColor: '#FDE047',
  },
};

export const BRUSH_LIST: BrushPreset[] = [
  BRUSH_PRESETS.fountain,
  BRUSH_PRESETS.ballpoint,
  BRUSH_PRESETS.brush,
  BRUSH_PRESETS.pencil,
  BRUSH_PRESETS.highlighter,
];

export const INK_COLOR_SWATCHES = [
  '#1F2937',
  '#2E6F5E',
  '#1D4ED8',
  '#B91C1C',
  '#D97706',
  '#7C3AED',
];

export const HIGHLIGHTER_SWATCHES = [
  '#FACC15',
  '#86EFAC',
  '#93C5FD',
  '#FDBA74',
  '#F9A8D4',
];

/**
 * 硬件压感兜底：
 * - 当安卓平板触控笔返回真实变化的压感（非 0 且非恒定 0.5）时，直接忠实采用硬件压感；
 * - 当鼠标或部分无压感设备恒定返回 0 / 0.5 时，根据落笔速度平滑模拟柔和粗细变化。
 */
export function resolveStrokePressure(params: {
  pointerType: string;
  rawPressure: number;
  prevPoint?: RawStrokePoint;
  prevTime?: number;
  x: number;
  y: number;
  now: number;
  prevPressure?: number;
  sensitivity?: PressureSensitivity;
  tiltX?: number;
  tiltY?: number;
  brush?: BrushType;
  strokeHadHardwarePressure?: boolean;
}): number {
  const {
    pointerType,
    rawPressure,
    prevPoint,
    prevTime,
    x,
    y,
    now,
    prevPressure = 0.5,
    sensitivity = 'standard',
    tiltX,
    tiltY,
    brush,
    strokeHadHardwarePressure = false,
  } = params;

  const isHardware = isRealHardwarePressure(
    pointerType,
    rawPressure,
    strokeHadHardwarePressure,
  );
  const tiltBoost =
    brush === 'pencil' ? computePencilTiltAdjustment(tiltX, tiltY).pressureBoost : 0;

  if (isHardware) {
    const mapped = mapHardwarePressure(
      rawPressure,
      sensitivity,
      prevPoint ? prevPressure : undefined,
    );
    return Math.min(1, Math.max(0.14, Number((mapped + tiltBoost).toFixed(4))));
  }

  if (!prevPoint || prevTime === undefined) {
    return Math.min(1, 0.52 + tiltBoost);
  }

  const dt = Math.max(4, now - prevTime);
  const dist = Math.hypot(x - prevPoint[0], y - prevPoint[1]);
  const speed = dist / dt; // px/ms
  // 速度越快线条略细，慢写略粗，保持柔和自然
  const target = Math.max(0.24, Math.min(0.84, 0.72 - speed * 0.28));
  return Math.min(1, Number((prevPressure * 0.65 + target * 0.35 + tiltBoost).toFixed(3)));
}

/**
 * 直接从已烘焙的 [x, y, pressure] 逐点构造 perfect-freehand StrokePoint[]。
 * 严格遵循 perfect-freehand 源码方向约定：vector = normalize(prev - curr)，u[0].vector = u[1]?.vector || [0, 0]。
 * 完全绕开 getStrokePoints() 会强行丢弃开头 size 像素点的缺陷！
 */
export function buildBakedStrokePoints(points: RawStrokePoint[]): StrokePoint[] {
  if (points.length === 0) return [];
  const filtered: RawStrokePoint[] = [points[0]];
  for (let i = 1; i < points.length; i += 1) {
    const prev = filtered[filtered.length - 1];
    const curr = points[i];
    if (Math.abs(curr[0] - prev[0]) > 1e-6 || Math.abs(curr[1] - prev[1]) > 1e-6) {
      filtered.push(curr);
    }
  }
  if (filtered.length === 1) {
    const [x, y, p] = filtered[0];
    return [
      {
        point: [x, y],
        pressure: Number.isFinite(p) && p >= 0 ? p : 0.25,
        vector: [0, 0],
        distance: 0,
        runningLength: 0,
      },
    ];
  }

  const out: StrokePoint[] = [
    {
      point: [filtered[0][0], filtered[0][1]],
      pressure: Number.isFinite(filtered[0][2]) && filtered[0][2] >= 0 ? filtered[0][2] : 0.25,
      vector: [1, 1],
      distance: 0,
      runningLength: 0,
    },
  ];
  let runningLength = 0;

  for (let i = 1; i < filtered.length; i += 1) {
    const prev = out[out.length - 1];
    const curr = filtered[i];
    const vx = prev.point[0] - curr[0];
    const vy = prev.point[1] - curr[1];
    const distance = Math.hypot(vx, vy);
    if (distance < 1e-6) continue;
    runningLength += distance;
    out.push({
      point: [curr[0], curr[1]],
      pressure: Number.isFinite(curr[2]) && curr[2] >= 0 ? curr[2] : 0.5,
      vector: [vx / distance, vy / distance],
      distance,
      runningLength,
    });
  }

  if (out.length > 1) {
    out[0].vector = [out[1].vector[0], out[1].vector[1]];
  }
  return out;
}

/**
 * 烘焙锁定真实平滑中心线坐标与有效压感：
 * - 已烘焙 / 存在 shapeOverride / 非实线：直接原样返回；
 * - 点数 <= 2 或 smoothing <= 0.001：去重极近点后直接锁定（避开库把 2 点线段插值压感置 0.5）；
 * - 其余实线手写笔迹：调用 getStrokePoints 冻结 streamline 平滑结果并标 isBaked = true、smoothing = 0。
 */
export function bakeStroke(stroke: VectorStroke): VectorStroke {
  if (stroke.isBaked || stroke.shapeOverride || stroke.lineStyle !== 'solid') {
    return stroke;
  }
  if (stroke.points.length === 0) return stroke;

  const s = Math.max(0, Math.min(1, stroke.smoothing));
  if (stroke.points.length <= 2 || s <= 0.001) {
    const deduped: RawStrokePoint[] = [[stroke.points[0][0], stroke.points[0][1], stroke.points[0][2]]];
    for (let i = 1; i < stroke.points.length; i += 1) {
      const prev = deduped[deduped.length - 1];
      const curr = stroke.points[i];
      if (Math.hypot(curr[0] - prev[0], curr[1] - prev[1]) > 1e-6) {
        deduped.push([curr[0], curr[1], curr[2]]);
      }
    }
    return {
      ...stroke,
      points: deduped,
      smoothing: 0,
      isBaked: true,
    };
  }

  const sp = getStrokePoints(stroke.points, {
    size: stroke.size,
    streamline: Number((s * 0.72).toFixed(3)),
    last: true,
  });

  if (sp.length === 0) return stroke;

  const bakedPoints: RawStrokePoint[] = sp.map((item) => [
    Number(item.point[0].toFixed(4)),
    Number(item.point[1].toFixed(4)),
    Number(item.pressure.toFixed(4)),
  ]);

  return {
    ...stroke,
    points: bakedPoints,
    smoothing: 0,
    isBaked: true,
  };
}

/**
 * 计算 perfect-freehand 矢量多边形轮廓。
 * - isBaked === true 时：绕开 getStrokePoints 二次平滑与头段剔除，直接按锁定点列 + cutStart/cutEnd 端帽渲染；
 * - 未烘焙时（实时落笔或历史记录）：smoothing 0..1 映射并尊重 cutStart/cutEnd 收尖开关。
 */
export function getStrokeOutline(stroke: VectorStroke): number[][] {
  if (stroke.points.length === 0) return [];
  const preset = BRUSH_PRESETS[stroke.brush] ?? BRUSH_PRESETS.fountain;
  const startTaper = stroke.cutStart ? 0 : preset.taperStart;
  const endTaper = stroke.cutEnd ? 0 : preset.taperEnd;
  const hasCap = stroke.brush !== 'highlighter';

  if (stroke.isBaked) {
    const strokePoints = buildBakedStrokePoints(stroke.points);
    if (strokePoints.length === 0) return [];
    return getStrokeOutlinePoints(strokePoints, {
      size: stroke.size,
      thinning: preset.thinning,
      smoothing: 0,
      streamline: 0,
      simulatePressure: false,
      easing: (t) => t,
      start: {
        taper: startTaper,
        cap: hasCap,
      },
      end: {
        taper: endTaper,
        cap: hasCap,
      },
      last: true,
    });
  }

  const s = Math.max(0, Math.min(1, stroke.smoothing));
  return getStroke(stroke.points, {
    size: stroke.size,
    thinning: preset.thinning,
    smoothing: Number((s * 0.85).toFixed(3)),
    streamline: Number((s * 0.72).toFixed(3)),
    simulatePressure: false,
    easing: (t) => t,
    start: {
      taper: startTaper,
      cap: hasCap,
    },
    end: {
      taper: endTaper,
      cap: hasCap,
    },
    last: true,
  });
}

/**
 * 将轮廓点集转为平滑 SVG 路径字符串，供 Canvas Path2D 与 pdf-lib drawSvgPath 共用。
 */
export function outlineToSvgPath(outline: number[][]): string {
  if (outline.length === 0) return '';
  if (outline.length === 1) {
    const [x, y] = outline[0];
    return `M ${x.toFixed(2)} ${y.toFixed(2)} Z`;
  }

  const parts: string[] = [
    `M ${outline[0][0].toFixed(2)} ${outline[0][1].toFixed(2)}`,
  ];
  for (let i = 0; i < outline.length; i += 1) {
    const curr = outline[i];
    const next = outline[(i + 1) % outline.length];
    const midX = (curr[0] + next[0]) / 2;
    const midY = (curr[1] + next[1]) / 2;
    parts.push(
      `Q ${curr[0].toFixed(2)} ${curr[1].toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)}`,
    );
  }
  parts.push('Z');
  return parts.join(' ');
}
