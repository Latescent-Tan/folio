import { PDFDocument, rgb } from 'pdf-lib';
import type { PackAssetRecord, PaperTemplateType } from '../../db/types';
import { translate } from '../../i18n';
import { drawTemplatePage } from '../../features/pdf-studio/services/notebookGenerator';
import { readBlobAsArrayBuffer } from '../backup/blobCompat';
import { PackError } from './types';
import { sanitizeAndValidateSvg } from './validators';

const PAGE_W = 595;
const PAGE_H = 842;

/**
 * Safely rasterize any validated pack asset Blob (PNG/JPEG/GIF/WEBP/SVG) into a PNG data URL
 * or raw PNG bytes using an isolated Image + Canvas context. Always revokes its object URL.
 */
async function loadAssetImage(asset: PackAssetRecord): Promise<{
  img: HTMLImageElement;
  cleanup: () => void;
}> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new PackError('svg_requires_dom', 'no-dom-raster');
  }
  let safeBlob = asset.blob;
  if (asset.mime === 'image/svg+xml') {
    // Re-sanitize defensively right before rendering into an <img>
    const buf = await readBlobAsArrayBuffer(asset.blob);
    const clean = sanitizeAndValidateSvg(new Uint8Array(buf));
    safeBlob = new Blob([clean.bytes.slice().buffer], { type: 'image/svg+xml' });
  }
  const objectUrl = URL.createObjectURL(safeBlob);
  const cleanup = () => {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      // Ignore revoke errors
    }
  };

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new PackError('invalid_signature', 'image-decode'));
      el.src = objectUrl;
    });
    return { img, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

export async function rasterizeAssetToPngDataUrl(
  asset: PackAssetRecord,
  options: { maxLongEdge?: number; background?: string } = {},
): Promise<{ dataUrl: string; width: number; height: number }> {
  const maxLongEdge = options.maxLongEdge ?? 1200;
  const { img, cleanup } = await loadAssetImage(asset);
  try {
    const srcW = Math.max(1, img.naturalWidth || asset.width || 256);
    const srcH = Math.max(1, img.naturalHeight || asset.height || 256);
    const longEdge = Math.max(srcW, srcH);
    const ratio = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
    const targetW = Math.max(1, Math.round(srcW * ratio));
    const targetH = Math.max(1, Math.round(srcH * ratio));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new PackError('svg_requires_dom', 'no-canvas-2d');
    }
    if (options.background) {
      ctx.fillStyle = options.background;
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetW, targetH);
    return {
      dataUrl: canvas.toDataURL('image/png'),
      width: targetW,
      height: targetH,
    };
  } finally {
    cleanup();
  }
}

function pngDataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function rasterizeAssetToPngBytes(
  asset: PackAssetRecord,
  options: { maxLongEdge?: number; background?: string } = {},
): Promise<Uint8Array> {
  const res = await rasterizeAssetToPngDataUrl(asset, options);
  return pngDataUrlToBytes(res.dataUrl);
}

/**
 * Resolve bytes suitable for pdf-lib embedding. Supports direct PNG/JPEG bytes when available
 * (enabling headless tests without DOM), or rasterizes SVG/WEBP/GIF through Canvas in browsers.
 */
async function embedPackAssetImage(
  pdfDoc: PDFDocument,
  asset: PackAssetRecord,
) {
  if (asset.mime === 'image/png') {
    const bytes = new Uint8Array(await readBlobAsArrayBuffer(asset.blob));
    return pdfDoc.embedPng(bytes);
  }
  if (asset.mime === 'image/jpeg') {
    const bytes = new Uint8Array(await readBlobAsArrayBuffer(asset.blob));
    return pdfDoc.embedJpg(bytes);
  }
  const pngBytes = await rasterizeAssetToPngBytes(asset, {
    maxLongEdge: 1600,
    background: '#FFFEFA',
  });
  return pdfDoc.embedPng(pngBytes);
}

function drawFittedImageOnPage(
  page: ReturnType<PDFDocument['addPage']>,
  image: Awaited<ReturnType<PDFDocument['embedPng']>>,
  mode: 'contain' | 'cover',
): void {
  page.drawRectangle({
    x: 0,
    y: 0,
    width: PAGE_W,
    height: PAGE_H,
    color: rgb(0.996, 0.994, 0.98),
  });

  const dims = image.scale(1);
  const srcW = Math.max(1, dims.width);
  const srcH = Math.max(1, dims.height);
  const scale =
    mode === 'cover'
      ? Math.max(PAGE_W / srcW, PAGE_H / srcH)
      : Math.min(PAGE_W / srcW, PAGE_H / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const x = (PAGE_W - drawW) / 2;
  const y = (PAGE_H - drawH) / 2;
  page.drawImage(image, { x, y, width: drawW, height: drawH });
}

/**
 * Create a self-contained notebook PDF combining:
 * - optional coverAsset on page 1 ONLY
 * - either a built-in vector paper template (or JSON template pack asset) OR a rasterized image template background on all body pages
 * Deleting the pack asset afterwards never damages the created notebook document.
 */
export async function createNotebookWithPackAssets(params: {
  baseTemplate: PaperTemplateType;
  templateAsset?: PackAssetRecord | null;
  coverAsset?: PackAssetRecord | null;
  initialPages?: number;
}): Promise<{
  blob: Blob;
  pageCount: number;
  fileSizeKB: number;
  sectionLabels: string[];
  effectiveTemplate: PaperTemplateType;
}> {
  const bodyCount = Math.max(1, Math.min(20, Math.floor(params.initialPages ?? 2) || 2));
  const effectiveTemplate: PaperTemplateType =
    params.templateAsset?.builtinTemplate ?? params.baseTemplate;

  const doc = await PDFDocument.create();

  // Page 1 cover (optional, never repeated on subsequent pages)
  let hasCover = false;
  if (params.coverAsset) {
    const coverImg = await embedPackAssetImage(doc, params.coverAsset);
    const coverPage = doc.addPage([PAGE_W, PAGE_H]);
    drawFittedImageOnPage(coverPage, coverImg, 'contain');
    hasCover = true;
  }

  // Body pages: either imported image template background or built-in vector template
  if (params.templateAsset && !params.templateAsset.builtinTemplate) {
    const tplImg = await embedPackAssetImage(doc, params.templateAsset);
    for (let i = 0; i < bodyCount; i += 1) {
      const page = doc.addPage([PAGE_W, PAGE_H]);
      drawFittedImageOnPage(page, tplImg, 'contain');
    }
  } else {
    for (let i = 0; i < bodyCount; i += 1) {
      drawTemplatePage(doc, effectiveTemplate);
    }
  }

  const totalPages = doc.getPageCount();
  const bytes = await doc.save();
  const blob = new Blob([bytes.slice().buffer], { type: 'application/pdf' });
  const sectionLabels = Array.from({ length: totalPages }, (_, idx) =>
    hasCover && idx === 0
      ? translate('pack.pageCoverLabel')
      : translate('pdf.pageLabel', { page: hasCover ? idx : idx + 1 }),
  );

  return {
    blob,
    pageCount: totalPages,
    fileSizeKB: Math.max(1, Math.round(blob.size / 1024)),
    sectionLabels,
    effectiveTemplate,
  };
}
