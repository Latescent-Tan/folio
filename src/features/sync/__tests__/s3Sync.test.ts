import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StudyWorkbenchDB } from '../../../db/database';
import { buildBackupPayload } from '../../../services/backup/backupService';
import { collectParsedBundleFromDb } from '../../../services/sync/syncSerializer';
import { LOCAL_ONLY_SETTING_KEYS } from '../../../services/sync/types';
import {
  EMPTY_PAYLOAD_SHA256,
  S3_BACKUP_OBJECT_KEY,
  S3_CONFIG_SETTING_KEY,
  S3_PRESETS,
  buildS3ObjectUrl,
  canonicalizeUriPath,
  createDefaultS3SyncConfig,
  formatAmzDate,
  normalizeS3Endpoint,
  normalizeS3Prefix,
  parseS3XmlError,
  s3GetObject,
  s3HeadBucket,
  s3HeadObject,
  s3PutObject,
  signS3Request,
} from '../s3SigV4';

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as { window?: unknown }).window;
});

describe('S3 URL 拼接与预设配置', () => {
  it('规范化 endpoint 去末尾斜杠与 prefix 路径格式', () => {
    expect(normalizeS3Endpoint('https://oss-cn-hangzhou.aliyuncs.com///')).toBe(
      'https://oss-cn-hangzhou.aliyuncs.com',
    );
    expect(normalizeS3Prefix('folio')).toBe('folio/');
    expect(normalizeS3Prefix('/custom/prefix///')).toBe('custom/prefix/');
    expect(normalizeS3Prefix('   ')).toBe('');
  });

  it('forcePathStyle=false 使用虚拟主机风格，forcePathStyle=true 使用路径风格', () => {
    const virtualHostUrl = buildS3ObjectUrl({
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com/',
      bucket: 'my-bucket',
      prefix: 'folio',
      objectKey: S3_BACKUP_OBJECT_KEY,
      forcePathStyle: false,
    });
    expect(virtualHostUrl.toString()).toBe(
      'https://my-bucket.oss-cn-hangzhou.aliyuncs.com/folio/folio-backup-latest.zip',
    );

    const pathStyleUrl = buildS3ObjectUrl({
      endpoint: 'https://minio.example.com:9000///',
      bucket: 'my-bucket',
      prefix: '/study/bak/',
      objectKey: S3_BACKUP_OBJECT_KEY,
      forcePathStyle: true,
    });
    expect(pathStyleUrl.toString()).toBe(
      'https://minio.example.com:9000/my-bucket/study/bak/folio-backup-latest.zip',
    );
  });

  it('包含 5 个指定预设且 MinIO 默认启用 forcePathStyle', () => {
    expect(S3_PRESETS.map((p) => p.id)).toEqual([
      'aliyun_oss',
      'tencent_cos',
      'cloudflare_r2',
      'minio',
      'custom',
    ]);
    expect(S3_PRESETS.find((p) => p.id === 'minio')?.forcePathStyle).toBe(true);
    expect(S3_PRESETS.find((p) => p.id === 'cloudflare_r2')?.region).toBe('auto');
    expect(S3_PRESETS.find((p) => p.id === 'aliyun_oss')?.forcePathStyle).toBe(false);
    expect(S3_PRESETS.find((p) => p.id === 'tencent_cos')?.forcePathStyle).toBe(false);
  });

  it('IPv4 字面量强制回退 path-style，且避免虚拟主机模式重复拼接 bucket 前缀', () => {
    const ipUrl = buildS3ObjectUrl({
      endpoint: 'http://192.168.1.10:9000',
      bucket: 'my-bucket',
      prefix: 'folio/',
      objectKey: S3_BACKUP_OBJECT_KEY,
      forcePathStyle: false,
    });
    expect(ipUrl.toString()).toBe(
      'http://192.168.1.10:9000/my-bucket/folio/folio-backup-latest.zip',
    );

    const dedupHostUrl = buildS3ObjectUrl({
      endpoint: 'https://my-bucket.oss-cn-hangzhou.aliyuncs.com/',
      bucket: 'my-bucket',
      prefix: 'folio/',
      objectKey: S3_BACKUP_OBJECT_KEY,
      forcePathStyle: false,
    });
    expect(dedupHostUrl.toString()).toBe(
      'https://my-bucket.oss-cn-hangzhou.aliyuncs.com/folio/folio-backup-latest.zip',
    );

    const pathRoot = buildS3ObjectUrl({
      endpoint: 'https://minio.example.com:9000',
      bucket: 'my-bucket',
      prefix: '',
      objectKey: '',
      forcePathStyle: true,
    });
    expect(pathRoot.toString()).toBe('https://minio.example.com:9000/my-bucket');

    const vhostRoot = buildS3ObjectUrl({
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
      bucket: 'my-bucket',
      prefix: '',
      objectKey: '',
      forcePathStyle: false,
    });
    expect(vhostRoot.toString()).toBe('https://my-bucket.oss-cn-hangzhou.aliyuncs.com/');
  });

  it('拒绝包含非法字符的 bucket，且不双重编码 endpoint 既有路径', () => {
    expect(() =>
      buildS3ObjectUrl({
        endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
        bucket: 'my/bucket',
        objectKey: S3_BACKUP_OBJECT_KEY,
        forcePathStyle: false,
      }),
    ).toThrow('INVALID_BUCKET');

    expect(() =>
      buildS3ObjectUrl({
        endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
        bucket: 'my bucket',
        objectKey: S3_BACKUP_OBJECT_KEY,
        forcePathStyle: true,
      }),
    ).toThrow('INVALID_BUCKET');

    const encodedBase = buildS3ObjectUrl({
      endpoint: 'https://minio.example.com:9000/my%20sub/',
      bucket: 'my-bucket',
      prefix: 'folio/',
      objectKey: S3_BACKUP_OBJECT_KEY,
      forcePathStyle: true,
    });
    expect(encodedBase.toString()).toBe(
      'https://minio.example.com:9000/my%20sub/my-bucket/folio/folio-backup-latest.zip',
    );
  });
});

describe('AWS Signature V4 确定性签名', () => {
  it('正确格式化 x-amz-date 与 dateStamp', () => {
    const { amzDate, dateStamp } = formatAmzDate(new Date('2026-12-29T12:34:56.789Z'));
    expect(amzDate).toBe('20261229T123456Z');
    expect(dateStamp).toBe('20261229');
  });

  it('HEAD 请求生成合规 CanonicalRequest、StringToSign 与 Authorization 且结果确定', async () => {
    const url = buildS3ObjectUrl({
      endpoint: 'https://s3.us-east-1.amazonaws.com',
      bucket: 'folio-test',
      prefix: 'folio/',
      objectKey: S3_BACKUP_OBJECT_KEY,
      forcePathStyle: false,
    });
    const fixedDate = new Date('2026-01-02T03:04:05.000Z');
    const signedA = await signS3Request({
      method: 'HEAD',
      url,
      region: 'us-east-1',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETEXAMPLE',
      date: fixedDate,
    });
    const signedB = await signS3Request({
      method: 'HEAD',
      url,
      region: 'us-east-1',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETEXAMPLE',
      date: fixedDate,
    });

    expect(signedA.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(signedA.signature).toBe(signedB.signature);
    expect(signedA.payloadHash).toBe(EMPTY_PAYLOAD_SHA256);
    expect(signedA.headers['x-amz-date']).toBe('20260102T030405Z');
    expect(signedA.headers['x-amz-content-sha256']).toBe(EMPTY_PAYLOAD_SHA256);
    expect(signedA.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20260102/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${signedA.signature}`,
    );
    expect(signedA.canonicalRequest.startsWith('HEAD\n/folio/folio-backup-latest.zip\n\n')).toBe(
      true,
    );
    expect(signedA.stringToSign.startsWith('AWS4-HMAC-SHA256\n20260102T030405Z\n20260102/us-east-1/s3/aws4_request\n')).toBe(
      true,
    );
  });

  it('PUT 请求将 content-type 纳入 SignedHeaders 并计算非空 payload SHA-256', async () => {
    const url = buildS3ObjectUrl({
      endpoint: 'https://minio.example.com:9000',
      bucket: 'folio-test',
      prefix: 'folio/',
      objectKey: S3_BACKUP_OBJECT_KEY,
      forcePathStyle: true,
    });
    const signed = await signS3Request({
      method: 'PUT',
      url,
      region: 'us-east-1',
      accessKeyId: 'minioadmin',
      secretAccessKey: 'miniosecret',
      body: new Uint8Array([1, 2, 3, 4]),
      contentType: 'application/zip',
      date: new Date('2026-01-02T03:04:05.000Z'),
    });
    expect(signed.payloadHash).not.toBe(EMPTY_PAYLOAD_SHA256);
    expect(signed.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(signed.authorization).toContain(
      'SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date',
    );
    expect(signed.headers['Content-Type']).toBe('application/zip');
  });

  it('精确匹配 AWS SigV4 官方参考签名向量', async () => {
    const signed = await signS3Request({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      date: new Date('2013-05-24T00:00:00.000Z'),
    });
    expect(signed.signature).toBe(
      'df548e2ce037944d03f3e68682813b093763996d597cf890ca3d9037fd231eb4',
    );
  });

  it('CanonicalURI 对 ! \' ( ) * 与空格做幂等 RFC 3986 编码', async () => {
    expect(canonicalizeUriPath("/folio/my note!(1)*'.zip")).toBe(
      '/folio/my%20note%21%281%29%2A%27.zip',
    );
    expect(canonicalizeUriPath('/folio/my%20note%21%281%29%2A%27.zip')).toBe(
      '/folio/my%20note%21%281%29%2A%27.zip',
    );
    const url = buildS3ObjectUrl({
      endpoint: 'https://s3.us-east-1.amazonaws.com',
      bucket: 'folio-test',
      prefix: "a b!(1)*'",
      objectKey: 'test file.zip',
      forcePathStyle: false,
    });
    const signed = await signS3Request({
      method: 'GET',
      url,
      region: 'us-east-1',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETEXAMPLE',
      date: new Date('2026-01-02T03:04:05.000Z'),
    });
    expect(signed.canonicalRequest).toContain(
      '\n/a%20b%21%281%29%2A%27/test%20file.zip\n',
    );
  });
});

describe('S3 XML 错误解析与双端网络层', () => {
  it('解析常见 S3 错误码 XML', () => {
    const codes = [
      'NoSuchBucket',
      'NoSuchKey',
      'InvalidAccessKeyId',
      'SignatureDoesNotMatch',
      'AccessDenied',
    ];
    for (const code of codes) {
      const xml = `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>Test &amp; message</Message></Error>`;
      expect(parseS3XmlError(xml)).toEqual({ code, message: 'Test & message' });
    }
    expect(parseS3XmlError('plain text error')).toBeNull();
  });

  it('Electron 环境下优先调用 window.folioDesktop.netRequest', async () => {
    const netRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {},
      body: new TextEncoder().encode('zipdata').buffer,
    }));
    (globalThis as { window?: unknown }).window = {
      folioDesktop: {
        isElectron: true,
        platform: 'win32',
        openExternal: vi.fn(),
        netRequest,
      },
    };
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const cfg = {
      ...createDefaultS3SyncConfig(),
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
      bucket: 'my-bucket',
      accessKeyId: 'AK',
      secretAccessKey: 'SK',
    };
    const headBucketRes = await s3HeadBucket(cfg);
    expect(headBucketRes.ok).toBe(true);
    const headRes = await s3HeadObject(cfg);
    expect(headRes.ok).toBe(true);
    const putRes = await s3PutObject(cfg, new Blob(['abc'], { type: 'application/zip' }));
    expect(putRes.ok).toBe(true);
    const getRes = await s3GetObject(cfg);
    expect(getRes.ok).toBe(true);

    expect(netRequest).toHaveBeenCalledTimes(4);
    expect(netRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        method: 'HEAD',
        url: 'https://my-bucket.oss-cn-hangzhou.aliyuncs.com/',
      }),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Electron netRequest 返回带偏移的 Uint8Array 时精确切片为 ArrayBuffer', async () => {
    const raw = new TextEncoder().encode('XXhelloYY');
    const slice = raw.subarray(2, 7); // "hello", byteOffset=2
    const netRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { 'Content-Type': 'application/zip' },
      body: slice,
    }));
    (globalThis as { window?: unknown }).window = {
      folioDesktop: {
        isElectron: true,
        platform: 'win32',
        openExternal: vi.fn(),
        netRequest,
      },
    };
    const cfg = {
      ...createDefaultS3SyncConfig(),
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
      bucket: 'my-bucket',
      accessKeyId: 'AK',
      secretAccessKey: 'SK',
    };
    const res = await s3GetObject(cfg);
    expect(res.ok).toBe(true);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(new TextDecoder().decode(res.data)).toBe('hello');
  });

  it('Web 环境 fetch 显式设置 credentials: omit，且 TypeError 时标记 isCorsBlocked', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);
    const cfg = {
      ...createDefaultS3SyncConfig(),
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
      bucket: 'my-bucket',
      accessKeyId: 'AK',
      secretAccessKey: 'SK',
    };
    const res = await s3HeadObject(cfg);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ credentials: 'omit' }),
    );
    expect(res.ok).toBe(false);
    expect(res.isCorsBlocked).toBe(true);
  });
});

describe('安全与包体积红线校验', () => {
  it('备份导出包严格排除 s3SyncConfig、oneDriveSyncConfig 与 syncConfig 等敏感配置', async () => {
    expect(LOCAL_ONLY_SETTING_KEYS.has(S3_CONFIG_SETTING_KEY)).toBe(true);
    expect(LOCAL_ONLY_SETTING_KEYS.has('oneDriveSyncConfig')).toBe(true);
    expect(LOCAL_ONLY_SETTING_KEYS.has('syncConfig')).toBe(true);

    const testDb = new StudyWorkbenchDB();
    await testDb.open();
    await testDb.appSettings.bulkPut([
      { key: S3_CONFIG_SETTING_KEY, value: { secretAccessKey: 'DO_NOT_EXPORT' } },
      { key: 'oneDriveSyncConfig', value: { accessToken: 'DO_NOT_EXPORT_TOKEN' } },
      { key: 'syncConfig', value: { webdav: { password: 'DO_NOT_EXPORT_PWD' } } },
      { key: 'uiTheme', value: 'dark' },
    ]);

    const bundle = await collectParsedBundleFromDb({
      includeOriginalFiles: false,
      sourceKind: 'zip_backup',
      targetDb: testDb,
    });
    const keys = (bundle.data.safeAppSettings ?? []).map((s) => s.key);
    expect(keys).not.toContain(S3_CONFIG_SETTING_KEY);
    expect(keys).not.toContain('oneDriveSyncConfig');
    expect(keys).not.toContain('syncConfig');
    expect(keys).toContain('uiTheme');

    const v1Payload = await buildBackupPayload({
      includeApiKeys: false,
      targetDb: testDb,
    });
    const v1Keys = (v1Payload.data.appSettings ?? []).map((s) => s.key);
    expect(v1Keys).not.toContain(S3_CONFIG_SETTING_KEY);
    expect(v1Keys).not.toContain('oneDriveSyncConfig');
    expect(v1Keys).not.toContain('syncConfig');
    expect(v1Keys).toContain('uiTheme');
    await testDb.delete();
  });

  it('package.json 严禁引入 @aws-sdk/client-s3', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf-8'),
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    expect(pkg.dependencies?.['@aws-sdk/client-s3']).toBeUndefined();
    expect(pkg.devDependencies?.['@aws-sdk/client-s3']).toBeUndefined();
  });
});
