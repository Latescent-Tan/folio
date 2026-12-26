export interface CompressedImageResult {
  dataUrl: string;
  width: number;
  height: number;
  sizeKB: number;
  originalSizeKB: number;
}

export interface CompressOptions {
  /** 长边最大像素，默认 1280px，兼顾公式下标清晰度、上传速度与本地存储体积 */
  maxLongEdge?: number;
  /** JPEG 压缩质量，默认 0.8 */
  quality?: number;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片读取失败，请重新选择 JPG/PNG/WebP 图片'));
    img.src = src;
  });
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('图片转换失败'));
      }
    };
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(blob);
  });
}

export function estimateDataUrlSizeKB(dataUrl: string): number {
  const base64Part = dataUrl.split(',')[1] ?? '';
  const bytes = Math.round((base64Part.length * 3) / 4);
  return Math.max(1, Math.round(bytes / 1024));
}

/**
 * 在浏览器端对拍照/上传的大图进行轻量化压缩：
 * - 长边不超过 1280px（保证数学公式、根号、角标清晰可读并缩短上传等待时间）
 * - 自动铺白底避免透明 PNG 转 JPEG 变黑
 */
export async function compressImageFile(
  file: File | Blob,
  options: CompressOptions = {},
): Promise<CompressedImageResult> {
  const maxLongEdge = options.maxLongEdge ?? 1280;
  const quality = options.quality ?? 0.8;
  const originalSizeKB = Math.max(1, Math.round(file.size / 1024));

  const rawDataUrl = await readBlobAsDataUrl(file);
  const img = await loadImageElement(rawDataUrl);

  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;
  const longEdge = Math.max(srcWidth, srcHeight);
  const scale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;

  const targetWidth = Math.max(1, Math.round(srcWidth * scale));
  const targetHeight = Math.max(1, Math.round(srcHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      dataUrl: rawDataUrl,
      width: srcWidth,
      height: srcHeight,
      sizeKB: originalSizeKB,
      originalSizeKB,
    };
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  const compressedUrl = canvas.toDataURL('image/jpeg', quality);
  const compressedSizeKB = estimateDataUrlSizeKB(compressedUrl);

  // 如果原图本身很小且压缩后反而更大，保留原图
  if (compressedSizeKB > originalSizeKB && scale === 1 && file.type.startsWith('image/')) {
    return {
      dataUrl: rawDataUrl,
      width: srcWidth,
      height: srcHeight,
      sizeKB: originalSizeKB,
      originalSizeKB,
    };
  }

  return {
    dataUrl: compressedUrl,
    width: targetWidth,
    height: targetHeight,
    sizeKB: compressedSizeKB,
    originalSizeKB,
  };
}
