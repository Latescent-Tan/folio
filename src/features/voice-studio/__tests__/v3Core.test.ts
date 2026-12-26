import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { PDFDocument } from 'pdf-lib';
import {
  StudyWorkbenchDB,
  deleteNotebookPageCascade,
  makePageKey,
} from '../../../db/database';
import {
  appendNotebookPageBlob,
  createNotebookPdfBlob,
  removeNotebookPageBlob,
} from '../../pdf-studio/services/notebookGenerator';
import {
  buildTranscriptionsUrl,
  createSilentWavBlob,
  normalizeAudioFileName,
  resolveAvailableTextSlot,
  testTranscribeAudioConnection,
  transcribeAudioFile,
} from '../../../services/ai/transcribe';
import { recordAudioTranscribeUsage } from '../../../services/ai/balance';
import { parseVoiceOrganizeResponse } from '../services/voicePrompts';
import { parseOverviewCardResponse } from '../../overview-card/services/overviewCardService';
import { filterStudyNotes } from '../../vault/NotesTabPanel';
import type { SlotConfig, StudyNote } from '../../../db/types';

const sampleTranscribeConfig: SlotConfig = {
  slotId: 'transcribe',
  presetId: 'siliconflow_cn',
  baseUrl: 'https://api.siliconflow.cn/v1',
  apiKey: 'demo-key-placeholder',
  model: 'FunAudioLLM/SenseVoiceSmall',
  rechargeUrl: 'https://cloud.siliconflow.cn/expensebill',
  balanceMode: 'local_estimate',
  lowBalanceThreshold: 5,
  budgetLimit: 20,
  budgetCurrency: 'CNY',
  inputPricePer1M: 1,
  outputPricePer1M: 2,
  usageResetAt: 0,
  updatedAt: 0,
};

describe('Dexie v3 → v4 无损升级与新表读写', () => {
  it('升级到 v4 后旧文档/错题完好，并可读写 voiceNotes 与 overviewCards', async () => {
    const dbName = `TestUpgradeV3ToV4_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const oldDb = new Dexie(dbName);
    oldDb.version(3).stores({
      mistakes:
        '++id, &uuid, subject, *tags, errorReason, mastery, createdAt, updatedAt, syncStatus, deletedAt',
      notes:
        '++id, &uuid, subject, *tags, createdAt, updatedAt, syncStatus, deletedAt',
      slotConfigs: '&slotId, presetId, updatedAt',
      usageLogs: '++id, slotId, presetId, createdAt',
      appSettings: '&key',
      pdfDocuments:
        '++id, &uuid, title, docType, subject, *tags, updatedAt, createdAt, syncStatus, deletedAt',
      pdfPageAnnotations:
        '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
      pdfScratchpads: '&pageKey, docUuid, pageNumber, updatedAt, syncStatus',
    });
    await oldDb.open();
    await oldDb.table('notes').add({
      uuid: 'v2-note-1',
      title: '旧笔记',
      subject: '高数',
      tags: ['积分'],
      contentMarkdown: '$\\int x dx$',
      createdAt: 100,
      updatedAt: 200,
      syncStatus: 'local',
      deletedAt: null,
    });
    oldDb.close();

    const v4Db = new StudyWorkbenchDB(dbName);
    await v4Db.open();

    const oldNote = await v4Db.notes.where('uuid').equals('v2-note-1').first();
    expect(oldNote?.title).toBe('旧笔记');

    await v4Db.voiceNotes.add({
      uuid: 'vn-1',
      title: '测试语音',
      subject: '高数',
      tags: ['语音笔记'],
      audioFileName: 'test.m4a',
      transcript: '你好世界',
      keyPoints: ['重点1'],
      structuredMarkdown: '正文',
      examPoints: ['考点1'],
      todos: [{ id: 't1', text: '写作业', done: true }],
      createdAt: 300,
      updatedAt: 400,
      syncStatus: 'local',
      deletedAt: null,
    });
    const vn = await v4Db.voiceNotes.where('uuid').equals('vn-1').first();
    expect(vn?.todos[0].done).toBe(true);
    expect(vn?.syncStatus).toBe('local');

    await v4Db.overviewCards.add({
      uuid: 'oc-1',
      sourceType: 'note',
      sourceUuid: 'v2-note-1',
      subject: '高数',
      data: {
        title: '速览卡',
        subject: '高数',
        subtitle: '导语',
        coreConcepts: ['概念1'],
        keyFormulasOrSteps: ['$$\\sum_{n=1}^{\\infty} \\frac{1}{n^2}$$'],
        pitfalls: ['别漏条件'],
        theme: 'forest',
      },
      createdAt: 500,
      updatedAt: 600,
      syncStatus: 'local',
      deletedAt: null,
    });
    const oc = await v4Db.overviewCards.where('uuid').equals('oc-1').first();
    expect(oc?.data.title).toBe('速览卡');

    v4Db.close();
    await Dexie.delete(dbName);
  });
});

describe('4 种手写纸张模板笔记本与增删页批注对齐', () => {
  it('支持横线/方格/点阵/康奈尔生成 PDF 及加页删页', async () => {
    for (const tpl of ['lined', 'grid', 'dot', 'cornell'] as const) {
      const created = await createNotebookPdfBlob(tpl, 2);
      expect(created.pageCount).toBe(2);
      const loaded = await PDFDocument.load(await created.blob.arrayBuffer());
      expect(loaded.getPageCount()).toBe(2);
    }

    const nb = await createNotebookPdfBlob('cornell', 2);
    const appended = await appendNotebookPageBlob(nb.blob, 'cornell');
    expect(appended.pageCount).toBe(3);

    const removed = await removeNotebookPageBlob(appended.blob, 1);
    expect(removed.pageCount).toBe(2);

    const onePage = await createNotebookPdfBlob('lined', 1);
    await expect(removeNotebookPageBlob(onePage.blob, 0)).rejects.toThrow('至少需要保留 1 页');
  });

  it('删页事务会删除目标页批注并把后续页码前移一位', async () => {
    const dbName = `TestNotebookDel_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const testDb = new StudyWorkbenchDB(dbName);
    await testDb.open();

    const docUuid = 'nb-doc-1';
    const nb = await createNotebookPdfBlob('grid', 3);
    await testDb.pdfDocuments.add({
      uuid: docUuid,
      title: '方格笔记',
      fileName: 'grid.pdf',
      pageCount: 3,
      fileSizeKB: nb.fileSizeKB,
      pdfBlob: nb.blob,
      lastOpenedPage: 3,
      marginExpansionEnabled: false,
      marginRatio: 0.35,
      layerVisibility: { base: true, lecture: true, review: true },
      activeLayer: 'lecture',
      createdAt: 1,
      updatedAt: 1,
      syncStatus: 'local',
      notebookTemplate: 'grid',
    });
    for (const p of [1, 2, 3]) {
      await testDb.pdfPageAnnotations.put({
        pageKey: makePageKey(docUuid, p),
        docUuid,
        pageNumber: p,
        strokes: [
          {
            id: `stroke-p${p}`,
            layerId: 'lecture',
            brush: 'fountain',
            lineStyle: 'solid',
            color: '#1F2937',
            size: 2,
            opacity: 1,
            smoothing: 0.2,
            points: [[p, p, 0.5]],
            createdAt: p,
          },
        ],
        tapes: [],
        elements: [],
        updatedAt: p,
        syncStatus: 'local',
      });
    }

    const shrunk = await removeNotebookPageBlob(nb.blob, 1); // 删除第 2 页
    await deleteNotebookPageCascade({
      docUuid,
      deletedPageNumber: 2,
      updatedBlob: shrunk.blob,
      nextPageCount: 2,
      nextFileSizeKB: shrunk.fileSizeKB,
      nextSectionLabels: ['第 1 页', '第 2 页'],
      targetDb: testDb,
    });

    const p1 = await testDb.pdfPageAnnotations.get(makePageKey(docUuid, 1));
    const p2 = await testDb.pdfPageAnnotations.get(makePageKey(docUuid, 2));
    const p3 = await testDb.pdfPageAnnotations.get(makePageKey(docUuid, 3));
    expect(p1?.strokes[0].id).toBe('stroke-p1');
    expect(p2?.strokes[0].id).toBe('stroke-p3');
    expect(p3).toBeUndefined();

    testDb.close();
    await Dexie.delete(dbName);
  });
});

describe('音频转写防坑（URL / FormData / 静音测试 / 后缀对齐 / 用量空值兜底）', () => {
  it('规范化各种 Base URL 与后缀名', () => {
    expect(buildTranscriptionsUrl('https://api.siliconflow.cn/v1/')).toBe(
      'https://api.siliconflow.cn/v1/audio/transcriptions',
    );
    expect(buildTranscriptionsUrl('https://api.openai.com')).toBe(
      'https://api.openai.com/v1/audio/transcriptions',
    );
    expect(
      buildTranscriptionsUrl('https://custom.example.com/v1/audio/transcriptions'),
    ).toBe('https://custom.example.com/v1/audio/transcriptions');

    expect(normalizeAudioFileName('课堂录音', 'audio/webm;codecs=opus')).toBe('课堂录音.webm');
    expect(normalizeAudioFileName('rec.webm', 'audio/mp4')).toBe('rec.mp4');
  });

  it('生成合法 RIFF/WAVE 静音测试音，HTTP 200 空文本判为接口连通正常', async () => {
    const wav = createSilentWavBlob(1, 16000);
    expect(wav.type).toBe('audio/wav');
    const header = new TextDecoder('ascii').decode(
      new Uint8Array(await wav.slice(0, 12).arrayBuffer()),
    );
    expect(header.startsWith('RIFF')).toBe(true);
    expect(header.endsWith('WAVE')).toBe(true);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      // 严禁手动设置 Content-Type 头，必须让浏览器自动生成 multipart boundary
      const headers = new Headers(init?.headers);
      expect(headers.get('Content-Type')).toBeNull();
      expect(init?.body instanceof FormData).toBe(true);
      return new Response(JSON.stringify({ text: '   ' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const res = await testTranscribeAudioConnection(sampleTranscribeConfig);
    expect(res.ok).toBe(true);
    expect(res.message).toContain('接口连通正常');
    fetchSpy.mockRestore();
  });

  it('裸 .aac 报错时给出大白话转格式建议', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{"error":{"message":"unsupported audio format"}}', { status: 400 }),
    );
    const res = await transcribeAudioFile({
      config: sampleTranscribeConfig,
      file: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/aac' }),
      fileName: 'lecture.aac',
    });
    expect(res.ok).toBe(false);
    expect(res.error?.suggestion).toContain('.m4a');
    fetchSpy.mockRestore();
  });

  it('用量流水空值兜底绝不产生 NaN', async () => {
    const summary = await recordAudioTranscribeUsage({
      config: sampleTranscribeConfig,
      durationSec: Number.NaN,
      outputTextChars: undefined,
    });
    expect(Number.isFinite(summary.spent)).toBe(true);
    expect(Number.isFinite(summary.totalTokens)).toBe(true);
  });

  it('按优先级选取可用文本模型槽位', () => {
    expect(resolveAvailableTextSlot([sampleTranscribeConfig])).toBeNull();
    const review: SlotConfig = {
      ...sampleTranscribeConfig,
      slotId: 'review',
      model: 'deepseek-chat',
    };
    expect(resolveAvailableTextSlot([sampleTranscribeConfig, review])?.slotId).toBe('review');
  });
});

describe('AI 整理、信息速览图解析容错与可搜索笔记过滤', () => {
  it('JSON 正常与异常格式都能稳妥解析不崩溃', () => {
    const good = parseVoiceOrganizeResponse(
      '```json\n{"title":"线代第2讲","subject":"线性代数","tags":["矩阵"],"keyPoints":["可逆判据"],"structuredMarkdown":"内容","examPoints":["必考"],"todos":["做习题"]}\n```',
    );
    expect(good.title).toBe('线代第2讲');
    expect(good.todos).toHaveLength(1);

    const bad = parseVoiceOrganizeResponse('纯文本整理结果，不是 JSON');
    expect(bad.structuredMarkdown).toContain('纯文本整理结果');

    const cardBad = parseOverviewCardResponse('普通文字\n第二行概念', '默认标题', '高数');
    expect(cardBad.title).toBe('默认标题');
    expect(cardBad.coreConcepts.length).toBeGreaterThan(0);
  });

  it('学习笔记支持关键词、科目与语音来源筛选', () => {
    const notes: StudyNote[] = [
      {
        uuid: 'n1',
        title: '高数定积分语音整理',
        subject: '高等数学',
        tags: ['定积分'],
        contentMarkdown: '牛顿-莱布尼茨',
        createdAt: 1,
        updatedAt: 1,
        syncStatus: 'local',
        sourceRef: { module: 'voice' },
      },
      {
        uuid: 'n2',
        title: '线代特征值手动笔记',
        subject: '线性代数',
        tags: ['矩阵'],
        contentMarkdown: '相似对角化',
        createdAt: 2,
        updatedAt: 2,
        syncStatus: 'local',
        sourceRef: { module: 'manual' },
      },
    ];
    expect(
      filterStudyNotes(notes, { keyword: '莱布尼茨', subject: 'ALL', source: 'voice' }),
    ).toHaveLength(1);
    expect(
      filterStudyNotes(notes, { keyword: '', subject: '线性代数', source: 'voice' }),
    ).toHaveLength(0);
  });
});
