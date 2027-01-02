[简体中文](./README.md) | English

# Folio

**Your quiet space to annotate and connect.**

Folio is a local-first, BYOK (Bring Your Own Key) and BYOS (Bring Your Own Storage) cross-platform paperless study and annotation workspace. It brings together AI problem solving, multi-format document ink annotation, voice notes with editable overview cards, cross-note insights, and pluggable cloud sync.

<p>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-0B57D0?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Source-v1.2.3-0B57D0?style=flat-square" alt="Source v1.2.3" />
  <img src="https://img.shields.io/badge/Platform-Web%20%7C%20iOS%20%26%20iPadOS%20PWA%20%7C%20Android%20%7C%20Windows%20%7C%20macOS-34A853?style=flat-square" alt="Platform: Web | iOS &amp; iPadOS PWA | Android | Windows | macOS" />
  <img src="https://img.shields.io/badge/Built%20with-Antigravity%2C%20Gemini%20%26%20GPT-6E56CF?style=flat-square" alt="Built with: Antigravity, Gemini &amp; GPT" />
</p>

> **Core Principles** · **Local-First** (IndexedDB) · **MIT Open-Source** · **BYOK / BYOS** (no mandatory central server) · **Android System WebView 70+** · **5 Languages** (`zh-CN` / `zh-TW` / `en` / `fr` / `ru`)

### Download & Platform Matrix (v1.2.3)

- **All-Platform Installers**: [GitHub Releases (latest)](https://github.com/Latescent-Tan/folio/releases/latest)
- **Web / PWA Online App**: [https://latescent-tan.github.io/folio/](https://latescent-tan.github.io/folio/)

| Platform | Distribution / Artifact Name | Architecture & Compatibility |
| :--- | :--- | :--- |
| **Android** | `Folio-v1.2.3-android.apk` | Capacitor 7 + OkHttp 4, WebView 70+, same-signature upgrade supported |
| **Windows Desktop** | `Folio-v1.2.3-windows-x64-setup.exe` | Electron x64 NSIS setup wizard (custom install path & desktop shortcut) |
| **macOS Desktop** | `Folio-v1.2.3-macos-arm64.dmg` (Apple Silicon)<br />`Folio-v1.2.3-macos-x64.dmg` (Intel) | Electron ad-hoc signed, not notarized; [first-launch guide](./electron/First-launch.md) |
| **Web / PWA (incl. iPhone & iPad)** | Direct browser access or Add to Home Screen | Offline caching & on-demand downloadable document tools |

The source file `public/version.json` marks the build as `unpublished` and leaves the release URL and date empty. During Pages deployment, `build/pagesVersion.mjs` generates the public feed from the latest stable GitHub release. The feed keeps the previous release until the next one is published. Publishing or withdrawing a release triggers a refresh. You can also run the Pages workflow manually.

### [Open Folio](https://latescent-tan.github.io/folio/) on iPhone or iPad

1. Open Folio in Safari. Choose **Share → Add to Home Screen**, enable **Open as Web App** if shown and tap **Add**. This web version needs no signing certificate or IPA. [Apple’s instructions](https://support.apple.com/guide/iphone/iphea86e5236/ios)
2. Start the Home Screen app online once. Under **More**, download the offline document tools before working offline. Wait for the ready message. The app also caches readers as you use them. Cloud sync and AI require a network connection and a service that accepts browser requests.
3. In **More → Liquid Glass**, drag the lens and adjust opacity and blur. Tap a tab, or slide across the dock and release to switch pages. The lens stretches on quick pulls and springs back when you stop or reverse. Icons and labels bend and disperse into color near the curved rim. The interface respects reduced motion and reduced transparency when the browser exposes those preferences. Disable the effect or set blur to zero for simpler rendering. Paper and ink keep their original colors.
4. Keep ZIP backups in **Vault**. Check **Include original files** to transfer documents. Safari, a Home Screen installation and a different website address may have separate data. Export before clearing data, switching devices or changing where you open Folio.

Updates take effect after you close all Folio windows and reopen the app. Check the offline tools again after an update.

---

## Preview

### Animated Demo (3D Launch Splash → Tablet Landscape Collapsible Sidebar)

<p align="center">
  <img src="./docs/screenshots/demo.gif" alt="Folio animated demo: 3D launch splash and collapsible sidebar" width="760" />
</p>

### Mobile Portrait (Dark / Light Themes & Pinned 6-Slot Navigation)

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/screenshots/mobile-dark.png" alt="Mobile dark mode: Problem Solver and KaTeX math rendering" width="240" /><br />
      <sub><b>Dark Mode</b> · Problem Solver & KaTeX Rendering</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/mobile-light.png" alt="Mobile light mode: Document Studio Center and unified Hero" width="240" /><br />
      <sub><b>Light Mode</b> · Document Studio & Unified Hero</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="./docs/screenshots/mobile-liquid-glass.png" alt="Mobile Liquid Glass settings and 6-slot refractive bottom dock" width="280" /><br />
  <sub><b>Liquid Glass</b> · Live lens preview, opacity/blur sliders, 5-language switcher & 6-slot bottom dock</sub>
</p>

### Desktop Widescreen / Tablet Landscape Workspace & Vector Ink Palette

<p align="center">
  <img src="./docs/screenshots/desktop-pdf-studio.png" alt="Desktop widescreen light mode: PDF Document Studio with built-in sample handout" width="760" /><br />
  <sub><b>Desktop Widescreen PDF Studio (Light)</b> · Auto-collapsed rail, full annotation toolbar & built-in sample handout (captured in 1280×800 browser viewport)</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/tablet-landscape.png" alt="Tablet landscape dual-column workspace with expanded sidebar" width="760" /><br />
  <sub><b>Tablet Landscape</b> · Navigation Rail + Dual-Column Problem & KaTeX Solution View</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/annotation-palette.png" alt="Dark workbench with un-inverted PDF page, snapped triangle, and 32-color palette" width="760" /><br />
  <sub><b>PDF Ink Studio</b> · Un-inverted Paper in Dark Mode, Snapped Triangle & 32-Color / HSV Palette</sub>
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/screenshots/api-config.png" alt="Light mode: BYOK multi-slot API settings (sanitized demo)" width="400" /><br />
      <sub><b>API Settings (Light)</b> · 4 Slots & 7 Presets (Demo Placeholders)</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/cloud-sync.png" alt="Dark mode: S3-compatible object storage and Microsoft OneDrive PKCE cloud sync settings" width="400" /><br />
      <sub><b>Cloud Sync (Dark)</b> · S3-Compatible Presets & Microsoft OneDrive PKCE (Empty Placeholders)</sub>
    </td>
  </tr>
</table>

---

## Key Features

### 1. Problem Solver (BYOK Multi-Slot API)
- Configure multiple OpenAI-compatible model slots (default text, vision, deep review, and audio transcription) with connection testing and detailed upstream error forwarding.
- **True SSE Streaming**: On Android, a custom `NativeHttp` (OkHttp 4) plugin bypasses browser CORS restrictions and supports mid-stream cancellation.
- **Automatic Image Compression** and mobile-safe **KaTeX** layout (wide equations scroll horizontally inside their own strip without overflowing cards).
- **Three-Tier Billing Guard**: Usage logging and zero-retry interception on quota/rate-limit/auth errors to help prevent accidental API spend.

### 2. Multi-Format Document Studio & Blank Paper Notebooks
- **Large PDF Range Loading & Continuous Reading (v1.2.2)** — PDFs larger than 4 MiB load in chunks via `PDFDataRangeTransport`. The reader only mounts visible pages plus one buffer page on each side, preserving exact layout heights while releasing off-screen `<canvas>` memory; background thumbnail jobs pause automatically while scrolling or writing.
- **Virtualized Thumbnail Sidebar & Two-Tier LRU Cache (v1.2.2)** — The sidebar renders only visible rows using async low-resolution JPEGs cached across an in-memory `Map` (32 entries) and IndexedDB `pdfThumbnails` (capped at 500 entries), automatically invalidated on document delete, source replacement, or page deletion. Open **More → Storage and data** to inspect or safely clear the cache without touching documents, notes, ink, or asset packs.
- **Keyboard Shortcuts & Stylus Adaptation (v1.2.1)** — Supports `V`/`P`/`H`/`E`/`S`/`T` tool keys, hold-`Space` temporary pan, `Ctrl/Cmd+Z` / `Shift+Z` / `Y` undo/redo, `Ctrl/Cmd+=/−/0` zoom, `[`/`]` brush size, `PageUp`/`PageDown` or arrow page navigation, and a `?`/`F1` cheat-sheet modal (guarded against input focus and IME composition); includes soft/standard/firm pressure curves, persisted barrel/tail button mapping, zero-rerender DOM `ref` hover cursor, pointer-centered `Ctrl/Cmd+Wheel` zoom, and middle-button drag pan.
- **Local Multi-Format Parsing**: PDF, Word (`.docx`), Excel (`.xlsx`), CSV (UTF-8 / GBK / GB18030), PowerPoint (`.pptx`), EPUB / MOBI / AZW3, CBZ comics, Markdown, TXT, and images.
- **Paper Templates**: Create and edit multi-page blank notebooks (lined, grid, dotted, Cornell).
- **Dual-Layer Low-Latency Vector Ink Engine**:
  - Static base layer separated from a `desynchronized` live ink canvas, with `getCoalescedEvents()` high-frequency sampling and conservative 1-frame prediction.
  - Real hardware pressure & tilt curves (3 sensitivity levels), hover cursor preview, palm rejection, and native Android stylus button switching.
  - Dedicated Hand/Pan mode, two-finger scroll/zoom with 120ms anti-ghost-dot protection, and a floating quick page navigator.
- **Zero-Deformation Precise Eraser**: Uses frozen centerlines and analytical swept-capsule intersection so untouched stroke regions never shift or deform. Supports whole-stroke erase, highlighter-only erase, and single-step Undo per sweep.
- **Geometric Shape Recognition**: Hold-to-snap for lines, triangles, rectangles/squares, and circles/ellipses using corner detection and RMSE model competition.
- **32-Color Palette + Custom HSV Picker**: Independent pen and highlighter memory, saved favorites, lasso recoloring, and faithful vector PDF export via `pdf-lib`.

### 3. Voice Notes & Editable Overview Cards
- Supports both local audio file import and live microphone recording (OpenAI-compatible `/audio/transcriptions`).
- Extracts key points, exam highlights, and persistent checkable to-do lists.
- Generates structured **Overview Cards** where every text field can be double-clicked and edited directly (multi-line friendly), then exported as crisp PNGs with locally bundled KaTeX fonts.

### 4. Insights (`福至心灵`)
- Analyzes text summaries, subjects, tags, and mistake categories from recent notes and mistake entries (no raw images sent, saving tokens) to surface recurring pitfalls, cross-chapter connections, and study priorities, with direct jump-back links.
- Includes offline demo data when no API key is configured.

### 5. Pluggable Cloud Sync (BYOS) & Full `.zip` Backup
- Now ships **4 built-in cloud sync adapters**, all sharing the same ZIP backup format interoperable with offline backups:
  - **Google Drive** (official API, OAuth 2.0 PKCE with minimal `drive.file` scope)
  - **Generic WebDAV** (works with Jianguoyun, Synology/UGREEN NAS, Nextcloud, and compatible servers)
  - **Microsoft OneDrive** (OAuth 2.0 PKCE, zero `client_secret`, scoped to AppFolder only)
  - **S3-Compatible Object Storage** (pure TypeScript + Web Crypto SigV4 for Alibaba Cloud OSS / Tencent Cloud COS / Cloudflare R2 / MinIO / custom S3)
- Smart merge using `updatedAt` and `deletedAt` tombstones. Large source document binaries are optional (disabled by default); missing originals show a friendly placeholder with one-click local re-linking.
- **Local Scheduled Snapshots & Version History (v1.2.3)**: Separates lightweight metadata (`localSnapshots`) from large ZIP blobs (`localSnapshotPayloads`) in IndexedDB. Auto-snapshots default to ON (daily idle or before each cloud restore), retain up to 7 auto/pre-restore snapshots while protecting manual snapshots, and expose create/export/delete/restore in **More → Storage and data** with a mandatory `pre-restore` rollback point and double confirmation before restoring.
- **`.folio-pack` Unified Ecosystem Packs (v1.2.3)**: ZIP-based `.folio-pack` archive (`manifest.json` + `assets/`) and isolated `packAssets` library accessible from **More → Storage and data**, the annotation toolbar, and template/cover pickers, supporting `skip` and `keep_both` (auto-rename) conflict handling. Imports enforce raw ZIP32 traversal/symlink preflight checks, size/decompression caps (32 MiB zip / 64 MiB uncompressed / 8 MiB per asset), magic-byte dimension/decode checks, and strict allow-listed SVG rewriting/sanitization; exports never include notes, mistakes, or credentials.
- Offline full `.zip` backup and restore powered by `jszip`. Restoring/overwriting **never wipes local API keys or cloud credentials**.

### 6. Themes, i18n & Multi-Device Polish
- **Light / Dark / System** themes with zero cold-start flash. Dark mode leaves PDFs, document pages, ink colors, and overview card export palettes untouched.
- **5 Languages**: `zh-CN`, `zh-TW`, `en`, `fr`, `ru`.
- **Route Keep-Alive**: Switching tabs preserves drafts, active streaming answers, canvas state, and scroll positions.
- **Adaptive Layouts**: Pinned 6-slot Liquid Glass bottom dock on phones (adjustable opacity and blur), centered reading flow on tablet portrait, dual-column workspace with a collapsible sidebar on tablet landscape / desktop, native `WindowInsetsCompat` adaptation for gesture vs. 3-button navigation, plus ongoing iPhone/iPad adaptation and PWA offline caching.
- **Legacy WebView Compatibility**: Targets `Chrome 70+` / `Android System WebView 70+` with the legacy `pdfjs-dist` build, startup polyfills, and an ES5 fallback error panel.
- **v1.2.0 Highlights**
  - **Windows / macOS Electron Desktop**: Default 1280×800 widescreen window with single-instance lock, external links opened in the system browser, read-only `folio://app/index.html` protocol and persistent local IndexedDB; minimal secure bridge (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, exposing `window.folioDesktop` only in the main frame) and main-process native network channel `folio:net-request` (used by S3 direct requests and small read-only OneDrive fallback reads to bypass CORS).
  - **Microsoft OneDrive BYOS Sync**: Pure client-side OAuth 2.0 + PKCE (S256) with zero `client_secret`, minimal `Files.ReadWrite.AppFolder offline_access` scope (`folio-backup-latest.zip` inside AppFolder), automatic token refresh with cross-tab lock isolation, manual callback URL / authorization code paste fallback in restricted WebViews, and double-confirmed merge restore.
  - **S3-Compatible Object Storage BYOS Sync**: Lightweight pure TypeScript + Web Crypto AWS Signature V4 (no `@aws-sdk/client-s3`), 5 built-in presets, automatic native desktop transport bypassing CORS, friendly XML error code mapping, and double-confirmed restore.

---

## 🔌 Setup Guide: Hot-Pluggable AI Models & Cloud Sync

Folio runs on a **BYOK (Bring Your Own Key)** and **BYOS (Bring Your Own Storage)** model with no centralized backend.

### A. AI Model Setup (BYOK Multi-Slot)

Navigate to **More → API Settings** (`更多 → API 接入`). Four independent OpenAI-compatible slots and seven built-in presets are provided:

| Slot | Features Served | Endpoint & Required Capability | Example Models |
| :--- | :--- | :--- | :--- |
| **Vision Solver** (`vision`) | Problem Solver & PDF AI crop (with SSE streaming) | `POST {baseUrl}/chat/completions`<br />**Must support multimodal Vision input** (`image_url`) | `google/gemini-2.5-flash`, `openai/gpt-4o-mini`, `Qwen/Qwen2.5-VL-72B-Instruct` |
| **Deep Review** (`review`) | Mistake analysis & variant drills, Voice structuring & Overview Cards, Insights (`福至心灵`) | `POST {baseUrl}/chat/completions`<br />Text reasoning & summarization (text tasks auto-pick `review → vision → fallback`) | `deepseek-reasoner`, `deepseek-chat`, `kimi-k2-0905-preview` |
| **Audio Transcription** (`transcribe`) | Voice Notes (local audio import & live recording) | `POST {baseUrl}/audio/transcriptions`<br />`multipart/form-data` audio endpoint (≤ 25 MB recommended; `.mp3/.m4a/.wav/.ogg/.webm/.flac/.mp4/.aac`) | `FunAudioLLM/SenseVoiceSmall`, `gpt-4o-mini-transcribe` |
| **Fallback** (`fallback`) | One-click failover when a primary slot hits billing/rate limits, plus text fallback | `POST {baseUrl}/chat/completions`<br />Reliable general chat model | `kimi-k2-0905-preview`, `deepseek-chat`, `openai/gpt-4o-mini` |

> **Compatible Providers**: Built-in presets cover **DeepSeek**, **Kimi China / Global (Moonshot)**, **SiliconFlow China / Global**, **OpenRouter**, and **Custom (OpenAI-compatible)**. With **Custom**, you can connect **OpenAI**, **Gemini's OpenAI-compatible endpoint**, **Qwen (DashScope)**, **Zhipu BigModel**, or local **Ollama / vLLM** servers.
>
> **Model ID Tip**: Direct official APIs (e.g., DeepSeek, Zhipu BigModel) usually take bare model IDs without a vendor prefix; aggregator platforms (e.g., OpenRouter, SiliconFlow) use prefixed IDs such as `Qwen/Qwen2.5-VL-72B-Instruct`.

<details>
<summary><b>Step-by-Step: Configure & Test an API Slot in 4 Steps</b></summary>

1. Open **More → API Settings** and select one of the four slot cards.
2. Pick a **provider preset** (auto-fills Base URL, billing URL, and balance mode), or choose **Custom** and fill in:
   - **Base URL**: e.g., `https://api.openai.com/v1` (audio transcription handles trailing `/` and optional `/v1` automatically).
   - **API Key**: paste your own key (masked by default).
   - **Model ID**: type any model name or click one of the quick examples below the field.
   - **Billing URL** *(optional)*: used as the quick top-up link inside quota warning dialogs.
3. Click **Save → Test Connection**. Chat/vision slots probe the endpoint and surface real upstream `error.message / error.code` details on failure; the transcription slot offers a **1-second silent WAV live probe** (`HTTP 200` with empty text counts as connected).
4. Configure **active balance checking** (DeepSeek `GET /user/balance`, Kimi `GET /v1/users/me/balance`) or **local cycle estimation** (warns at 80% budget) in the panel below.

</details>

<p align="center">
  <img src="./docs/screenshots/api-config.png" alt="Folio API settings UI with sanitized demo placeholders" width="740" /><br />
  <sub>API Settings UI (sanitized demo placeholders; keys stay masked and local-only)</sub>
</p>

- **Privacy & Security**: Zero hardcoded keys in the repository. All API keys live strictly in local IndexedDB (`slotConfigs`) and are stripped from `.zip` backups and cloud sync bundles. On Android, requests flow through the custom `NativeHttp` (OkHttp 4) plugin, bypassing browser CORS restrictions.
- **Three-Tier Billing Guard**: Active API balance checks + local 80% budget alerts + zero-retry interception on HTTP `402 / 429` and billing-related `400` responses, with one-click failover to the Fallback slot.

---

### B. Cloud Sync Setup (BYOS Pluggable Storage)

Navigate to **More → Cloud Sync** (`更多 → 云端接入`). Folio now ships **4 built-in cloud sync adapters**: WebDAV and Google Drive use `folio-sync-v2.zip`, while Microsoft OneDrive and S3-compatible storage use `folio-backup-latest.zip` — all sharing the same ZIP backup schema compatible with offline backups.

<details>
<summary><b>Option 1: Generic WebDAV (Jianguoyun, Synology / UGREEN NAS, Nextcloud)</b></summary>

Example parameters for **Jianguoyun** (`坚果云`) or any standard WebDAV server:

| Field | Jianguoyun Example | Notes |
| :--- | :--- | :--- |
| **Server URL** | `https://dav.jianguoyun.com/dav/` | Must start with `https://` or `http://` |
| **Remote Folder Path** | `/Folio/` | Checked hierarchically via `PROPFIND` and auto-created via `MKCOL` if missing |
| **Username** | Your account email / NAS user | Standard WebDAV Basic Auth username |
| **App Password** | Dedicated third-party app password | Generate an independent **app password** in security settings — **do not** use your main login password. Stored encrypted with a non-extractable AES-GCM key in a dedicated vault DB (or session memory only where Web Crypto/IndexedDB is unavailable) |

- Uses standard `PROPFIND` (Depth 0), `MKCOL`, `PUT`, and `GET` calls without hardcoding private vendor APIs.
- Click **Save Local Config → Test Connection** after filling the fields.
- **Transport & CORS Note**: On **Electron desktop**, requests route through `window.folioDesktop.netRequest` to bypass CORS; on **Android APK**, traffic routes through `NativeHttp`; on **Web**, direct requests may be blocked by CORS — use desktop/Android or the offline `.zip` backup on the same page instead.

</details>

<details>
<summary><b>Option 2: Google Drive (Official API · OAuth 2.0 PKCE)</b></summary>

No private client secrets are shipped in Folio. Create your own OAuth client in [Google Cloud Console](https://console.cloud.google.com/):

1. Create a project, enable the **Google Drive API**, and configure the OAuth consent screen.
2. **Minimal Scope**: Folio only requests `https://www.googleapis.com/auth/drive.file`, meaning it can **only read and write the folder/sync file created by Folio itself** — never any other private files on your Drive.
3. Fill in the form fields:
   - **Google OAuth Client ID** *(required)*
   - **Client Secret** *(optional, local-only)*: only needed if a Web/Desktop OAuth client requires it during token exchange; **not needed on Android pure PKCE**.
   - **Sync Folder Name**: defaults to `Folio_Sync`.
4. **Platform Notes**:
   - **Web**: requires a secure context (`https://`, `http://localhost`, or `http://127.0.0.1`) for Web Crypto PKCE.
   - **Android APK**: create an **Android-type** OAuth Client ID with package name `com.latescent.folio`, your signing SHA-1 fingerprint, and *Enable custom URI scheme* enabled. Sign-in opens in Chrome Custom Tabs and returns via `com.latescent.folio://oauth/callback`.
5. **7-Day Expiry Tip**: While a Google Cloud project stays in **Testing** mode, authorizations expire every 7 days; switching a personal project to **Production** avoids weekly re-login.

</details>

<details>
<summary><b>Option 3: Microsoft OneDrive (OAuth 2.0 PKCE · AppFolder)</b></summary>

Uses pure client-side OAuth 2.0 Authorization Code + **PKCE (S256)** with **no `client_secret`**. Requests only the minimal `Files.ReadWrite.AppFolder offline_access` scope, storing `folio-backup-latest.zip` strictly inside the app folder (`Apps/Folio/`).

**Microsoft Entra ID Setup:**

1. Register a new public client application in Microsoft Entra ID (no client secret needed).
2. Under **Authentication**, add a **Single-page application (SPA)** platform and register the **Redirect URI** shown in Folio:
   - Web: your current app URL (e.g., `https://latescent-tan.github.io/folio/`).
   - Desktop / Native: `http://localhost/folio-onedrive` (packaged desktop apps listen on a random loopback port; Entra ID ignores the port for `localhost`).
3. Paste the **Application (client) ID** into **More → Cloud Sync → Microsoft OneDrive** and click **Connect OneDrive**.
4. Tokens refresh silently with cross-tab lock isolation. In restricted WebViews where automatic redirect is unavailable, paste the full **callback URL or authorization code** manually to finish connecting. Restore always asks for confirmation and lets you resolve document conflicts item by item.

</details>

<details>
<summary><b>Option 4: S3-Compatible Object Storage (Web Crypto SigV4 · No <code>@aws-sdk/client-s3</code>)</b></summary>

Implements lightweight **AWS Signature V4** signing in pure TypeScript + Web Crypto API without pulling in `@aws-sdk/client-s3`. Stores backups at `{prefix}folio-backup-latest.zip` (default prefix: `folio/`).

| Provider Preset | Endpoint Example | Default Region | `forcePathStyle` |
| :--- | :--- | :--- | :--- |
| **Alibaba Cloud OSS** | `https://oss-cn-hangzhou.aliyuncs.com` | `oss-cn-hangzhou` | `false` |
| **Tencent Cloud COS** | `https://cos.ap-guangzhou.myqcloud.com` | `ap-guangzhou` | `false` |
| **Cloudflare R2** | `https://<account_id>.r2.cloudflarestorage.com` | `auto` | `false` |
| **MinIO / Self-Hosted** | `https://minio.example.com:9000` | `us-east-1` | `true` |
| **Custom S3 / AWS** | `https://s3.us-east-1.amazonaws.com` | `us-east-1` | `false` (toggleable) |

- **Electron Desktop**: Automatically routes requests through `window.folioDesktop.netRequest` to bypass CORS. Maximum single ZIP size over the native bridge is **64 MiB** (disable "Include original document files" or use offline ZIP backup if larger).
- **Web / Android CORS Checklist**: If browser/WebView requests are blocked, configure your bucket CORS policy to allow:
  - AllowedOrigins: your current app origin (e.g., `https://latescent-tan.github.io`)
  - AllowedMethods: `GET`, `PUT`, `HEAD`
  - AllowedHeaders: `Authorization`, `x-amz-*`, `Content-Type`

</details>

<p align="center">
  <img src="./docs/screenshots/cloud-sync.png" alt="Folio cloud sync UI showing S3-compatible presets and Microsoft OneDrive PKCE card" width="740" /><br />
  <sub>Cloud Sync UI (S3-compatible object storage presets and Microsoft OneDrive PKCE card in empty placeholder state — zero real credentials)</sub>
</p>

- **Payload & Large-File Control**: Sync covers mistakes, notes, vector annotations, notebooks, voice transcripts, overview cards, and insights — **strictly excluding API keys, passwords, and tokens**. The **Sync original document files** toggle is **OFF by default** (warns above 50 MB). Opening a synced document whose original PDF/Office binary is absent shows a friendly placeholder with a one-click **re-link local original file** button.
- **Conflict Safety & Offline Alternative**: Provides double-confirmed sync/merge/overwrite actions using `updatedAt` timestamps and `deletedAt` tombstones to prevent deleted entries from resurrecting. **Overwrite Local never wipes local API keys or cloud credentials.** Users without cloud storage can rely on the built-in **offline `.zip` full backup & restore** on the same screen.

---

## Design Principles & Privacy

- **Local-First**: All mistakes, notes, annotations, voice transcripts, and overview cards live locally in IndexedDB (Dexie).
- **Zero Hardcoded Secrets & Credential Stripping**: No API keys, OAuth secrets, cloud passwords, or S3 keys exist in the repository or build artifacts. Credentials remain strictly local (API keys in `slotConfigs`, WebDAV / Google Drive / S3 configs in `LOCAL_ONLY_SETTING_KEYS`, and OneDrive tokens isolated in `localStorage` under `folio.onedrive.session.v1`). Default `.zip` / `.json` exports and cloud uploads automatically exclude all credentials; restoring never wipes local credentials.
- **Offline Resilience**: Expired tokens, network outages, or sync errors never block local offline reading, note editing, or ink annotation.
- **Intentional Boundaries**:
  - Preserves your authentic handwriting — **no handwriting beautification or font replacement**.
  - **No `tldraw`**, **no multi-hundred-MB LibreOffice WASM**, and **no `@aws-sdk/client-s3`**.
  - Clean, permissive open-source dependency stack.

---

## Roadmap

- **v1.1.0 (Released)**: Base macOS desktop app (Electron `.dmg`), iPhone / iPad viewport & safe-area adaptation, PWA offline reading cache, and Liquid Glass bottom navigation bar with adjustable opacity/blur intensity
- **v1.2.0** — Windows x64 installer, dual-architecture macOS builds, Microsoft OneDrive and S3-compatible sync.
- **v1.2.1 (Merged)** — Annotation keyboard shortcuts (input/IME guarded + `?`/`F1` help modal), stylus pressure curves & barrel button persistence, zero-rerender DOM `ref` hover cursor, pointer-centered zoom, and middle-button drag pan.
- **v1.2.2 (Merged)** — Chunked loading for large PDFs (>4 MiB), continuous virtualized reading with off-screen canvas release, prioritized render queue, virtualized thumbnail sidebar with two-tier LRU cache (500 cap), and **More → Storage and data** cache controls.
- **v1.2.3 (Current source)** — Hardened WebDAV sync (AES-GCM encrypted credential vault + Electron native channel), local scheduled & pre-restore snapshots (isolated payload store), and `.folio-pack` ecosystem packs (ZIP32 traversal preflight + SVG sanitization). Official installers are published on GitHub Releases.
- **v1.3.0 (Planned)**: Journaling & annotation core tools upgrade — tape tool, sticky notes, virtual ruler, selective eraser & clear-by-type, plus dotted, Cornell, weekly, and monthly vector paper templates

---

## Project Structure

```text
folio/
├── .github/workflows/       # GitHub Pages deployment & macOS DMG build workflows
├── android/                 # Capacitor 7 Android native project & NativeHttp plugin
├── build/                   # Desktop icons (icon.ico / icon.icns) & PWA / SW build helpers
├── docs/screenshots/        # README screenshots & demo GIF
├── electron/                # Electron main process, preload, network bridge & desktop tests
├── public/                  # Static assets, offline pdfjs bundle & candidate version.json
└── src/
    ├── config/              # Build-time version injection & open-source license list
    ├── db/                  # Dexie (IndexedDB) schema & types
    ├── features/
    │   ├── snap-solve/      # AI Problem Solver
    │   ├── pdf-studio/      # Multi-format Document Studio, shortcuts/stylus & thumbnail cache
    │   ├── insights/        # Cross-note Insights
    │   ├── voice-studio/    # Voice notes & transcription
    │   ├── overview-card/   # Editable Overview Cards
    │   ├── packs/           # .folio-pack ecosystem pack manager modal
    │   ├── vault/           # Mistakes & Notes Vault, offline ZIP backup
    │   ├── sync/            # BYOS Cloud Sync (Google Drive / WebDAV / OneDrive / S3)
    │   ├── settings/        # BYOK multi-slot API settings & billing guard
    │   └── more/            # Theme, Liquid Glass, language, storage/snapshots & about page
    ├── i18n/                # 5-language dictionaries & alignment tests
    ├── platform/            # Cross-platform transport, export & legacy WebView compat
    ├── services/            # Backup, sync adapters, snapshots, packs & privacy filters
    └── types/               # Shared contracts (incl. folioDesktop.d.ts)
```

---

## Quick Start

### Prerequisites
- Node.js 18+ (Node.js 24 recommended for desktop builds to match macOS CI)
- `pnpm` 8+ (`pnpm` 10+ recommended for desktop builds)

### Local Development & Testing

```bash
# Install dependencies
pnpm install

# Start development server
pnpm dev

# Run type checking and unit tests
pnpm exec tsc --noEmit
pnpm test

# Build for production
pnpm build

# Verify GitHub Pages subpath build (macOS / Linux)
VITE_BASE=/folio/ pnpm build
# Windows PowerShell
$env:VITE_BASE='/folio/'; pnpm build; Remove-Item Env:VITE_BASE

# Preview the production build locally and test offline mode
pnpm preview
```

To deploy the web app, serve the complete contents of `dist/` over HTTPS and keep the folder structure intact. The existing [GitHub Pages workflow](.github/workflows/deploy-pages.yml) builds for the repository subpath after a push to `main`. Offline caching runs in production builds and can be tested on localhost. Back up your data before clearing browser storage.

### Building Electron Desktop Apps (Windows / macOS)

```bash
# Compile Electron main & preload scripts only (outputs to electron/app/out/)
pnpm desktop:compile

# Run Electron desktop dev window with Vite HMR
pnpm desktop:dev

# Build Windows x64 NSIS installer → dist-electron/
pnpm desktop:build

# Build macOS arm64 & x64 DMGs → dist-electron/
pnpm desktop:build:mac
```

See [electron/README.md](./electron/README.md) for desktop development, verification, and IPC security details, and [electron/First-launch.md](./electron/First-launch.md) for macOS ad-hoc first-launch instructions.

### Building the Android APK (Optional)

Requires JDK 21 and Android SDK (`JAVA_HOME` and `ANDROID_HOME` configured):

```bash
# Build web assets and sync into Android project
pnpm build
pnpm exec cap sync android

# Build release APK inside android/ (provide your own signing config first)
cd android
./gradlew assembleRelease
```

> **Signing & Artifact Security Note**: `android/signing/`, `*.jks`, `*.keystore`, `keystore.properties`, `*.apk`, `*.aab`, `*.exe`, `*.dmg`, and `*.blockmap` are all ignored in `.gitignore`. Keep your signing keystore backed up privately and **never commit it to a public repository**.

---

## License & Credits

Released under the [MIT License](./LICENSE). See [OPEN_SOURCE_LICENSES.md](./OPEN_SOURCE_LICENSES.md) for the audited list of core production dependencies and their licenses.

- UI & Build: React 18, Vite 6, TypeScript, Tailwind CSS v4
- Runtime & Networking: Capacitor 7, Electron, OkHttp 4
- Storage & Rendering: Dexie, pdfjs-dist, pdf-lib, perfect-freehand, KaTeX, ExcelJS, docx-preview, pptx-preview, foliate-js, jszip, DOMPurify, html-to-image

---

## Contributors & AI Collaboration

Folio is an open-source study tool conceived and directed by an individual developer and deeply built with AI-assisted coding. Feedback, issues, and contributions from fellow tinkerers are warmly welcome.

| Role | Responsibilities |
| :--- | :--- |
| **[@Latescent-Tan](https://github.com/Latescent-Tan)**<br /><sub>Creator & Product Lead</sub> | Product vision and requirements definition, Material 3 visual and UX direction, end-to-end real-device testing on phones and tablets, pinpointing core UX bugs (triangle recognition, precise eraser deformation, gesture/3-button navigation adaptation, legacy WebView compatibility, etc.), and release sign-off. |
| **Antigravity**<br /><sub>AI Coding & Engineering</sub> | Full-stack implementation, low-level ink rendering and geometric algorithms, automated testing, APK build packaging, and repository documentation. |
| **Gemini**<br /><sub>AI Architecture & Technical Advisor</sub> | Product architecture advice, interaction and copy refinement, root-cause debugging analysis, and open-source release planning. |
| **GPT**<br /><sub>Web development and testing</sub> | Adapted the web app for iPhone and iPad, implemented offline caching and Liquid Glass, and tested in WebKit and Chromium. |

---

## Author

- **Author**: 篆冷香迟 (Latescent.Tan)
- **Affiliation**: School of Materials Science and Engineering, Nanjing Institute of Technology (NJIT-MSE)
- **GitHub**: [@Latescent-Tan](https://github.com/Latescent-Tan)
- **Repository**: [https://github.com/Latescent-Tan/folio](https://github.com/Latescent-Tan/folio)
