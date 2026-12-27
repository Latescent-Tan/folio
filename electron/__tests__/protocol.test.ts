import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  APP_ENTRY,
  createAppProtocolHandler,
  mimeTypeForPath,
  resolveAppAssetPath,
} from '../protocol';

describe('folio:// custom protocol handler', () => {
  const distDir = resolve('dist');

  it('resolves root and bundled assets strictly inside distDir', () => {
    expect(resolveAppAssetPath(distDir, 'folio://app/')).toBe(resolve(distDir, 'index.html'));
    expect(resolveAppAssetPath(distDir, APP_ENTRY)).toBe(resolve(distDir, 'index.html'));
    expect(resolveAppAssetPath(distDir, 'folio://app/pdfjs/pdf.worker.compat.mjs')).toBe(
      resolve(distDir, 'pdfjs/pdf.worker.compat.mjs'),
    );
    expect(resolveAppAssetPath(distDir, 'folio://app/pdfjs/cmaps/UniGB-UTF16-H.bcmap')).toBe(
      resolve(distDir, 'pdfjs/cmaps/UniGB-UTF16-H.bcmap'),
    );
  });

  it('rejects wrong hosts, wrong schemes, traversal, backslashes, and malformed encoding', () => {
    const blocked = [
      'https://app/index.html',
      'folio://evil/index.html',
      'folio://app/../package.json',
      'folio://app/%2e%2e/package.json',
      'folio://app/..%2fpackage.json',
      'folio://app/assets/%2e%2e/%2e%2e/package.json',
      'folio://app/..\\package.json',
      'folio://app/%00index.html',
      'folio://app/%E0%A4%A',
    ];
    for (const url of blocked) {
      expect(resolveAppAssetPath(distDir, url), `expected blocked: ${url}`).toBeUndefined();
    }
  });

  it('serves ES module worker with text/javascript MIME type and blocks non-GET methods', async () => {
    const fetchFile = vi.fn(async () => new Response('export default 1;', { status: 200 }));
    const handler = createAppProtocolHandler(distDir, fetchFile);

    const mjsRes = await handler(new Request('folio://app/pdfjs/pdf.worker.compat.mjs'));
    expect(mjsRes.status).toBe(200);
    expect(mjsRes.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(await mjsRes.text()).toBe('export default 1;');

    const headRes = await handler(
      new Request('folio://app/index.html', { method: 'HEAD' }),
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('text/html; charset=utf-8');

    const postRes = await handler(new Request(APP_ENTRY, { method: 'POST' }));
    expect(postRes.status).toBe(405);

    const traversalRes = await handler(new Request('folio://app/..%2fpackage.json'));
    expect(traversalRes.status).toBe(404);

    const wrongHostRes = await handler(new Request('folio://evil/index.html'));
    expect(wrongHostRes.status).toBe(404);
  });

  it('maps core web and PDF.js asset extensions cleanly', () => {
    expect(mimeTypeForPath('worker.mjs')).toBe('text/javascript; charset=utf-8');
    expect(mimeTypeForPath('style.css')).toBe('text/css; charset=utf-8');
    expect(mimeTypeForPath('font.woff2')).toBe('font/woff2');
    expect(mimeTypeForPath('icon.svg')).toBe('image/svg+xml');
    expect(mimeTypeForPath('engine.wasm')).toBe('application/wasm');
    expect(mimeTypeForPath('UniGB.bcmap')).toBe('application/octet-stream');
  });
});
