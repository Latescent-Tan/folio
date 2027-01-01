import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StudyWorkbenchDB } from '../../../db/database';
import type { MistakeRecord, SlotConfig, SyncLocalConfig } from '../../../db/types';
import type { FolioNetRequestOptions, FolioNetResponse } from '../../../types/folioDesktop';
import {
  LOCALE_DICTIONARIES,
  SUPPORTED_LOCALES,
  setRuntimeLocale,
  type AppLocale,
} from '../../../i18n';
import {
  applyBundleToDatabase,
  buildZipBundleBlob,
  parseAndValidateZipBundle,
} from '../../../services/sync/syncSerializer';
import {
  SYNC_BUNDLE_FILE_NAME,
  createDefaultSyncLocalConfig,
} from '../../../services/sync/types';
import {
  buildBasicAuthHeader,
  buildWebDavTargetUrls,
  checkWebDavRemoteFile,
  classifyWebDavError,
  validateWebDavServerUrl,
  webdavProvider,
} from '../../../services/sync/providers/webdavProvider';
import {
  buildWebDavCredentialBinding,
  clearWebDavCredential,
  clearWebDavSessionMemory,
  loadAndMigrateSyncConfig,
  loadWebDavCredential,
  migrateLegacyWebDavPasswordIfPresent,
  normalizeWebDavOrigin,
  saveSyncConfigWithoutWebDavPassword,
  saveWebDavCredential,
  stripWebDavPassword,
} from '../../../services/sync/webdavCredentialStore';
import { createCloudRestoreGuard } from '../../../services/snapshots/restoreGuard';
import {
  listLocalSnapshots,
  saveLocalSnapshotConfig,
} from '../../../services/snapshots/snapshotService';

function uniqueName(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
}

function makeWebDavConfig(overrides: Partial<SyncLocalConfig['webdav']> = {}): SyncLocalConfig {
  return {
    ...createDefaultSyncLocalConfig(),
    activeProvider: 'webdav',
    webdav: {
      serverUrl: 'https://dav.example.com/dav/',
      username: 'alice@example.com',
      password: 'app-password-secret',
      remotePath: '/Folio/',
      ...overrides,
    },
  };
}

function makeSampleMistake(uuid: string): MistakeRecord {
  const now = 1_700_000_000_000;
  return {
    uuid,
    subject: '高等数学',
    tags: ['积分'],
    errorReason: '计算粗心',
    mastery: 'unmastered',
    solveMode: 'fast',
    analysisMarkdown: '分析',
    pitfall: '避坑',
    personalNote: '',
    createdAt: now,
    updatedAt: now,
    syncStatus: 'local',
    deletedAt: null,
  };
}

beforeEach(() => {
  setRuntimeLocale('zh-CN');
  clearWebDavSessionMemory();
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearWebDavSessionMemory();
});

describe('WebDAV URL/路径校验与 UTF-8 Basic Auth', () => {
  it('正确编码含非 ASCII 字符的 UTF-8 Basic Auth 请求头，且保留密码前后空格原样', async () => {
    const header = buildBasicAuthHeader('学习者', ' 密码🔒123 ');
    expect(header.startsWith('Basic ')).toBe(true);
    const bin = atob(header.slice('Basic '.length));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    expect(new TextDecoder('utf-8').decode(bytes)).toBe('学习者: 密码🔒123 ');

    let seenAuth = '';
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (_input, init) => {
        seenAuth = new Headers(init?.headers).get('Authorization') ?? '';
        return new Response(null, { status: 207 });
      }),
    );
    await webdavProvider.testConnection(
      makeWebDavConfig({ username: 'alice', password: ' lead-and-trail ' }),
    );
    expect(seenAuth).toBe(buildBasicAuthHeader('alice', ' lead-and-trail '));
  });

  it('拦截危险协议、内嵌凭据、查询参数、片段、编码点段、反斜杠与公网 HTTP', () => {
    const badUrls = [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'ftp://dav.example.com/dav/',
      'https://user:pass@dav.example.com/dav/',
      'https://dav.example.com/dav/?token=abc',
      'https://dav.example.com/dav/#section',
      'https://dav.example.com/dav/../admin',
      'https://dav.example.com/dav/%2e%2e/admin',
      'https://dav.example.com/dav/a%2fb',
      'https://dav.example.com/dav\\sub',
      'http://dav.example.com/dav/',
      'http://localhost:8080/dav/',
      'http://127.0.0.1/dav/',
      'http://10.1/dav/',
      'http://012.0.0.1/dav/',
      'http://167772161/dav/',
      'http://172.32.0.1/dav/',
      'http://192.169.1.1/dav/',
    ];
    for (const u of badUrls) {
      expect(validateWebDavServerUrl(u).ok, u).toBe(false);
    }
    expect(normalizeWebDavOrigin('https://user:pass@dav.example.com/dav/')).toBe('');
    expect(normalizeWebDavOrigin('https://dav.example.com/dav/?token=abc')).toBe('');
    expect(validateWebDavServerUrl('http://dav.example.com/dav/')).toEqual({
      ok: false,
      errorCode: 'insecure_http',
    });

    // 允许 HTTPS 与严格局域网私网 HTTP
    for (const lan of [
      'http://192.168.1.50:5005/dav/',
      'http://10.0.0.8/dav/',
      'http://172.16.10.2/dav/',
      'http://[fd00::1]:5005/dav/',
    ]) {
      const res = validateWebDavServerUrl(lan);
      expect(res.ok, lan).toBe(true);
      if (res.ok) expect(res.isLanHttp).toBe(true);
    }

    // 拦截路径越界与非法文件名
    expect(buildWebDavTargetUrls('https://dav.example.com/dav/', '/Folio/../secret').ok).toBe(
      false,
    );
    expect(buildWebDavTargetUrls('https://dav.example.com/dav/', '/Folio/%2e%2e/secret').ok).toBe(
      false,
    );
    expect(buildWebDavTargetUrls('https://dav.example.com/dav/', '/Folio/a%5cb').ok).toBe(false);
    expect(
      buildWebDavTargetUrls('https://dav.example.com/dav/', '/Folio/', '../evil.zip').ok,
    ).toBe(false);
    expect(
      buildWebDavTargetUrls('https://dav.example.com/dav/', '/Folio/', 'sub/evil.zip').ok,
    ).toBe(false);
    expect(
      buildWebDavTargetUrls('https://dav.example.com/dav/', '/Folio/', 'a%2fb.zip').ok,
    ).toBe(false);
  });
});

describe('WebDAV 协议顺序、状态分支与桌面白名单桥接', () => {
  it('PROPFIND 207 可达；404 时逐级建目录；MKCOL 405 必须复查 PROPFIND', async () => {
    const calls: Array<{ url: string; method: string; depth?: string | null; body?: unknown }> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const reqUrl = String(input);
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      calls.push({ url: reqUrl, method, depth: headers.get('Depth'), body: init?.body });
      if (method === 'PROPFIND' && reqUrl.endsWith('/Folio/Sub/')) {
        return new Response(null, { status: 404 });
      }
      if (method === 'PROPFIND' && reqUrl.endsWith('/Folio/')) {
        return new Response(null, { status: 404 });
      }
      if (method === 'MKCOL' && reqUrl.endsWith('/Folio/')) {
        return new Response(null, { status: 201 });
      }
      if (method === 'MKCOL' && reqUrl.endsWith('/Folio/Sub/')) {
        return new Response(null, { status: 201 });
      }
      return new Response(null, { status: 500 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const okRes = await webdavProvider.testConnection(
      makeWebDavConfig({ remotePath: '/Folio/Sub/' }),
    );
    expect(okRes.ok).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'PROPFIND https://dav.example.com/dav/Folio/Sub/',
      'PROPFIND https://dav.example.com/dav/Folio/',
      'MKCOL https://dav.example.com/dav/Folio/',
      'MKCOL https://dav.example.com/dav/Folio/Sub/',
    ]);
    expect(calls[0].depth).toBe('0');
    expect(calls[0].body).toBeUndefined();

    // MKCOL 405 + 复查 PROPFIND 207 -> 成功；MKCOL 405 + 复查 PROPFIND 404 -> 失败
    const seq405Ok = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 405 }))
      .mockResolvedValueOnce(new Response('<d:multistatus/>', { status: 207 }));
    vi.stubGlobal('fetch', seq405Ok);
    expect((await webdavProvider.testConnection(makeWebDavConfig())).ok).toBe(true);
    expect(seq405Ok).toHaveBeenCalledTimes(3);

    const seq405Fail = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 405 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', seq405Fail);
    const fail405 = await webdavProvider.testConnection(makeWebDavConfig());
    expect(fail405.ok).toBe(false);
    expect(fail405.httpStatus).toBe(404);
  });

  it('绝不把 3xx/401/403/507 当成功；push 目录失败不发起 PUT；pull 严格只读 GET', async () => {
    for (const status of [301, 302, 401, 403, 507]) {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response('sensitive-body', { status })));
      const res = await webdavProvider.testConnection(makeWebDavConfig());
      expect(res.ok, String(status)).toBe(false);
      expect(res.httpStatus).toBe(status);
      expect(res.message).not.toContain('sensitive-body');
      expect(res.message).not.toContain('app-password-secret');
    }

    // pushBundle: 目录创建返回 403 写保护 -> 立即中止，绝不发起 PUT
    const pushFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal('fetch', pushFetch);
    const pushRes = await webdavProvider.pushBundle(
      makeWebDavConfig(),
      new Blob([new Uint8Array([1, 2, 3])], { type: 'application/zip' }),
    );
    expect(pushRes.ok).toBe(false);
    expect(pushRes.httpStatus).toBe(403);
    expect(pushFetch).toHaveBeenCalledTimes(2);

    // pullBundle: 严格只读 GET，返回真实二进制字节，不发 MKCOL/PUT
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]);
    const pullFetch = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toContain(SYNC_BUNDLE_FILE_NAME);
      expect(init?.method).toBe('GET');
      expect(init?.redirect).toBe('error');
      expect(init?.credentials).toBe('omit');
      return new Response(zipBytes, { status: 200 });
    });
    vi.stubGlobal('fetch', pullFetch);
    const pullRes = await webdavProvider.pullBundle(makeWebDavConfig());
    expect(pullRes.ok).toBe(true);
    expect(new Uint8Array(await pullRes.data!.blob.arrayBuffer())).toEqual(zipBytes);
    expect(pullFetch).toHaveBeenCalledTimes(1);

    // checkWebDavRemoteFile 只读探测存在与 404
    const probeFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 207 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', probeFetch);
    expect((await checkWebDavRemoteFile(makeWebDavConfig())).data?.exists).toBe(true);
    expect((await checkWebDavRemoteFile(makeWebDavConfig())).data?.exists).toBe(false);
  });

  it('桌面端优先走 window.folioDesktop.netRequest，失败绝不回退 fetch，且处理 204/205/304 与偏移', async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchSpy);

    const netRequest = vi.fn<(opts: FolioNetRequestOptions) => Promise<FolioNetResponse>>(
      async (opts): Promise<FolioNetResponse> => {
        if (opts.method === 'PROPFIND') {
          return {
            ok: true,
            status: 207,
            statusText: 'Multi-Status',
            headers: { 'content-type': 'application/xml' },
            body: new ArrayBuffer(0),
          };
        }
        if (opts.method === 'PUT') {
          return {
            ok: true,
            status: 204,
            statusText: 'No Content',
            headers: { 'set-cookie': 'drop-me=1' },
            body: new ArrayBuffer(0),
          };
        }
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: {},
          body: new Uint8Array([9, 8, 7]).buffer,
        };
      },
    );
    vi.stubGlobal('window', {
      folioDesktop: {
        isElectron: true,
        platform: 'win32',
        openExternal: vi.fn(),
        netRequest,
      },
    });

    expect((await webdavProvider.testConnection(makeWebDavConfig())).ok).toBe(true);
    expect(
      (await webdavProvider.pushBundle(makeWebDavConfig(), new Blob([new Uint8Array([1, 2])]))).ok,
    ).toBe(true);
    const pulled = await webdavProvider.pullBundle(makeWebDavConfig());
    expect(pulled.ok).toBe(true);
    expect(new Uint8Array(await pulled.data!.blob.arrayBuffer())).toEqual(
      new Uint8Array([9, 8, 7]),
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    // 桌面端网络失败绝不回退 fetch，且不标记为 CORS
    netRequest.mockRejectedValueOnce(new Error('ERR_NETWORK'));
    const failRes = await webdavProvider.testConnection(makeWebDavConfig());
    expect(failRes.ok).toBe(false);
    expect(failRes.isCorsBlocked).toBe(false);
    expect(failRes.errorCode).toBe('network_error');
    expect(fetchSpy).not.toHaveBeenCalled();

    // 网页端（无桌面桥接）五语 CORS 排障提示包含 Authorization / Depth / PROPFIND / MKCOL
    vi.unstubAllGlobals();
    for (const loc of SUPPORTED_LOCALES.map((l) => l.code) as AppLocale[]) {
      const dict = LOCALE_DICTIONARIES[loc];
      const msg = classifyWebDavError({ error: new TypeError('Failed to fetch'), locale: loc });
      expect(msg.isCorsBlocked).toBe(true);
      expect(msg.message).toContain('Authorization');
      expect(msg.message).toContain('Depth');
      expect(msg.message).toContain('PROPFIND');
      expect(msg.message).toContain('MKCOL');
      expect(dict['sync.wd.corsGuide']).toContain('Authorization');
    }
  });
});

describe('WebDAV 凭据保护、迁移、会话退化与断开隔离', () => {
  it('syncConfig 写入始终清除 webdav.password 与非法 URL；旧明文升级迁移并绑定源地址与用户名', async () => {
    const dbName = uniqueName('wd_cred');
    const vaultName = uniqueName('wd_vault');
    const testDb = new StudyWorkbenchDB(dbName);
    await testDb.open();

    const legacyCfg = makeWebDavConfig({ password: 'legacy-plaintext-password' });
    legacyCfg.googleDrive.clientId = 'gd-client-id-keep';
    await testDb.appSettings.put({ key: 'syncConfig', value: legacyCfg });

    // 并发调用（模拟 React 双挂载 / 启动迁移 + 打开云端页）幂等且保留 Google Drive 字段
    await Promise.all([
      migrateLegacyWebDavPasswordIfPresent({ targetDb: testDb, vaultDbName: vaultName }),
      migrateLegacyWebDavPasswordIfPresent({ targetDb: testDb, vaultDbName: vaultName }),
    ]);
    const loadedAfterEarly = await loadAndMigrateSyncConfig({
      targetDb: testDb,
      vaultDbName: vaultName,
    });
    expect(loadedAfterEarly.webdavPassword).toBe('legacy-plaintext-password');

    // appSettings 中的旧明文必须已被抹除，Google Drive 配置完好保留
    const storedCfg = (await testDb.appSettings.get('syncConfig'))?.value as SyncLocalConfig;
    expect(storedCfg.webdav.password).toBe('');
    expect(storedCfg.googleDrive.clientId).toBe('gd-client-id-keep');

    // 验证独立 vault 表存的是不可导出 CryptoKey + 随机 IV 密文
    const vault = new Dexie(vaultName);
    await vault.open();
    const keyRow = (await vault.table('keys').get('master')) as { key: CryptoKey };
    const secretRow1 = (await vault.table('secrets').get('webdav')) as {
      binding: string;
      iv: Uint8Array;
      ciphertext: ArrayBuffer;
    };
    expect(keyRow.key.extractable).toBe(false);
    expect(secretRow1.binding).toBe(
      buildWebDavCredentialBinding('https://dav.example.com/dav/', 'alice@example.com'),
    );
    expect(new TextDecoder().decode(new Uint8Array(secretRow1.ciphertext))).not.toContain(
      'legacy-plaintext-password',
    );

    // 再次保存必须使用新的随机 IV
    await saveWebDavCredential(
      'https://dav.example.com/dav/',
      'alice@example.com',
      'legacy-plaintext-password',
      { vaultDbName: vaultName },
    );
    const secretRow2 = (await vault.table('secrets').get('webdav')) as { iv: Uint8Array };
    expect(Array.from(secretRow2.iv)).not.toEqual(Array.from(secretRow1.iv));
    vault.close();

    // 更换源地址或用户名必须返回空密码，绝不发送旧密码
    clearWebDavSessionMemory();
    expect(
      (
        await loadWebDavCredential('https://evil.example.com/dav/', 'alice@example.com', {
          vaultDbName: vaultName,
        })
      ).password,
    ).toBe('');
    expect(
      (
        await loadWebDavCredential('https://dav.example.com/dav/', 'bob@example.com', {
          vaultDbName: vaultName,
        })
      ).password,
    ).toBe('');

    // 非法 URL（含 userinfo / token 查询）不得通过 saveSyncConfigWithoutWebDavPassword 进入 appSettings
    expect(
      stripWebDavPassword(
        makeWebDavConfig({ serverUrl: 'https://user:pass@dav.example.com/dav/?token=secret' }),
      ).webdav.serverUrl,
    ).toBe('');
    expect(stripWebDavPassword(makeWebDavConfig()).webdav.password).toBe('');
    await saveSyncConfigWithoutWebDavPassword(
      makeWebDavConfig({
        serverUrl: 'https://dav.example.com/dav/?token=secret',
        password: 'never-write',
      }),
      testDb,
    );
    const afterSave = (await testDb.appSettings.get('syncConfig'))?.value as SyncLocalConfig;
    expect(afterSave.webdav.password).toBe('');
    expect(afterSave.webdav.serverUrl).toBe('');

    // 断开只清除本机凭据
    await clearWebDavCredential({ vaultDbName: vaultName, throwOnError: true });
    expect(
      (
        await loadWebDavCredential('https://dav.example.com/dav/', 'alice@example.com', {
          vaultDbName: vaultName,
        })
      ).password,
    ).toBe('');

    testDb.close();
    await Dexie.delete(dbName);
    await Dexie.delete(vaultName);
  });

  it('无 Web Crypto 支持时拒绝伪加密，降级为 session_only 且不落盘明文或密文', async () => {
    const originalCrypto = globalThis.crypto;
    vi.stubGlobal('crypto', {});
    const vaultName = uniqueName('wd_nocrypto');

    const saved = await saveWebDavCredential(
      'https://dav.example.com/dav/',
      'alice@example.com',
      'session-only-pwd',
      { vaultDbName: vaultName },
    );
    expect(saved.mode).toBe('session_only');
    expect(saved.persisted).toBe(false);

    // 同会话内存可读
    const inSession = await loadWebDavCredential(
      'https://dav.example.com/dav/',
      'alice@example.com',
      { vaultDbName: vaultName },
    );
    expect(inSession.password).toBe('session-only-pwd');
    expect(inSession.mode).toBe('session_only');

    // 刷新页面（清空会话内存）后不再存在
    clearWebDavSessionMemory();
    const afterReload = await loadWebDavCredential(
      'https://dav.example.com/dav/',
      'alice@example.com',
      { vaultDbName: vaultName },
    );
    expect(afterReload.password).toBe('');

    vi.stubGlobal('crypto', originalCrypto);
    await Dexie.delete(vaultName);
  });
});

describe('受控数据上传/恢复往返、凭据排除、损坏包拦截与云端快照保护', () => {
  it('往返完整保留原文档与学习数据且排除所有秘密；空包/缺表/缺原件/损坏包提前拦截', async () => {
    const srcName = uniqueName('wd_rt_src');
    const dstName = uniqueName('wd_rt_dst');
    const srcDb = new StudyWorkbenchDB(srcName);
    const dstDb = new StudyWorkbenchDB(dstName);
    await Promise.all([srcDb.open(), dstDb.open()]);

    const secretApi = 'sk-WEBDAV-ROUNDTRIP-SECRET';
    const slotCfg: SlotConfig = {
      slotId: 'vision',
      presetId: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: secretApi,
      model: 'test-model',
      rechargeUrl: '',
      balanceMode: 'local_estimate',
      lowBalanceThreshold: 5,
      budgetLimit: 10,
      budgetCurrency: 'USD',
      inputPricePer1M: 1,
      outputPricePer1M: 2,
      usageResetAt: 1000,
      updatedAt: 1000,
    };
    await srcDb.slotConfigs.put(slotCfg);
    await srcDb.mistakes.add(makeSampleMistake('rt-m1'));
    await srcDb.pdfDocuments.add({
      uuid: 'rt-doc-1',
      title: '测试课件',
      fileName: 'lecture.pdf',
      pageCount: 1,
      fileSizeKB: 1,
      pdfBlob: new Blob([new Uint8Array(128).fill(77)], { type: 'application/pdf' }),
      lastOpenedPage: 1,
      marginExpansionEnabled: false,
      marginRatio: 0.35,
      layerVisibility: { base: true, lecture: true, review: true },
      activeLayer: 'lecture',
      createdAt: 1000,
      updatedAt: 1000,
      syncStatus: 'local',
      deletedAt: null,
    });

    const { blob } = await buildZipBundleBlob({
      includeOriginalFiles: true,
      sourceKind: 'cloud_sync',
      targetDb: srcDb,
    });

    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const manifestTxt = await zip.file('manifest.json')!.async('string');
    const dataTxt = await zip.file('data/database.json')!.async('string');
    expect(manifestTxt + dataTxt).not.toContain(secretApi);

    // 预置目标库数据 + 开启恢复前保护快照
    await dstDb.mistakes.add(makeSampleMistake('existing-m'));
    await saveLocalSnapshotConfig({ enabled: true, mode: 'before_cloud_restore' }, dstDb);
    const guard = createCloudRestoreGuard({ targetDb: dstDb });

    // 空包、损坏包、缺表、缺原件均提前拦截，不丢失已有数据
    expect((await parseAndValidateZipBundle(new Blob([]))).valid).toBe(false);
    expect((await parseAndValidateZipBundle(new Uint8Array([1, 2, 3, 4]))).valid).toBe(false);

    const missingTableZip = await JSZip.loadAsync(await blob.arrayBuffer());
    const brokenData = JSON.parse(await missingTableZip.file('data/database.json')!.async('string'));
    delete brokenData.notes;
    missingTableZip.file('data/database.json', JSON.stringify(brokenData));
    expect(
      (await parseAndValidateZipBundle(await missingTableZip.generateAsync({ type: 'uint8array' })))
        .valid,
    ).toBe(false);

    const missingBlobZip = await JSZip.loadAsync(await blob.arrayBuffer());
    missingBlobZip.remove('blobs/rt-doc-1.pdf');
    expect(
      (await parseAndValidateZipBundle(await missingBlobZip.generateAsync({ type: 'uint8array' })))
        .valid,
    ).toBe(false);

    // 已有数据未被破坏
    expect((await dstDb.mistakes.toArray()).map((m) => m.uuid)).toEqual(['existing-m']);

    // 合法包恢复：云策略在同一 guard 中仅创建一次保护快照
    const parsedOk = await parseAndValidateZipBundle(blob);
    expect(parsedOk.valid).toBe(true);
    await guard.ensureProtectedOnce();
    await guard.ensureProtectedOnce();
    await applyBundleToDatabase(parsedOk.bundle!, 'smart_merge', dstDb);

    expect((await listLocalSnapshots(dstDb)).length).toBe(1);
    const restoredDoc = await dstDb.pdfDocuments.where('uuid').equals('rt-doc-1').first();
    expect(restoredDoc?.pdfBlob.size).toBe(128);
    expect((await dstDb.mistakes.where('uuid').equals('rt-m1').first())?.uuid).toBe('rt-m1');
    expect((await dstDb.mistakes.where('uuid').equals('existing-m').first())?.uuid).toBe(
      'existing-m',
    );

    srcDb.close();
    dstDb.close();
    await Dexie.delete(srcName);
    await Dexie.delete(dstName);
  });
});
