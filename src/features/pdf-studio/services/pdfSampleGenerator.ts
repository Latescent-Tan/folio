import { PDFDocument } from 'pdf-lib';

function canvasToPngBytes(canvas: HTMLCanvasElement): Uint8Array {
  const dataUrl = canvas.toDataURL('image/png');
  const base64 = dataUrl.split(',')[1] ?? '';
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function createSamplePage1Canvas(): HTMLCanvasElement {
  const w = 1190;
  const h = 1684; // A4 2x 清晰度（逻辑 595×842）
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  // 顶部清爽题头
  ctx.fillStyle = '#EAF3F0';
  ctx.fillRect(0, 0, w, 130);
  ctx.fillStyle = '#2E6F5E';
  ctx.fillRect(0, 126, w, 4);

  ctx.fillStyle = '#184439';
  ctx.font = '700 44px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('高等数学 · 极限与积分练习讲义（示例）', 72, 78);

  ctx.fillStyle = '#57606A';
  ctx.font = '500 24px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('第 1 页 / 共 2 页  ·  可测试：扩边推导 / 荧光笔 / 胶带遮答案 / 套索换笔触 / AI 框选解题', 72, 185);

  // 例题 1
  ctx.fillStyle = '#1F2937';
  ctx.font = '700 32px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('例题 1（未定式极限 · 高频考点）', 72, 265);

  ctx.font = '400 30px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('求极限：  lim (x → 0)  ( sin x − x ) / x³', 72, 330);

  // 书写草稿虚线框
  ctx.strokeStyle = '#D5D1C3';
  ctx.setLineDash([10, 8]);
  ctx.lineWidth = 2.5;
  ctx.strokeRect(72, 375, w - 144, 300);
  ctx.setLineDash([]);
  ctx.fillStyle = '#9CA3AF';
  ctx.font = '400 22px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('（手写推导区 · 可在此练习钢笔/圆珠笔/毛笔/铅笔）', 96, 420);

  // 参考答案区（适合测试胶带遮罩）
  ctx.fillStyle = '#FFF8EB';
  ctx.fillRect(72, 710, w - 144, 140);
  ctx.strokeStyle = '#F2D29B';
  ctx.lineWidth = 2;
  ctx.strokeRect(72, 710, w - 144, 140);
  ctx.fillStyle = '#8A5300';
  ctx.font = '600 26px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('参考答案区（推荐用“胶带工具”遮住再复习）：', 98, 760);
  ctx.fillStyle = '#1F2937';
  ctx.font = '600 30px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('sin x = x − x³/6 + o(x³)  ⇒  原式极限 = −1/6', 98, 815);

  // 例题 2
  ctx.fillStyle = '#1F2937';
  ctx.font = '700 32px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('例题 2（分部积分法）', 72, 945);
  ctx.font = '400 30px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('计算定积分：  ∫₀¹  x · eˣ  dx', 72, 1010);

  ctx.strokeStyle = '#D5D1C3';
  ctx.setLineDash([10, 8]);
  ctx.lineWidth = 2.5;
  ctx.strokeRect(72, 1055, w - 144, 320);
  ctx.setLineDash([]);
  ctx.fillStyle = '#9CA3AF';
  ctx.font = '400 22px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('（提示：使用 u = x, dv = eˣ dx，可先用荧光笔标出关键词再隐藏图层二刷）', 96, 1100);

  ctx.fillStyle = '#F3F8F6';
  ctx.fillRect(72, 1410, w - 144, 120);
  ctx.strokeStyle = '#C7DBD4';
  ctx.strokeRect(72, 1410, w - 144, 120);
  ctx.fillStyle = '#184439';
  ctx.font = '600 28px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('参考答案：  [ x·eˣ − eˣ ]₀¹  =  0 − (−1)  =  1', 98, 1480);

  return c;
}

function createSamplePage2Canvas(): HTMLCanvasElement {
  const w = 1190;
  const h = 1684;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#EAF3F0';
  ctx.fillRect(0, 0, w, 120);
  ctx.fillStyle = '#2E6F5E';
  ctx.fillRect(0, 116, w, 4);

  ctx.fillStyle = '#184439';
  ctx.font = '700 40px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('考前高频公式速查表（第 2 页）', 72, 74);

  const items = [
    '1. 常用等价无穷小（x → 0）：sin x ~ x，1 − cos x ~ x²/2，ln(1+x) ~ x',
    '2. 麦克劳林展开：eˣ = 1 + x + x²/2! + x³/3! + o(x³)',
    '3. 分部积分口诀：反对幂三指（反三角、对数、幂、三角、指数）',
    '4. 牛顿-莱布尼茨公式：∫ₐᵇ f(x) dx = F(b) − F(a)',
  ];

  let y = 240;
  for (const line of items) {
    ctx.fillStyle = '#FAF9F5';
    ctx.fillRect(72, y - 48, w - 144, 108);
    ctx.strokeStyle = '#E6E4DB';
    ctx.lineWidth = 2;
    ctx.strokeRect(72, y - 48, w - 144, 108);

    ctx.fillStyle = '#1F2937';
    ctx.font = '500 28px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(line, 100, y + 16);
    y += 145;
  }

  ctx.fillStyle = '#57606A';
  ctx.font = '500 26px "Google Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('自由复习笔记区（试试打开右侧“本页专属草稿区”或插入中文文本框）：', 72, 875);

  ctx.strokeStyle = '#E6E4DB';
  ctx.lineWidth = 2;
  for (let ly = 940; ly <= 1540; ly += 85) {
    ctx.beginPath();
    ctx.moveTo(72, ly);
    ctx.lineTo(w - 72, ly);
    ctx.stroke();
  }

  return c;
}

/**
 * 在浏览器端一键生成 2 页清晰中文数学示例讲义 PDF。
 * 中文全部通过系统字体绘制到高清 Canvas 再 embedPng 写入，零编码错误、零字体包负担。
 */
export async function generateSampleMathPdfBlob(): Promise<{
  blob: Blob;
  title: string;
  fileName: string;
  pageCount: number;
  fileSizeKB: number;
}> {
  const doc = await PDFDocument.create();
  const page1Bytes = canvasToPngBytes(createSamplePage1Canvas());
  const page2Bytes = canvasToPngBytes(createSamplePage2Canvas());

  const img1 = await doc.embedPng(page1Bytes);
  const p1 = doc.addPage([595, 842]);
  p1.drawImage(img1, { x: 0, y: 0, width: 595, height: 842 });

  const img2 = await doc.embedPng(page2Bytes);
  const p2 = doc.addPage([595, 842]);
  p2.drawImage(img2, { x: 0, y: 0, width: 595, height: 842 });

  const pdfBytes = await doc.save();
  const blob = new Blob([pdfBytes.slice().buffer], { type: 'application/pdf' });
  return {
    blob,
    title: '高数极限与积分 · 示例讲义',
    fileName: '高数极限与积分-示例讲义.pdf',
    pageCount: 2,
    fileSizeKB: Math.max(1, Math.round(blob.size / 1024)),
  };
}
