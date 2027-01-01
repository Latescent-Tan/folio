import { isIPv4 } from 'node:net';
import type { FolioNetRequestOptions, FolioNetResponse } from '../src/types/folioDesktop';

export const MAX_BODY_BYTES = 64 * 1024 * 1024;
const MAX_HEADER_BYTES = 32 * 1024;
const MAX_TIMEOUT_MS = 180_000;
const BLOCKED_HEADERS = new Set([
  'connection', 'content-length', 'cookie', 'cookie2', 'expect', 'forwarded', 'host',
  'keep-alive', 'origin', 'referer', 'set-cookie', 'set-cookie2', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'via', 'x-http-method', 'x-http-method-override',
  'x-method-override', '__proto__', 'constructor', 'prototype',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

// Do not resolve a name twice or accept shorthand, hex or octal IPv4 literals.
function isLanAddress(url: URL, raw: string): boolean {
  const host = url.hostname;
  if (isIPv4(host)) {
    if (raw.slice('http://'.length).split(/[:/?#]/, 1)[0] !== host) return false;
    const [a, b] = host.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return /^\[f[cd][0-9a-f]{2}:/.test(host); // IPv6 unique local addresses (fc00::/7)
}

export function webUrl(raw: unknown): URL | undefined {
  if (typeof raw !== 'string' || raw.length > 8192 || /[\x00-\x20\x7f\\]/.test(raw)) return;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(raw)?.[1];
  if (!authority || authority.includes('@')) return;
  try {
    const url = new URL(raw);
    if (!url.username && !url.password) return url;
  } catch {
    return;
  }
}

function requestHeaders(input: unknown): Headers {
  const headers = new Headers();
  if (input === undefined) return headers;
  if (!isRecord(input)) throw new Error('ERR_HEADERS');
  let bytes = 0;
  for (const [name, value] of Object.entries(input)) {
    const key = name.toLowerCase();
    if (typeof value !== 'string' || /[\x00-\x08\x0a-\x1f\x7f]/.test(value) ||
        BLOCKED_HEADERS.has(key) || /^(proxy-|sec-|x-forwarded-)/.test(key)) {
      throw new Error('ERR_HEADERS');
    }
    bytes += name.length + value.length + 4;
    if (bytes > MAX_HEADER_BYTES) throw new Error('ERR_HEADERS');
    try {
      if (headers.has(name)) throw new Error('ERR_HEADERS');
      headers.set(name, value);
    } catch {
      // Headers validation errors can include the supplied value.
      throw new Error('ERR_HEADERS');
    }
  }
  return headers;
}

function requestBody(method: FolioNetRequestOptions['method'], body: unknown) {
  if (body === undefined) return;
  if (method !== 'PUT' && method !== 'POST') throw new Error('ERR_BODY');
  if (typeof body === 'string') {
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new Error('ERR_SIZE');
    return body;
  }
  if (!(body instanceof ArrayBuffer || body instanceof Uint8Array)) throw new Error('ERR_BODY');
  if (body.byteLength > MAX_BODY_BYTES) throw new Error('ERR_SIZE');
  // Only send the view's bytes, never adjacent data in its backing buffer.
  return body instanceof ArrayBuffer ? body : new Uint8Array(body).buffer;
}

class ResponseTooLarge extends Error {}

async function readBody(response: Response, head: boolean): Promise<ArrayBuffer> {
  if (!response.body || head) return new ArrayBuffer(0);
  const reader = response.body.getReader();
  // Content-Length can be absent, wrong or refer to compressed bytes. Bound
  // the decoded stream independently, including on HTTP error responses.
  let data = new Uint8Array(0);
  let length = 0;
  try {
    if (Number(response.headers.get('content-length')) > MAX_BODY_BYTES) throw new ResponseTooLarge();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const next = length + value.byteLength;
      if (next > MAX_BODY_BYTES) throw new ResponseTooLarge();
      if (next > data.length) {
        const larger = new Uint8Array(Math.min(MAX_BODY_BYTES, Math.max(next, data.length * 2)));
        larger.set(data);
        data = larger;
      }
      data.set(value, length);
      length = next;
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return data.length === length ? data.buffer : data.buffer.slice(0, length);
}

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PROPFIND', 'MKCOL']);

export async function netRequest(request: unknown): Promise<FolioNetResponse> {
  if (!isRecord(request) || typeof request.url !== 'string') throw new Error('ERR_URL');
  const url = webUrl(request.url);
  if (!url || (url.protocol === 'http:' && !isLanAddress(url, request.url))) {
    throw new Error('ERR_URL');
  }
  const { method = 'GET', timeoutMs = 15_000 } = request;
  if (typeof method !== 'string' || !ALLOWED_METHODS.has(method)) {
    throw new Error('ERR_METHOD');
  }
  const typedMethod = method as NonNullable<FolioNetRequestOptions['method']>;
  if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) throw new Error('ERR_TIMEOUT');
  const headers = requestHeaders(request.headers);
  const body = requestBody(typedMethod, request.body);
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    // Only explicitly supported options cross IPC. Use Node fetch, independent
    // of the renderer session's cookie jar and ambient credentials.
    const response = await fetch(url, {
      method: typedMethod, headers, body, signal,
      credentials: 'omit',
      redirect: 'error',
    });
    const responseHeaders = Object.fromEntries(response.headers);
    delete responseHeaders['set-cookie'];
    delete responseHeaders['set-cookie2'];
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
      body: await readBody(response, typedMethod === 'HEAD'),
    };
  } catch (error) {
    if (error instanceof ResponseTooLarge) throw new Error('ERR_SIZE');
    throw new Error(signal.aborted ? 'ERR_TIMEOUT' : 'ERR_NETWORK');
  }
}
