import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { base64ToBytes, bytesToBase64Chunked } from './fileExport';
import { readBlobAsArrayBuffer } from '../services/backup/blobCompat';

/**
 * 跨平台网络请求适配层（Transport Adapter）
 *
 * - browser_direct（网页端）：浏览器直连 AI 服务商接口，遇 CORS 给出大白话提示。
 * - native_http（Android APK / V5a）：通过自定义 Capacitor 插件 NativeHttp（OkHttp 4，Apache-2.0）
 *   走系统原生 HTTP 通道，彻底绕过 CORS，原生支持 WebDAV PROPFIND/MKCOL、≥180s 超时、
 *   207/400/401/402/429 状态码原样透传以及大文件磁盘临时文件中转防 OOM。
 * - stateless_proxy（V5b / 线上网页可选）：轻量无状态转发，Key 仅内存瞬时透传。
 */
export type TransportMode = 'browser_direct' | 'stateless_proxy' | 'native_http';

export function isNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export function getActiveTransportMode(): TransportMode {
  return isNativeAndroid() ? 'native_http' : 'browser_direct';
}

export const ACTIVE_TRANSPORT_MODE: TransportMode = getActiveTransportMode();

export interface TransportFetchOptions extends RequestInit {
  timeoutMs?: number;
}

export interface NativeHttpMultipartPart {
  name: string;
  kind: 'text' | 'file' | 'base64';
  value: string;
  fileName?: string;
  contentType?: string;
}

export interface NativeHttpRequestPayload {
  url: string;
  method: string;
  headers: Record<string, string>;
  timeoutMs: number;
  bodyType: 'none' | 'text' | 'base64' | 'file' | 'multipart';
  body?: string;
  contentType?: string;
  parts?: NativeHttpMultipartPart[];
  responseType?: 'auto' | 'binary' | 'text';
}

export interface NativeHttpResponsePayload {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
  responseFilePath?: string;
}

export interface NativeHttpStreamEvent {
  streamId: string;
  type: 'open' | 'line' | 'non_stream_body' | 'http_error' | 'aborted' | 'error' | 'done';
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  contentType?: string;
  line?: string;
  bodyText?: string;
  message?: string;
}

interface NativeHttpPluginContract {
  request(options: NativeHttpRequestPayload): Promise<NativeHttpResponsePayload>;
  startStream(options: {
    streamId: string;
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
    contentType?: string;
    timeoutMs: number;
  }): Promise<{ streamId: string }>;
  cancelStream(options: { streamId: string }): Promise<void>;
  addListener(
    eventName: 'nativeHttpStream',
    listenerFunc: (event: NativeHttpStreamEvent) => void,
  ): Promise<PluginListenerHandle>;
}

const NativeHttp = registerPlugin<NativeHttpPluginContract>('NativeHttp');

const LARGE_BODY_FILE_THRESHOLD_BYTES = 1024 * 1024; // > 1 MB 走磁盘临时文件中转防 OOM
const DEFAULT_NATIVE_TIMEOUT_MS = 180_000;

function normalizeHeaders(input?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  if (input instanceof Headers) {
    input.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  if (Array.isArray(input)) {
    for (const [k, v] of input) out[k] = v;
    return out;
  }
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined) out[k] = String(v);
  }
  return out;
}

function getHeaderCaseInsensitive(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function guessWantBinary(url: string, headers: Record<string, string>): boolean {
  const accept = getHeaderCaseInsensitive(headers, 'accept') ?? '';
  if (/application\/zip|octet-stream/i.test(accept)) return true;
  return /\.zip(\?|$)|alt=media/i.test(url);
}

/**
 * 将原生层返回的状态码/头/正文还原为标准 Web Response（确保 204、207、400、401、402、429 原样透传）
 */
export function buildResponseFromNativeResult(
  nativeResp: NativeHttpResponsePayload,
  binaryBytes?: Uint8Array,
): Response {
  const status = nativeResp.status >= 200 && nativeResp.status <= 599 ? nativeResp.status : 500;
  const respHeaders = new Headers();
  for (const [k, v] of Object.entries(nativeResp.headers ?? {})) {
    try {
      // 跳过已由原生层自动解压或可能与实际字节数不符的头
      if (/^(content-length|content-encoding|transfer-encoding)$/i.test(k)) continue;
      respHeaders.set(k, v);
    } catch {
      // 忽略非法响应头
    }
  }

  // HTTP 204 / 205 / 304 在 Fetch 规范中绝不允许携带 body
  if (status === 204 || status === 205 || status === 304) {
    return new Response(null, { status, statusText: nativeResp.statusText || '', headers: respHeaders });
  }

  if (binaryBytes) {
    return new Response(binaryBytes as BodyInit, {
      status,
      statusText: nativeResp.statusText || '',
      headers: respHeaders,
    });
  }

  if (nativeResp.bodyBase64) {
    const bytes = base64ToBytes(nativeResp.bodyBase64);
    return new Response(bytes as BodyInit, {
      status,
      statusText: nativeResp.statusText || '',
      headers: respHeaders,
    });
  }

  return new Response(nativeResp.bodyText ?? '', {
    status,
    statusText: nativeResp.statusText || '',
    headers: respHeaders,
  });
}

async function writeTempCacheBlob(blob: Blob, ext = 'bin'): Promise<{ absPath: string; relPath: string }> {
  const relPath = `http_tmp/req_${Date.now()}_${Math.random().toString(16).slice(2, 8)}.${ext}`;
  const bytes = new Uint8Array(await readBlobAsArrayBuffer(blob));
  const written = await Filesystem.writeFile({
    path: relPath,
    data: bytesToBase64Chunked(bytes),
    directory: Directory.Cache,
    recursive: true,
  });
  const absPath = written.uri.startsWith('file://')
    ? decodeURIComponent(written.uri.replace(/^file:\/\//, ''))
    : written.uri;
  return { absPath, relPath };
}

async function deleteTempCacheFiles(relPaths: string[]): Promise<void> {
  for (const rel of relPaths) {
    try {
      await Filesystem.deleteFile({ path: rel, directory: Directory.Cache });
    } catch {
      // 忽略清理失败
    }
  }
}

async function nativeAndroidFetch(
  url: string,
  options: TransportFetchOptions,
): Promise<Response> {
  const { timeoutMs = DEFAULT_NATIVE_TIMEOUT_MS, method = 'GET', body, headers: rawHeaders } = options;
  const headers = normalizeHeaders(rawHeaders);
  const effectiveTimeout = Math.max(timeoutMs, 30_000);
  const tempRelPaths: string[] = [];

  try {
    let payload: NativeHttpRequestPayload = {
      url,
      method: method.toUpperCase(),
      headers,
      timeoutMs: effectiveTimeout,
      bodyType: 'none',
      responseType: guessWantBinary(url, headers) ? 'binary' : 'auto',
    };

    if (typeof body === 'string') {
      payload.bodyType = 'text';
      payload.body = body;
      payload.contentType =
        getHeaderCaseInsensitive(headers, 'content-type') ?? 'text/plain; charset=utf-8';
    } else if (body instanceof URLSearchParams) {
      payload.bodyType = 'text';
      payload.body = body.toString();
      payload.contentType =
        getHeaderCaseInsensitive(headers, 'content-type') ??
        'application/x-www-form-urlencoded; charset=utf-8';
    } else if (body instanceof FormData) {
      // 绝不透传手写 multipart Content-Type，交由 OkHttp 自动生成 boundary
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'content-type') delete headers[k];
      }
      const parts: NativeHttpMultipartPart[] = [];
      for (const [key, val] of body.entries()) {
        if (typeof val === 'string') {
          parts.push({ name: key, kind: 'text', value: val });
        } else {
          const fileName = val instanceof File ? val.name : 'blob.bin';
          const contentType = val.type || 'application/octet-stream';
          if (val.size >= LARGE_BODY_FILE_THRESHOLD_BYTES) {
            const tmp = await writeTempCacheBlob(val, 'part');
            tempRelPaths.push(tmp.relPath);
            parts.push({
              name: key,
              kind: 'file',
              value: tmp.absPath,
              fileName,
              contentType,
            });
          } else {
            const bytes = new Uint8Array(await readBlobAsArrayBuffer(val));
            parts.push({
              name: key,
              kind: 'base64',
              value: bytesToBase64Chunked(bytes),
              fileName,
              contentType,
            });
          }
        }
      }
      payload.bodyType = 'multipart';
      payload.parts = parts;
    } else if (body instanceof Blob) {
      const contentType =
        getHeaderCaseInsensitive(headers, 'content-type') ??
        (body.type || 'application/octet-stream');
      if (body.size >= LARGE_BODY_FILE_THRESHOLD_BYTES) {
        const tmp = await writeTempCacheBlob(body, 'body');
        tempRelPaths.push(tmp.relPath);
        payload.bodyType = 'file';
        payload.body = tmp.absPath;
        payload.contentType = contentType;
      } else {
        const bytes = new Uint8Array(await readBlobAsArrayBuffer(body));
        payload.bodyType = 'base64';
        payload.body = bytesToBase64Chunked(bytes);
        payload.contentType = contentType;
      }
    } else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      const view =
        body instanceof ArrayBuffer
          ? new Uint8Array(body)
          : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      const blob = new Blob([view as BlobPart]);
      if (view.byteLength >= LARGE_BODY_FILE_THRESHOLD_BYTES) {
        const tmp = await writeTempCacheBlob(blob, 'body');
        tempRelPaths.push(tmp.relPath);
        payload.bodyType = 'file';
        payload.body = tmp.absPath;
      } else {
        payload.bodyType = 'base64';
        payload.body = bytesToBase64Chunked(view);
      }
      payload.contentType =
        getHeaderCaseInsensitive(headers, 'content-type') ?? 'application/octet-stream';
    }

    const nativeResp = await NativeHttp.request(payload);

    // 如果原生层因响应体积较大（如 .zip 同步包）写入了 Cache 临时文件，按需读出并立刻清理
    if (nativeResp.responseFilePath) {
      const relMatch = nativeResp.responseFilePath.match(/http_tmp\/[^/\\]+$/);
      const relPath = relMatch ? relMatch[0] : '';
      let binaryBytes: Uint8Array | undefined;
      try {
        if (relPath) {
          const readRes = await Filesystem.readFile({
            path: relPath,
            directory: Directory.Cache,
          });
          if (typeof readRes.data === 'string') {
            binaryBytes = base64ToBytes(readRes.data);
          }
          tempRelPaths.push(relPath);
        }
      } catch {
        // 读取失败则回退为空字节
      }
      return buildResponseFromNativeResult(nativeResp, binaryBytes);
    }

    return buildResponseFromNativeResult(nativeResp);
  } finally {
    if (tempRelPaths.length > 0) {
      void deleteTempCacheFiles(tempRelPaths);
    }
  }
}

export async function transportFetch(
  url: string,
  options: TransportFetchOptions = {},
): Promise<Response> {
  if (isNativeAndroid()) {
    return nativeAndroidFetch(url, options);
  }

  const { timeoutMs = 45000, signal, ...rest } = options;
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      signal.addEventListener('abort', forwardAbort, { once: true });
    }
  }

  try {
    return await fetch(url, {
      ...rest,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      const timeoutError = new Error(`请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`);
      timeoutError.name = 'TimeoutError';
      throw timeoutError;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', forwardAbort);
    }
  }
}

export interface TransportStreamOptions {
  method?: string;
  headers?: HeadersInit;
  body?: string;
  contentType?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onDataLine: (dataPayload: string) => void;
}

export interface TransportStreamResult {
  ok: boolean;
  aborted?: boolean;
  status?: number;
  bodyText?: string;
  nonStreamBodyText?: string;
  error?: unknown;
}

function extractSseDataPayload(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(':')) return null;
  if (trimmed.startsWith('data:')) {
    return trimmed.slice(5).trimStart();
  }
  return null;
}

/**
 * 跨平台 SSE 流式请求：
 * - Android 原生端：走 NativeHttp.startStream + nativeHttpStream 事件逐行推送，支持主动 cancelStream
 * - 网页端：走标准 fetch ReadableStream + TextDecoder 逐行解析 data:，带空闲超时看门狗
 */
export async function transportStreamText(
  url: string,
  options: TransportStreamOptions,
): Promise<TransportStreamResult> {
  const {
    method = 'POST',
    headers: rawHeaders,
    body,
    contentType = 'application/json; charset=utf-8',
    timeoutMs = DEFAULT_NATIVE_TIMEOUT_MS,
    signal,
    onDataLine,
  } = options;

  if (signal?.aborted) {
    return { ok: false, aborted: true };
  }

  const headers = normalizeHeaders(rawHeaders);

  if (isNativeAndroid()) {
    const streamId = `s_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
    let listener: PluginListenerHandle | null = null;
    let settled = false;
    let nonStreamBodyText: string | undefined;

    return await new Promise<TransportStreamResult>(async (resolve) => {
      const finish = async (res: TransportStreamResult) => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener('abort', handleAbort);
        if (listener) {
          try {
            await listener.remove();
          } catch {
            // 忽略清理异常
          }
          listener = null;
        }
        resolve(res);
      };

      const handleAbort = () => {
        void NativeHttp.cancelStream({ streamId }).catch(() => {});
        void finish({ ok: false, aborted: true });
      };

      if (signal) {
        signal.addEventListener('abort', handleAbort, { once: true });
      }

      try {
        listener = await NativeHttp.addListener('nativeHttpStream', (evt) => {
          if (evt.streamId !== streamId || settled) return;
          if (evt.type === 'line' && typeof evt.line === 'string') {
            const payload = extractSseDataPayload(evt.line);
            if (payload !== null) onDataLine(payload);
            return;
          }
          if (evt.type === 'non_stream_body') {
            nonStreamBodyText = evt.bodyText ?? '';
            return;
          }
          if (evt.type === 'http_error') {
            void finish({
              ok: false,
              status: evt.status ?? 500,
              bodyText: evt.bodyText ?? '',
            });
            return;
          }
          if (evt.type === 'aborted') {
            void finish({ ok: false, aborted: true });
            return;
          }
          if (evt.type === 'error') {
            void finish({
              ok: false,
              error: new Error(evt.message || '原生流式请求异常'),
            });
            return;
          }
          if (evt.type === 'done') {
            void finish({ ok: true, nonStreamBodyText });
          }
        });

        await NativeHttp.startStream({
          streamId,
          url,
          method: method.toUpperCase(),
          headers,
          body,
          contentType,
          timeoutMs: Math.max(timeoutMs, DEFAULT_NATIVE_TIMEOUT_MS),
        });
      } catch (err) {
        void finish({ ok: false, error: err });
      }
    });
  }

  // 网页端：标准 fetch ReadableStream + 空闲超时看门狗
  const controller = new AbortController();
  let timedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const resetIdleTimer = () => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  };

  const forwardAbort = () => controller.abort();
  if (signal) {
    signal.addEventListener('abort', forwardAbort, { once: true });
  }
  resetIdleTimer();

  try {
    const webHeaders: Record<string, string> = { ...headers };
    if (!getHeaderCaseInsensitive(webHeaders, 'accept')) {
      webHeaders.Accept = 'text/event-stream';
    }
    const response = await fetch(url, {
      method,
      headers: webHeaders,
      body,
      signal: controller.signal,
    });
    resetIdleTimer();

    if (!response.ok) {
      const bodyText = await response.text();
      return { ok: false, status: response.status, bodyText };
    }

    const respCt = (response.headers.get('content-type') || '').toLowerCase();
    if (!respCt.includes('text/event-stream') || !response.body) {
      const nonStreamBodyText = await response.text();
      return { ok: true, status: response.status, nonStreamBodyText };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      resetIdleTimer();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const payload = extractSseDataPayload(line);
        if (payload !== null) onDataLine(payload);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const payload = extractSseDataPayload(buffer);
      if (payload !== null) onDataLine(payload);
    }

    return { ok: true, status: response.status };
  } catch (err) {
    if (signal?.aborted) {
      return { ok: false, aborted: true };
    }
    if (timedOut) {
      const timeoutError = new Error(`流式响应超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`);
      timeoutError.name = 'TimeoutError';
      return { ok: false, error: timeoutError };
    }
    return { ok: false, error: err };
  } finally {
    if (idleTimer !== null) clearTimeout(idleTimer);
    if (signal) signal.removeEventListener('abort', forwardAbort);
  }
}

export const TRANSPORT_ROADMAP_ITEMS: Array<{
  mode: TransportMode;
  title: string;
  stage: string;
  summary: string;
}> = [
  {
    mode: 'browser_direct',
    title: '浏览器直连',
    stage: '网页端',
    summary:
      '你的 API Key 只保存在本机 IndexedDB，请求直接发往目标平台；如遇平台未放开网页跨域（CORS），界面会给出大白话原因和建议。',
  },
  {
    mode: 'native_http',
    title: '原生客户端直连（OkHttp 4）',
    stage: 'V5a Android 已内置',
    summary:
      '在 Android APK 内自动启用系统原生 HTTP 通道（支持 ≥180s 超时、WebDAV PROPFIND/MKCOL、402/429 透传和大文件临时文件中转），彻底告别浏览器 CORS。',
  },
  {
    mode: 'stateless_proxy',
    title: '轻量无状态代理（可选）',
    stage: '后续网页端可选',
    summary:
      '未来若部署到 iOS 手机可访问的 HTTPS 网页/PWA，可启用无状态转发解决 CORS；Key 仅在内存中瞬时透传，不落库、不记录日志。',
  },
];
