简体中文 | [English](./README_EN.md)

# Folio

**静心批注，触类旁通。**

Folio 是一款本地优先（Local-First）、支持自带密钥（BYOK）与自带云盘（BYOS）的跨平台无纸化学习与批注工作台，覆盖拍题答疑、多格式文档手写批注、语音笔记与信息速览图、跨笔记洞察以及多端云同步。

<p>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-0B57D0?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Version-v1.1.0-0B57D0?style=flat-square" alt="Version: v1.1.0" />
  <img src="https://img.shields.io/badge/Platform-Web%20%7C%20iOS%20%26%20iPadOS%20PWA%20%7C%20Android%20%7C%20macOS-34A853?style=flat-square" alt="Platform: Web | iOS &amp; iPadOS PWA | Android | macOS" />
  <img src="https://img.shields.io/badge/Built%20with-Antigravity%2C%20Gemini%20%26%20GPT-6E56CF?style=flat-square" alt="Built with: Antigravity, Gemini &amp; GPT" />
</p>

> **支持平台** · Web、iPhone 和 iPad 的 Safari / 主屏幕网页应用（PWA）、Android（Capacitor 7 + OkHttp 4，兼容 Android System WebView 70+）、macOS（Electron `.dmg`）

### 多端下载与使用方式（v1.1.0）

- **Android**：前往 [GitHub Releases](https://github.com/Latescent-Tan/folio/releases) 下载同签名升级包 `Folio-v1.1.0-android.apk`。
- **macOS**：前往 [GitHub Releases](https://github.com/Latescent-Tan/folio/releases) 下载 `.dmg` 安装包（基于 Electron，独立运行与本地数据持久化），拖入 `Applications`（应用程序）即可使用。
- **Web / iPhone / iPad（PWA）**：访问在线版 [https://latescent-tan.github.io/folio/](https://latescent-tan.github.io/folio/)，在 Safari 中点击「分享 → 添加到主屏幕」即可离线使用。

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
      <img src="./docs/screenshots/mobile-dark.png" alt="手机竖屏深色模式：拍题答疑与 KaTeX 公式解析" width="280" /><br />
      <sub><b>深色模式</b> · 拍题答疑与 KaTeX 公式排版</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/mobile-light.png" alt="手机竖屏浅色模式：文档批注中心与统一 Hero 标语" width="280" /><br />
      <sub><b>浅色模式</b> · 文档批注中心与统一 Hero 标语</sub>
    </td>
  </tr>
</table>

### 平板横屏双栏工作区与原笔迹批注色板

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
      <img src="./docs/screenshots/cloud-sync.png" alt="深色模式：BYOS 云端同步配置页（脱敏演示）" width="400" /><br />
      <sub><b>云端接入（深色）</b> · Google Drive 与通用 WebDAV（演示占位）</sub>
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
- 抽离统一的 `SyncProvider` 插件接口，首批内置：
  - **Google Drive**（官方 API，OAuth 2.0 PKCE 流程，仅申请最小 `drive.file` 权限）
  - **通用 WebDAV**（适配坚果云、群晖/绿联 NAS、Nextcloud 等）
- 支持基于 `updatedAt` 与 `deletedAt` 软删除的智能合并，大体积原文档二进制默认不同步（可按需开启），缺少原文件时支持占位提示与原地重新关联。
- 支持复用 `jszip` 的离线 `.zip` 全量备份与恢复，且覆盖恢复时**绝不清空本机 API Key 与网盘配置**。

### 6. 现代界面与多端适配
- **浅色 / 深色 / 跟随系统**三档主题，冷启动零白闪；深色模式下保护文档画布与速览图原始配色不反色。
- **五国语言国际化**：简体中文（`zh-CN`）、繁體中文（`zh-TW`）、English（`en`）、Français（`fr`）、Русский（`ru`）。
- **全站切页保活**：切换导航不丢草稿、生成进度与滚动位置。
- **多形态自适应**：手机固定 6 格底栏、平板竖屏居中阅读流、平板横屏 / 桌面宽屏双栏工作区与丝滑可收起侧边栏；Android 原生 `WindowInsetsCompat` 实时适配手势导航与经典三按键导航。
- **老设备兼容**：构建目标兼容 `Chrome 70+` / `Android System WebView 70+`，内置 `pdfjs-dist` legacy 引擎、前置 polyfill 与 ES5 报错兜底面板。
- **v1.1.0 更新亮点**：
  - **macOS 桌面端支持（Electron）**：提供 `.dmg` 安装包，支持独立运行与本地数据持久化。
  - **iPhone / iPad 适配**：优化 iOS / iPadOS 视口布局、安全区与触控交互。
  - **离线阅读（PWA）**：支持网页端离线缓存与文档组件按需下载离线阅读。
  - **液态玻璃底栏**：全新 Liquid Glass 风格底部导航栏，支持调节透明度与模糊强度。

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

进入路径：**更多 → 云端接入**。基于统一的 `SyncProvider` 插件接口，同步包固定为标准 `folio-sync-v2.zip`（与离线备份格式完全互通），目前内置两种正式适配器：

<details>
<summary><b>方案 1：通用 WebDAV（推荐国内用户 · 坚果云 / 群晖·绿联 NAS / Nextcloud）</b></summary>

以**坚果云**为例，在「通用 WebDAV」卡片填写以下 4 项参数：

| 表单字段 | 坚果云示例 | 说明 |
| :--- | :--- | :--- |
| **服务器地址** | `https://dav.jianguoyun.com/dav/` | 以 `https://` 或 `http://` 开头 |
| **同步文件夹路径** | `/Folio` | 远端目录（测试/上传时自动通过 `MKCOL` 创建） |
| **用户名** | 你的坚果云登录邮箱 | 或 NAS / Nextcloud 账号 |
| **应用密码** | 第三方应用专用密码 | **必须**在「账户信息 → 安全选项 → 第三方应用管理」生成独立应用密码，**不要填登录密码** |

- 协议方法：底层统一走 `PROPFIND`（Depth 0）/ `MKCOL` / `PUT` / `GET`（HTTP Basic Auth），不硬编码任何私有网盘接口。
- 填写完成后点击 **保存本地配置 → 测试连接**。
- **跨域（CORS）提示**：在**桌面浏览器**直连 WebDAV 时可能被浏览器安全策略拦截，这是正常现象；安装 **Android APK** 后由 `NativeHttp` 原生通道直连即可畅通无阻（网页端可暂用同页的离线 `.zip` 备份中转）。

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

<p align="center">
  <img src="./docs/screenshots/cloud-sync.png" alt="Folio 云端同步配置界面（脱敏演示占位）" width="740" /><br />
  <sub>云端同步配置界面（Google Drive 与通用 WebDAV 双适配器，图中为脱敏演示占位值）</sub>
</p>

- **同步内容与体积保护**：默认同步错题、笔记、矢量批注、纸张笔记本、语音文字、速览图与洞察记录，**严格排除 API Key、网盘密码与授权令牌**。大体积原文档二进制（PDF/PPT/Word 等）的 **「同步原文档文件」开关默认关闭**（开启且超 50 MB 时给出温和提醒）；另一台设备打开未同步原文件的文档时，不会白屏，而是提供**「重新选择本地原文件关联」**按钮让原批注立刻归位。
- **冲突保护与无网盘备选**：提供「智能合并上传 / 覆盖云端 / 智能合并拉取 / 覆盖本地」4 种操作（均带二次确认），基于 `updatedAt` 时间戳与 `deletedAt` 软删除标记防复活；**覆盖本地时绝不清空本机 API Key 与网盘配置**。无云盘用户可直接使用同页内置的 **离线 `.zip` 全量备份与恢复**。架构上另预留了 **OneDrive** 与 **S3 兼容存储（OSS / COS / R2）** 可插拔扩展位。

---

## 设计原则与隐私承诺

- **本地优先（Local-First）**：所有错题、笔记、文档批注、语音转写文本与速览图默认保存在本机 IndexedDB（Dexie）。
- **零硬编码凭证**：仓库与构建产物中不包含任何 API Key、OAuth 私钥或网盘密码；云同步与离线备份均默认严格排除所有敏感凭证。
- **克制的工具边界**：
  - 保留用户真实手写笔迹，**不做笔记美化或强行转字体**。
  - **不引入** `tldraw` 与上百 MB 的 LibreOffice WASM。
  - 界面与逻辑保持简洁独立，仅采用宽松开源协议依赖。

---

## 版本路线图（Roadmap）

- **v1.1.0（当前正式版）**：上线 macOS 桌面端（Electron `.dmg`）、iPhone / iPad 视口与安全区适配、PWA 离线阅读缓存以及液态玻璃（Liquid Glass）底栏与透明度/模糊强度调节
- **v1.2.0（计划中）**：Windows 桌面端上线（基于 Electron 封装，产出 `.exe` 安装包，支持原生直连绕过 CORS 与宽屏体验）、BYOS 云同步扩展（正式接入 **Microsoft OneDrive** 与 **S3 兼容对象存储**：阿里云 OSS / 腾讯云 COS / Cloudflare R2 / MinIO），以及全平台启动自动检查更新（`version.json` 静态源优先 + GitHub Releases API 兜底）
- **v1.3.0（计划中）**：手账与批注核心工具升级，新增胶带工具、便签工具、虚拟直尺、选择性橡皮擦 & 按类型清空，以及点阵/康奈尔/周计划/月计划矢量纸张模板[cite: 12, 16, 25]

---

## 快速开始

### 环境要求
- Node.js 18+（推荐 LTS）
- `pnpm` 8+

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

# 在本机预览生产包，测试离线功能
pnpm preview
```

发布网页时把 `dist/` 里的所有内容一起放到 HTTPS 静态站点，保留目录结构。仓库已有 [GitHub Pages 工作流](.github/workflows/deploy-pages.yml)，会在推送到 `main` 后按仓库子路径构建。离线缓存仅在生产构建中启用，可在 localhost 上测试。调试时用浏览器清理缓存前请先备份数据。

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

> **签名安全提示**：`android/signing/`、`*.jks`、`*.keystore`、`keystore.properties` 与 `*.apk` 均已加入 `.gitignore`，请将个人签名文件妥善备份在本机或加密存储中，**切勿提交到任何公开仓库**。

---

## 开源协议与致谢

本项目基于 [MIT License](./LICENSE) 开源。核心第三方生产依赖及其实际核对的许可协议清单详见 [OPEN_SOURCE_LICENSES.md](./OPEN_SOURCE_LICENSES.md)。

- 前端框架与构建：React 18、Vite 6、TypeScript、Tailwind CSS v4
- 跨端与网络：Capacitor 7、OkHttp 4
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
