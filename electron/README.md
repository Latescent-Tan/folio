# Folio 桌面端开发指南

## 本地运行

在仓库根目录执行以下命令。建议与 macOS CI 一致，使用 Node.js 24 和 pnpm 10.34.10。首次运行需要联网下载 Electron。

```sh
pnpm install --frozen-lockfile
pnpm desktop:dev
```

开发命令先把 Electron 主进程和预加载脚本编译到 `electron/app/out/`，再启动本机 Vite 服务和桌面窗口。React 页面支持热更新。修改 `electron/*.ts` 后请重启开发命令。开发时按 F12 可切换开发者工具，打包后禁用此功能。

Folio 只运行一个实例，再次启动会将已有窗口带到前台。macOS 关闭最后一个窗口后仍保留应用，点击 Dock 图标可重开，按 ⌘Q 完全退出。

## 构建安装包

在对应平台执行打包命令。脚本会重新编译桌面端、构建 Web 资源到 `dist/`，再将安装包写入 `dist-electron/`。`${version}` 取自仓库根目录的 [package.json](../package.json)，开发时无需手动改版本号。

| 构建平台 | 命令 | 目标与文件名 |
| --- | --- | --- |
| Windows | `pnpm desktop:build` | x64 NSIS 安装向导，`Folio-v${version}-windows-x64-setup.exe` |
| macOS | `pnpm desktop:build:mac` | Apple Silicon 与 Intel 各一份，`Folio-v${version}-macos-${arch}.dmg`，对应 `arm64` 和 `x64` |

[Build macOS DMGs](../.github/workflows/build-macos.yml) 支持从 GitHub Actions 手动运行。工作流会核对两份 DMG 的完整性、应用标识、版本、架构和临时签名，并将安装包与[首次打开说明](First-launch.md)上传至该次运行的 Artifacts。流程不执行 Apple 公证，也不会创建 GitHub Release。

## 本地数据与迁移

安装版通过只读协议 `folio://app/index.html` 加载包内资源。笔记、文档和批注保存在当前用户的 IndexedDB（`StudyWorkbenchDB`）中。浏览器、开发窗口和安装版各自保存数据。开发服务器地址为 `http://127.0.0.1:<端口>`，端口变化后将使用独立的数据库。

换设备或切换版本前，可在「笔记与错题库 → 完整离线备份与恢复」导出 ZIP。需要保留 PDF、笔记本等原件时，勾选「同时打包原文档文件」。在目标设备导入后检查文档和批注。备份不包含 API Key 或网盘密码。

## 桌面接口

渲染进程通过 `window.folioDesktop?.isElectron` 判断是否在桌面端。预加载脚本只向主框架提供 [FolioDesktopAPI](../src/types/folioDesktop.d.ts)。主进程核对 IPC 来源，窗口启用沙箱与上下文隔离，不向页面暴露 Node.js、文件系统或通用 IPC。

- `isElectron` 固定为 `true`。`platform` 在 Windows 上为 `win32`，在 macOS 上为 `darwin`。
- `openExternal(url)` 用系统浏览器打开不含用户名和密码的 HTTP(S) 绝对地址，返回 `Promise<void>`。
- `netRequest({ url, method, headers, body, timeoutMs })` 由主进程发起请求。只有 `url` 必填。默认使用 GET，另支持 HEAD、PUT、POST、PROPFIND、MKCOL。仅 PUT 和 POST 可发送字符串、`ArrayBuffer` 或 `Uint8Array`。
- 优先使用 HTTPS。明文 HTTP 仅允许显式指定的 RFC 1918 私有 IPv4 或 IPv6 ULA 地址。请求不携带浏览器 Cookie，不跟随重定向。
- 自定义请求头合计最多 32 KiB，不接受 `Cookie`、`Host` 等受限请求头或仅大小写不同的重复名称。可显式传递 `Authorization`，请勿通过明文 HTTP 传输凭据。
- 请求体和响应体各限 64 MiB。超时默认 15 秒，`timeoutMs` 接受 1 至 180,000 的整数，单位为毫秒。
- 响应包含 `ok`、`status`、`statusText`、`headers` 和 `body`（`ArrayBuffer`）。HTTP 4xx 和 5xx 也会返回响应，请检查 `ok`。对非法参数、超时、超限或网络失败，还需用 `try/catch` 处理异常。

### S3 备份与恢复

[S3 客户端](../src/features/sync/s3SigV4.ts)在本机完成 SigV4 签名。检测到 `window.folioDesktop.netRequest` 时，主进程负责发送请求，失败后不会改走浏览器。仅在接口缺失时使用浏览器 `fetch`。AI 和其他同步服务仍沿用各自的网络通道。

测试连接用 HEAD 检查存储桶和备份对象，每次限时 20 秒。上传用 PUT，恢复用 GET，各限时 90 秒。桌面直连的单个 ZIP 上限为 64 MiB。超限时可关闭「上传时包含原文档文件」或改用离线 ZIP 迁移。S3 操作需要联网，本地阅读和批注可离线使用。S3 密钥保存在本机 IndexedDB，备份包会排除这些配置。

### 快照保护、WebDAV 密码与素材包说明

- **本机快照与触发时机**：可在「更多 → 存储与数据」启用或切换模式。「每日自动」会在本机时区每天首次启动就绪后的前台空闲期触发，并在应用切回前台或跨过本地午夜后补跑；切换为「云端恢复前」时，仅在云端恢复实际改写本地前自动创建一次保护点。恢复任意本机快照都会强制先生成 `pre-restore` 保护点。自动快照与恢复前保护快照合计最多保留 **7 份**，手动快照永不被自动淘汰。
- **WebDAV 密码保护与限制**：应用密码优先使用不可导出的 Web Crypto AES-GCM 密钥加密存放在独立本机数据库，并与服务器源及用户名绑定；变更地址或用户名会自动清空旧密码。若运行环境不支持安全上下文、Web Crypto 或 IndexedDB，则仅保留在当前会话内存中，刷新或关闭后需重新输入。所有备份与云同步包均严格排除 WebDAV 密码。
- **`.folio-pack` 素材包**：独立存储于 `packAssets` 表，不参与备份、云同步、快照或缩略图清理。支持 `PNG`、`JPEG`、`WEBP`、`GIF`、静态白名单 `SVG` 及静态内置模板 `JSON`（`lined` / `grid` / `dot` / `cornell`）。单个素材上限 **8 MiB**、压缩包上限 **32 MiB**、解压总体积上限 **64 MiB**、单包最多 **256 项**、图片单边 ≤ **4096 px**。可从「更多 → 存储与数据」、文档库「管理素材库 / 新建空白笔记本」以及批注工具栏「贴纸素材库」进入。

## 验收步骤

1. 运行 `pnpm test`、`pnpm desktop:compile` 和 `pnpm build`。另开终端验证 GitHub Pages 路径。macOS 执行 `VITE_BASE=/folio/ pnpm build`，PowerShell 先执行 `$env:VITE_BASE='/folio/'` 再运行 `pnpm build`。桌面端使用相对资源路径 `./`。
2. 运行 `pnpm desktop:dev`，新建学习笔记，导入一份多页 PDF。在「文档批注中心」检查文字、缩放和翻页，书写几笔后擦除部分笔迹。用触控笔测试时，可开启 Beta 诊断查看压感变化。
3. 重新加载页面，在开发者工具的 IndexedDB 中核对 `notes`、`pdfDocuments` 和 `pdfPageAnnotations`，确认笔记、文档与剩余笔迹都能读回。
4. 在目标平台安装对应架构的包。Windows 检查安装目录选择和桌面快捷方式。最小化窗口后再次启动，确认原窗口回到前台。打开外链，确认系统浏览器接管、Folio 页面仍在原处。
5. 在安装版重复笔记和 PDF 批注操作。完全退出程序后断网重开，检查原文与笔迹能否离线恢复。
6. 验证 S3 时，仅使用测试数据、独立的 HTTPS 测试桶和临时密钥。在「更多 → 云端接入」确认 S3 卡片显示「桌面原生直连」，依次测试连接、上传和恢复，选择「智能合并」。同一前缀下重复上传会替换 `folio-backup-latest.zip`。完成后点击「断开连接」清除本机测试密钥。
