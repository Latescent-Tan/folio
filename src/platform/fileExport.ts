import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { readBlobAsArrayBuffer } from '../services/backup/blobCompat';

/**
 * 分块安全转 Base64（每块 32 KB），避免大 PDF / ZIP 使用 String.fromCharCode(...bytes) 触发栈溢出。
 */
export function bytesToBase64Chunked(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let chunk = '';
    for (let j = 0; j < sub.length; j += 1) {
      chunk += String.fromCharCode(sub[j]);
    }
    parts.push(chunk);
  }
  return btoa(parts.join(''));
}

export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function sanitizeFileName(raw: string, fallback = 'export.bin'): string {
  const cleaned = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return cleaned || fallback;
}

export interface SaveExportResult {
  savedPath?: string;
  shared?: boolean;
  notice?: string;
}

function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Safari may start reading the download after the click handler returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/**
 * 统一跨平台文件导出：
 * - 网页端：保持原 <a download> 方式，零改动。
 * - 安卓 APK：
 *   1. 优先尝试写入手机可见目录 Documents/Folio/<fileName>（部分国产机型受限会温和降级）；
 *   2. 同时写入应用 Cache 目录通过 Capacitor FileProvider 安全 URI 调起系统分享面板，
 *      确保在所有国产安卓手机上稳定可保存、可转发。
 */
export async function saveOrShareExportFile(params: {
  blob: Blob;
  fileName: string;
  mimeType?: string;
  shareTitle?: string;
}): Promise<SaveExportResult> {
  const safeName = sanitizeFileName(params.fileName);
  const isNative = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

  if (!isNative) {
    triggerBrowserDownload(params.blob, safeName);
    return { savedPath: safeName };
  }

  const buffer = await readBlobAsArrayBuffer(params.blob);
  const base64Data = bytesToBase64Chunked(new Uint8Array(buffer));

  let savedToDocs = false;
  let docsNotice = '';
  const docsRelPath = `Folio/${safeName}`;

  try {
    await Filesystem.writeFile({
      path: docsRelPath,
      data: base64Data,
      directory: Directory.Documents,
      recursive: true,
    });
    savedToDocs = true;
  } catch {
    docsNotice = '受当前手机系统分区存储限制，未能直接写入 Documents 目录，已改为调起系统分享/另存为。';
  }

  const cacheRelPath = `exports/${safeName}`;
  let shared = false;
  try {
    const written = await Filesystem.writeFile({
      path: cacheRelPath,
      data: base64Data,
      directory: Directory.Cache,
      recursive: true,
    });
    let fileUri = written.uri;
    if (!fileUri) {
      const uriRes = await Filesystem.getUri({
        path: cacheRelPath,
        directory: Directory.Cache,
      });
      fileUri = uriRes.uri;
    }
    await Share.share({
      title: params.shareTitle || safeName,
      url: fileUri,
      dialogTitle: `保存或分享「${safeName}」`,
    });
    shared = true;
  } catch {
    // 用户取消分享面板或系统拒绝分享时不视作崩溃
  }

  if (savedToDocs) {
    return {
      savedPath: `Documents/${docsRelPath}`,
      shared,
      notice: `已保存到手机「Documents/Folio/${safeName}」${shared ? '并打开系统分享面板' : ''}。`,
    };
  }
  return {
    shared,
    notice: docsNotice || (shared ? `已通过系统分享导出「${safeName}」。` : `未能完成导出，请重试。`),
  };
}
