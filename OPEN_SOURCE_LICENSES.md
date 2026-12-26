# 开源许可与依赖清单（OPEN_SOURCE_LICENSES.md）

本文件基于项目实际安装的 `node_modules/*/package.json` 与根目录 `LICENSE*` 文件核对生成，列出「Folio」全部核心生产依赖、字体资源及明确排除的组件声明。

## 1. 核心生产依赖

| 依赖包名 | 实际安装版本 | 协议（License） | 包内协议文件 | 用途说明 |
| :--- | :--- | :--- | :--- | :--- |
| `@capacitor/android` | `7.6.11` | MIT | `LICENSE` | Android 原生容器运行时（V5a APK 打包） |
| `@capacitor/app` | `7.1.2` | MIT | `LICENSE` | 安卓系统返回键与 Custom URL Scheme 回调监听 |
| `@capacitor/browser` | `7.0.5` | MIT | `LICENSE` | Chrome Custom Tabs 打开 Google OAuth 授权页 |
| `@capacitor/core` | `7.6.11` | MIT | `LICENSE` | Capacitor 跨平台核心桥接层 |
| `@capacitor/filesystem` | `7.1.9` | MIT | `LICENSE` | 安卓本地文件写入与 Cache 临时文件中转 |
| `@capacitor/share` | `7.0.4` | MIT | `LICENSE` | 安卓 FileProvider 系统分享/另存为面板 |
| `com.squareup.okhttp3:okhttp` | `4.12.0` | Apache-2.0 | Maven 中央仓库随附 | 自定义 `NativeHttp` 原生 HTTP 引擎（绕开 CORS、WebDAV 全方法与大文件防 OOM） |
| `@p10node/office-engine` | `0.23.0` | MIT | `LICENSE` | 旧版/扩展办公格式实验性懒加载预览（`lazy-doc-office-engine`） |
| `dexie` | `4.4.7` | Apache-2.0 | `LICENSE` | 本地 IndexedDB 数据库与版本迁移 |
| `dexie-react-hooks` | `1.1.7` | Apache-2.0 | `LICENSE` | React 与 IndexedDB 实时订阅绑定 |
| `docx-preview` | `0.4.1` | Apache-2.0 | `LICENSE` | Word `.docx` 本地渲染预览（`lazy-doc-docx`） |
| `dompurify` | `3.5.2` | MPL-2.0 OR Apache-2.0（本项目按 Apache-2.0 使用） | `LICENSE`, `LICENSE-MPL` | 外部文档 HTML 安全净化（防 XSS） |
| `exceljs` | `4.4.0` | MIT | `LICENSE` | Excel `.xlsx` 解析与公式缓存读取（`lazy-doc-exceljs`） |
| `foliate-js` | `1.0.1` | MIT | `LICENSE` | 电子书 `.epub / .mobi / .azw3` 解析（`lazy-doc-foliate`） |
| `html-to-image` | `2.3.6` | MIT | `LICENSE` | 信息速览图 PNG 导出与文档快照截取（`lazy-doc-capture`） |
| `jszip` | `3.10.2` | MIT OR GPL-3.0-or-later（本项目按 MIT 使用） | `LICENSE.markdown` | `.cbz` 解压、`.zip` 全量离线备份与 BYOS 云同步打包 |
| `katex` | `0.16.47` | MIT | `LICENSE` | 本地同源打包数学公式排版引擎与字体 |
| `lucide-react` | `0.475.0` | ISC | `LICENSE` | 界面线条图标库 |
| `pdf-lib` | `1.17.1` | MIT | `LICENSE.md` | 空白纸张笔记本生成与带批注 PDF 导出（`lazy-doc-pdflib`） |
| `pdfjs-dist` | `6.5.438` | Apache-2.0 | `LICENSE` | PDF 渲染引擎及本地离线 `cmaps` / `standard_fonts`（`lazy-doc-pdfjs`） |
| `perfect-freehand` | `1.2.3` | MIT | `LICENSE` | 原笔迹矢量压感笔画轮廓生成 |
| `pptx-preview` | `1.0.7` | ISC | （`package.json` 声明 ISC，无独立 LICENSE 文件） | PowerPoint `.pptx` 本地预览（`lazy-doc-pptx`） |
| `react` | `18.3.1` | MIT | `LICENSE` | 前端视图框架 |
| `react-dom` | `18.3.1` | MIT | `LICENSE` | React DOM 渲染器 |
| `react-markdown` | `9.1.0` | MIT | `license` | Markdown 渲染器 |
| `rehype-katex` | `7.0.1` | MIT | （`package.json` 声明 MIT） | Markdown 数学公式 KaTeX 插件 |
| `remark-gfm` | `4.0.1` | MIT | `license` | GFM 表格与扩展语法解析 |
| `remark-math` | `6.0.0` | MIT | （`package.json` 声明 MIT） | Markdown 数学语法解析 |

> 说明：双协议依赖 `dompurify`（`MPL-2.0 OR Apache-2.0`）与 `jszip`（`MIT OR GPL-3.0-or-later`）均选用更宽松的商用友好协议（Apache-2.0 / MIT）。所有 `lazy-doc-*` 与 `/pdfjs/` 资源已在 `vite.config.ts` 中通过 `PWA_EXCLUDE_PRECACHE_PATTERNS` 标记为按需懒加载模块，避免误纳入首屏预缓存。

## 2. 字体资源与许可声明

- **Google Sans**（通过 Google Fonts CSS2 API 按需加载，`font-display: swap`）：
  - 实际加载链接（见 `index.html`）：
    `https://fonts.googleapis.com/css2?family=Google+Sans:wght@400;500;600;700&display=swap`
  - 许可协议：SIL Open Font License 1.1（OFL-1.1，Google Fonts 开源分发）
- **中文字体回退链**：优先使用操作系统自带字体（`PingFang SC`、`Microsoft YaHei`、`Roboto`、`Noto Sans SC`、`sans-serif`），不在安装包内捆绑任何第三方中文字库或手写字体包。
- **KaTeX 数学字体**：随 `katex@0.16.47`（MIT）以同源静态资源打包至 `dist/assets/`，确保离线浏览与信息速览图 PNG 导出清晰无乱码。

## 3. 合规边界与明确排除项

- **绝不含硬编码密钥**：代码仓库与构建产物中不含任何真实 API Key、OAuth Client Secret 或网盘账号密码（BYOK / BYOS 凭证仅存用户本机 IndexedDB）。
- **明确排除组件**：不使用 `tldraw`、不引入上百 MB 的 LibreOffice WASM。
- **明确排除功能**：不做手写转字体或笔迹美化；不直接硬编码私有非公开网盘接口。
