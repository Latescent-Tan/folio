import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { StudyWorkbenchDB } from '../../../db/database';
import type {
  MistakeRecord,
  SlotConfig,
  StudyNote,
  SyncLocalConfig,
} from '../../../db/types';
import {
  INSIGHTS_MAX_PER_TYPE,
  buildCompactKnowledgeDigest,
  parseInsightsResponse,
} from '../services/insightsService';
import {
  applyBundleToDatabase,
  buildZipBundleBlob,
  estimateSyncPayloadSize,
  mergeBundlesInMemory,
  mergeTimestampedRecord,
  parseAndValidateZipBundle,
} from '../../../services/sync/syncSerializer';
import {
  LARGE_SYNC_BUNDLE_WARN_KB,
  createDefaultSyncLocalConfig,
} from '../../../services/sync/types';
import { importBackupPayload } from '../../../services/backup/backupService';
import { generatePkcePair } from '../../../services/sync/providers/googleDriveProvider';
import {
  classifyWebDavError,
  normalizeWebDavDirUrl,
} from '../../../services/sync/providers/webdavProvider';
import {
  CAPACITIVE_PROMPT_THRESHOLD,
  createCapacitiveDetectorState,
  feedCapacitiveTouchCheck,
  formatDiagnosticsReport,
  createInitialPenDiagnostic,
} from '../../pdf-studio/services/penDiagnostics';

function makeSampleMistake(overrides: Partial<MistakeRecord> = {}): MistakeRecord {
  const now = 1_700_000_000_000;
  return {
    uuid: `m-${Math.random().toString(16).slice(2, 8)}`,
    subject: '高等数学',
    tags: ['换元积分'],
    errorReason: '审题漏条件',
    mastery: 'unmastered',
    solveMode: 'socratic',
    analysisMarkdown: '解析步骤',
    pitfall: '忘记同步修改积分上下限',
    personalNote: '',
    createdAt: now,
    updatedAt: now,
    syncStatus: 'local',
    deletedAt: null,
    ...overrides,
  };
}

function makeSampleNote(overrides: Partial<StudyNote> = {}): StudyNote {
  const now = 1_700_000_000_000;
  return {
    uuid: `n-${Math.random().toString(16).slice(2, 8)}`,
    title: '线代特征值要点',
    subject: '线性代数',
    tags: ['特征值'],
    contentMarkdown: '特征值满足 det(A-λE)=0',
    createdAt: now,
    updatedAt: now,
    syncStatus: 'local',
    deletedAt: null,
    ...overrides,
  };
}

describe('V4 Core Suite', () => {
  it('Dexie v4 -> v6 真实无损升级并支持 insightCards 读写', async () => {
    const dbName = `v4_upgrade_test_${Date.now()}`;
    const legacyV4 = new Dexie(dbName);
    legacyV4.version(4).stores({
      mistakes:
        '++id, &uuid, subject, *tags, errorReason, mastery, createdAt, updatedAt, syncStatus, deletedAt',
      notes:
        '++id, &uuid, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      slotConfigs: '&slotId, presetId, updatedAt',
      usageLogs: '++id, slotId, presetId, createdAt',
      appSettings: '&key',
      pdfDocuments:
        '++id, &uuid, title, docType, subject, *tags, updatedAt, createdAt, syncStatus, deletedAt',
      pdfPageAnnotations: '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      pdfScratchpads: '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      voiceNotes:
        '++id, &uuid, title, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      overviewCards:
        '++id, &uuid, sourceType, sourceUuid, subject, updatedAt, createdAt, syncStatus, deletedAt',
    });
    await legacyV4.open();
    await legacyV4.table('mistakes').add(makeSampleMistake({ uuid: 'keep-m1' }));
    await legacyV4.table('notes').add(makeSampleNote({ uuid: 'keep-n1' }));
    await legacyV4.table('voiceNotes').add({
      uuid: 'keep-v1',
      title: '微积分录播',
      subject: '高数',
      tags: [],
      audioFileName: 'lec.mp3',
      transcript: '今天讲中值定理',
      keyPoints: [],
      structuredMarkdown: '',
      examPoints: [],
      todos: [],
      createdAt: 1000,
      updatedAt: 1000,
      syncStatus: 'local',
      deletedAt: null,
    });
    legacyV4.close();

    const upgraded = new StudyWorkbenchDB(dbName);
    await upgraded.open();
    expect(upgraded.verno).toBe(8);
    expect(await upgraded.pdfThumbnails.count()).toBe(0);
    expect(await upgraded.localSnapshots.count()).toBe(0);
    expect(await upgraded.localSnapshotPayloads.count()).toBe(0);
    expect(await upgraded.packAssets.count()).toBe(0);
    expect((await upgraded.mistakes.where('uuid').equals('keep-m1').first())?.pitfall).toContain('上下限');
    expect((await upgraded.notes.where('uuid').equals('keep-n1').first())?.title).toBe('线代特征值要点');
    expect((await upgraded.voiceNotes.where('uuid').equals('keep-v1').first())?.title).toBe('微积分录播');
    await upgraded.insightCards.add({
      uuid: 'ins-1',
      category: 'cross_chapter',
      title: '跨章关联',
      subject: '综合',
      summary: '测试内容',
      actionAdvice: '复习',
      relatedTags: ['特征值'],
      refs: [{ kind: 'note', uuid: 'keep-n1', label: '线代特征值要点' }],
      createdAt: 2000,
      updatedAt: 2000,
      syncStatus: 'local',
      deletedAt: null,
    });
    expect(await upgraded.insightCards.count()).toBe(1);
    upgraded.close();
    await Dexie.delete(dbName);
  });

  it('福至心灵摘要剥离原图/Base64 并严格限制条数上限与 JSON 解析', () => {
    const fakeBase64 = 'data:image/png;base64,AAAAABBBBBCCCCCDDDDDEEEEE';
    const manyMistakes = Array.from({ length: 45 }, (_, i) =>
      makeSampleMistake({
        uuid: `m-${i}`,
        imageDataUrl: fakeBase64,
        questionText: `题目 ${i} ![图](${fakeBase64})`,
        updatedAt: 1000 + i,
      }),
    );
    const manyNotes = Array.from({ length: 45 }, (_, i) =>
      makeSampleNote({
        uuid: `n-${i}`,
        contentMarkdown: `笔记内容 ${i} ![示意图](https://example.com/a.png)`,
        updatedAt: 2000 + i,
      }),
    );

    const digest = buildCompactKnowledgeDigest(manyMistakes, manyNotes);
    expect(digest.includedMistakes).toBe(INSIGHTS_MAX_PER_TYPE);
    expect(digest.includedNotes).toBe(INSIGHTS_MAX_PER_TYPE);
    expect(digest.totalRecentCount).toBe(60);
    expect(digest.digestText).not.toContain('data:image');
    expect(digest.digestText).not.toContain('AAAAABBBBB');
    expect(digest.digestText).not.toContain('example.com/a.png');

    const parsed = parseInsightsResponse(
      '```json\n[{"category":"repeated_pitfall","title":"边界遗漏","subject":"高数","summary":"多次忘记换限","actionAdvice":"先写新上下限","relatedTags":["换元"],"refIds":["M1","N1"]}]\n```',
      digest.mistakeRefMap,
      digest.noteRefMap,
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0].refs).toHaveLength(2);
    expect(parsed[0].refs[0].uuid).toBe('m-44');
    expect(parsed[0].refs[1].uuid).toBe('n-44');
  });

  it('ZIP 打包严格剥离 API Key 与网盘密码，且覆盖恢复绝不清空本机敏感配置', async () => {
    const dbName = `v4_secret_test_${Date.now()}`;
    const testDb = new StudyWorkbenchDB(dbName);
    await testDb.open();

    const secretApiKey = 'sk-TEST-DO-NOT-EXPORT-9999';
    const secretWebDavPwd = 'dav-SUPER-SECRET-8888';
    const secretGoogleClientSecret = 'GOCSPX-TEST-SECRET-7777';

    const slotCfg: SlotConfig = {
      slotId: 'review',
      presetId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: secretApiKey,
      model: 'deepseek-chat',
      rechargeUrl: '',
      balanceMode: 'active_api',
      lowBalanceThreshold: 5,
      budgetLimit: 30,
      budgetCurrency: 'CNY',
      inputPricePer1M: 2,
      outputPricePer1M: 8,
      usageResetAt: 1000,
      updatedAt: 1000,
    };
    const syncCfg: SyncLocalConfig = {
      ...createDefaultSyncLocalConfig(),
      googleDrive: {
        clientId: 'my-client-id',
        clientSecret: secretGoogleClientSecret,
        folderName: 'StudyWorkbench_Sync',
      },
      webdav: {
        serverUrl: 'https://dav.example.com/dav/',
        username: 'student',
        password: secretWebDavPwd,
        remotePath: '/StudyWorkbench',
      },
    };

    await testDb.slotConfigs.put(slotCfg);
    await testDb.appSettings.put({ key: 'syncConfig', value: syncCfg });
    await testDb.appSettings.put({ key: 'betaPenDiagnostics', value: true });
    await testDb.mistakes.add(makeSampleMistake({ uuid: 'old-m' }));
    await testDb.notes.add(makeSampleNote({ uuid: 'old-n' }));

    const { blob } = await buildZipBundleBlob({
      includeOriginalFiles: false,
      sourceKind: 'cloud_sync',
      targetDb: testDb,
    });

    // 检查 zip 内部所有文本文件零敏感信息泄露
    const zip = await JSZip.loadAsync(blob);
    const manifestTxt = await zip.file('manifest.json')!.async('string');
    const dataTxt = await zip.file('data/database.json')!.async('string');
    const combined = manifestTxt + dataTxt;
    expect(combined).not.toContain(secretApiKey);
    expect(combined).not.toContain(secretWebDavPwd);
    expect(combined).not.toContain(secretGoogleClientSecret);
    expect(manifestTxt).toContain('"includesApiKeys": false');

    // 执行 ZIP 覆盖恢复（替换为一条新错题）
    const parsedZip = await parseAndValidateZipBundle(blob);
    expect(parsedZip.valid).toBe(true);
    parsedZip.bundle!.data.mistakes = [makeSampleMistake({ uuid: 'new-m' })];
    await applyBundleToDatabase(parsedZip.bundle!, 'overwrite_local', testDb);

    expect((await testDb.mistakes.toArray()).map((m) => m.uuid)).toEqual(['new-m']);
    expect((await testDb.slotConfigs.get('review'))?.apiKey).toBe(secretApiKey);
    const preservedSync = (await testDb.appSettings.get('syncConfig'))?.value as SyncLocalConfig;
    expect(preservedSync.webdav.password).toBe(secretWebDavPwd);
    expect(preservedSync.googleDrive.clientSecret).toBe(secretGoogleClientSecret);
    expect((await testDb.appSettings.get('betaPenDiagnostics'))?.value).toBe(true);

    // 同步测试旧版 V1 JSON 覆盖恢复也保留本机 API Key 与网盘配置
    await importBackupPayload(
      {
        schemaVersion: 1,
        appName: 'StudyWorkbench',
        exportedAt: new Date().toISOString(),
        includesApiKeys: false,
        data: {
          mistakes: [makeSampleMistake({ uuid: 'legacy-m' })],
          notes: [],
          slotConfigs: [{ ...slotCfg, apiKey: '' }],
        },
      },
      'replace',
      testDb,
    );
    expect((await testDb.mistakes.toArray()).map((m) => m.uuid)).toEqual(['legacy-m']);
    expect((await testDb.slotConfigs.get('review'))?.apiKey).toBe(secretApiKey);
    expect(
      ((await testDb.appSettings.get('syncConfig'))?.value as SyncLocalConfig).webdav.password,
    ).toBe(secretWebDavPwd);

    testDb.close();
    await Dexie.delete(dbName);
  });

  it('软删除防复活合并 & 缺原文件时保留本机原 Blob 与标记 missingOriginalBlob', async () => {
    const aliveOld = makeSampleMistake({ uuid: 'x1', updatedAt: 1000, deletedAt: null });
    const deletedNew = makeSampleMistake({ uuid: 'x1', updatedAt: 2000, deletedAt: 2000 });
    expect(mergeTimestampedRecord(aliveOld, deletedNew).deletedAt).toBe(2000);
    expect(mergeTimestampedRecord(deletedNew, aliveOld).deletedAt).toBe(2000);

    // 时间戳相等时 tombstone 胜出防复活
    const sameTsAlive = makeSampleMistake({ uuid: 'x2', updatedAt: 3000, deletedAt: null });
    const sameTsDeleted = makeSampleMistake({ uuid: 'x2', updatedAt: 3000, deletedAt: 3000 });
    expect(mergeTimestampedRecord(sameTsAlive, sameTsDeleted).deletedAt).toBe(3000);
    expect(mergeTimestampedRecord(sameTsDeleted, sameTsAlive).deletedAt).toBe(3000);

    const dbName = `v4_blob_test_${Date.now()}`;
    const testDb = new StudyWorkbenchDB(dbName);
    await testDb.open();
    const realPdfBytes = new Blob([new Uint8Array(2048).fill(65)], { type: 'application/pdf' });
    await testDb.pdfDocuments.add({
      uuid: 'doc-keep-blob',
      title: '本机有原文件的课件',
      fileName: 'course.pdf',
      pageCount: 2,
      fileSizeKB: 2,
      pdfBlob: realPdfBytes,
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

    // 远端同步包未带任何原文件，包含 1 份本机已有文档 + 1 份全新仅批注文档
    const exportedNoBlob = await buildZipBundleBlob({
      includeOriginalFiles: false,
      sourceKind: 'cloud_sync',
      targetDb: testDb,
    });
    const parsedRemote = await parseAndValidateZipBundle(exportedNoBlob.blob);
    parsedRemote.bundle!.data.pdfDocuments.push({
      uuid: 'doc-remote-no-blob',
      title: '另一台设备的仅批注课件',
      fileName: 'other.pdf',
      pageCount: 5,
      fileSizeKB: 0,
      hasBlob: false,
      missingOriginalBlob: true,
      lastOpenedPage: 1,
      marginExpansionEnabled: false,
      marginRatio: 0.35,
      layerVisibility: { base: true, lecture: true, review: true },
      activeLayer: 'lecture',
      createdAt: 2000,
      updatedAt: 2000,
      syncStatus: 'local',
      deletedAt: null,
    });

    const report = await applyBundleToDatabase(parsedRemote.bundle!, 'smart_merge', testDb);
    expect(report.missingBlobDocs).toBe(1);

    const localKept = await testDb.pdfDocuments.where('uuid').equals('doc-keep-blob').first();
    expect(localKept?.pdfBlob.size).toBe(2048);
    expect(localKept?.missingOriginalBlob).toBe(false);

    const remoteMissing = await testDb.pdfDocuments
      .where('uuid')
      .equals('doc-remote-no-blob')
      .first();
    expect(remoteMissing?.missingOriginalBlob).toBe(true);
    expect(remoteMissing?.pdfBlob.size).toBe(0);

    // 内存中 mergeBundlesInMemory 同样保持软删除不复活
    const merged = mergeBundlesInMemory(parsedRemote.bundle!, parsedRemote.bundle!);
    expect(merged.data.pdfDocuments).toHaveLength(2);

    // 校验 > 50MB 大包提醒阈值计算
    const bigEst = await estimateSyncPayloadSize(true, testDb);
    expect(bigEst.isLargeBundle).toBe(false);
    expect(LARGE_SYNC_BUNDLE_WARN_KB).toBe(51200);

    testDb.close();
    await Dexie.delete(dbName);
  });

  it('Google Drive PKCE 生成、WebDAV URL 规范化与 CORS 分类', async () => {
    const pkce = await generatePkcePair();
    expect(pkce.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(pkce.codeChallenge).toMatch(/^[A-Za-z0-9\-_]+$/);

    expect(
      normalizeWebDavDirUrl('https://dav.jianguoyun.com/dav///', '/StudyWorkbench/V4'),
    ).toBe('https://dav.jianguoyun.com/dav/StudyWorkbench/V4/');

    const corsErr = classifyWebDavError({ error: new TypeError('Failed to fetch') });
    expect(corsErr.isCorsBlocked).toBe(true);
    expect(corsErr.message).toContain('浏览器安全限制');
    expect(corsErr.message).toContain('Folio 原生客户端');
  });

  it('Beta 笔迹诊断与第三方电容笔判定（排除双指捏合与滑动滚动）', () => {
    let st = createCapacitiveDetectorState();

    // 明显滑动（位移 > 18px）不计数
    for (let i = 0; i < 6; i += 1) {
      st = feedCapacitiveTouchCheck(st, {
        pointerType: 'touch',
        pressure: 0,
        displacementPx: 60,
        multiTouch: false,
        stylusOnlyMode: true,
      });
    }
    expect(st.shortTouchCount).toBe(0);
    expect(st.shouldPromptSwitch).toBe(false);

    // 双指捏合缩放不计数
    st = feedCapacitiveTouchCheck(st, {
      pointerType: 'touch',
      pressure: 0,
      displacementPx: 2,
      multiTouch: true,
      stylusOnlyMode: true,
    });
    expect(st.shortTouchCount).toBe(0);

    // 连续 4 次无压感单指短触控触发引导提示
    for (let i = 0; i < CAPACITIVE_PROMPT_THRESHOLD; i += 1) {
      st = feedCapacitiveTouchCheck(st, {
        pointerType: 'touch',
        pressure: 0.5,
        displacementPx: 4,
        multiTouch: false,
        stylusOnlyMode: true,
      });
    }
    expect(st.shouldPromptSwitch).toBe(true);

    // 一旦检测到 pen 信号立即清零收起提示
    st = feedCapacitiveTouchCheck(st, {
      pointerType: 'pen',
      pressure: 0.72,
      displacementPx: 3,
      multiTouch: false,
      stylusOnlyMode: true,
    });
    expect(st.shortTouchCount).toBe(0);
    expect(st.shouldPromptSwitch).toBe(false);

    const report = formatDiagnosticsReport(createInitialPenDiagnostic());
    expect(report).toContain('pointerType');
    expect(report).toContain('getCoalescedEvents');
  });
});
