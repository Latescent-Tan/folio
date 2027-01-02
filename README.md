简体中文 | [English](./README_EN.md)

# Folio

**静心批注，触类旁通。**

Folio 是一款本地优先（Local-First）、支持自带密钥（BYOK）与自带云盘（BYOS）的跨平台无纸化学习与批注工作台，覆盖拍题答疑、多格式文档手写批注、语音笔记与信息速览图、跨笔记洞察以及多端云同步。

<p>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-0B57D0?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Source-v1.2.3-0B57D0?style=flat-square" alt="源码 v1.2.3" />
  <img src="https://img.shields.io/badge/Platform-Web%20%7C%20iOS%20%26%20iPadOS%20PWA%20%7C%20Android%20%7C%20Windows%20%7C%20macOS-34A853?style=flat-square" alt="Platform: Web | iOS &amp; iPadOS PWA | Android | Windows | macOS" />
  <img src="https://img.shields.io/badge/Built%20with-Antigravity%2C%20Gemini%20%26%20GPT-6E56CF?style=flat-square" alt="Built with: Antigravity, Gemini &amp; GPT" />
</p>

> **核心特性** · **本地优先**（IndexedDB） · **MIT 开源免费** · **BYOK / BYOS**（自带密钥与存储，无强制中心服务器） · 兼容 **Android System WebView 70+** · 五语国际化（`zh-CN` / `zh-TW` / `en` / `fr` / `ru`）

### 多端下载与支持矩阵（v1.2.3）

- **全平台安装包入口**：[GitHub Releases（latest）](https://github.com/Latescent-Tan/folio/releases/latest)
- **Web / PWA 在线入口**：[https://latescent-tan.github.io/folio/](https://latescent-tan.github.io/folio/)

| 平台 | 分发形态与产物命名 | 架构 / 兼容说明 |
| :--- | :--- | :--- |
| **Android** | `Folio-v1.2.3-android.apk` | Capacitor 7 + OkHttp 4，兼容 WebView 70+，支持沿用同签名覆盖升级 |
| **Windows 桌面端** | `Folio-v1.2.3-windows-x64-setup.exe` | Electron x64 NSIS 安装向导（可选安装目录、创建桌面快捷方式） |
| **macOS 桌面端** | `Folio-v1.2.3-macos-arm64.dmg`（Apple Silicon）<br />`Folio-v1.2.3-macos-x64.dmg`（Intel） | Electron 临时签名（ad hoc），未公证；[首次打开说明](./electron/First-launch.md) |
| **Web / PWA（含 iPhone & iPad）** | 在线访问或「添加到主屏幕」 | 浏览器直接使用，支持离线缓存与按需下载文档组件 |

源码的 `public/version.json` 将当前构建标为 `unpublished`，下载链接与发布时间留空。部署 Pages 时，`build/pagesVersion.mjs` 只根据 GitHub 最新的正式 Release 生成线上 `version.json`。在新版本正式发布之前，线上继续提供上一正式版的信息。发布或撤回 Release 后会重新部署，也可手动运行 Pages 工作流同步。

### 在 iPhone 和 iPad 上[打开 Folio](https://latescent-tan.github.io/folio/)

1. 用 Safari 打开网页，轻点**分享 → 添加到主屏幕**。如果有“作为网页 App 打开”，请开启，再点“添加”。使用网页版无需签名或安装 IPA。[查看 Apple 操作指南](https://support.apple.com/zh-cn/guide/iphone/iphea86e5236/ios)
2. 第一次从主屏幕启动时保持联网。准备离线使用时，在**更多 → 离线与存储**下载文档组件，等到界面显示已就绪。平时也会按需缓存用过的组件。AI 和云同步仍需联网，所选服务需要支持浏览器跨域访问。
3. 打开**更多 → 液态玻璃**，拖动预览镜片，调节不透明度和模糊强度。轻点底栏可切换页面，也可以按住横滑，松手选中。快拖时镜片会拉长，停住或反向时回弹，经过边缘的图标和文字会弯曲并出现棱镜色散。浏览器提供相关偏好时，网页会尊重系统的减少动态效果和减少透明度设置。关闭效果或将模糊调到零可以降低渲染开销。纸面和笔迹保持原色。
4. 定期在**错题库**导出 ZIP。迁移文档时记得勾选打包原文档。Safari、主屏幕应用和不同网址下的数据可能彼此独立，清理浏览器数据、换设备或更换入口前请先备份。

收到更新提示后，保存内容并关闭全部 Folio 窗口，再次打开即可更新。更新后请重新确认离线组件的状态。

---

## 界面预览

### 动态演示（冷启动立体开屏 → 平板横屏侧边栏丝滑收放）

<p align="center">
  <img src="./docs/screenshots/demo.gif" alt="Folio 动态演示：立体开屏动画与平板横屏侧边栏收放" width="760" />
</p>

### 手机竖屏（深浅双色主题 & 固定 6 格底栏）

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/screenshots/mobile-dark.png" alt="手机竖屏深色模式：拍题答疑与 KaTeX 公式解析" width="240" /><br />
      <sub><b>深色模式</b> · 拍题答疑与 KaTeX 公式排版</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/mobile-light.png" alt="手机竖屏浅色模式：文档批注中心与统一 Hero 标语" width="240" /><br />
      <sub><b>浅色模式</b> · 文档批注中心与统一 Hero 标语</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="./docs/screenshots/mobile-liquid-glass.png" alt="手机端液态玻璃面板与底部 6 格折射导航栏" width="280" /><br />
  <sub><b>Liquid Glass 液态玻璃</b> · 实时预览镜片、不透明度/模糊度调节、五语切换与底部 6 格底栏</sub>
</p>

### 桌面宽屏 / 平板横屏工作区与原笔迹批注色板

<p align="center">
  <img src="./docs/screenshots/desktop-pdf-studio.png" alt="桌面宽屏浅色模式：PDF 文档批注工作台与示例讲义" width="760" /><br />
  <sub><b>桌面宽屏 PDF 批注工作台（浅色）</b> · 自动收起侧边栏、完整批注工具栏与内置示例讲义（浏览器 1280×800 视口截取）</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/tablet-landscape.png" alt="平板横屏双栏工作区与展开侧边栏" width="760" /><br />
  <sub><b>平板横屏双栏布局</b> · 左侧导航栏 + 右侧题目与 KaTeX 解析双栏协同</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/annotation-palette.png" alt="深色工作台下的白纸 PDF 批注、规整图形与 32 色调色盘" width="760" /><br />
  <sub><b>文档批注画布</b> · 深色工作台不反色白纸 PDF，规整三角形识别 + 32 色预设与自定义 HSV 调色盘</sub>
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/screenshots/api-config.png" alt="浅色模式：BYOK 多槽位 API 接入配置页（脱敏演示）" width="400" /><br />
      <sub><b>API 接入（浅色）</b> · 四槽位与七大服务商预设（演示占位）</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/cloud-sync.png" alt="深色模式：S3 兼容对象存储与 Microsoft OneDrive BYOS 云端接入配置页" width="400" /><br />
      <sub><b>云端接入（深色）</b> · S3 兼容存储预设与 Microsoft OneDrive PKCE（空配置占位）</sub>
    </td>
  </tr>
</table>

---

## 核心功能

### 1. 拍题答疑（BYOK 多槽位）
- 支持自由配置兼容 OpenAI 格式的多个模型槽位（默认文本、视觉拍题、深度复盘、语音转写），内置测试连接与报错详情透传。
- **SSE 流式打字机输出**：Android 原生端通过自定义 `NativeHttp`（OkHttp 4）插件直连，彻底绕开浏览器跨域限制（CORS），支持中途停止生成。
- **图片自动轻压缩**与手机端自适应 **KaTeX** 公式排版（超长公式内部横向滚动，不撑破卡片）。
- **三层余额防欠费机制**：支持用量记账、欠费/限流零重试拦截，避免无意烧额度。

### 2. 多格式文档批注与空白纸张笔记本
- **大 PDF 分块加载与连续阅读（v1.2.2）**　超过 4 MiB 的 PDF 自动通过 `PDFDataRangeTransport` 分块读取。阅读区仅挂载可见页及前后各一页，滑出视口后保留精确高度并释放离屏 `<canvas>` 显存；滚动与书写时后台自动暂停生成缩略图。
- **缩略图侧栏虚拟化与两级缓存（v1.2.2）**　侧栏仅渲染可视区页码并按低倍率异步编码 JPEG；采用内存 `Map`（32 张）+ IndexedDB `pdfThumbnails`（上限 500 张）两级 LRU 缓存，删文档/换源文件/删页联动清理。前往「更多 → 存储与数据」可查看占用并安全清理缓存，不会误删原文档、笔记、笔迹或素材库。
- **键盘快捷键与数位板深度适配（v1.2.1）**　支持 `V`/`P`/`H`/`E`/`S`/`T` 工具切换、按住 `Space` 临时抓手平移、`Ctrl/Cmd+Z` / `Shift+Z` / `Y` 撤销重做、`Ctrl/Cmd+=/−/0` 缩放、`[`/`]` 调粗细、`PageUp`/`PageDown` 或方向键翻页及 `?`/`F1` 速查弹窗（输入态与 IME 组合态自动防冲突）；支持柔和/标准/偏硬三档压感曲线、笔身侧键/尾端映射持久化、纯 DOM `ref` 零重渲染悬停光标、`Ctrl/Cmd+滚轮` 指针中心平滑缩放与鼠标中键拖拽平移。
- **多格式本地解析**：支持 PDF、Word（`.docx`）、Excel（`.xlsx`）、CSV（兼容 UTF-8 / GBK / GB18030）、PowerPoint（`.pptx`）、EPUB / MOBI / AZW3、CBZ 漫画、Markdown、TXT 及图片。
- **空白纸张笔记本**：内置横线纸、方格纸、点阵纸、康奈尔笔记纸四种常用模板，支持自由增删页。
- **双层低延迟原笔迹矢量引擎**：
  - 静态固化层 + `desynchronized` 动态落笔层分离，高频采样（`getCoalescedEvents`）与 1 帧预测减延迟。
  - 支持真实硬件压感与倾角映射（3 档灵敏度）、悬浮笔尖预览、防误触手掌抑制以及手写笔侧键快捷切换。
  - 提供抓手/翻页模式、双指滚屏缩放（120ms 防误触黑点）、浮动快捷翻页键。
- **零形变精准橡皮擦**：基于冻结中心线与解析几何扫掠胶囊体切割，未擦除周边笔迹零偏移、零变形；支持整笔擦除与仅擦荧光笔模式，整次涂抹记为单步撤销。
- **几何图形识别**：停顿自动规整直线、三角形、矩形/正方形与圆/椭圆，采用拐角检测与拟合竞争评分。
- **32 色精选预设 + 自定义 HSV 调色盘**：钢笔与荧光笔独立记色，支持收藏常用色与套索一键换色，并支持 `pdf-lib` 矢量导出带批注 PDF。

### 3. 语音笔记与可编辑信息速览图
- 同时支持导入本地音频文件与网页/端内基础实时录音转写（兼容 OpenAI `/audio/transcriptions` 接口）。
- 自动提炼重点、考点与可勾选待办清单（状态持久化保存）。
- 一键生成结构化「信息速览图」，**所有文字支持双击直接编辑**并允许正常换行；使用同源打包的 KaTeX 字体导出清晰无乱码的高清 PNG。

### 4. 福至心灵（跨笔记与错题关联洞察）
- 仅汇总近期错题与学习笔记的文字摘要、科目、知识点与错因标签（不传原图，节省 Token），发现重复踩坑点、跨章节相通概念与优先复习建议，点击卡片即可跳回对应记录。
- 无 API Key 时提供离线演示数据，方便快速体验。

### 5. 可插拔云同步（BYOS）与离线 `.zip` 备份
- 目前内置 **4 种正式云同步接入方式**，均与离线备份格式互通：
  - **Google Drive**（官方 API，OAuth 2.0 PKCE 流程，仅申请最小 `drive.file` 权限）
  - **通用 WebDAV**（适配坚果云、群晖/绿联 NAS、Nextcloud 等）
  - **Microsoft OneDrive**（OAuth 2.0 PKCE，零 `client_secret`，仅访问专属 AppFolder）
  - **S3 兼容对象存储**（纯 TypeScript + Web Crypto SigV4，支持阿里云 OSS / 腾讯云 COS / Cloudflare R2 / MinIO / 自定义 S3）
- 支持基于 `updatedAt` 与 `deletedAt` 软删除的智能合并，大体积原文档二进制默认不同步（可按需开启），缺少原文件时支持占位提示与原地重新关联。
- **本地定时快照与版本历史（v1.2.3）**：IndexedDB 采用轻量索引表 `localSnapshots` 与独立负载表 `localSnapshotPayloads` 分离存储；默认开启每日本地空闲自动快照（可切换为「每次云端恢复前创建」），最多保留最近 7 份自动/恢复前快照并永久保护手动快照；「更多 → 存储与数据」支持立即创建、导出单份 `.zip`、删除与一键恢复（恢复前强制先创建 `pre-restore` 回滚点并二次确认）。
- **`.folio-pack` 统一生态分享包（v1.2.3）**：基于 `.zip`（`manifest.json` + `assets/`）的独立素材包与本地素材库（`packAssets`），在「更多 → 存储与数据」、批注工具栏与模板/封面选择器均提供入口，支持模板/贴纸元素/封面导入导出与「跳过 / 保留两者（自动重命名）」冲突处理。导入时执行原始 ZIP32 防穿越预检、体积/解压上限（32 MiB 包 / 64 MiB 解压 / 8 MiB 单文件）、魔数尺寸解码校验与 SVG 严格白名单重写消毒；导出严格隔离笔记、错题与任何密钥/密码。
- 支持复用 `jszip` 的离线 `.zip` 全量备份与恢复，且覆盖恢复时**绝不清空本机 API Key 与网盘配置**。

### 6. 现代界面与多端适配
- **浅色 / 深色 / 跟随系统**三档主题，冷启动零白闪；深色模式下保护文档画布与速览图原始配色不反色。
- **五国语言国际化**：简体中文（`zh-CN`）、繁體中文（`zh-TW`）、English（`en`）、Français（`fr`）、Русский（`ru`）。
- **全站切页保活**：切换导航不丢草稿、生成进度与滚动位置。
- **多形态自适应**：手机固定 6 格 Liquid Glass 底栏（支持调节不透明度与模糊强度）、平板竖屏居中阅读流、平板横屏 / 桌面宽屏双栏工作区与丝滑可收起侧边栏；Android 原生 `WindowInsetsCompat` 实时适配手势导航与经典三按键导航；持续保留 iPhone / iPad 视口适配与 PWA 离线缓存能力。
- **老设备兼容**：构建目标兼容 `Chrome 70+` / `Android System WebView 70+`，内置 `pdfjs-dist` legacy 引擎、前置 polyfill 与 ES5 报错兜底面板。
- **v1.2.0 里程碑亮点**
  - **Windows / macOS Electron 桌面端**：1280×800 默认宽屏窗口与单实例锁、外链交由系统浏览器打开、`folio://app/index.html` 只读协议与本地 IndexedDB 持久化；最小安全桥接（`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，仅主框架暴露 `window.folioDesktop`）与主进程原生网络通道 `folio:net-request`（供 S3 直连与 OneDrive 小体积只读请求降级绕过 CORS）。
  - **Microsoft OneDrive BYOS 云同步**：OAuth 2.0 + PKCE（S256）零 `client_secret`，仅申请 `Files.ReadWrite.AppFolder offline_access` 专属目录权限，支持令牌自动刷新、跨标签页刷新锁隔离、受限环境手动粘贴回调网址/授权码兜底及二次确认合并恢复。
  - **S3 兼容对象存储 BYOS 云同步**：纯 TypeScript + Web Crypto API 实现轻量 AWS Signature V4（零 `@aws-sdk/client-s3` 依赖），内置五大服务商预设，桌面端自动走原生通道绕过 CORS，内置 XML 错误码友好映射与恢复二次确认。

---

## 🔌 接入指南：热插拔 AI 模型与云端同步

Folio 所有 AI 与云同步能力均采用**自带密钥（BYOK）/ 自带网盘（BYOS）**设计，不绑定任何中心化后端。

### A. AI 模型接入指南（BYOK 多槽位）

进入路径：**更多 → API 接入**（`More → API 接入`）。界面内置 4 个独立模型槽位与 7 个常用服务商预设，全部兼容 OpenAI 标准格式：

| 槽位 | 对应功能模块 | 接口路径与能力要求 | 参考模型示例 |
| :--- | :--- | :--- | :--- |
| **拍题识图模型** (`vision`) | 拍题答疑、PDF 框选解题（支持 SSE 流式输出） | `POST {baseUrl}/chat/completions`<br />**必须支持 Vision 看图多模态输入**（`image_url`） | `google/gemini-2.5-flash`、`openai/gpt-4o-mini`、`Qwen/Qwen2.5-VL-72B-Instruct` |
| **深度复盘模型** (`review`) | 错题深度剖析与变式练习、语音结构化整理与速览图、福至心灵洞察 | `POST {baseUrl}/chat/completions`<br />纯文本推理/总结能力（文本功能按 `review → vision → fallback` 自动选可用槽位） | `deepseek-reasoner`、`deepseek-chat`、`kimi-k2-0905-preview` |
| **语音转写模型** (`transcribe`) | 语音笔记（本地录音导入 & 实时录音转写） | `POST {baseUrl}/audio/transcriptions`<br />需兼容 `multipart/form-data` 音频转写（建议 ≤ 25 MB，`.mp3/.m4a/.wav/.ogg/.webm/.flac/.mp4/.aac`） | `FunAudioLLM/SenseVoiceSmall`、`gpt-4o-mini-transcribe` |
| **备用兜底模型** (`fallback`) | 主力槽位欠费/限流弹窗中的「一键切换备用模型」及文本兜底 | `POST {baseUrl}/chat/completions`<br />高可用通用对话模型 | `kimi-k2-0905-preview`、`deepseek-chat`、`openai/gpt-4o-mini` |

> **常见兼容服务商**：界面内置 **DeepSeek**、**Kimi 国内/国际（Moonshot）**、**硅基流动国内/国际**、**OpenRouter** 与 **自定义（OpenAI 兼容）** 预设。选择「自定义」还可直接接入 **OpenAI**、**Gemini OpenAI 兼容端点**、**通义千问（DashScope）**、**智谱 BigModel**、或局域网 **Ollama / vLLM** 等任意兼容服务。
>
> **模型名小贴士**：直连官方接口（如 DeepSeek、智谱 BigModel）通常直接填官方模型代码（不加厂商前缀）；中转聚合平台（如 OpenRouter、硅基流动）才需要带斜杠前缀（如 `Qwen/Qwen2.5-VL-72B-Instruct`）。

<details>
<summary><b>展开查看：4 步完成 API 接入与连通性实测</b></summary>

1. 打开 **更多 → API 接入**，点击顶部对应的槽位卡片（拍题识图 / 深度复盘 / 语音转写 / 备用兜底）。
2. 点选常用**服务商预设**（自动填充 Base URL、充值页与默认计费方式），或选「自定义」手动输入：
   - **Base URL**：例如 `https://api.openai.com/v1`（语音转写自动兼容末尾有无斜杠与 `/v1`）。
   - **API Key**：粘贴你自己的 Key（输入框默认掩码隐藏）。
   - **自定义模型名称（Model ID）**：可手输或点击下方常用示例一键填入。
   - **官方充值页面 URL**（选填）：供欠费拦截弹窗一键跳转充值。
3. 点击 **保存配置 → 测试连接**。文本/视觉槽位会发探针请求并直接透传服务商真实 `error.message / error.code` 便于排查；语音槽位可点击 **「发送 1 秒静音测试音实测接口」**（返回 `HTTP 200` 且为空文本即代表连通正常）。
4. 在下方余额面板选择**主动精查余额**（DeepSeek `GET /user/balance`、Kimi `GET /v1/users/me/balance`）或**本地估算记账**（达周期预算 80% 提醒）。

</details>

<p align="center">
  <img src="./docs/screenshots/api-config.png" alt="Folio API 接入配置界面（脱敏演示占位）" width="740" /><br />
  <sub>API 接入配置界面（图中为脱敏演示占位值，密钥默认掩码仅存本机）</sub>
</p>

- **隐私与安全承诺**：仓库零硬编码密钥；所有 Key 仅保存在本机 IndexedDB（`slotConfigs`），导出 `.zip` 备份与云同步默认严格剔除密钥。Android 端请求经自定义 `NativeHttp`（OkHttp 4）直连目标接口，彻底绕过浏览器 CORS 跨域限制。
- **三层余额防欠费保护**：主动 API 查余额 + 本地周期预算 80% 预警 + HTTP `402 / 429` 及欠费类 `400` **零重试拦截**，并支持在弹窗一键切换备用槽位。

---

### B. 云端同步接入指南（BYOS 可插拔网盘）

进入路径：**更多 → 云端接入**。现已内置 **4 种正式同步方案**：WebDAV 与 Google Drive 使用 `folio-sync-v2.zip`，Microsoft OneDrive 与 S3 兼容对象存储使用 `folio-backup-latest.zip`，均共享同一套 ZIP 备份结构并与离线备份完全互通。

<details>
<summary><b>方案 1：通用 WebDAV（推荐国内用户 · 坚果云 / 群晖·绿联 NAS / Nextcloud）</b></summary>

以**坚果云**为例，在「通用 WebDAV」卡片填写以下 4 项参数：

| 表单字段 | 坚果云示例 | 说明 |
| :--- | :--- | :--- |
| **服务器地址** | `https://dav.jianguoyun.com/dav/` | 以 `https://` 或 `http://` 开头 |
| **同步文件夹路径** | `/Folio/` | 远端目录（测试/上传时自动逐级 `PROPFIND` 校验并按需 `MKCOL` 创建） |
| **用户名** | 你的坚果云登录邮箱 | 或 NAS / Nextcloud 账号 |
| **应用密码** | 第三方应用专用密码 | **必须**在「账户信息 → 安全选项 → 第三方应用管理」生成独立应用密码，**不要填登录密码**；本机密码经不可导出 AES-GCM 密钥加密存独立库（不支持环境自动降级为仅当前会话内存保留） |

- 协议方法：底层统一走 `PROPFIND`（Depth 0）/ `MKCOL` / `PUT` / `GET`（HTTP Basic Auth），不硬编码任何私有网盘接口。
- 填写完成后点击 **保存本地配置 → 测试连接**。
- **跨端通道与跨域（CORS）提示**：在 **Electron 桌面端**优先经 `window.folioDesktop.netRequest` 主进程原生通道直连绕过 CORS；在 **Android APK** 经 `NativeHttp` 原生通道直连；在**网页端**直连 WebDAV 若被浏览器 CORS 拦截，可改用桌面/Android 原生端或同页离线 `.zip` 备份中转。

</details>

<details>
<summary><b>方案 2：Google Drive（官方 API · OAuth 2.0 PKCE）</b></summary>

本项目不内置任何私有密钥，需在 [Google Cloud Console](https://console.cloud.google.com/) 自行创建 OAuth 客户端：

1. 新建项目并启用 **Google Drive API**，配置 OAuth 同意屏幕。
2. **权限范围最小化**：Folio 仅申请 `https://www.googleapis.com/auth/drive.file` 权限，**只能读写本应用自己创建的专属目录与同步包，无法访问你网盘里的任何其他私人文件**。
3. 填写表单项：
   - **Google OAuth Client ID**（必填）
   - **Client Secret**（可选，仅存本机）：部分 Web/桌面端 OAuth 客户端换取 Token 时会要求附带 secret，按需填写；**Android 端使用纯 PKCE 无需填写**。
   - **专属同步目录名**：默认 `Folio_Sync`。
4. **分端注意**：
   - **Web 端**：须在安全上下文（`https://`、`http://localhost` 或 `http://127.0.0.1`）访问以启用 Web Crypto PKCE。
   - **Android APK**：在 Google Cloud 创建 **Android 类型**的 OAuth Client ID，包名填 `com.latescent.folio`，填入你打包签名的 SHA-1 指纹，勾选 *Enable custom URI scheme*；授权将拉起系统 Chrome Custom Tabs，完成后通过 `com.latescent.folio://oauth/callback` 自动回跳应用。
5. **7 天过期提示**：若 Google Cloud 项目停留在 **「测试模式（Testing）」**，授权每 7 天会过期一次；个人自用可切换至 **「生产模式（Production）」** 免去频繁重登。

</details>

<details>
<summary><b>方案 3：Microsoft OneDrive（OAuth 2.0 PKCE · AppFolder 专属目录）</b></summary>

采用纯客户端 OAuth 2.0 Authorization Code + **PKCE（S256）**，**无需填写 `client_secret`**。仅申请最小权限范围 `Files.ReadWrite.AppFolder offline_access`，同步文件固定保存在 OneDrive 应用专属目录（`Apps/Folio/folio-backup-latest.zip`），不会访问其他私人文件。

**Microsoft Entra ID 配置步骤：**

1. 登录 Microsoft Entra ID 管理中心，注册新的公共客户端应用（无需创建客户端密码 / Secret）。
2. 在「身份验证」中添加平台 **单页应用（SPA）**，并将 Folio 界面中显示的**重定向 URI**原样填入：
   - Web 端：当前访问地址（如 `https://latescent-tan.github.io/folio/`）。
   - 桌面端 / 原生端：`http://localhost/folio-onedrive`（桌面安装版实际监听随机回环端口；Entra ID 对 `localhost` 匹配会忽略端口号）。
3. 复制应用的 **应用程序（客户端）ID**，填入 Folio「更多 → 云端接入 → Microsoft OneDrive」卡片并点击 **连接 OneDrive**。
4. 令牌临期会自动静音刷新，并支持跨标签页刷新锁隔离；若在受限 WebView 环境中未能自动跳回，可直接把浏览器地址栏中的**完整回调网址或授权码**粘贴到卡片内完成连接。恢复前会弹出二次确认，并在文档冲突时支持逐项选择保留本机或替换。

</details>

<details>
<summary><b>方案 4：S3 兼容对象存储（纯 Web Crypto SigV4 · 零 <code>@aws-sdk/client-s3</code>）</b></summary>

使用纯 TypeScript + Web Crypto API 实现轻量 **AWS Signature V4** 请求签名，不引入重型 `@aws-sdk/client-s3`。备份对象默认路径为 `{prefix}folio-backup-latest.zip`（默认前缀 `folio/`）。

| 服务商预设 | Endpoint 示例 | 默认 Region | `forcePathStyle` |
| :--- | :--- | :--- | :--- |
| **阿里云 OSS** | `https://oss-cn-hangzhou.aliyuncs.com` | `oss-cn-hangzhou` | `false` |
| **腾讯云 COS** | `https://cos.ap-guangzhou.myqcloud.com` | `ap-guangzhou` | `false` |
| **Cloudflare R2** | `https://<account_id>.r2.cloudflarestorage.com` | `auto` | `false` |
| **MinIO / 自建** | `https://minio.example.com:9000` | `us-east-1` | `true` |
| **自定义 S3 / AWS** | `https://s3.us-east-1.amazonaws.com` | `us-east-1` | `false`（可手动切换） |

- **Electron 桌面端**：检测到 `window.folioDesktop.netRequest` 时自动优先走主进程**原生网络直连**绕过 CORS；单包体积上限为 **64 MiB**（超限时建议关闭「上传时包含原文档文件」或改用离线 ZIP 迁移）。
- **Web / Android 端 CORS 配置要点**：若直连被拦截，请在对象存储后台为目标存储桶添加 CORS 规则：
  - 允许来源（AllowedOrigins）：当前访问来源（如 `https://latescent-tan.github.io`）
  - 允许方法（AllowedMethods）：`GET`、`PUT`、`HEAD`
  - 允许请求头（AllowedHeaders）：`Authorization`、`x-amz-*`、`Content-Type`

</details>

<p align="center">
  <img src="./docs/screenshots/cloud-sync.png" alt="Folio 云端同步配置界面：S3 兼容对象存储预设与 Microsoft OneDrive PKCE 卡片" width="740" /><br />
  <sub>云端接入配置界面（展示 S3 兼容对象存储五大预设与 Microsoft OneDrive PKCE 卡片，图中均为空白占位态，不含任何真实密钥）</sub>
</p>

- **同步内容与体积保护**：默认同步错题、笔记、矢量批注、纸张笔记本、语音文字、速览图与洞察记录，**严格排除 API Key、网盘密码与授权令牌**。大体积原文档二进制（PDF/PPT/Word 等）的 **「同步原文档文件」开关默认关闭**（开启且超 50 MB 时给出温和提醒）；另一台设备打开未同步原文件的文档时，不会白屏，而是提供**「重新选择本地原文件关联」**按钮让原批注立刻归位。
- **冲突保护与无网盘备选**：提供「智能合并上传 / 覆盖云端 / 智能合并拉取 / 覆盖本地」等带二次确认的操作，基于 `updatedAt` 时间戳与 `deletedAt` 软删除标记防复活；**覆盖本地时绝不清空本机 API Key 与云端配置**。无云盘用户可直接使用同页内置的 **离线 `.zip` 全量备份与恢复**。

---

## 设计原则与隐私承诺

- **本地优先（Local-First）**：所有错题、笔记、文档批注、语音转写文本与速览图默认保存在本机 IndexedDB（Dexie）。
- **零硬编码凭证与全链路脱敏**：仓库与构建产物中不包含任何 API Key、OAuth 私钥、网盘密码或 S3 密钥。所有凭据仅保存在本机（API Key 存于 `slotConfigs`，WebDAV / Google Drive / S3 配置列于 `LOCAL_ONLY_SETTING_KEYS`，OneDrive 令牌独立存于 `localStorage` 的 `folio.onedrive.session.v1`）；导出默认离线 `.zip` / `.json` 备份及上传云同步包时会自动剔除全部敏感凭据，覆盖恢复也绝不清空本机凭据。
- **离线可用保障**：授权过期、云端断网或同步失败时，不影响本地笔记与文档的离线阅读、编辑和手写批注。
- **克制的工具边界**：
  - 保留用户真实手写笔迹，**不做笔记美化或强行转字体**。
  - **不引入** `tldraw`、上百 MB 的 LibreOffice WASM 与 `@aws-sdk/client-s3`。
  - 界面与逻辑保持简洁独立，仅采用宽松开源协议依赖。

---

## 版本路线图（Roadmap）

- **v1.1.0（已发布）**：上线 macOS 桌面端基础版（Electron `.dmg`）、iPhone / iPad 视口与安全区适配、PWA 离线阅读缓存以及液态玻璃（Liquid Glass）底栏与透明度/模糊强度调节
- **v1.2.0**　新增 Windows x64 安装向导、macOS 双架构构建，以及 Microsoft OneDrive 和 S3 兼容存储同步。
- **v1.2.1（已合入）**：文档批注键盘快捷键体系（输入态/IME 防冲突与 `?`/`F1` 速查弹窗）、数位板压感曲线/侧键映射持久化、DOM `ref` 零重渲染悬停光标、指针中心平滑缩放与中键平移。
- **v1.2.2（已合入）**：大 PDF（>4 MiB）分块读取、连续阅读视口虚拟化与离屏显存释放、并发渲染队列、缩略图侧栏虚拟化与两级 LRU 缓存（上限 500 张）及「更多 → 存储与数据」缓存管理入口。
- **v1.2.3（当前源码）**：WebDAV 本机凭据 AES-GCM 加密与 Electron 原生直连、本地定时快照与恢复前保护点（独立负载表）、`.folio-pack` 统一生态分享包（ZIP32 防穿越预检 + SVG 白名单消毒）。正式安装包以 GitHub Releases 页面为准。
- **v1.3.0（计划中）**：手账与批注核心工具升级，新增胶带工具、便签工具、虚拟直尺、选择性橡皮擦 & 按类型清空，以及点阵/康奈尔/周计划/月计划矢量纸张模板

---

## 项目结构

```text
folio/
├── .github/workflows/       # GitHub Pages 部署与 macOS DMG 构建工作流
├── android/                 # Capacitor 7 Android 原生工程与 NativeHttp 插件
├── build/                   # 桌面端图标（icon.ico / icon.icns）与 PWA / SW 构建脚本
├── docs/screenshots/        # README 预览截图与动态演示
├── electron/                # Electron 主进程、预加载脚本、安全网络桥接与桌面端单测
├── public/                  # 静态资源、offline pdfjs 资源与 version.json 候选清单
└── src/
    ├── config/              # 版本元信息注入与开源许可清单
    ├── db/                  # Dexie (IndexedDB) 数据库与类型定义
    ├── features/
    │   ├── snap-solve/      # 拍题答疑
    │   ├── pdf-studio/      # 多格式文档批注、快捷键/数位板、连续阅读与缩略图缓存
    │   ├── insights/        # 福至心灵跨笔记关联洞察
    │   ├── voice-studio/    # 语音笔记与转写
    │   ├── overview-card/   # 可编辑信息速览图
    │   ├── packs/           # .folio-pack 生态分享包与素材库弹窗
    │   ├── vault/           # 错题与笔记库、离线 ZIP 备份
    │   ├── sync/            # BYOS 云端接入（Google Drive / WebDAV / OneDrive / S3）
    │   ├── settings/        # BYOK 多槽位 API 接入与余额保护
    │   └── more/            # 外观、液态玻璃、语言、存储与快照、关于页
    ├── i18n/                # 五语国际化词典与测试
    ├── platform/            # 跨端网络传输、文件导出与旧 WebView 兼容
    ├── services/            # 备份序列化、同步适配器、本地快照、生态包与隐私脱敏（snapshots/packs/privacy）
    └── types/               # 共享类型契约（含 folioDesktop.d.ts）
```

---

## 快速开始

### 环境要求
- Node.js 18+（桌面端建议与 macOS CI 一致，使用 Node.js 24）
- `pnpm` 8+（桌面端建议 `pnpm` 10+）

### 本地开发与测试

```bash
# 安装依赖
pnpm install

# 启动开发服务器
pnpm dev

# 运行类型检查与单元测试
pnpm exec tsc --noEmit
pnpm test

# 构建生产包
pnpm build

# GitHub Pages 子路径构建校验（macOS / Linux）
VITE_BASE=/folio/ pnpm build
# Windows PowerShell
$env:VITE_BASE='/folio/'; pnpm build; Remove-Item Env:VITE_BASE

# 在本机预览生产包，测试离线功能
pnpm preview
```

发布网页时把 `dist/` 里的所有内容一起放到 HTTPS 静态站点，保留目录结构。仓库已有 [GitHub Pages 工作流](.github/workflows/deploy-pages.yml)，会在推送到 `main` 后按仓库子路径构建。离线缓存仅在生产构建中启用，可在 localhost 上测试。调试时用浏览器清理缓存前请先备份数据。

### 构建 Electron 桌面端（Windows / macOS）

```bash
# 仅编译桌面端主进程与预加载脚本（输出到 electron/app/out/）
pnpm desktop:compile

# 启动桌面端热更新开发窗口
pnpm desktop:dev

# 在 Windows 上构建 x64 NSIS 安装包 → dist-electron/
pnpm desktop:build

# 在 macOS 上构建 arm64 与 x64 双架构 .dmg → dist-electron/
pnpm desktop:build:mac
```

更多桌面端开发、验收与安全接口说明见 [electron/README.md](./electron/README.md)，macOS 临时签名首次打开方式见 [electron/First-launch.md](./electron/First-launch.md)。

### 构建 Android APK（可选）

需要本机安装 JDK 21 与 Android SDK（建议配置 `JAVA_HOME` 与 `ANDROID_HOME`）：

```bash
# 构建前端并同步到 Android 工程
pnpm build
pnpm exec cap sync android

# 进入 android 目录打包（请先自行准备签名配置）
cd android
./gradlew assembleRelease
```

> **签名与产物安全提示**：`android/signing/`、`*.jks`、`*.keystore`、`keystore.properties`、`*.apk`、`*.aab`、`*.exe`、`*.dmg` 与 `*.blockmap` 均已加入 `.gitignore`，请将个人签名文件妥善备份在本机或加密存储中，**切勿提交到任何公开仓库**。

---

## 开源协议与致谢

本项目基于 [MIT License](./LICENSE) 开源。核心第三方生产依赖及其实际核对的许可协议清单详见 [OPEN_SOURCE_LICENSES.md](./OPEN_SOURCE_LICENSES.md)。

- 前端框架与构建：React 18、Vite 6、TypeScript、Tailwind CSS v4
- 跨端与网络：Capacitor 7、Electron、OkHttp 4
- 存储与渲染：Dexie、pdfjs-dist、pdf-lib、perfect-freehand、KaTeX、ExcelJS、docx-preview、pptx-preview、foliate-js、jszip、DOMPurify、html-to-image

---

## 贡献者与 AI 协作声明

本项目为个人主导设计并深度由 AI 辅助编码完成的开源学习工具，欢迎同样热爱折腾的朋友体验、提 Issue 或参与共建。

| 角色 | 协作分工 |
| :--- | :--- |
| **[@Latescent-Tan](https://github.com/Latescent-Tan)**<br /><sub>项目发起与产品负责人</sub> | 产品理念与需求定义、Material 3 视觉与交互把关、手机与平板真机全链路测试、核心体验缺陷定位（如三角形识别、精准橡皮形变、手势/三按键适配与老 WebView 兼容等）与迭代验收。 |
| **Antigravity**<br /><sub>AI 编码与工程实现</sub> | 全栈应用代码编写、底层手写渲染与几何算法实现、自动化测试、APK 打包构建及仓库文档整理。 |
| **Gemini**<br /><sub>AI 产品架构与技术顾问</sub> | 产品架构设计建议、交互与文案打磨、疑难问题根因分析与开源发布规划。 |
| **GPT**<br /><sub>网页适配与测试</sub> | iPhone 和 iPad 网页适配、离线缓存、液态玻璃界面及 WebKit 与 Chromium 浏览器测试。 |

---

## 作者与项目信息

- **作者**：篆冷香迟（Latescent.Tan）
- **院校**：南京工程学院材料科学与工程学院（NJIT-MSE）
- **GitHub**：[@Latescent-Tan](https://github.com/Latescent-Tan)
- **仓库**：[https://github.com/Latescent-Tan/folio](https://github.com/Latescent-Tan/folio)
