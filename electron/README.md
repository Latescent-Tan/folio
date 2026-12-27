# Folio 桌面端 · macOS Step 1

从仓库根目录执行命令。开发与 CI 使用 Node.js 24 和 pnpm 10.34.10。首次运行需要下载 Electron，构建 DMG 需要 macOS。

```sh
pnpm install --frozen-lockfile
pnpm desktop:dev
```

开发命令编译主进程和预加载脚本，再启动本机 Vite 服务和 Electron。修改 React 页面支持热更新，修改 `electron/*.ts` 后请重启开发命令。在 macOS 上关闭最后一个窗口会保留应用，点击 Dock 图标可重开，按 ⌘Q 完全退出。

## 验证与打包

```sh
pnpm test
pnpm build
pnpm desktop:compile
CSC_IDENTITY_AUTO_DISCOVERY=false VITE_BASE=./ pnpm desktop:build:mac
```

最后一条命令会自行编译桌面端并重新构建 Web。打包使用 `electron/app/package.json` 的独立预发布版本，编辑它不会改动 Android 版本。将来发正式版时请先统一桌面版本、Git 标签和发布说明。应用内原有版本页仍显示共享工程信息。

- `dist-electron/Folio-v1.1.0-step.1-mac-arm64.dmg` 适用于 Apple Silicon。
- `dist-electron/Folio-v1.1.0-step.1-mac-x64.dmg` 适用于 Intel。

工作流合入默认分支后可从 Actions → Build macOS DMGs 手动运行，也可通过推送 `v*` 标签触发。工作流会以 ad-hoc 签名打包（适配 Apple Silicon 启动要求，非 Apple Developer ID 公证），核对两份磁盘映像、应用标识符、代码签名完整性与 CPU 架构，再连同[五语首次打开说明](First-launch.md)上传到同次运行的 Artifacts。不会创建 GitHub Release 或自动公证。

## 运行边界

- Vite 继续输出相对路径。桌面 JavaScript 编译到 `electron/app/out`，与 Capacitor 使用的 `dist` 分开。生产窗口通过主进程注册的只读特权协议 `folio://app/index.html` 加载包内 `dist/`，确保拥有独立安全源（兼容 PDF.js Worker/CMap、KaTeX 字体与速览图 PNG 导出）并严格限制路径越界。
- macOS 提供精简原生菜单栏（Folio / Edit / View / Window），支持 `⌘C` / `⌘V` / `⌘Z` / `⌘A` / `⌘W` / `⌘Q`。
- 预加载只向主框架提供 `window.folio.netRequest({ url })`。返回 `{ status, text }` 或 `{ error }`。只读 GET，不跟随重定向，不传 Cookie，超时 15 秒，响应上限 1 MiB。
- 支持 HTTPS。明文 HTTP 只接受 RFC 1918 IPv4 或 IPv6 ULA 字面地址。域名、回环地址和链路本地地址不能使用明文 HTTP。
- 本步仅预留通道，保持现有云同步、AI 请求及 Android 网络实现不变。外部 HTTP 和 HTTPS 链接交给系统浏览器。
