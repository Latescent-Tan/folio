# Folio — AGENTS.md（项目全貌与 v1.0.1 交接手册）

> 更新时间：2026-12-27 00:51  
> 用途：供人类协作者或任意 AI 编码代理快速理解 Folio 全部前情、工程红线与当前未完成任务，无缝接手推进 **v1.0.1 剩余页面国际化 → 升级版本号与单测 → 复验 → 打包 → GitHub 推送**。

---

## 1. 项目全貌与定位

- **项目名称**：Folio（副标题：`静心批注，触类旁通。` / `Your quiet space to annotate and connect.`）
- **仓库地址**：`https://github.com/Latescent-Tan/folio`（默认分支 `main`）
- **作者**：篆冷香迟（`Latescent.Tan` / GitHub: `@Latescent-Tan`，南京工程学院材料科学与工程学院 NJIT-MSE）
- **开源协议**：MIT（第三方依赖核对清单见 `OPEN_SOURCE_LICENSES.md`）
- **产品定位**：本地优先（Local-First）、自带密钥（BYOK）、自带云盘（BYOS）的跨平台无纸化学习与批注工作台，覆盖 Web 与 Android（包名 `com.latescent.folio`）。
- **技术栈**：
  - 前端与存储：React 18、Vite 6、TypeScript 5.7、Tailwind CSS v4、Dexie 4（IndexedDB）、Vitest 3
  - 跨端与网络：Capacitor 7 + 自定义 `NativeHttp`（OkHttp 4 原生直连，彻底绕过 Android 端 CORS）
  - 文档与渲染：`pdfjs-dist`（legacy）、`pdf-lib`、`perfect-freehand`、`KaTeX`、`ExcelJS`、`docx-preview`、`pptx-preview`、`foliate-js`、`@p10node/office-engine`（按需懒加载）、`jszip`、`DOMPurify`、`html-to-image`、`lucide-react`
- **6 大核心模块与统一导航顺序**（手机/平板竖屏固定 6 格底栏，横屏/桌面左侧可收起侧栏）：
  1. `Snap & Solve`（拍题答疑）：BYOK 多槽位 SSE 流式解析、启发引导/速通模式、图片轻压缩（≤1280px）、KaTeX 公式排版、追问归档错题卡。
  2. `Document Studio`（文档批注中心）：多格式文档本地解析 + 4 种空白纸张笔记本（横线/方格/点阵/康奈尔）、双层低延迟矢量手写引擎、真实压感/倾角/防误触、零形变精准橡皮擦、几何图形识别、32 色预设 + HSV 调色盘、`pdf-lib` 导出。
  3. `Insights`（福至心灵）：纯文字摘要分析错题与笔记（不传原图省 Token），生成重复踩坑/跨章节相通/优先复习建议卡片并支持跳回原处；无 Key 时提供离线演示。
  4. `Voice & Cards`（语音与卡片）：本地音频导入与基础实时录音转写（OpenAI `/audio/transcriptions`）、AI 提炼重点/考点/可持久化待办清单、双击可编辑的信息速览图与高清 PNG 导出。
  5. `Notes & Vault`（错题与笔记库）：多维筛选、薄弱点雷达、掌握度统计、学习笔记、离线 `.zip` 全量备份恢复（兼容旧 V1 `.json`）。
  6. `More`（更多）：外观主题（跟随系统/浅色/深色）、五国语言开关 + AI 回复跟随界面语言、API 接入子页、云端接入子页（Google Drive PKCE + 通用 WebDAV + OneDrive/S3 扩展位）、Beta 笔迹诊断开关、版本与开源许可。
- **三阶段产品路线图**：
  - `v1.0.x`（当前）：Android & Web 全功能手写批注与离线研学工作台
  - `v1.1.0`（计划中）：Windows 原生桌面端应用（原生网络直连绕过 CORS 与宽屏体验）
  - `v1.2.0`（计划中）：BYOS 云同步扩展（正式接入 Microsoft OneDrive 与 S3 兼容对象存储：OSS / COS / R2 / MinIO）

---

## 2. 不可违背的工程红线与隐私约束

1. **老设备 WebView 70+ 兼容零回归**
   - `vite.config.ts` 中构建目标必须保持 `target: ['es2018', 'chrome70']` 与 `cssTarget: 'chrome70'`。
   - **严禁删除或破坏** `copyPdfjsAssetsPlugin`（生成 `public/pdfjs/pdf.worker.compat.mjs`）、`legacyWebViewCssCompatPlugin`（展开 Tailwind v4 `@layer` / `@supports` / `:where()` / `inset` / `100dvh`）与启动 polyfill。
2. **安全与隐私铁律**
   - 仓库与构建产物中**零硬编码 API Key / OAuth 私钥 / 网盘密码**。
   - `android/signing/`、`*.jks`、`*.keystore`、`keystore.properties`、`*.apk`、`*.aab` 均已在 `.gitignore` 中，**绝不允许提交进 Git 历史**。
   - 离线 `.zip` 备份与云同步包严格排除所有 API Key 与网盘凭证；执行「覆盖本地 / 覆盖恢复」时**绝不清空本机密钥、网盘配置与诊断开关**。
3. **体验与代码边界**
   - 保留真实手写笔迹，**不做手写美化或转字体**；不引入 `tldraw` 或 LibreOffice WASM。
   - 深色模式保护 PDF 文档纸面、原笔迹与速览图导出模板不反色。
   - `betaPenDiagnostics` 设置键与 `pdf.betaDiag` 诊断 HUD 是既有功能，**不是版本号后缀，不要误删**。
4. **国际化与单测红线**
   - 五套词典（`zh-CN`、`zh-TW`、`en`、`fr`、`ru`）Key 必须 100% 对齐且无空值。
   - 词典禁止包含 `ColorOS` 及 `i18nAndMore.test.ts` 中检查的禁用四字词/拼音。
   - `APP_AUTHOR_META.authorName` 必须保留 `'篆冷香迟（Latescent.Tan）'`（既有单测强校验）；外语界面展示请调用 `getAuthorName(locale)`（已新增，外语返回 `'Latescent.Tan'`）。

---

## 3. 本地开发、测试与 Android 同签名打包指南

```powershell
# 安装、开发、单测与构建
pnpm install
pnpm dev
pnpm test          # Vitest：当前基线 13 个测试文件 / 111 个用例全部通过
pnpm build         # tsc --noEmit && vite build
pnpm exec cap sync android
```

### Android Release 打包（Windows PowerShell）

本机默认 `PATH` 未挂载 `java`，打包前须显式设置环境变量（协作者按自己环境路径替换）：

```powershell
$env:JAVA_HOME = 'C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot'
$env:ANDROID_HOME = 'D:\Android\Sdk'   # android/local.properties 已写 sdk.dir=D\:\\Android\\Sdk
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
Set-Location 'c:\Users\lenovo\Desktop\studyworkbench\android'
.\gradlew.bat assembleRelease
```

- **产物目录**：`android/app/build/outputs/apk/release/app-release.apk`（建议复制为规范文件名 `Folio-v1.0.1-android.apk`）。
- **固定签名信息**（本地私密保存于 `android/signing/`，未入库）：
  - 文件：`android/signing/keystore.properties` + `android/signing/studyworkbench-beta.jks`
  - 证书 SHA-256：`1cce503ba96170f519ebb7ffa30bc83772ad06dba52b0cf45ead9ba1d3355715`
  - 证书 SHA-1：`66210164a9f975012c570af571759fb331e62508`
  - 覆盖安装要求：发新版必须保证 `android/app/build.gradle` 中 `versionCode` 严格 `+1` 且沿用同一把签名。若协作者无该私钥，请由项目发起人最终签发正式包。
- **产物校验命令**：
  ```powershell
  & 'D:\Android\Sdk\build-tools\35.0.0\aapt2.exe' dump badging '...\Folio-v1.0.1-android.apk' | Select-String '^package:'
  & 'D:\Android\Sdk\build-tools\35.0.0\apksigner.bat' verify --print-certs '...\Folio-v1.0.1-android.apk' | Select-String 'Signer #1'
  git check-ignore -v android/app/build/outputs/apk/release/Folio-v1.0.1-android.apk
  ```

---

## 4. 已完成并推送的版本基线（v1.0.0）

- **最新 Git 提交**：`ad78b2f` — `release: finalize Folio v1.0.0 and update roadmap`（已推送至 `origin main`）
- 历史关键提交：
  - `dce6fba` `feat: initial public release of Folio v1.0.0`
  - `1b086e7` `docs: add automated app screenshots and demo GIF for README`
  - `7568c48` `docs: add AI collaboration disclosure and contributors section to README`
  - `c094b5d` `docs: expand BYOK API and BYOS cloud sync guides with UI screenshots`
  - `ad78b2f` `release: finalize Folio v1.0.0 and update roadmap`
- **已完成的 v1.0.0 打包**：`android/app/build/outputs/apk/release/Folio-v1.0.0-android.apk`（`com.latescent.folio`，`versionName 1.0.0`，`versionCode 9`，9,674,776 字节，签名校验一致；已修复 `SyncPage.tsx` 扩展位右侧胶囊 `shrink-0 whitespace-nowrap` 防折行）。

---

## 5. 当前进行中任务（v1.0.1 全量国际化大扫除）— 已完成部分

工作区当前有 **未提交改动**，已完成**五语词典 100% 合入**以及 **前 3 个主页面国际化 + 文档页底部开发卡片删除**：

- **已新建并全部合入 5 套模块化扩展词典**（`src/i18n/locales/pages/{zhCN,zhTW,en,fr,ru}.ts`，覆盖 6 大页面、子页与共享组件的全部可见文本；`en`/`fr`/`ru` 三套词典已确保**零汉字**）：
  - ✅ `src/i18n/locales/zhCN.ts`：已导入并展开 `...pagesZhCN`
  - ✅ `src/i18n/locales/zhTW.ts`：已导入并展开 `...pagesZhTW`
  - ✅ `src/i18n/locales/en.ts`：已导入并展开 `...pagesEn`
  - ✅ `src/i18n/locales/fr.ts`：已导入并展开 `...pagesFr`
  - ✅ `src/i18n/locales/ru.ts`：已导入并展开 `...pagesRu`
- **已完成辅助函数与配置更新**：
  - ✅ `src/i18n/index.ts`：已新增并导出 `formatLocaleDate(timestamp, locale)`（替代硬编码 `.toLocaleString('zh-CN')`）
  - ✅ `src/config/appMeta.ts`：已新增并导出 `getAuthorName(locale)`（中文字返回 `APP_AUTHOR_META.authorName`，外语返回 `'Latescent.Tan'`）
  - ✅ `src/config/appInfo.ts`：已将兜底版本号更新为 `'1.0.1'` / `10`，并向 `CORE_OPEN_SOURCE_LICENSES` 补入 `@p10node/office-engine`（`0.23.0`, `MIT`）
- **已完成前 3 个核心页面的硬编码中文替换与内部文案清理**：
  - ✅ **Snap & Solve**：`src/features/snap-solve/SnapSolvePage.tsx`（拖拽上传区、压缩提示、补充文字、2. 选择答疑模式与双卡片、AI 解析区、追问区、错题档案卡、错误/停止提示全部已接 `t(...)`；错因下拉保持 `value={reason}` 不变，显示用 `t(...)`）
  - ✅ **Document Studio**：`src/features/pdf-studio/components/PdfDocLibrary.tsx`（已**彻底删除**底部整张「开源合规说明……tldraw/LibreOffice WASM」开发约束卡片；全页按钮、4 个示例按钮、筛选排序栏、格式筛选胶囊、文档卡片、空状态、新建空白笔记本弹窗及 4 种纸张模板、分类编辑弹窗全部已接 `t(...)` 与 `formatLocaleDate`）
  - ✅ **Insights**：`src/features/insights/InsightsPage.tsx`（Hero 下方 3 列摘要与余额卡、清除演示、分析进度条、分类筛选、卡片内容与通知全部已接 `t(...)` 与 `formatLocaleDate`）

> 提示：因刚刚直接停在这里，这批改动**尚未运行 `pnpm test` / `pnpm build`**，且后面 3 个页面（Voice & Cards、Notes & Vault、More 及子页/共享组件）还未替换。

---

## 6. v1.0.1 精确待办清单（按顺序执行，不要重复做第 5 节已完成的项）

### 6.1 剩余 3 个页面、子页与共享组件替换硬编码中文（立即执行）
所有新增 key 均已在 `src/i18n/locales/pages/*.ts` 定义好，直接接 `t(...)` 与 `formatLocaleDate(..., locale)`：

1. **Voice & Cards**（未做）：`src/features/voice-studio/VoiceStudioPage.tsx` + `src/features/voice-studio/components/AudioRecorderPanel.tsx`
   - 全页文案接入 `t(...)`（含锁屏中断警告条、上传区、录音控制、转写原稿与字数、4 个预设提炼标签、槽位提示、历史语音记录、右侧结果/空状态）。
   - **重点**：`instruction` 状态初始化为当前语言的 `t('voice.preset.summary.prompt')`，并加 `useEffect([locale])`：若当前 `instruction` 等于任意语言下 4 个预设 prompt 之一（用户未手改），切语言时自动同步为新语言对应的 prompt，防止输入框默认 prompt 残留汉字。
   - 再次确认 `voice.subtitle` / `voice.heroSubtitle` 及组件文本无 `ColorOS` 或 `AI 笔记` 字样。
2. **Notes & Vault**（未做）：`src/features/vault/VaultPage.tsx`、`src/features/vault/VaultBackupCard.tsx`、`src/features/vault/NotesTabPanel.tsx`
   - 双标签、整张离线 `.zip/.json` 备份恢复卡片与预估体积、4 张统计卡、筛选栏（4 个下拉框/重置）、空状态、错题卡片、学习笔记面板全部接入 `t(...)`。
3. **More、子页与共享提示组件**（未做）：
   - `src/features/more/MorePage.tsx`：作者署名改用 `getAuthorName(locale)`。
   - `src/features/settings/SettingsPage.tsx`（移除注释中的 `vivo`）、`SlotBalancePanel.tsx`、`SimulationPanel.tsx`：4 槽位、7 预设、表单、余额面板、Beta 诊断条、模拟面板、3 张网络通道演进卡全接 `t(...)`。
   - `src/features/sync/SyncPage.tsx`：Google Drive / WebDAV 适配器卡片与表单、同步开关/预估/按钮/二次确认弹窗、**Microsoft OneDrive & S3 兼容存储扩展位卡片**全部接 `t(...)`；**保留**扩展位右侧胶囊 `shrink-0 whitespace-nowrap` 与左侧 `min-w-0 break-words` 防折行样式。
   - 共享组件：`src/components/BalanceWarningBanner.tsx`、`src/components/BillingAlertModal.tsx`、`src/components/CorsNoticeCard.tsx`、`src/App.tsx` 第 279/290 行余额横幅文案。

### 6.2 升级版本号至 v1.0.1 并补强单测（未做）
- `package.json`：`"version": "1.0.1"`
- `android/app/build.gradle`：`versionCode 10`、`versionName "1.0.1"`
- `vite.config.ts`：第 10–11 行 fallback 改为 `'1.0.1'` / `10`（不动任何兼容插件）
- `README.md` 与 `README_EN.md`：顶部版本徽章更新为 `v1.0.1`
- `src/i18n/__tests__/i18nAndMore.test.ts`：新增断言 `en` / `fr` / `ru` 全词典零汉字（`!/[\u4e00-\u9fff]/.test(val)`）、`getAuthorName('en'|'fr'|'ru')` 不含汉字、`CORE_OPEN_SOURCE_LICENSES` 含 `@p10node/office-engine`。
- 跑通 `pnpm test` 与 `pnpm build`（若 `PdfDocLibrary.tsx` / `InsightsPage.tsx` 等有未使用导入告警，顺手清理）。

### 6.3 浏览器多语言滚屏复验（零汉字强校验，未做）
- 启动 `pnpm preview --host 127.0.0.1 --port 4173`，以 `390×844` 手机视口打开。
- 切到 **English**（再抽查 **Français** 与 **Русский**），完整滚屏打开以下 6 页及子页并扫描可见文本 `/[\u4e00-\u9fff]/`（唯一例外：`More` 页语言选择器 `简体中文` / `繁體中文` 按钮本身）：
  1. Snap & Solve
  2. Document Studio（确认底部开发约束卡片已彻底删除）
  3. Insights
  4. Voice & Cards（确认默认 prompt、锁屏警告条、4 个预设标签全外语且无 ColorOS）
  5. Notes & Vault（含 Mistakes / Notes 双标签）
  6. More（首页 + API Access 子页 + Cloud Sync 子页，确认 OneDrive / S3 扩展位全外语且胶囊不折行）
- 发现任何残留汉字 → 修复 → 重跑 `pnpm test && pnpm build` → 再复验，直到零残留后关闭预览服务。

### 6.4 同签名打包 `Folio-v1.0.1-android.apk` 并推送 GitHub（未做）
- `pnpm build && pnpm exec cap sync android`
- 在 `android/` 运行 `.\gradlew.bat assembleRelease`，复制为 `android/app/build/outputs/apk/release/Folio-v1.0.1-android.apk`
- 校验 `aapt2`（`com.latescent.folio` / `versionCode='10'` / `versionName='1.0.1'`）、`apksigner`（SHA-256 与 `studyworkbench-beta.jks` 一致）、`git check-ignore` 生效
- 确认 `git status --short` 不含 `*.apk` / `android/signing/` 后提交并推送：
  - `git commit -m "release: finalize Folio v1.0.1 full i18n sweep and UI cleanup"`
  - `git push origin main`

---

## 7. 关键文件地图

| 模块 | 路径 |
| :--- | :--- |
| 应用入口 / 导航保活 / 余额横幅 | `src/App.tsx` |
| 构建配置 / 版本注入 / WebView 70+ 兼容 | `vite.config.ts`、`src/config/appInfo.ts`、`src/config/appMeta.ts` |
| 数据库与类型（Dexie） | `src/db/database.ts`、`src/db/types.ts` |
| 国际化框架与词典 | `src/i18n/index.ts`、`src/i18n/locales/*.ts`、`src/i18n/locales/pages/*.ts` |
| 拍题 / 文档 / 洞察 / 语音 / 错题库 | `src/features/snap-solve/`、`src/features/pdf-studio/`、`src/features/insights/`、`src/features/voice-studio/`、`src/features/vault/` |
| 更多 / API 设置 / 云同步 | `src/features/more/MorePage.tsx`、`src/features/settings/`、`src/features/sync/SyncPage.tsx` |
| 同步注册表与适配器 | `src/services/sync/syncRegistry.ts`、`providers/googleDriveProvider.ts`、`providers/webdavProvider.ts` |
| Android 原生工程与配置 | `android/app/build.gradle`、`android/local.properties`、`src/platform/transport.ts` |
| 核心单测 | `src/i18n/__tests__/i18nAndMore.test.ts` |
