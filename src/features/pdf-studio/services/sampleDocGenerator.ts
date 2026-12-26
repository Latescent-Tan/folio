import type { DocumentFormatCategory } from '../../../db/types';
import { DEFAULT_LOCKED_WIDTHS } from './documentRegistry';

export interface GeneratedSampleDoc {
  title: string;
  fileName: string;
  docType: DocumentFormatCategory;
  fileExtension: string;
  mimeType: string;
  subject: string;
  tags: string[];
  blob: Blob;
  pageCount: number;
  lockedBaseWidth: number;
  sectionLabels: string[];
}

/**
 * 生成 2 页中文高等数学 Markdown 示例讲义（含 KaTeX 公式与表格，离线即用）
 */
export function generateSampleMarkdownDoc(): GeneratedSampleDoc {
  const md = `# 高等数学：定积分与泰勒展开速查讲义

本讲义用于离线体验 **Markdown 固定宽（760px）防漂移批注**：无论在电脑、平板竖屏还是手机打开，手写笔迹都会牢牢钉在对应公式位置。

## 一、常用麦克劳林展开式

当 $x \\to 0$ 时，以下展开在极限计算中高频出现：

$$
e^x = 1 + x + \\frac{x^2}{2!} + \\frac{x^3}{3!} + o(x^3)
$$

$$
\\sin x = x - \\frac{x^3}{6} + o(x^3), \\qquad \\cos x = 1 - \\frac{x^2}{2} + \\frac{x^4}{24} + o(x^4)
$$

$$
\\ln(1+x) = x - \\frac{x^2}{2} + \\frac{x^3}{3} + o(x^3)
$$

| 函数 | 常见等价无穷小 ($x \\to 0$) | 易错提醒 |
| :--- | :--- | :--- |
| $\\sin x$ | $x$ | 加减法消去时必须展开到三阶 |
| $1 - \\cos x$ | $\\frac{1}{2}x^2$ | 别漏掉系数 $\\frac{1}{2}$ |
| $\\tan x - \\sin x$ | $\\frac{1}{2}x^3$ | 考研/期中常考陷阱题 |

## 二、牛顿-莱布尼茨公式与分部积分

若 $F'(x) = f(x)$ 在 $[a, b]$ 上连续，则：

$$
\\int_a^b f(x)\\,\\mathrm{d}x = F(b) - F(a)
$$

分部积分口诀（反对幂指三）：

$$
\\int u\\,\\mathrm{d}v = uv - \\int v\\,\\mathrm{d}u
$$

### 随堂小练（试着在这里用红笔圈出解题关键！）

1. 求极限 $\\displaystyle \\lim_{x \\to 0} \\frac{e^x - 1 - x - \\frac{1}{2}x^2}{x^3}$。
2. 计算定积分 $\\displaystyle \\int_0^{\\pi} x \\sin x\\,\\mathrm{d}x$。
3. 思考：如何用「胶带遮罩」遮住上面表格的右列，然后切到「二刷批注层」默写自测？

> 小贴士：你也可以用「AI 框选」直接框住第 1 题，调用 V1 识图模型帮你启发引导解题！
`;
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  return {
    title: '示例讲义：高数泰勒与定积分（Markdown）',
    fileName: '高数泰勒与定积分讲义.md',
    docType: 'markdown',
    fileExtension: '.md',
    mimeType: 'text/markdown',
    subject: '高等数学',
    tags: ['示例', '公式'],
    blob,
    pageCount: 2,
    lockedBaseWidth: DEFAULT_LOCKED_WIDTHS.markdown,
    sectionLabels: ['第 1 页', '第 2 页'],
  };
}

/**
 * 生成 12 列 × 40 行宽 CSV 实验数据表（实测动态列宽锁定 > 1120px 横向滑动 + 分页冻结表头）
 */
export function generateSampleWideCsvDoc(): GeneratedSampleDoc {
  const headers = [
    '序号',
    '实验小组',
    '测量日期',
    '环境温度(℃)',
    '大气压(kPa)',
    '电压 U(V)',
    '电流 I(mA)',
    '实测电阻 R(Ω)',
    '理论阻值(Ω)',
    '相对误差(%)',
    '公式核验备注',
    '指导老师评语',
  ];
  const lines = [headers.join(',')];
  for (let i = 1; i <= 40; i += 1) {
    const group = `物理实验${((i - 1) % 6) + 1}组`;
    const u = (1.5 + i * 0.2).toFixed(2);
    const cur = (12.4 + (i % 7) * 1.1).toFixed(1);
    const r = ((Number(u) / (Number(cur) / 1000))).toFixed(1);
    const err = (((Number(r) - 150) / 150) * 100).toFixed(2);
    const note = i % 5 === 0 ? '"含逗号备注,需复核读数"' : '欧姆定律拟合正常';
    const comment = i % 4 === 0 ? '注意有效数字位数' : '数据记录清晰规范';
    lines.push(
      [
        i,
        group,
        `2026-12-${String((i % 28) + 1).padStart(2, '0')}`,
        (22.1 + (i % 5) * 0.3).toFixed(1),
        (101.2 + (i % 3) * 0.1).toFixed(1),
        u,
        cur,
        r,
        '150.0',
        err,
        note,
        comment,
      ].join(','),
    );
  }
  const csv = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  return {
    title: '示例宽表：大学物理实验数据记录（CSV）',
    fileName: '大学物理实验宽表.csv',
    docType: 'excel',
    fileExtension: '.csv',
    mimeType: 'text/csv',
    subject: '大学物理',
    tags: ['示例', '宽表'],
    blob,
    pageCount: 2,
    lockedBaseWidth: 1620,
    sectionLabels: ['CSV 数据表 (1/2)', 'CSV 数据表 (2/2)'],
  };
}

/**
 * 生成 1800×1200 高清函数相图 PNG（实测原图高清保留 + 逻辑坐标归一化至 1000×667）
 */
export async function generateSampleHighResImageDoc(): Promise<GeneratedSampleDoc> {
  const canvas = document.createElement('canvas');
  canvas.width = 1800;
  canvas.height = 1200;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建示例高清图片。');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, 1800, 1200);

  // 淡网格
  ctx.strokeStyle = '#ECE9DF';
  ctx.lineWidth = 2;
  for (let x = 120; x < 1720; x += 80) {
    ctx.beginPath();
    ctx.moveTo(x, 120);
    ctx.lineTo(x, 1080);
    ctx.stroke();
  }
  for (let y = 120; y < 1080; y += 80) {
    ctx.beginPath();
    ctx.moveTo(120, y);
    ctx.lineTo(1720, y);
    ctx.stroke();
  }

  // 坐标轴
  ctx.strokeStyle = '#1F2937';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(140, 600);
  ctx.lineTo(1680, 600);
  ctx.moveTo(900, 1060);
  ctx.lineTo(900, 140);
  ctx.stroke();

  // 标题与小字下标（测试高清缩放不发糊）
  ctx.fillStyle = '#184439';
  ctx.font = 'bold 42px "Google Sans", "Microsoft YaHei", sans-serif';
  ctx.fillText('阻尼振动高清相图与响应曲线（1800×1200 原始分辨率）', 140, 86);
  ctx.fillStyle = '#57606A';
  ctx.font = '26px "Google Sans", "Microsoft YaHei", sans-serif';
  ctx.fillText('x(t) = A₀·e^(-γt)·cos(ω₁t + φ₀)   |   放大查看下标依然清晰锐利', 140, 1138);

  // 绘制阻尼曲线
  ctx.strokeStyle = '#2E6F5E';
  ctx.lineWidth = 5;
  ctx.beginPath();
  for (let px = 0; px <= 1480; px += 4) {
    const t = px / 120;
    const yVal = Math.exp(-0.22 * t) * Math.cos(2.6 * t);
    const x = 160 + px;
    const y = 600 - yVal * 360;
    if (px === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // 绘制包络虚线
  ctx.strokeStyle = '#B91C1C';
  ctx.lineWidth = 3;
  ctx.setLineDash([12, 10]);
  for (const sign of [1, -1]) {
    ctx.beginPath();
    for (let px = 0; px <= 1480; px += 8) {
      const t = px / 120;
      const yVal = sign * Math.exp(-0.22 * t);
      const x = 160 + px;
      const y = 600 - yVal * 360;
      if (px === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('导出 PNG 失败'))),
      'image/png',
    );
  });

  return {
    title: '示例高清图：阻尼振动相图（1800×1200）',
    fileName: '阻尼振动高清相图.png',
    docType: 'image',
    fileExtension: '.png',
    mimeType: 'image/png',
    subject: '大学物理',
    tags: ['示例', '高清图'],
    blob,
    pageCount: 1,
    lockedBaseWidth: 1000,
    sectionLabels: ['第 1 页'],
  };
}
