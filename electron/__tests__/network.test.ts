import { afterEach, describe, expect, it, vi } from 'vitest';
import { netRequest, webUrl } from '../network';

afterEach(() => vi.unstubAllGlobals());

describe('desktop network boundary', () => {
  it.each([
    'https://example.org/sync', 'http://10.0.1.1/', 'http://172.16.0.1:8000/',
    'http://172.31.255.254/', 'http://192.168.1.1/', 'http://[fd12::1]/',
  ])('only sends a bounded, credential-free GET to %s', async url => {
    const send = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', send);
    expect(await netRequest({ url, method: 'DELETE', headers: { Cookie: 'ignored' } }))
      .toEqual({ status: 200, text: 'ok' });
    expect(send).toHaveBeenCalledWith(new URL(url), {
      method: 'GET', credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal),
    });
  });

  it('rejects non-web links and embedded credentials even for the system browser', () => {
    for (const value of [null, {}, 'not a URL', 'file:///tmp/test', 'data:,test',
      'javascript:void(0)', 'ftp://example.org/', 'https://user:pw@example.org/']) {
      expect(webUrl(value)).toBeUndefined();
    }
    expect(webUrl('http://example.org/')?.href).toBe('http://example.org/');
  });

  it('does not send plaintext requests to public, ambiguous or local-service addresses', async () => {
    const send = vi.fn();
    vi.stubGlobal('fetch', send);
    for (const host of ['example.org', 'localhost', '127.0.0.1', '169.254.1.2', '172.15.0.1',
      '172.32.0.1', '192.169.1.1', '10.1.1.1.example.org', '192.168.0.1@example.org',
      '[::1]', '[2001:db8::1]', '[::ffff:192.0.2.1]']) {
      expect(await netRequest({ url: 'http://' + host })).toEqual({ error: 'ERR_URL' });
    }
    expect(await netRequest(null)).toEqual({ error: 'ERR_URL' });
    expect(send).not.toHaveBeenCalled();
  });

  it('caps streamed bytes without relying on Content-Length', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });
    vi.stubGlobal('fetch', async () => new Response(body));
    expect(await netRequest({ url: 'https://example.org/' })).toEqual({ error: 'ERR_SIZE' });
  });

  it('keeps underlying error details private', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('private request details')));
    expect(await netRequest({ url: 'https://example.org/' })).toEqual({ error: 'ERR_NETWORK' });
  });
});
