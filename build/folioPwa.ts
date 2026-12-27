import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

// Generate a self-contained, scope-relative worker. Only files from this build can
// become cache keys, even when a user has configured a same-origin sync server.
export function folioPwa(exclusions: RegExp[]): Plugin {
  return {
    name: 'folio-pwa',
    apply: 'build',
    enforce: 'post',
    writeBundle(options, bundle) {
      if (!options.dir) return;
      const dir = options.dir;
      const required = new Set(['index.html', 'manifest.webmanifest', 'icon.svg']);
      const visit = (name: string) => {
        if (required.has(name)) return;
        const chunk = bundle[name];
        if (chunk?.type !== 'chunk') return;
        if (exclusions.some(pattern => pattern.test(name))) {
          this.error(`Offline startup depends on a lazy reader: ${name}`);
        }
        required.add(name);
        chunk.imports.forEach(visit);
      };
      const optional = new Set<string>();
      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk' && item.isEntry) visit(item.fileName);
        if (/\.(css|woff2)$/.test(item.fileName)) required.add(item.fileName);
        if (/^assets\/.*\.(js|woff|ttf)$/.test(item.fileName)) optional.add(item.fileName);
      }
      for (const file of fs.readdirSync(path.join(dir, 'icons'))) {
        if (file.endsWith('.png')) required.add('icons/' + file);
      }
      optional.add('pdfjs/pdf.worker.compat.mjs');
      for (const folder of ['pdfjs/cmaps', 'pdfjs/standard_fonts']) {
        for (const file of fs.readdirSync(path.join(dir, folder))) {
          if (/\.(bcmap|pfb|ttf)$/.test(file)) optional.add(folder + '/' + file);
        }
      }
      const shell = [...required].sort();
      const readers = [...optional].filter(file => !required.has(file)).sort();
      const script = fs.readFileSync('build/service-worker.js', 'utf8');
      const hash = createHash('sha256').update(script);
      for (const file of [...shell, ...readers]) {
        hash.update(file).update(fs.readFileSync(path.join(dir, file)));
      }
      const revision = hash.digest('hex').slice(0, 16);
      const config = JSON.stringify({ revision, shell, readers });
      fs.writeFileSync(path.join(dir, 'sw.js'), `const build = ${config};\n${script}`);
    },
  };
}
