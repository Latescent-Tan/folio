import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import { afterEach, expect, it, vi } from 'vitest';
import { StudyWorkbenchDB } from '../../src/db/database';
import { createDefaultS3SyncConfig, s3GetObject, s3PutObject } from '../../src/features/sync/s3SigV4';
import { buildBackupPayload, importBackupPayload } from '../../src/services/backup/backupService';
import {
  applyBundleToDatabase, buildZipBundleBlob, parseAndValidateZipBundle,
} from '../../src/services/sync/syncSerializer';
import { netRequest } from '../network';

afterEach(() => vi.unstubAllGlobals());

it('round-trips a backup through the desktop S3 transport without sending or replacing local credentials', async () => {
  const db = new StudyWorkbenchDB('folio-desktop-backup-test');
  const local = [
    { key: 's3SyncConfig', value: { secretAccessKey: 'local-s3-only' } },
    { key: 'oneDriveSyncConfig', value: { refreshToken: 'local-drive-only' } },
  ];
  const theme = { key: 'uiTheme', value: 'dark' };
  try {
    await db.appSettings.bulkPut([...local, theme]);
    const { blob } = await buildZipBundleBlob({
      sourceKind: 'cloud_sync', includeOriginalFiles: false, targetDb: db,
    });
    const config = {
      ...createDefaultS3SyncConfig(), endpoint: 'https://storage.example.org',
      bucket: 'test-bucket', accessKeyId: 'example', secretAccessKey: 'example',
    };
    const invoke = vi.fn(netRequest);
    vi.stubGlobal('window', { folioDesktop: { isElectron: true, netRequest: invoke } });
    let uploaded = new ArrayBuffer(0);
    const requests: Request[] = [];
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      const request = new Request(url, init);
      requests.push(request);
      if (request.method === 'PUT') {
        uploaded = await request.arrayBuffer();
        return new Response(null, { status: 204 });
      }
      return new Response(uploaded);
    });

    expect((await s3PutObject(config, blob)).ok).toBe(true);
    const download = await s3GetObject(config);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(requests.map(r => r.method)).toEqual(['PUT', 'GET']);
    expect(requests.every(r => r.headers.has('authorization') && r.credentials === 'omit')).toBe(true);
    expect(download.ok).toBe(true);
    expect(download.data).toEqual(await blob.arrayBuffer());
    const zip = await JSZip.loadAsync(uploaded, { checkCRC32: true });
    const json = await zip.file('data/database.json')!.async('string');
    expect(JSON.parse(json).safeAppSettings).toEqual([theme]);
    expect(json).not.toMatch(/local-s3-only|local-drive-only|s3SyncConfig|oneDriveSyncConfig/);

    // Older backups can contain local settings. Neither restore path may overwrite them.
    const foreign = local.map(({ key }) => ({ key, value: 'from another device' }));
    const parsed = await parseAndValidateZipBundle(download.data!);
    expect(parsed.valid).toBe(true);
    parsed.bundle!.data.safeAppSettings = foreign;
    await applyBundleToDatabase(parsed.bundle!, 'overwrite_local', db);
    const keys = local.map(row => row.key);
    expect(await db.appSettings.bulkGet(keys)).toEqual(local);

    const legacy = await buildBackupPayload({ targetDb: db });
    expect(legacy.data.appSettings).toEqual([theme]);
    legacy.data.appSettings = foreign;
    await importBackupPayload(legacy, 'replace', db);
    expect(await db.appSettings.bulkGet(keys)).toEqual(local);
  } finally {
    await db.delete();
  }
});
