import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyCorePolyfills } from '../../polyfills';

describe('老安卓 WebView 70+ 深度兼容层', () => {
  it('applyCorePolyfills 正确补齐 structuredClone（含循环引用/Date/Map/Set/Uint8Array）与基础方法', () => {
    const fakeScope: Record<string, unknown> = {};
    applyCorePolyfills(fakeScope);
    const cloneFn = fakeScope.structuredClone as <T>(v: T) => T;
    expect(typeof cloneFn).toBe('function');

    const original: Record<string, unknown> = {
      num: 42,
      date: new Date('2026-01-01T00:00:00.000Z'),
      map: new Map([['k', { v: 1 }]]),
      set: new Set([1, 2, 3]),
      bytes: new Uint8Array([10, 20, 30]),
    };
    original.self = original;

    const cloned = cloneFn(original);
    expect(cloned).not.toBe(original);
    expect(cloned.num).toBe(42);
    expect(cloned.date).toBeInstanceOf(Date);
    expect((cloned.date as Date).getTime()).toBe((original.date as Date).getTime());
    expect(cloned.bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(cloned.bytes as Uint8Array)).toEqual([10, 20, 30]);
    expect(cloned.self).toBe(cloned);
    expect((cloned.map as Map<string, { v: number }>).get('k')?.v).toBe(1);
    expect((cloned.set as Set<number>).has(2)).toBe(true);
  });

  it('src/main.tsx 第一行必须导入 ./polyfills，且核心全局 API 完备可用', async () => {
    const root = process.cwd();
    const mainTsx = fs.readFileSync(path.join(root, 'src/main.tsx'), 'utf-8');
    const firstNonEmptyLine = mainTsx
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0);
    expect(firstNonEmptyLine).toBe("import './polyfills';");

    const promiseCtor = Promise as unknown as {
      withResolvers: <T>() => {
        promise: Promise<T>;
        resolve: (v: T) => void;
        reject: (r?: unknown) => void;
      };
    };
    expect(typeof promiseCtor.withResolvers).toBe('function');
    const wr = promiseCtor.withResolvers<string>();
    wr.resolve('ok');
    expect(await wr.promise).toBe('ok');

    expect(typeof Object.hasOwn).toBe('function');
    expect(Object.hasOwn({ a: 1 }, 'a')).toBe(true);
    expect(typeof Object.fromEntries).toBe('function');
    expect(Object.fromEntries([['x', 9]])).toEqual({ x: 9 });
    expect([1, 2, 3].at(-1)).toBe(3);
    expect('abc'.at(-1)).toBe('c');
    expect('a-b-c'.replaceAll('-', '_')).toBe('a_b_c');
    expect(URL.canParse('https://example.com')).toBe(true);
    expect(URL.canParse('not a valid url')).toBe(false);
    expect(typeof AbortSignal.timeout).toBe('function');
    expect(typeof crypto.randomUUID).toBe('function');
  });

  it('index.html 中的内联引导脚本严格使用纯 ES5 语法（不含 let/const/=>）', () => {
    const root = process.cwd();
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf-8');
    const inlineScripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
      .filter((m) => !m[0].includes('type="module"'))
      .map((m) => m[1])
      .filter((s) => s.trim().length > 0);

    expect(inlineScripts.length).toBeGreaterThanOrEqual(2);
    for (const code of inlineScripts) {
      expect(code).not.toMatch(/\bconst\s+/);
      expect(code).not.toMatch(/\blet\s+/);
      expect(code).not.toContain('=>');
    }
    expect(html).toContain('Android System WebView');
    expect(html).toContain('no-flex-gap');
    expect(html).toContain('unhandledrejection');
  });

  it('pdfRenderer.ts 已切换为官方 pdfjs-dist legacy 兼容入口与转译 Worker', () => {
    const root = process.cwd();
    const renderer = fs.readFileSync(
      path.join(root, 'src/features/pdf-studio/services/pdfRenderer.ts'),
      'utf-8',
    );
    expect(renderer).toContain("from 'pdfjs-dist/legacy/build/pdf.mjs'");
    expect(renderer).toContain("'/pdfjs/pdf.worker.compat.mjs'");
  });
});
