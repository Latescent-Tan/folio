import { extname, isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const APP_SCHEME = 'folio';
export const APP_HOST = 'app';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
export const APP_ENTRY = `${APP_ORIGIN}/index.html`;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream',
  '.bcmap': 'application/octet-stream',
  '.wasm': 'application/wasm',
};

export function mimeTypeForPath(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Safely map a `folio://app/...` request URL to a file strictly inside `distDir`.
 * Rejects wrong hosts, malformed percent-encoding, backslashes, null bytes, and path traversal.
 */
export function resolveAppAssetPath(distDir: string, rawUrl: string): string | undefined {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.hostname !== APP_HOST) return undefined;

  let decodedRaw: string;
  let decoded: string;
  try {
    decodedRaw = decodeURIComponent(rawUrl);
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return undefined;
  }
  if (/(?:^|\/)\.\.(?:\/|$)/.test(decodedRaw)) return undefined;
  if (decoded.includes('\0') || decoded.includes('\\')) return undefined;
  if (decoded.split('/').some(segment => segment === '..')) return undefined;

  const relPart = decoded.replace(/^\/+/, '') || 'index.html';
  const root = resolve(distDir);
  const target = resolve(root, relPart);
  const rel = relative(root, target);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return undefined;
  return target;
}

export function createAppProtocolHandler(
  distDir: string,
  fetchFile: (fileUrl: string) => Promise<Response>,
) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }
    const filePath = resolveAppAssetPath(distDir, request.url);
    if (!filePath) {
      return new Response('Not Found', { status: 404 });
    }
    try {
      const upstream = await fetchFile(pathToFileURL(filePath).href);
      if (!upstream.ok) {
        return new Response('Not Found', { status: 404 });
      }
      const headers = new Headers(upstream.headers);
      headers.set('content-type', mimeTypeForPath(filePath));
      return new Response(request.method === 'HEAD' ? null : upstream.body, {
        status: upstream.status,
        headers,
      });
    } catch {
      return new Response('Not Found', { status: 404 });
    }
  };
}
