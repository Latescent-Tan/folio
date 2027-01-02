# Folio — AGENTS.md（项目全貌与工程规范）

> 更新时间：2027-01-02  
> 用途：供人类协作者或任意 AI 编码代理快速理解 Folio 架构、工程红线、跨端构建方式与当前版本基线。

---

## 1. 项目全貌与定位

- **项目名称**：Folio（副标题：`静心批注，触类旁通。` / `Your quiet space to annotate and connect.`）
- **仓库地址**：`https://github.com/Latescent-Tan/folio`（默认分支 `main`）
- **作者**：篆冷香迟（`Latescent.Tan` / GitHub: `@Latescent-Tan`，南京工程学院材料科学与工程学院 NJIT-MSE）
- **开源协议**：MIT（第三方依赖核对清单见 `OPEN_SOURCE_LICENSES.md`）
- **产品定位**：本地优先（Local-First）、自带密钥（BYOK）、自带云盘（BYOS）的跨平台无纸化学习与批注工作台，覆盖 Web / PWA（含 iOS & iPadOS）、Android（包名 `com.latescent.folio`）、macOS 与 Windows 桌面端（Electron）。
- **技术栈**：
  - 前端与存储：React 18、Vite 6、TypeScript 5.7、Tailwind CSS v4、Dexie 4（IndexedDB）、Vitest 3
  - 跨端与网络：
    - Android：Capacitor 7 + 自定义 `NativeHttp`（OkHttp 4 原生直连，绕过 CORS）
    - Desktop：Electron（`electron/`）+ `window.folioDesktop.netRequest` 主进程原生网络桥接（绕过 CORS）
    - Web / PWA：GitHub Pages 自动部署（`VITE_BASE` 子路径兼容）+ 离线缓存 Service Worker
  - 文档与渲染：`pdfjs-dist`（legacy）、`pdf-lib`、`perfect-freehand`、`KaTeX`、`ExcelJS`、`docx-preview`、`pptx-preview`、`foliate-js`、`@p10node/office-engine`（按需懒加载）、`jszip`、`DOMPurify`、`html-to-image`、`lucide-react`
- **6 大核心模块与统一导航顺序**（手机/平板竖屏固定 6 格 Liquid Glass 底栏，横屏/桌面左侧可收起侧栏）：
  1. `Snap & Solve`（拍题答疑）：BYOK 多槽位 SSE 流式解析、启发引导/速通模式、图片轻压缩（≤1280px）、KaTeX 公式排版、追问归档错题卡。
  2. `Document Studio`（文档批注中心）：多格式文档本地解析 + 4 种空白纸张笔记本（横线/方格/点阵/康奈尔）、双层低延迟矢量手写引擎、真实压感/倾角/防误触、键盘快捷键体系（输入态/IME 防冲突、`?`/`F1` 速查弹窗）、数位板压感曲线/侧键映射/零重渲染悬停光标、指针中心缩放与中键平移、大 PDF（>4 MiB）分块加载与连续阅读视口虚拟化、两级 LRU 缩略图缓存（上限 500 张）、零形变精准橡皮擦、几何图形识别、32 色预设 + HSV 调色盘、`pdf-lib` 导出。
  3. `Insights`（福至心灵）：纯文字摘要分析错题与笔记（不传原图省 Token），生成重复踩坑/跨章节相通/优先复习建议卡片并支持跳回原处；无 Key 时提供离线演示。
  4. `Voice & Cards`（语音与卡片）：本地音频导入与基础实时录音转写（OpenAI `/audio/transcriptions`）、AI 提炼重点/考点/可持久化待办清单、双击可编辑的信息速览图与高清 PNG 导出。
  5. `Notes & Vault`（错题与笔记库）：多维筛选、薄弱点雷达、掌握度统计、学习笔记、离线 `.zip` 全量备份恢复（兼容旧 V1 `.json`）。
  6. `More`（更多）：外观主题（跟随系统/浅色/深色）、Liquid Glass 透明度与模糊调节、五国语言开关 + AI 回复跟随界面语言、API 接入子页、云端接入子页（Google Drive PKCE、通用 WebDAV、S3 兼容对象存储 SigV4、Microsoft OneDrive PKCE）、存储与数据分项（缩略图缓存管理、本地快照与版本历史、`.folio-pack` 生态素材库）、Beta 笔迹诊断开关、版本与开源许可。

---

## 2. 当前版本基线与路线图

- **当前源码基线（`v1.2.3`，PR #19 已合入 `main`）**：
  - 根 `package.json`、`electron/app/package.json`、`android/app/build.gradle`（`versionCode 14`）、`vite.config.ts` 与 `src/config/appInfo.ts` 已全部对齐为 `1.2.3`。
  - `public/version.json` 在 `main` 分支保持 `status: "unpublished"`（`publishedAt` / `releaseUrl` 留空，由 `build/pagesVersion.test.mjs` 断言守卫）；GitHub Actions 工作流 `deploy-pages.yml` 在 `push main`、`release` 事件或手动触发时运行 `build/pagesVersion.mjs`，自动拉取 GitHub 最新正式稳定 Release 并生成线上 `dist/version.json`。
- **历史里程碑（已合入 `main`）**：
  - `v1.1.0`：Android 同签名升级包、macOS Electron `.dmg` 构建工作流、五语（`zh-CN` / `zh-TW` / `en` / `fr` / `ru`）国际化对齐、iPhone / iPad 视口与安全区适配、PWA 离线阅读缓存（GitHub Pages 部署：`https://latescent-tan.github.io/folio/`）、Liquid Glass 底栏与透明度/模糊强度调节。
  - `v1.2.0`：Windows 桌面端支持（Electron NSIS `x64` 安装包、`build/icon.ico` / `build/icon.icns`、`window.folioDesktop` 原生桥接与单测）、S3 兼容对象存储 BYOS 同步（`S3SyncCard.tsx` + 纯 Web Crypto `s3SigV4.ts`）与 Microsoft OneDrive BYOS 同步（`OneDriveCard.tsx` + `onedriveAuth.ts` + `onedriveClient.ts`，纯客户端 OAuth 2.0 PKCE AppFolder 目录与跨进程刷新隔离）。
  - `v1.2.1`（PR #17）：文档批注键盘快捷键体系（输入态/IME 防冲突与 `?`/`F1` 速查弹窗）、数位板压感灵敏度曲线（柔和/标准/偏硬）、笔身侧键/尾端映射持久化、DOM `ref` 零重渲染悬停光标、指针中心平滑缩放与鼠标中键拖拽平移。
  - `v1.2.2`（PR #18）：大 PDF（>4 MiB）`PDFDataRangeTransport` 分块读取、连续阅读视口虚拟化与离屏 `<canvas>` 显存释放、渲染并发队列（交互时暂停后台任务）、缩略图侧栏虚拟化与两级 LRU 缓存（内存 32 + IndexedDB `pdfThumbnails` 上限 500 张）、删文档/换源/删页联动清理及「更多 → 存储与数据」缓存管理入口。
  - `v1.2.3`（PR #19）：通用 WebDAV 同步完善（AES-GCM 不可导出密钥独立库加密或会话内存降级 + Electron 原生 `PROPFIND`/`MKCOL`/`PUT`/`GET` 通道绕过 CORS）、本地定时与恢复前保护快照（`localSnapshots` 索引 + `localSnapshotPayloads` 独立负载表，最多保留 7 份自动/恢复前快照且保护手动快照）、`.folio-pack` 统一生态分享包（ZIP32 防穿越预检、体积/解压上限、魔数与尺寸校验、SVG 严格白名单重写消毒，导出严格隔离笔记/错题/密钥）。
- **后续路线图（与 `README.md` / `README_EN.md` 同步）**：
  - `v1.3.0`（计划中）：手账与批注核心工具升级（胶带工具、便签工具、虚拟直尺、选择性橡皮擦 & 按类型清空，以及点阵/康奈尔/周计划/月计划矢量纸张模板）。

---

## 3. 不可违背的工程红线与隐私约束

1. **老设备 WebView 70+ 兼容零回归**
   - `vite.config.ts` 必须保持 `target: ['es2018', 'chrome70']`、`cssTarget: 'chrome70'` 与 `base: process.env.VITE_BASE || './'`。
   - **严禁删除或破坏** `copyPdfjsAssetsPlugin`（生成 `public/pdfjs/pdf.worker.compat.mjs`）、`legacyWebViewCssCompatPlugin` 与启动 polyfill。
2. **安全与隐私铁律**
   - 仓库与构建产物中**零硬编码 API Key / OAuth 私钥 / 网盘密码 / S3 AccessKey 或 SecretKey**。
   - `android/signing/`、`*.jks`、`*.keystore`、`keystore.properties`、`*.apk`、`*.aab`、`*.exe`、`*.dmg`、`*.blockmap` 均在 `.gitignore` 中，**绝不允许提交进 Git 历史**。
   - 离线 `.zip` 备份与所有云同步包严格排除全部敏感凭证；执行「覆盖本地 / 覆盖恢复」时**绝不清空本机密钥、网盘配置与诊断开关**。
   - 保留 `syncSerializer.ts` / `backupService.ts` 对历史 `'StudyWorkbench'` 备份格式的向后兼容白名单。
3. **包体积与体验边界**
   - **严禁引入 `@aws-sdk/client-s3`** 等重型 SDK（S3 同步统一使用纯 TypeScript + Web Crypto SigV4）。
   - 保留真实手写笔迹，**不做手写美化或转字体**；不引入 `tldraw` 或 LibreOffice WASM。
   - 深色模式保护 PDF 文档纸面、原笔迹与速览图导出模板不反色。
   - `betaPenDiagnostics` 设置键与 `pdf.betaDiag` 诊断 HUD 是既有功能，不要误删。
4. **国际化与单测红线**
   - 五套词典（`zh-CN`、`zh-TW`、`en`、`fr`、`ru`）Key 必须 100% 对齐、无空值且外语词典（`en` / `fr` / `ru`）零汉字。
   - 词典禁止包含 `ColorOS` 及 `i18nAndMore.test.ts` 中检查的禁用词。
   - `APP_AUTHOR_META.authorName` 必须保留 `'篆冷香迟（Latescent.Tan）'`；外语界面展示调用 `getAuthorName(locale)`（返回 `'Latescent.Tan'`）。

---

## 4. 本地开发、测试与多端打包指南

```powershell
# 安装、开发、单测与 Web / PWA 构建
pnpm install
pnpm dev
pnpm test          # Vitest：当前基线 31 个测试文件 / 434 个用例全部通过
pnpm build         # tsc --noEmit && vite build
# GitHub Pages 子路径构建校验
$env:VITE_BASE='/folio/'; pnpm build; Remove-Item Env:VITE_BASE
# Android 资源同步
pnpm exec cap sync android

# Electron 桌面端开发与打包
pnpm desktop:compile
pnpm desktop:dev
pnpm desktop:build       # Windows x64 NSIS 安装包 → dist-electron/
pnpm desktop:build:mac   # macOS arm64 / x64 .dmg → dist-electron/
```

### Android Release 同签名打包（Windows PowerShell）

本机默认 `PATH` 未挂载 `java`，打包前须显式设置环境变量（协作者按自己环境路径替换）：

```powershell
$env:JAVA_HOME = 'C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot'
$env:ANDROID_HOME = 'D:\Android\Sdk'   # android/local.properties 已写 sdk.dir=D\:\\Android\\Sdk
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
Set-Location 'c:\Users\lenovo\Desktop\studyworkbench\android'
.\gradlew.bat assembleRelease
```

- **产物目录**：`android/app/build/outputs/apk/release/app-release.apk`。
- **固定签名信息**（本地私密保存于 `android/signing/`，未入库）：
  - 文件：`android/signing/keystore.properties` + `android/signing/studyworkbench-beta.jks`
  - 证书 SHA-256：`1cce503ba96170f519ebb7ffa30bc83772ad06dba52b0cf45ead9ba1d3355715`
  - 证书 SHA-1：`66210164a9f975012c570af571759fb331e62508`
  - 覆盖安装要求：发新版必须保证 `android/app/build.gradle` 中 `versionCode` 严格 `+1` 且沿用同一把签名。

---

## 5. 关键文件地图

| 模块 | 路径 |
| :--- | :--- |
| 应用入口 / 导航保活 / 余额横幅 | `src/App.tsx` |
| 构建配置 / 版本注入 / WebView 70+ 兼容 | `vite.config.ts`、`src/config/appInfo.ts`、`src/config/appMeta.ts` |
| PWA 构建与离线缓存 | `build/folioPwa.ts`、`build/service-worker.js` |
| 桌面端主进程 / 预加载 / 网络桥接 / 测试 | `electron/`、`electron/__tests__/`、`src/types/folioDesktop.d.ts`、`build/icon.ico`、`build/icon.icns` |
| CI/CD 工作流 | `.github/workflows/deploy-pages.yml`、`.github/workflows/build-macos.yml` |
| 数据库与类型（Dexie） | `src/db/database.ts`、`src/db/types.ts` |
| 国际化框架与五语词典 | `src/i18n/index.ts`、`src/i18n/locales/*.ts`、`src/i18n/locales/pages/*.ts` |
| 拍题 / 文档 / 洞察 / 语音 / 错题库 | `src/features/snap-solve/`、`src/features/pdf-studio/`、`src/features/insights/`、`src/features/voice-studio/`、`src/features/vault/` |
| 更多 / API 设置 / 云同步 UI | `src/features/more/MorePage.tsx`、`src/features/settings/`、`src/features/sync/SyncPage.tsx` |
| S3 兼容对象存储（SigV4） | `src/features/sync/S3SyncCard.tsx`、`src/features/sync/s3SigV4.ts` |
| Microsoft OneDrive（PKCE） | `src/features/sync/OneDriveCard.tsx`、`src/features/sync/onedriveAuth.ts`、`src/features/sync/onedriveClient.ts` |
| 同步注册表、序列化与适配器 | `src/services/sync/syncRegistry.ts`、`syncSerializer.ts`、`providers/googleDriveProvider.ts`、`providers/webdavProvider.ts`、`webdavCredentialStore.ts` |
| 快捷键与数位板适配（v1.2.1） | `src/features/pdf-studio/engine/shortcuts.ts`、`hooks/usePdfStudioShortcuts.ts`、`components/ShortcutHelpModal.tsx`、`engine/stylusEngine.ts`、`engine/viewportInteraction.ts`、`hooks/useStudioViewport.ts` |
| 大文件虚拟化与缩略图缓存（v1.2.2） | `src/features/pdf-studio/hooks/usePdfViewport.ts`、`services/pdfRenderer.ts`、`services/pdfRenderQueue.ts`、`services/pdfThumbnailCache.ts`、`components/PdfThumbnailSidebar.tsx`、`src/features/more/ThumbnailStorageCard.tsx` |
| 本地快照与恢复保护（v1.2.3） | `src/services/snapshots/snapshotService.ts`、`restoreGuard.ts`、`src/hooks/useDailySnapshotScheduler.ts`、`src/features/more/SnapshotHistoryCard.tsx` |
| `.folio-pack` 生态分享包（v1.2.3） | `src/services/packs/packService.ts`、`zipGuard.ts`、`validators.ts`、`src/features/packs/PackManagerModal.tsx` |
| 版本清单与 Pages 注入 | `public/version.json`、`build/pagesVersion.mjs`、`build/pagesVersion.test.mjs` |
| Android 原生工程与传输层 | `android/app/build.gradle`、`android/local.properties`、`src/platform/transport.ts` |
| 核心单测 | `src/i18n/__tests__/i18nAndMore.test.ts`、`src/features/sync/__tests__/`、`src/features/insights/__tests__/v4Core.test.ts` |
