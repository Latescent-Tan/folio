import type { PaperTemplateType } from '../../../db/types';

export interface PaperTemplateOption {
  id: PaperTemplateType;
  label: string;
  description: string;
  shortTag: string;
}

export const PAPER_TEMPLATE_OPTIONS: PaperTemplateOption[] = [
  {
    id: 'lined',
    label: '横线纸',
    description: '清爽 28pt 行距 + 左侧页边红线，适合课堂文字速记与推导。',
    shortTag: '横线纸',
  },
  {
    id: 'grid',
    label: '方格纸',
    description: '18pt 等距坐标方格（每 5 格略深），适合画函数图、电路与矩阵。',
    shortTag: '方格纸',
  },
  {
    id: 'dot',
    label: '点阵纸',
    description: '20pt 柔和点阵底纹，兼顾自由书写与排版对齐。',
    shortTag: '点阵纸',
  },
  {
    id: 'cornell',
    label: '康奈尔笔记纸',
    description: '顶部主题 · 左侧线索栏 · 右侧笔记区 · 底部总结区，复习效率翻倍。',
    shortTag: '康奈尔纸',
  },
];

export function getPaperTemplateLabel(template?: PaperTemplateType): string {
  if (!template) return '';
  return PAPER_TEMPLATE_OPTIONS.find((t) => t.id === template)?.shortTag ?? '空白本';
}
