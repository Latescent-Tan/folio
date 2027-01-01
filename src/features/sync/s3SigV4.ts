import { readBlobAsArrayBuffer } from '../../services/backup/blobCompat';

/**
 * 轻量 S3 兼容对象存储客户端（纯 TypeScript + Web Crypto API AWS Signature V4）
 * 严禁引入 @aws-sdk/client-s3，保持 Web / Android / Electron 极致轻巧。
 */

export type S3PresetId =
  | 'aliyun_oss'
  | 'tencent_cos'
  | 'cloudflare_r2'
  | 'minio'
  | 'custom';

export interface S3PresetDefinition {
  id: S3PresetId;
  endpointExample: string;
  region: string;
  forcePathStyle: boolean;
}

export const S3_PRESETS: readonly S3PresetDefinition[] = [
  {
    id: 'aliyun_oss',
    endpointExample: 'https://oss-cn-hangzhou.aliyuncs.com',
    region: 'oss-cn-hangzhou',
    forcePathStyle: false,
  },
  {
    id: 'tencent_cos',
    endpointExample: 'https://cos.ap-guangzhou.myqcloud.com',
    region: 'ap-guangzhou',
    forcePathStyle: false,
  },
  {
    id: 'cloudflare_r2',
    endpointExample: 'https://<account_id>.r2.cloudflarestorage.com',
    region: 'auto',
    forcePathStyle: false,
  },
  {
    id: 'minio',
    endpointExample: 'https://minio.example.com:9000',
    region: 'us-east-1',
    forcePathStyle: true,
  },
  {
    id: 'custom',
    endpointExample: 'https://s3.us-east-1.amazonaws.com',
    region: 'us-east-1',
    forcePathStyle: false,
  },
] as const;

export const S3_CONFIG_SETTING_KEY = 's3SyncConfig';
export const S3_BACKUP_OBJECT_KEY = 'folio-backup-latest.zip';
export const EMPTY_PAYLOAD_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export interface S3SyncConfig {
  preset: S3PresetId;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
  forcePathStyle: boolean;
  includeOriginalFiles: boolean;
  lastSyncAt?: number;
  lastSyncSummary?: string;
}

export function createDefaultS3SyncConfig(): S3SyncConfig {
  const first = S3_PRESETS[0];
  return {
    preset: first.id,
    endpoint: '',
    region: first.region,
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    prefix: 'folio/',
    forcePathStyle: first.forcePathStyle,
    includeOriginalFiles: false,
  };
}

/**
 * 去除 endpoint 末尾多余斜杠与空白
 */
export function normalizeS3Endpoint(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

/**
 * 规范化对象前缀：空值返回 ''，非空去除前导斜杠并保证以单个 '/' 结尾
 */
export function normalizeS3Prefix(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  return cleaned ? `${cleaned}/` : '';
}

/**
 * RFC 3986 URI 编码（AWS SigV4 规范要求：编码除 A-Z a-z 0-9 - _ . ~ 外的全部字节）
 */
export function encodeRfc3986(input: string): string {
  return encodeURIComponent(input).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * 将对象路径逐段编码，保留 '/'
 */
export function encodeCanonicalUriPath(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  const leadingSlash = pathname.startsWith('/');
  const trailingSlash = pathname.endsWith('/') && pathname.length > 1;
  const segments = pathname.split('/').filter(Boolean).map(encodeRfc3986);
  return `${leadingSlash ? '/' : ''}${segments.join('/')}${trailingSlash ? '/' : ''}`;
}

function isIpLiteral(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '');
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(bare) || bare.includes(':');
}

/**
 * 幂等规范化 CanonicalURI 路径：逐段安全 decodeURIComponent 后再按 RFC 3986 编码，
 * 保证 ! ' ( ) *、空格与 UTF-8 字符始终符合 AWS SigV4 规范且不会双重编码。
 */
export function canonicalizeUriPath(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  const leadingSlash = pathname.startsWith('/');
  const trailingSlash = pathname.endsWith('/') && pathname.length > 1;
  const segments = pathname
    .split('/')
    .filter(Boolean)
    .map((seg) => {
      try {
        return encodeRfc3986(decodeURIComponent(seg));
      } catch {
        return encodeRfc3986(seg);
      }
    });
  return `${leadingSlash ? '/' : ''}${segments.join('/')}${trailingSlash ? '/' : ''}`;
}

/**
 * 根据 forcePathStyle 构造 S3 对象完整 URL：
 * - forcePathStyle = true 或 endpoint 为 IP 字面量: https://endpoint/bucket/prefix/objectKey
 * - forcePathStyle = false: https://bucket.endpointHost/prefix/objectKey（若 host 已以 bucket. 开头则不重复拼接）
 */
export function buildS3ObjectUrl(params: {
  endpoint: string;
  bucket: string;
  prefix?: string;
  objectKey?: string;
  forcePathStyle: boolean;
}): URL {
  const normalizedEndpoint = normalizeS3Endpoint(params.endpoint);
  const parsed = new URL(normalizedEndpoint);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('INVALID_PROTOCOL');
  }
  const bucket = params.bucket.trim();
  if (!bucket) {
    throw new Error('EMPTY_BUCKET');
  }
  if (/[\s/?#\\]/.test(bucket)) {
    throw new Error('INVALID_BUCKET');
  }

  const basePath = parsed.pathname.replace(/\/+$/, '');
  const prefix = normalizeS3Prefix(params.prefix ?? '');
  const objectKey = (params.objectKey ?? '').trim().replace(/^\/+/, '');
  const relativeKey = `${prefix}${objectKey}`;
  const usePathStyle = params.forcePathStyle || isIpLiteral(parsed.hostname);

  if (usePathStyle) {
    if (!relativeKey) {
      const joined = [basePath, bucket]
        .map((s) => s.replace(/^\/+|\/+$/g, ''))
        .filter(Boolean)
        .join('/');
      parsed.pathname = canonicalizeUriPath(`/${joined}`);
    } else {
      const joined = [basePath, bucket, relativeKey]
        .map((s) => s.replace(/^\/+|\/+$/g, ''))
        .filter(Boolean)
        .join('/');
      parsed.pathname = canonicalizeUriPath(`/${joined}`);
    }
  } else {
    const bucketHostPrefix = `${bucket.toLowerCase()}.`;
    if (!parsed.hostname.toLowerCase().startsWith(bucketHostPrefix)) {
      parsed.hostname = `${bucket}.${parsed.hostname}`;
    }
    const joined = [basePath, relativeKey]
      .map((s) => s.replace(/^\/+|\/+$/g, ''))
      .filter(Boolean)
      .join('/');
    parsed.pathname = canonicalizeUriPath(joined ? `/${joined}` : '/');
  }

  parsed.search = '';
  parsed.hash = '';
  return parsed;
}

export function formatAmzDate(date: Date = new Date()): {
  amzDate: string;
  dateStamp: string;
} {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const compact = iso.replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: compact, // YYYYMMDDTHHMMSSZ
    dateStamp: compact.slice(0, 8), // YYYYMMDD
  };
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function toArrayBuffer(data: string | Uint8Array | ArrayBuffer): ArrayBuffer {
  if (typeof data === 'string') {
    const encoded = new TextEncoder().encode(data);
    return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  }
  if (data instanceof Uint8Array) {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    return copy.buffer;
  }
  return data;
}

function getSubtleCrypto(): SubtleCrypto {
  if (typeof globalThis.crypto?.subtle === 'undefined') {
    throw new Error('WEB_CRYPTO_UNAVAILABLE');
  }
  return globalThis.crypto.subtle;
}

export async function sha256Hex(data: string | Uint8Array | ArrayBuffer): Promise<string> {
  const subtle = getSubtleCrypto();
  const digest = await subtle.digest('SHA-256', toArrayBuffer(data));
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256(
  key: string | Uint8Array | ArrayBuffer,
  data: string,
): Promise<Uint8Array> {
  const subtle = getSubtleCrypto();
  const cryptoKey = await subtle.importKey(
    'raw',
    toArrayBuffer(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await subtle.sign('HMAC', cryptoKey, toArrayBuffer(data));
  return new Uint8Array(sig);
}

export async function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service = 's3',
): Promise<Uint8Array> {
  const kDate = await hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function buildCanonicalQueryString(url: URL): string {
  const entries = [...url.searchParams.entries()].map(
    ([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const,
  );
  entries.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  return entries.map(([k, v]) => `${k}=${v}`).join('&');
}

export interface SignedS3Request {
  url: string;
  method: 'HEAD' | 'GET' | 'PUT';
  headers: Record<string, string>;
  amzDate: string;
  dateStamp: string;
  payloadHash: string;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
  authorization: string;
}

/**
 * 为 S3 HEAD / GET / PUT 请求生成 AWS Signature V4 签名头
 */
export async function signS3Request(params: {
  method: 'HEAD' | 'GET' | 'PUT';
  url: URL;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  body?: Uint8Array | ArrayBuffer | string;
  contentType?: string;
  date?: Date;
  service?: string;
}): Promise<SignedS3Request> {
  const service = params.service ?? 's3';
  const region = params.region.trim() || 'us-east-1';
  const { amzDate, dateStamp } = formatAmzDate(params.date ?? new Date());

  const hasBody = params.body !== undefined && params.method === 'PUT';
  const payloadHash = hasBody
    ? await sha256Hex(params.body!)
    : EMPTY_PAYLOAD_SHA256;

  // 注意：浏览器 fetch 不允许手动设置 Host header，但 SigV4 签名计算必须包含 host
  const signingHeaders: Record<string, string> = {
    host: params.url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.contentType) {
    signingHeaders['content-type'] = params.contentType.trim();
  }

  const sortedNames = Object.keys(signingHeaders).sort();
  const canonicalHeaders = sortedNames
    .map((name) => `${name}:${signingHeaders[name].trim().replace(/\s+/g, ' ')}\n`)
    .join('');
  const signedHeaders = sortedNames.join(';');

  const canonicalUri = canonicalizeUriPath(params.url.pathname || '/');
  const canonicalQuery = buildCanonicalQueryString(params.url);

  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const canonicalRequestHash = await sha256Hex(canonicalRequest);
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    canonicalRequestHash,
  ].join('\n');

  const signingKey = await deriveSigningKey(
    params.secretAccessKey.trim(),
    dateStamp,
    region,
    service,
  );
  const signatureBytes = await hmacSha256(signingKey, stringToSign);
  const signature = bytesToHex(signatureBytes);

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId.trim()}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  // 实际发送请求时不强行附带 host（由浏览器/Electron 自动填充），保留其他签名头
  const headers: Record<string, string> = {
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    Authorization: authorization,
  };
  if (params.contentType) {
    headers['Content-Type'] = params.contentType.trim();
  }

  return {
    url: params.url.toString(),
    method: params.method,
    headers,
    amzDate,
    dateStamp,
    payloadHash,
    canonicalRequest,
    stringToSign,
    signature,
    authorization,
  };
}

export interface ParsedS3XmlError {
  code: string;
  message: string;
}

/**
 * 解析 S3 XML 错误响应体中的 <Code> 与 <Message> 字段
 */
export function parseS3XmlError(xmlText: string): ParsedS3XmlError | null {
  if (!xmlText || !xmlText.includes('<')) return null;
  const decodeEntities = (val: string) =>
    val
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');

  const codeMatch = xmlText.match(/<Code>\s*([^<]+?)\s*<\/Code>/i);
  const msgMatch = xmlText.match(/<Message>\s*([^<]*?)\s*<\/Message>/i);
  if (!codeMatch) return null;
  return {
    code: decodeEntities(codeMatch[1].trim()),
    message: msgMatch ? decodeEntities(msgMatch[1].trim()) : '',
  };
}

export const KNOWN_S3_ERROR_CODES = [
  'NoSuchBucket',
  'NoSuchKey',
  'InvalidAccessKeyId',
  'SignatureDoesNotMatch',
  'AccessDenied',
] as const;

export type KnownS3ErrorCode = (typeof KNOWN_S3_ERROR_CODES)[number];

export interface S3TransportResult<T = ArrayBuffer> {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  data?: T;
  errorCode?: string;
  errorMessage?: string;
  isCorsBlocked?: boolean;
  rawError?: string;
}

function isElectronNetAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.folioDesktop?.netRequest === 'function'
  );
}

function normalizeToArrayBuffer(body: unknown): ArrayBuffer {
  if (body instanceof ArrayBuffer) return body;
  if (ArrayBuffer.isView(body)) {
    const view = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy.buffer;
  }
  return new ArrayBuffer(0);
}

/**
 * 双端网络适配：
 * - Electron 桌面端且存在 window.folioDesktop.netRequest 时，优先走主进程原生网络通道绕过 CORS；
 * - Web / Android 端走标准 fetch，并识别常见 CORS / 网络失败错误。
 */
async function executeS3Transport(params: {
  url: string;
  method: 'HEAD' | 'GET' | 'PUT';
  headers: Record<string, string>;
  body?: Uint8Array;
  timeoutMs?: number;
}): Promise<S3TransportResult<ArrayBuffer>> {
  const timeoutMs = params.timeoutMs ?? 60_000;
  let timedOut = false;

  try {
    if (isElectronNetAvailable()) {
      const resp = await window.folioDesktop!.netRequest({
        url: params.url,
        method: params.method,
        headers: params.headers,
        body: params.body,
        timeoutMs,
      });
      const respHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(resp.headers ?? {})) {
        respHeaders[key.toLowerCase()] = value;
      }
      const bodyBuf = normalizeToArrayBuffer(resp.body);
      const text =
        !resp.ok && bodyBuf.byteLength > 0
          ? new TextDecoder().decode(new Uint8Array(bodyBuf))
          : '';
      const parsedErr = !resp.ok ? parseS3XmlError(text) : null;
      return {
        ok: resp.ok,
        status: resp.status,
        headers: respHeaders,
        data: resp.ok ? bodyBuf : undefined,
        errorCode: parsedErr?.code,
        errorMessage: parsedErr?.message || resp.statusText,
      };
    }

    const controller = new AbortController();
    const timer =
      typeof setTimeout === 'function'
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeoutMs)
        : undefined;
    try {
      const resp = await fetch(params.url, {
        method: params.method,
        headers: params.headers,
        body: params.body ? (params.body as BodyInit) : undefined,
        credentials: 'omit',
        signal: controller.signal,
      });
      const respHeaders: Record<string, string> = {};
      resp.headers.forEach((value, key) => {
        respHeaders[key.toLowerCase()] = value;
      });
      const buffer = params.method === 'HEAD' ? new ArrayBuffer(0) : await resp.arrayBuffer();
      if (!resp.ok) {
        const text = buffer.byteLength > 0 ? new TextDecoder().decode(buffer) : '';
        const parsedErr = parseS3XmlError(text);
        return {
          ok: false,
          status: resp.status,
          headers: respHeaders,
          errorCode: parsedErr?.code,
          errorMessage: parsedErr?.message || resp.statusText,
        };
      }
      return {
        ok: true,
        status: resp.status,
        headers: respHeaders,
        data: buffer,
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  } catch (err) {
    if (timedOut) {
      return {
        ok: false,
        status: 0,
        headers: {},
        isCorsBlocked: false,
        rawError: 'Request timed out',
      };
    }
    const errName = (err as { name?: string })?.name ?? '';
    const errMsg = err instanceof Error ? err.message : String(err ?? '');
    const isCors =
      errName === 'TypeError' || /failed to fetch|networkerror|cors/i.test(errMsg);
    return {
      ok: false,
      status: 0,
      headers: {},
      isCorsBlocked: isCors && !isElectronNetAvailable(),
      rawError: errMsg,
    };
  }
}

export async function s3HeadBucket(
  config: S3SyncConfig,
): Promise<S3TransportResult<ArrayBuffer>> {
  const url = buildS3ObjectUrl({
    endpoint: config.endpoint,
    bucket: config.bucket,
    prefix: '',
    objectKey: '',
    forcePathStyle: config.forcePathStyle,
  });
  const signed = await signS3Request({
    method: 'HEAD',
    url,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  });
  return executeS3Transport({
    url: signed.url,
    method: 'HEAD',
    headers: signed.headers,
    timeoutMs: 20_000,
  });
}

export async function s3HeadObject(
  config: S3SyncConfig,
  objectKey = S3_BACKUP_OBJECT_KEY,
): Promise<S3TransportResult<ArrayBuffer>> {
  const url = buildS3ObjectUrl({
    endpoint: config.endpoint,
    bucket: config.bucket,
    prefix: config.prefix,
    objectKey,
    forcePathStyle: config.forcePathStyle,
  });
  const signed = await signS3Request({
    method: 'HEAD',
    url,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  });
  return executeS3Transport({
    url: signed.url,
    method: 'HEAD',
    headers: signed.headers,
    timeoutMs: 20_000,
  });
}

export async function s3PutObject(
  config: S3SyncConfig,
  blob: Blob,
  objectKey = S3_BACKUP_OBJECT_KEY,
): Promise<S3TransportResult<ArrayBuffer>> {
  const bytes = new Uint8Array(await readBlobAsArrayBuffer(blob));
  const url = buildS3ObjectUrl({
    endpoint: config.endpoint,
    bucket: config.bucket,
    prefix: config.prefix,
    objectKey,
    forcePathStyle: config.forcePathStyle,
  });
  const signed = await signS3Request({
    method: 'PUT',
    url,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    body: bytes,
    contentType: 'application/zip',
  });
  return executeS3Transport({
    url: signed.url,
    method: 'PUT',
    headers: signed.headers,
    body: bytes,
    timeoutMs: 90_000,
  });
}

export async function s3GetObject(
  config: S3SyncConfig,
  objectKey = S3_BACKUP_OBJECT_KEY,
): Promise<S3TransportResult<ArrayBuffer>> {
  const url = buildS3ObjectUrl({
    endpoint: config.endpoint,
    bucket: config.bucket,
    prefix: config.prefix,
    objectKey,
    forcePathStyle: config.forcePathStyle,
  });
  const signed = await signS3Request({
    method: 'GET',
    url,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  });
  return executeS3Transport({
    url: signed.url,
    method: 'GET',
    headers: signed.headers,
    timeoutMs: 90_000,
  });
}
