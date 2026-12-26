[简体中文](./README.md) | English

# Folio

**Your quiet space to annotate and connect.**

Folio is a local-first, BYOK (Bring Your Own Key) and BYOS (Bring Your Own Storage) cross-platform paperless study and annotation workspace. It brings together AI problem solving, multi-format document ink annotation, voice notes with editable overview cards, cross-note insights, and pluggable cloud sync.

> **License**: [MIT License](./LICENSE) · **Platforms**: Web / Android (Capacitor 7 + OkHttp 4, compatible with Android System WebView 70+)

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

---

## Design Principles & Privacy

- **Local-First**: All mistakes, notes, annotations, voice transcripts, and overview cards live locally in IndexedDB (Dexie).
- **Zero Hardcoded Secrets**: No API keys, OAuth secrets, or cloud passwords exist in the repository or build artifacts. Cloud sync and backups exclude all credentials by default.
- **Intentional Boundaries**:
  - Preserves your authentic handwriting — **no handwriting beautification or font replacement**.
  - **No `tldraw`** and **no multi-hundred-MB LibreOffice WASM**.
  - Clean, permissive open-source dependency stack.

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
```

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

## Author

- **Author**: 篆冷香迟 (Latescent.Tan)
- **Affiliation**: School of Materials Science and Engineering, Nanjing Institute of Technology (NJIT-MSE)
- **GitHub**: [@Latescent-Tan](https://github.com/Latescent-Tan)
- **Repository**: [https://github.com/Latescent-Tan/folio](https://github.com/Latescent-Tan/folio)
