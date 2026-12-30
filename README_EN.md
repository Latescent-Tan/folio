[简体中文](./README.md) | English

# Folio

**Your quiet space to annotate and connect.**

Folio is a local-first, BYOK (Bring Your Own Key) and BYOS (Bring Your Own Storage) cross-platform paperless study and annotation workspace. It brings together AI problem solving, multi-format document ink annotation, voice notes with editable overview cards, cross-note insights, and pluggable cloud sync.

<p>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-0B57D0?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Version-v1.1.0-0B57D0?style=flat-square" alt="Version: v1.1.0" />
  <img src="https://img.shields.io/badge/Platform-Web%20%7C%20iOS%20%26%20iPadOS%20PWA%20%7C%20Android%20%7C%20macOS-34A853?style=flat-square" alt="Platform: Web | iOS &amp; iPadOS PWA | Android | macOS" />
  <img src="https://img.shields.io/badge/Built%20with-Antigravity%2C%20Gemini%20%26%20GPT-6E56CF?style=flat-square" alt="Built with: Antigravity, Gemini &amp; GPT" />
</p>

> **Platforms** · Web, iPhone and iPad via Safari or a Home Screen web app (PWA), Android (Capacitor 7, OkHttp 4, Android System WebView 70+), and macOS (Electron `.dmg`).

### Download & Usage (v1.1.0)

- **Android**: Download the same-signature upgrade package `Folio-v1.1.0-android.apk` from [GitHub Releases](https://github.com/Latescent-Tan/folio/releases).
- **macOS**: Download the `.dmg` installer (Electron-based, standalone with local data persistence) from [GitHub Releases](https://github.com/Latescent-Tan/folio/releases) and drag Folio into **Applications**.
- **Web / iPhone / iPad (PWA)**: Open [https://latescent-tan.github.io/folio/](https://latescent-tan.github.io/folio/) in Safari and choose **Share → Add to Home Screen** for offline use.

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
      <img src="./docs/screenshots/mobile-dark.png" alt="Mobile dark mode: Problem Solver and KaTeX math rendering" width="280" /><br />
      <sub><b>Dark Mode</b> · Problem Solver & KaTeX Rendering</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/mobile-light.png" alt="Mobile light mode: Document Studio Center and unified Hero" width="280" /><br />
      <sub><b>Light Mode</b> · Document Studio & Unified Hero</sub>
    </td>
  </tr>
</table>

### Tablet Landscape Workspace & Vector Ink Palette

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
      <img src="./docs/screenshots/cloud-sync.png" alt="Dark mode: BYOS cloud sync settings (sanitized demo)" width="400" /><br />
      <sub><b>Cloud Sync (Dark)</b> · Google Drive & WebDAV (Demo Placeholders)</sub>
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
- Built around a unified `SyncProvider` interface with two built-in adapters:
  - **Google Drive** (official API, OAuth 2.0 PKCE with minimal `drive.file` scope)
  - **Generic WebDAV** (works with Jianguoyun, Synology/UGREEN NAS, Nextcloud, and compatible servers)
- Smart merge using `updatedAt` and `deletedAt` tombstones. Large source document binaries are optional (disabled by default); missing originals show a friendly placeholder with one-click local re-linking.
- Offline full `.zip` backup and restore powered by `jszip`. Restoring/overwriting **never wipes local API keys or cloud credentials**.

### 6. Themes, i18n & Multi-Device Polish
- **Light / Dark / System** themes with zero cold-start flash. Dark mode leaves PDFs, document pages, ink colors, and overview card export palettes untouched.
- **5 Languages**: `zh-CN`, `zh-TW`, `en`, `fr`, `ru`.
- **Route Keep-Alive**: Switching tabs preserves drafts, active streaming answers, canvas state, and scroll positions.
- **Adaptive Layouts**: Pinned 6-slot bottom bar on phones, centered reading flow on tablet portrait, dual-column workspace with a collapsible sidebar on tablet landscape / desktop, and native `WindowInsetsCompat` adaptation for gesture vs. 3-button navigation.
- **Legacy WebView Compatibility**: Targets `Chrome 70+` / `Android System WebView 70+` with the legacy `pdfjs-dist` build, startup polyfills, and an ES5 fallback error panel.
- **What's New in v1.1.0**:
  - **macOS Desktop Support (Electron)**: `.dmg` installer for standalone execution and local data persistence.
  - **iPhone / iPad Adaptation**: Refined iOS / iPadOS viewport layout, safe-area handling, and touch interactions.
  - **Offline Reading (PWA)**: Web offline caching and downloadable offline document components.
  - **Liquid Glass Dock**: Redesigned Liquid Glass bottom navigation bar with adjustable opacity and blur intensity.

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

Navigate to **More → Cloud Sync** (`更多 → 云端接入`). Powered by a pluggable `SyncProvider` interface, sync uses the standard `folio-sync-v2.zip` bundle format (100% compatible with offline backups) with two built-in adapters:

<details>
<summary><b>Option 1: Generic WebDAV (Jianguoyun, Synology / UGREEN NAS, Nextcloud)</b></summary>

Example parameters for **Jianguoyun** (`坚果云`) or any standard WebDAV server:

| Field | Jianguoyun Example | Notes |
| :--- | :--- | :--- |
| **Server URL** | `https://dav.jianguoyun.com/dav/` | Must start with `https://` or `http://` |
| **Remote Folder Path** | `/Folio` | Auto-created via `MKCOL` if missing |
| **Username** | Your account email / NAS user | Standard WebDAV Basic Auth username |
| **App Password** | Dedicated third-party app password | Generate an independent **app password** in security settings — **do not** use your main login password |

- Uses standard `PROPFIND` (Depth 0), `MKCOL`, `PUT`, and `GET` calls without hardcoding private vendor APIs.
- Click **Save Local Config → Test Connection** after filling the fields.
- **CORS Note**: Desktop browsers may block direct WebDAV requests due to CORS policies. Installing the **Android APK** routes traffic through `NativeHttp` to connect directly; in web preview mode, you can use the offline `.zip` backup right on the same page.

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

<p align="center">
  <img src="./docs/screenshots/cloud-sync.png" alt="Folio cloud sync UI with sanitized demo placeholders" width="740" /><br />
  <sub>Cloud Sync UI (Google Drive & Generic WebDAV adapters with sanitized demo placeholders)</sub>
</p>

- **Payload & Large-File Control**: Sync covers mistakes, notes, vector annotations, notebooks, voice transcripts, overview cards, and insights — **strictly excluding API keys, passwords, and tokens**. The **Sync original document files** toggle is **OFF by default** (warns above 50 MB). Opening a synced document whose original PDF/Office binary is absent shows a friendly placeholder with a one-click **re-link local original file** button.
- **Conflict Safety & Offline Alternative**: Provides four double-confirmed actions (Smart Merge Upload / Overwrite Remote / Smart Merge Pull / Overwrite Local) using `updatedAt` timestamps and `deletedAt` tombstones to prevent deleted entries from resurrecting. **Overwrite Local never wipes local API keys or cloud credentials.** Users without cloud storage can rely on the built-in **offline `.zip` full backup & restore** on the same screen. Extension slots are reserved for **OneDrive** and **S3-compatible storage (OSS / COS / R2)**.

---

## Design Principles & Privacy

- **Local-First**: All mistakes, notes, annotations, voice transcripts, and overview cards live locally in IndexedDB (Dexie).
- **Zero Hardcoded Secrets**: No API keys, OAuth secrets, or cloud passwords exist in the repository or build artifacts. Cloud sync and backups exclude all credentials by default.
- **Intentional Boundaries**:
  - Preserves your authentic handwriting — **no handwriting beautification or font replacement**.
  - **No `tldraw`** and **no multi-hundred-MB LibreOffice WASM**.
  - Clean, permissive open-source dependency stack.

---

## Roadmap

- **v1.1.0 (Current Stable)**: macOS desktop app (Electron `.dmg`), iPhone / iPad viewport & safe-area adaptation, PWA offline reading cache, and Liquid Glass bottom navigation bar with adjustable opacity/blur intensity
- **v1.2.0 (Planned)**: Windows desktop release (packaged with **Electron** into an `.exe` installer, with native direct networking bypassing CORS and a widescreen experience), BYOS cloud sync expansion (official support for **Microsoft OneDrive** and **S3-compatible object storage**: Alibaba Cloud OSS / Tencent Cloud COS / Cloudflare R2 / MinIO), and cross-platform startup auto-update check (`version.json` static source first with GitHub Releases API fallback)
- **v1.3.0 (Planned)**: Journaling & annotation core tools upgrade — tape tool, sticky notes, virtual ruler, selective eraser & clear-by-type, plus dotted, Cornell, weekly, and monthly vector paper templates

---

## Quick Start

### Prerequisites
- Node.js 18+ (LTS recommended)
- `pnpm` 8+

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

# Preview the production build locally and test offline mode
pnpm preview
```

To deploy the web app, serve the complete contents of `dist/` over HTTPS and keep the folder structure intact. The existing [GitHub Pages workflow](.github/workflows/deploy-pages.yml) builds for the repository subpath after a push to `main`. Offline caching runs in production builds and can be tested on localhost. Back up your data before clearing browser storage.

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

> **Signing Security Note**: `android/signing/`, `*.jks`, `*.keystore`, `keystore.properties`, and `*.apk` are all ignored in `.gitignore`. Keep your signing keystore backed up privately and **never commit it to a public repository**.

---

## License & Credits

Released under the [MIT License](./LICENSE). See [OPEN_SOURCE_LICENSES.md](./OPEN_SOURCE_LICENSES.md) for the audited list of core production dependencies and their licenses.

- UI & Build: React 18, Vite 6, TypeScript, Tailwind CSS v4
- Runtime & Networking: Capacitor 7, OkHttp 4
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
