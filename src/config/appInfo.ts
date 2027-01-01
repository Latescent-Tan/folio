/**
 * 从构建时注入的真实工程元数据生成版本与系统要求信息。
 * 数据来源：package.json、android/app/build.gradle、android/variables.gradle
 */

export function mapSdkToAndroidVersion(sdk: number): string {
  const table: Record<number, string> = {
    21: '5.0',
    22: '5.1',
    23: '6.0',
    24: '7.0',
    25: '7.1',
    26: '8.0',
    27: '8.1',
    28: '9.0',
    29: '10',
    30: '11',
    31: '12',
    32: '12L',
    33: '13',
    34: '14',
    35: '15',
  };
  return table[sdk] ?? `API ${sdk}`;
}

const rawVersionName =
  typeof __APP_VERSION_NAME__ !== 'undefined' ? __APP_VERSION_NAME__ : '1.2.3';
const rawVersionCode =
  typeof __APP_VERSION_CODE__ !== 'undefined' ? __APP_VERSION_CODE__ : 14;
const rawPkgVersion =
  typeof __PKG_VERSION__ !== 'undefined' ? __PKG_VERSION__ : '1.2.3';
const rawMinSdk =
  typeof __ANDROID_MIN_SDK__ !== 'undefined' ? __ANDROID_MIN_SDK__ : 23;

export const APP_BUILD_INFO = {
  versionName: rawVersionName,
  versionCode: rawVersionCode,
  pkgVersion: rawPkgVersion,
  androidMinSdk: rawMinSdk,
  androidMinVersion: mapSdkToAndroidVersion(rawMinSdk),
  recommendedWebView: 'Android System WebView 80+',
} as const;

export interface OpenSourceLicenseEntry {
  name: string;
  version: string;
  license: string;
  role: string;
}

/**
 * 与根目录 OPEN_SOURCE_LICENSES.md 同步的核心开源依赖清单（宽松商用友好协议）
 */
export const CORE_OPEN_SOURCE_LICENSES: OpenSourceLicenseEntry[] = [
  { name: 'react / react-dom', version: '18.3.1', license: 'MIT', role: 'UI Framework' },
  { name: 'vite', version: '6.x', license: 'MIT', role: 'Build & Bundler' },
  { name: '@capacitor/core & android', version: '7.6.11', license: 'MIT', role: 'Android Runtime' },
  { name: 'okhttp3', version: '4.12.0', license: 'Apache-2.0', role: 'Native HTTP & SSE' },
  { name: 'dexie', version: '4.4.7', license: 'Apache-2.0', role: 'IndexedDB Storage' },
  { name: 'pdfjs-dist', version: '6.5.438', license: 'Apache-2.0', role: 'PDF Rendering' },
  { name: 'pdf-lib', version: '1.17.1', license: 'MIT', role: 'PDF Export & Notebooks' },
  { name: 'perfect-freehand', version: '1.2.3', license: 'MIT', role: 'Vector Ink Strokes' },
  { name: 'katex', version: '0.16.47', license: 'MIT', role: 'Math Typesetting' },
  { name: 'exceljs', version: '4.4.0', license: 'MIT', role: 'Excel Parsing' },
  { name: 'docx-preview', version: '0.4.1', license: 'Apache-2.0', role: 'Word Preview' },
  { name: 'pptx-preview', version: '1.0.7', license: 'ISC', role: 'PPTX Preview' },
  { name: '@p10node/office-engine', version: '0.23.0', license: 'MIT', role: 'Legacy Office Parser' },
  { name: 'foliate-js', version: '1.0.1', license: 'MIT', role: 'Ebook Reader' },
  { name: 'jszip', version: '3.10.2', license: 'MIT', role: 'ZIP Backup & CBZ' },
  { name: 'dompurify', version: '3.5.2', license: 'Apache-2.0', role: 'HTML XSS Filter' },
  { name: 'html-to-image', version: '2.3.6', license: 'MIT', role: 'Card PNG Export' },
  { name: 'lucide-react', version: '0.475.0', license: 'ISC', role: 'UI Icons' },
];
