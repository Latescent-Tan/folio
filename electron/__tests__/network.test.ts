import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolioNetRequestOptions, FolioNetResponse } from '../../src/types/folioDesktop';
import { MAX_BODY_BYTES, netRequest, webUrl } from '../network';

const url = 'https://example.org/sync';
const send = vi.fn<typeof fetch>();

// Exercise the size guards without allocating 64 MiB in each test worker.
function reportedBytes(byteLength: number) {
  return Object.defineProperty(new Uint8Array(1), 'byteLength', { value: byteLength });
}

beforeEach(() => {
  send.mockReset();
  vi.stubGlobal('fetch', send);
});

afterEach(() => vi.unstubAllGlobals());

describe('desktop network bridge', () => {
  it.each([
    url, 'http://10.0.1.1/', 'http://172.16.0.1:8000/', 'http://172.31.255.254/',
    'http://192.168.1.1/', 'http://[fc00::1]/', 'http://[fd12::1]/',
  ])('defaults to GET without ambient credentials or redirects for %s', async target => {
    send.mockResolvedValue(new Response(new Uint8Array([0, 255])));
    const result: FolioNetResponse = await netRequest({
      url: target, credentials: 'include', redirect: 'follow',
    });
    expect(result.ok).toBe(true);
    expect(result.body).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(result.body)).toEqual(new Uint8Array([0, 255]));
    expect(new Request(...send.mock.calls[0])).toMatchObject({
      url: target, method: 'GET', credentials: 'omit', redirect: 'error',
    });
    expect(send.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('sends only the selected bytes with explicit authorization and retains HTTP error details', async () => {
    const bytes = new Uint8Array([42, 255, 0, 128, 42]);
    const options: FolioNetRequestOptions = {
      url, method: 'PUT', body: bytes.subarray(1, 4),
      headers: { Authorization: 'Bearer example', 'X-Sync-Id': 'abc' },
    };
    send.mockResolvedValue(new Response('conflict', {
      status: 409, statusText: 'Conflict', headers: { ETag: '"a"', 'Set-Cookie': 'session=example' },
    }));
    const reply = await netRequest(options);
    const sent = new Request(...send.mock.calls[0]);
    expect(sent.method).toBe('PUT');
    expect(sent.headers.get('authorization')).toBe('Bearer example');
    expect(sent.headers.get('x-sync-id')).toBe('abc');
    expect(new Uint8Array(await sent.arrayBuffer())).toEqual(new Uint8Array([255, 0, 128]));
    expect(reply).toMatchObject({ ok: false, status: 409, statusText: 'Conflict', headers: { etag: '"a"' } });
    expect(reply.headers).not.toHaveProperty('set-cookie');
    expect(new TextDecoder().decode(reply.body)).toBe('conflict');
  });

  it.each([
    { kind: 'UTF-8 string', body: 'résumé' },
    { kind: 'ArrayBuffer', body: new Uint8Array([0, 255]).buffer },
  ])('supports a $kind POST body and an empty 204 response', async ({ body }) => {
    send.mockResolvedValue(new Response(null, { status: 204 }));
    const reply = await netRequest({ url, method: 'POST', body });
    const sent = new Request(...send.mock.calls[0]);
    expect(sent.method).toBe('POST');
    const expected = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
    expect(new Uint8Array(await sent.arrayBuffer())).toEqual(expected);
    expect(reply.body.byteLength).toBe(0);
  });

  it('allows HEAD metadata for a resource larger than the download limit', async () => {
    const length = String(MAX_BODY_BYTES + 1);
    send.mockResolvedValue(new Response(null, { headers: { 'Content-Length': length } }));
    const reply = await netRequest({ url, method: 'HEAD' });
    expect(new Request(...send.mock.calls[0]).method).toBe('HEAD');
    expect(reply.headers['content-length']).toBe(length);
    expect(reply.body.byteLength).toBe(0);
  });

  it('restricts system links to explicit web URLs without credentials', () => {
    for (const value of [null, {}, 'not a URL', 'file:///tmp/test', 'data:,test',
      'javascript:void(0)', 'ftp://example.org/', 'https://user:pw@example.org/']) {
      expect(webUrl(value)).toBeUndefined();
    }
    expect(webUrl('http://example.org/')?.href).toBe('http://example.org/');
  });

  it('blocks malformed requests, non-web schemes and ambiguous or non-LAN HTTP hosts before fetch', async () => {
    for (const host of ['example.org', 'localhost', '127.0.0.1', '169.254.1.2', '172.15.0.1',
      '172.32.0.1', '192.169.1.1', '10.1.1.1.example.org', '192.168.0.1@example.org',
      '10.1', '012.0.0.1', '167772161', '[::1]', '[2001:db8::1]', '[::ffff:192.0.2.1]']) {
      await expect(netRequest({ url: 'http://' + host }), host).rejects.toThrow(/^ERR_URL$/);
    }
    for (const input of [null, {}, { url: 'file:///tmp/test' }, { url: 'https://user:pw@example.org' }]) {
      await expect(netRequest(input)).rejects.toThrow(/^ERR_URL$/);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects unsafe request headers case-insensitively', async () => {
    for (const name of ['Host', 'cOoKiE', 'Proxy-Authorization', 'Sec-Fetch-Site', 'Connection',
      'Transfer-Encoding', 'Content-Length', 'Origin', 'Referer', 'X-HTTP-Method-Override', 'bad name']) {
      await expect(netRequest({ url, headers: { [name]: 'x' } }), name).rejects.toThrow(/^ERR_HEADERS$/);
    }
    for (const headers of [{ X: 'a\r\nb' }, { X: 123 }, ['name'], { X: 'a', x: 'b' },
      { X: 'a'.repeat(32 * 1024) }]) {
      await expect(netRequest({ url, headers })).rejects.toThrow(/^ERR_HEADERS$/);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('validates methods, payloads and timeout bounds before connecting', async () => {
    await expect(netRequest({ url, method: 'DELETE' })).rejects.toThrow(/^ERR_METHOD$/);
    for (const request of [{ body: '' }, { method: 'HEAD', body: 'a' }, { method: 'PUT', body: {} }]) {
      await expect(netRequest({ url, ...request })).rejects.toThrow(/^ERR_BODY$/);
    }
    for (const timeoutMs of [0, 1.5, NaN, 180_001]) {
      await expect(netRequest({ url, timeoutMs })).rejects.toThrow(/^ERR_TIMEOUT$/);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('aborts the request on its own deadline and suppresses transport error details', async () => {
    send.mockImplementationOnce((_target, init) => new Promise((_resolve, reject) => {
      const signal = init!.signal!;
      signal.throwIfAborted();
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(netRequest({ url, timeoutMs: 5 })).rejects.toThrow(/^ERR_TIMEOUT$/);
    send.mockRejectedValueOnce(new TypeError('private request details'));
    await expect(netRequest({ url })).rejects.toThrow(/^ERR_NETWORK$/);
  });

  it('checks upload and declared download sizes before copying or consuming the payload', async () => {
    const body = reportedBytes(MAX_BODY_BYTES + 1);
    await expect(netRequest({ url, method: 'PUT', body })).rejects.toThrow(/^ERR_SIZE$/);
    expect(send).not.toHaveBeenCalled();
    const cancel = vi.fn();
    send.mockResolvedValue(new Response(new ReadableStream({ cancel }), {
      headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) },
    }));
    await expect(netRequest({ url })).rejects.toThrow(/^ERR_SIZE$/);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('reassembles binary chunks without exposing unused buffer capacity', async () => {
    send.mockResolvedValue(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([255, 0]));
        controller.enqueue(new Uint8Array([128]));
        controller.close();
      },
    })));
    const result = await netRequest({ url });
    expect(new Uint8Array(result.body)).toEqual(new Uint8Array([255, 0, 128]));
  });

  it('caps cumulative bytes even without a Content-Length header', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1));
        controller.enqueue(reportedBytes(MAX_BODY_BYTES));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
      cancel,
    });
    send.mockResolvedValue(new Response(body));
    await expect(netRequest({ url })).rejects.toThrow(/^ERR_SIZE$/);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('allows PROPFIND and MKCOL without body and preserves 207/201 responses', async () => {
    send.mockResolvedValueOnce(
      new Response('<multistatus/>', {
        status: 207,
        statusText: 'Multi-Status',
        headers: { 'Content-Type': 'application/xml' },
      }),
    );
    const propRes = await netRequest({
      url,
      method: 'PROPFIND',
      headers: { Authorization: 'Basic dXNlcjpwd2Q=', Depth: '0' },
    });
    expect(propRes.status).toBe(207);
    expect(propRes.ok).toBe(true);
    const sentProp = new Request(...send.mock.calls[0]);
    expect(sentProp.method).toBe('PROPFIND');
    expect(sentProp.headers.get('depth')).toBe('0');

    send.mockResolvedValueOnce(new Response(null, { status: 201, statusText: 'Created' }));
    const mkRes = await netRequest({
      url,
      method: 'MKCOL',
      headers: { Authorization: 'Basic dXNlcjpwd2Q=' },
    });
    expect(mkRes.status).toBe(201);
    expect(new Request(...send.mock.calls[1]).method).toBe('MKCOL');
  });

  it('rejects PROPFIND and MKCOL requests that include a body', async () => {
    await expect(netRequest({ url, method: 'PROPFIND', body: '<prop/>' })).rejects.toThrow(
      /^ERR_BODY$/,
    );
    await expect(netRequest({ url, method: 'MKCOL', body: 'x' })).rejects.toThrow(/^ERR_BODY$/);
    await expect(
      netRequest({ url, method: 'PROPFIND', body: new Uint8Array([1]) }),
    ).rejects.toThrow(/^ERR_BODY$/);
    expect(send).not.toHaveBeenCalled();
  });
});
