import { defineConfig, transformWithEsbuild, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';
import { folioPwa } from './build/folioPwa';

function readBuildVersionMetadata() {
  const root = process.cwd();
  let pkgVersion = '1.2.3';
  let appVersionName = '1.2.3';
  let appVersionCode = 14;
  let androidMinSdk = 23;

  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')) as { version?: string };
    if (pkg.version) pkgVersion = pkg.version;
  } catch {
    // 忽略读取异常，使用默认值
  }
  try {
    const appGradle = fs.readFileSync(path.join(root, 'android', 'app', 'build.gradle'), 'utf-8');
    const codeMatch = appGradle.match(/versionCode\s+(\d+)/);
    const nameMatch = appGradle.match(/versionName\s+["']([^"']+)["']/);
    if (codeMatch) appVersionCode = Number.parseInt(codeMatch[1], 10);
    if (nameMatch) appVersionName = nameMatch[1];
  } catch {
    // 忽略读取异常，使用默认值
  }
  try {
    const varsGradle = fs.readFileSync(path.join(root, 'android', 'variables.gradle'), 'utf-8');
    const sdkMatch = varsGradle.match(/minSdkVersion\s*=\s*(\d+)/);
    if (sdkMatch) androidMinSdk = Number.parseInt(sdkMatch[1], 10);
  } catch {
    // 忽略读取异常，使用默认值
  }

  return { pkgVersion, appVersionName, appVersionCode, androidMinSdk };
}

const BUILD_META = readBuildVersionMetadata();

/**
 * 注入 PDF.js Legacy Worker 首行的极简 ES2018 Polyfill（覆盖 Chrome 70–118 Worker 独立线程）
 */
const WORKER_POLYFILL_BANNER = `(function(g){
if(typeof g.globalThis==="undefined"){try{Object.defineProperty(g,"globalThis",{value:g,configurable:true,writable:true})}catch(e){}}
if(typeof Object.fromEntries!=="function"){Object.defineProperty(Object,"fromEntries",{value:function(it){var o={};for(var p of it){if(p!=null&&typeof p==="object"){o[String(p[0])]=p[1]}}return o},configurable:true,writable:true})}
if(typeof Object.hasOwn!=="function"){Object.defineProperty(Object,"hasOwn",{value:function(t,k){return Object.prototype.hasOwnProperty.call(Object(t),k)},configurable:true,writable:true})}
if(typeof Array.prototype.at!=="function"){Object.defineProperty(Array.prototype,"at",{value:function(i){var l=this.length,k=Math.trunc(Number(i))||0,p=k<0?l+k:k;return p<0||p>=l?undefined:this[p]},configurable:true,writable:true})}
if(typeof String.prototype.at!=="function"){Object.defineProperty(String.prototype,"at",{value:function(i){var l=this.length,k=Math.trunc(Number(i))||0,p=k<0?l+k:k;return p<0||p>=l?undefined:this.charAt(p)},configurable:true,writable:true})}
if(typeof String.prototype.replaceAll!=="function"){Object.defineProperty(String.prototype,"replaceAll",{value:function(s,r){if(s instanceof RegExp){if(!s.global)throw new TypeError("non-global RegExp");return this.replace(s,r)}var t=String(this),n=String(s);return n===""?r+t.split("").join(r)+r:t.split(n).join(String(r))},configurable:true,writable:true})}
if(typeof Promise.withResolvers!=="function"){Object.defineProperty(Promise,"withResolvers",{value:function(){var resolve,reject,promise=new Promise(function(res,rej){resolve=res;reject=rej});return{promise:promise,resolve:resolve,reject:reject}},configurable:true,writable:true})}
if(typeof g.structuredClone!=="function"){g.structuredClone=function(v){function c(x,m){if(x===null||typeof x!=="object")return x;if(m.has(x))return m.get(x);if(x instanceof Date)return new Date(x.getTime());if(x instanceof RegExp)return new RegExp(x.source,x.flags);if(x instanceof ArrayBuffer)return x.slice(0);if(ArrayBuffer.isView(x)){var b=x.buffer.slice(x.byteOffset,x.byteOffset+x.byteLength);return x instanceof DataView?new DataView(b):new x.constructor(b)}if(Array.isArray(x)){var a=[];m.set(x,a);for(var i=0;i<x.length;i++)a[i]=c(x[i],m);return a}if(x instanceof Map){var mp=new Map();m.set(x,mp);x.forEach(function(vv,kk){mp.set(c(kk,m),c(vv,m))});return mp}if(x instanceof Set){var st=new Set();m.set(x,st);x.forEach(function(vv){st.add(c(vv,m))});return st}var o={};m.set(x,o);var ks=Object.keys(x);for(var j=0;j<ks.length;j++){o[ks[j]]=c(x[ks[j]],m)}return o}return c(v,new WeakMap())}}
})(typeof self!=="undefined"?self:this);\n`;

/**
 * 【PWA 预缓存排除清单】
 * 大体积按需懒加载模块与离线 pdfjs 资源绝不纳入首屏 precache：
 */
export const PWA_EXCLUDE_PRECACHE_PATTERNS: RegExp[] = [/lazy-doc-/, /pdfjs\//];

/**
 * 复制 pdfjs-dist 离线 cmaps / standard_fonts，并把 legacy worker 经 esbuild 转译到 chrome70 兼容语法 + 注入 polyfill。
 */
function copyPdfjsAssetsPlugin(): Plugin {
  const copyDirIfMissing = (src: string, dest: string) => {
    if (!fs.existsSync(src)) return;
    if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) return;
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(src, dest, { recursive: true });
  };

  return {
    name: 'copy-pdfjs-assets',
    async buildStart() {
      const root = process.cwd();
      const base = path.join(root, 'node_modules', 'pdfjs-dist');
      const target = path.join(root, 'public', 'pdfjs');
      copyDirIfMissing(path.join(base, 'cmaps'), path.join(target, 'cmaps'));
      copyDirIfMissing(
        path.join(base, 'standard_fonts'),
        path.join(target, 'standard_fonts'),
      );

      // 将官方 legacy worker 彻底转译为 es2018 / chrome70（消除 #private、?.、??、static{}）
      const workerSrc = path.join(base, 'legacy', 'build', 'pdf.worker.min.mjs');
      const workerDest = path.join(target, 'pdf.worker.compat.mjs');
      if (fs.existsSync(workerSrc)) {
        fs.mkdirSync(target, { recursive: true });
        const raw = fs.readFileSync(workerSrc, 'utf-8');
        const transformed = await transformWithEsbuild(raw, 'pdf.worker.mjs', {
          target: ['es2018', 'chrome70'],
          format: 'esm',
          minify: true,
        });
        fs.writeFileSync(workerDest, WORKER_POLYFILL_BANNER + transformed.code, 'utf-8');
      }
    },
  };
}

/**
 * 安全查找并展开指定 CSS at-rule（例如 @layer properties{...} 或 @supports (...)），保留内部级联顺序。
 */
function unwrapAtRuleBlocks(css: string, rulePrefixRegex: RegExp): string {
  let out = css;
  let guard = 0;
  while (guard < 40) {
    guard += 1;
    const match = rulePrefixRegex.exec(out);
    if (!match || match.index === undefined) break;
    const start = match.index;
    const openBrace = start + match[0].length - 1;
    let depth = 0;
    let closeBrace = -1;
    for (let i = openBrace; i < out.length; i += 1) {
      const ch = out[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          closeBrace = i;
          break;
        }
      }
    }
    if (closeBrace === -1) break;
    const inner = out.slice(openBrace + 1, closeBrace);
    out = out.slice(0, start) + inner + out.slice(closeBrace + 1);
  }
  return out;
}

/**
 * 将选择器里的 :where(a,b) 安全展开为普通选择器（解决 Chrome 70–87 不识别 :where()）。
 */
function unwrapWherePseudo(css: string): string {
  let out = css;
  let guard = 0;
  while (guard < 80) {
    guard += 1;
    const idx = out.indexOf(':where(');
    if (idx === -1) break;
    let depth = 0;
    let end = -1;
    for (let i = idx + 6; i < out.length; i += 1) {
      if (out[i] === '(') depth += 1;
      else if (out[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) break;
    const inner = out.slice(idx + 7, end);
    out = out.slice(0, idx) + inner + out.slice(end + 1);
  }
  return out;
}

/**
 * 老安卓 WebView 70–118 CSS 向下兼容后处理插件：
 * 1. 移除 @layer 声明语句并展开 @layer { ... } 块（避免 Chrome 70–98 丢弃整个 Tailwind v4 样式表）
 * 2. 展开 Tailwind v4 的 @supports (((-webkit-hyphens:none))...) 块，确保 --tw-* 初始变量在老内核生效
 * 3. 展开 :where(...) 伪类（Chrome 70–87）
 * 4. 展开 inset / inset-inline / inset-block 逻辑简写（Chrome 70–86）
 * 5. 为 100dvh 补齐前置 100vh 回退声明
 */
function legacyWebViewCssCompatPlugin(): Plugin {
  return {
    name: 'legacy-webview-css-compat',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type !== 'asset' || !item.fileName.endsWith('.css')) continue;
        let css = typeof item.source === 'string' ? item.source : item.source.toString();

        // 1. 移除独立 @layer order 声明，如 `@layer theme, base, components, utilities;`
        css = css.replace(/@layer\s+[^{;]+;/g, '');
        // 展开所有 @layer xxx { ... } 块
        css = unwrapAtRuleBlocks(css, /@layer\s+[a-zA-Z0-9_-]+\s*\{/);
        // 2. 展开 Tailwind v4 的 @supports (((-webkit-hyphens:none))...){...} 块
        css = unwrapAtRuleBlocks(
          css,
          /@supports\s*\(\(\(-webkit-hyphens:none\)\)[^\{]*\{/,
        );
        // 3. 展开 :where(...)
        css = unwrapWherePseudo(css);
        // 4. 展开 inset 逻辑简写（先保护 inset-shadow 等非属性）
        css = css.replace(
          /([;{])inset-inline:([^;}]+)/g,
          (_m, pre: string, val: string) => `${pre}left:${val};right:${val}`,
        );
        css = css.replace(
          /([;{])inset-block:([^;}]+)/g,
          (_m, pre: string, val: string) => `${pre}top:${val};bottom:${val}`,
        );
        css = css.replace(
          /([;{])inset:([^;}]+)/g,
          (_m, pre: string, val: string) => `${pre}top:${val};right:${val};bottom:${val};left:${val}`,
        );
        // 5. 为 100dvh 自动补齐 100vh 前置回退（避免老 WebView 高度归零）
        css = css.replace(
          /([;{])(min-height|max-height|height):100dvh(?=([;}]))/g,
          (_m, pre: string, prop: string) => `${pre}${prop}:100vh;${prop}:100dvh`,
        );

        // 移除残留 @property 块（老 WebView 直接忽略，减少体积）
        css = css.replace(/@property\s+--[a-zA-Z0-9_-]+\s*\{[^}]*\}/g, '');

        item.source = css;
      }
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE || './',
  plugins: [
    react(), tailwindcss(), copyPdfjsAssetsPlugin(), legacyWebViewCssCompatPlugin(),
    folioPwa(PWA_EXCLUDE_PRECACHE_PATTERNS),
  ],
  define: {
    __APP_VERSION_NAME__: JSON.stringify(BUILD_META.appVersionName),
    __APP_VERSION_CODE__: JSON.stringify(BUILD_META.appVersionCode),
    __PKG_VERSION__: JSON.stringify(BUILD_META.pkgVersion),
    __ANDROID_MIN_SDK__: JSON.stringify(BUILD_META.androidMinSdk),
  },
  optimizeDeps: {
    esbuildOptions: {
      target: 'chrome70',
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
  build: {
    target: ['es2018', 'chrome70'],
    cssTarget: 'chrome70',
    // On the first visit, a stylesheet can predate the service worker. WebKit
    // may still request its math fonts outside the cache after going offline.
    // Bundle the modern fonts with that stylesheet, keeping legacy fallbacks.
    assetsInlineLimit(file) {
      return /KaTeX_[^/\\]+\.woff2$/i.test(file) ? true : undefined;
    },
    sourcemap: false,
    chunkSizeWarningLimit: 1800,
    rollupOptions: {
      output: {
        // Keep shared helpers (including Vite's preload helper) out of lazy readers.
        onlyExplicitManualChunks: true,
        // 大体积文档解析库全部隔离到 lazy-doc-* 独立分包，严格按需动态加载
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/');
          if (norm.includes('/node_modules/@p10node/office-engine/')) {
            return 'lazy-doc-office-engine';
          }
          if (norm.includes('/node_modules/exceljs/')) {
            return 'lazy-doc-exceljs';
          }
          if (norm.includes('/node_modules/pptx-preview/')) {
            return 'lazy-doc-pptx';
          }
          if (norm.includes('/node_modules/docx-preview/')) {
            return 'lazy-doc-docx';
          }
          if (norm.includes('/node_modules/foliate-js/')) {
            return 'lazy-doc-foliate';
          }
          if (norm.includes('/node_modules/pdfjs-dist/')) {
            return 'lazy-doc-pdfjs';
          }
          if (norm.includes('/node_modules/pdf-lib/')) {
            return 'lazy-doc-pdflib';
          }
          if (norm.includes('/node_modules/html-to-image/')) {
            return 'lazy-doc-capture';
          }
          return undefined;
        },
      },
    },
  },
});
