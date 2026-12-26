import {
  Cloud,
  FilePenLine,
  Mic,
  ShieldCheck,
  Sparkles,
  Smartphone,
} from 'lucide-react';

export type RoadmapTabId = 'pdf' | 'voice' | 'insights' | 'sync';

interface RoadmapConfig {
  title: string;
  stage: string;
  summary: string;
  icon: typeof FilePenLine;
  plannedItems: string[];
  reservedTech: string[];
}

const ROADMAP_MAP: Record<RoadmapTabId, RoadmapConfig> = {
  pdf: {
    title: '文档批注中心（V2）',
    stage: 'V2 规划中',
    summary:
      '支持导入课程 PDF 讲义、教材章节与真题试卷，进行流畅的手写圈画批注、重点摘录，并将难题一键送入拍题答疑或错题库。',
    icon: FilePenLine,
    plannedItems: [
      'PDF 多页流畅浏览、目录跳转与关键字检索',
      '平板触控笔 / 手指批注草稿层与橡皮擦撤销重做',
      '框选公式截图一键转存为错题档案卡片',
      '导出带批注结果的全新 PDF 文件（不损坏原文件）',
    ],
    reservedTech: [
      'pdfjs-dist（Apache 2.0 商用合规）',
      'pdf-lib（MIT 商用合规）',
      'perfect-freehand（MIT）或 Excalidraw（MIT）',
      '明确排除 tldraw（避开商业许可与水印限制）；不含手写转字体美化功能',
    ],
  },
  voice: {
    title: '语音笔记与速览图（V3）',
    stage: 'V3 规划中',
    summary:
      '课堂录音或复习口述自动转写为结构化笔记，并可一键排版生成清爽护眼的复习信息速览图，支持保存为高清图片分享或打印。',
    icon: Mic,
    plannedItems: [
      '正式启用设置页第 3 槽位「语音转写模型」（支持音频实测）',
      '转写文稿自动提炼重点、待办与疑问点',
      '生成单张清爽复习信息速览图，一键导出高清 PNG',
    ],
    reservedTech: [
      '已预留 Slot 3 语音转写配置（如 FunAudioLLM/SenseVoiceSmall、gpt-4o-mini-transcribe）',
      'html-to-image（MIT 商用合规，用于速览图导出）',
    ],
  },
  insights: {
    title: '福至心灵（V4）',
    stage: 'V4 规划中',
    summary:
      '把平时刷题、读讲义、记笔记时突然想通的妙招、跨学科联系和考前灵感随手存下来，自动与错题库知识点关联，复习时一触即发。',
    icon: Sparkles,
    plannedItems: [
      '一句话快速记下解题灵感与顿悟瞬间',
      '自动按科目与知识点标签聚合，与错题卡片互相链接',
      '考前快速浏览「我曾经想通的关键结论」清单',
    ],
    reservedTech: [
      'IndexedDB 已预留 sourceRef.module = "insights" 关联字段',
      '支持直接挂接 notes 与 mistakes 双向引用',
    ],
  },
  sync: {
    title: '多端云同步（V4–V5 规划）',
    stage: 'V4–V5 规划',
    summary:
      '让安卓平板、Windows 电脑与 iOS 手机网页端之间的错题库、笔记和复习进度无缝接力，并完成原生客户端打包，彻底告别浏览器跨域限制。',
    icon: Cloud,
    plannedItems: [
      '基于已预留字段实现多端增量同步与冲突安全合并',
      '打包 Android 平板 APK（Capacitor），支持原生直连 API',
      '打包 Windows EXE（Tauri / Electron），离线稳跑',
      '部署 HTTPS 网页端 / iOS PWA，主屏幕一键打开（可选无状态代理，Key 不落库不记日志）',
    ],
    reservedTech: [
      'V1 IndexedDB 已埋好 uuid / updatedAt / syncStatus / deletedAt / deviceId 同步字段',
      'V1 网络请求已抽象至 src/platform/transport.ts（支持后续平滑切换通道）',
    ],
  },
};

export function RoadmapPlaceholderPage({ tabId }: { tabId: RoadmapTabId }) {
  const cfg = ROADMAP_MAP[tabId];
  const Icon = cfg.icon;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-6 shadow-xs sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-container)] text-[var(--accent-primary)]">
              <Icon className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-semibold text-[var(--text-primary)] sm:text-2xl">
                {cfg.title}
              </h1>
              <span className="mt-1 inline-flex rounded-full bg-[var(--accent-container)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent-primary)]">
                {cfg.stage} · 入口已预留
              </span>
            </div>
          </div>
          {tabId === 'sync' && (
            <div className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--surface-base)] px-3 py-1.5 text-xs text-[var(--text-secondary)]">
              <Smartphone className="h-3.5 w-3.5" />
              APK / EXE / iOS PWA
            </div>
          )}
        </div>

        <p className="mt-4 text-sm leading-relaxed text-[var(--text-secondary)]">{cfg.summary}</p>

        <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-[var(--divider-subtle)] bg-[var(--surface-hover)] p-4">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">计划上线能力</h2>
            <ul className="mt-2.5 space-y-2 text-sm text-[var(--text-primary)]">
              {cfg.plannedItems.map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-primary)]" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 p-4">
            <h2 className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--accent-on-container)]">
              <ShieldCheck className="h-4 w-4 text-[var(--accent-primary)]" />
              已提前预留的底座与合规方案
            </h2>
            <ul className="mt-2.5 space-y-2 text-sm text-[#35544B]">
              {cfg.reservedTech.map((tech) => (
                <li key={tech} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-primary)]" />
                  <span>{tech}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
