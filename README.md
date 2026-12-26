简体中文 | [English](./README_EN.md)

# Folio

**静心批注，触类旁通。**

Folio 是一款本地优先（Local-First）、支持自带密钥（BYOK）与自带云盘（BYOS）的跨平台无纸化学习与批注工作台，覆盖拍题答疑、多格式文档手写批注、语音笔记与信息速览图、跨笔记洞察以及多端云同步。

<p>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-0B57D0?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Platform-Web%20%7C%20Android-34A853?style=flat-square" alt="Platform: Web | Android" />
  <img src="https://img.shields.io/badge/Built%20with-Antigravity%20%26%20Gemini-6E56CF?style=flat-square" alt="Built with: Antigravity & Gemini" />
</p>

> **支持平台**：Web / Android（Capacitor 7 + OkHttp 4，兼容 Android System WebView 70+）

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

---

## 设计原则与隐私承诺

- **本地优先（Local-First）**：所有错题、笔记、文档批注、语音转写文本与速览图默认保存在本机 IndexedDB（Dexie）。
- **零硬编码凭证**：仓库与构建产物中不包含任何 API Key、OAuth 私钥或网盘密码；云同步与离线备份均默认严格排除所有敏感凭证。
- **克制的工具边界**：
  - 保留用户真实手写笔迹，**不做笔记美化或强行转字体**。
  - **不引入** `tldraw` 与上百 MB 的 LibreOffice WASM。
  - 界面与逻辑保持简洁独立，仅采用宽松开源协议依赖。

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
```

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

---

## 作者与项目信息

- **作者**：篆冷香迟（Latescent.Tan）
- **院校**：南京工程学院材料科学与工程学院（NJIT-MSE）
- **GitHub**：[@Latescent-Tan](https://github.com/Latescent-Tan)
- **仓库**：[https://github.com/Latescent-Tan/folio](https://github.com/Latescent-Tan/folio)
