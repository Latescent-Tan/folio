/**
 * 老旧 Android WebView（Chrome 70–118）轻量运行时兼容补丁。
 * 必须在 React / Dexie / pdfjs-dist 导入之前（src/main.tsx 第一行）加载，
 * 原生已支持时自动跳过（零运行时损耗）。
 */

export function applyCorePolyfills(scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>): void {
  // 1. globalThis (Chrome 71+)
  if (typeof globalThis === 'undefined' && scope) {
    try {
      Object.defineProperty(scope, 'globalThis', {
        value: scope,
        configurable: true,
        writable: true,
      });
    } catch {
      // 忽略只读环境
    }
  }

  // 2. Object.fromEntries (Chrome 73+)
  if (typeof Object.fromEntries !== 'function') {
    Object.defineProperty(Object, 'fromEntries', {
      value: function fromEntries<T = unknown>(entries: Iterable<readonly [PropertyKey, T]>): Record<string, T> {
        const result: Record<string, T> = {};
        for (const pair of entries) {
          if (pair !== null && typeof pair === 'object') {
            result[String((pair as readonly [PropertyKey, T])[0])] = (pair as readonly [PropertyKey, T])[1];
          }
        }
        return result;
      },
      configurable: true,
      writable: true,
    });
  }

  // 3. String.prototype.replaceAll (Chrome 85+)
  if (typeof (String.prototype as { replaceAll?: unknown }).replaceAll !== 'function') {
    Object.defineProperty(String.prototype, 'replaceAll', {
      value: function replaceAll(
        this: string,
        search: string | RegExp,
        replacement: string | ((substring: string, ...args: unknown[]) => string),
      ): string {
        if (search instanceof RegExp) {
          if (!search.global) {
            throw new TypeError('String.prototype.replaceAll called with a non-global RegExp argument');
          }
          return this.replace(search, replacement as string);
        }
        const str = String(this);
        const needle = String(search);
        if (needle === '') {
          if (typeof replacement === 'function') {
            const parts: string[] = [replacement('', 0, str)];
            for (let i = 0; i < str.length; i += 1) {
              parts.push(str[i], replacement('', i + 1, str));
            }
            return parts.join('');
          }
          return replacement + str.split('').join(replacement) + replacement;
        }
        if (typeof replacement === 'function') {
          let out = '';
          let last = 0;
          let idx = str.indexOf(needle, last);
          while (idx !== -1) {
            out += str.slice(last, idx) + replacement(needle, idx, str);
            last = idx + needle.length;
            idx = str.indexOf(needle, last);
          }
          return out + str.slice(last);
        }
        return str.split(needle).join(String(replacement));
      },
      configurable: true,
      writable: true,
    });
  }

  // 4. Object.hasOwn (Chrome 93+)
  if (typeof (Object as { hasOwn?: unknown }).hasOwn !== 'function') {
    Object.defineProperty(Object, 'hasOwn', {
      value: function hasOwn(target: object, key: PropertyKey): boolean {
        return Object.prototype.hasOwnProperty.call(Object(target), key);
      },
      configurable: true,
      writable: true,
    });
  }

  // 5. Array.prototype.at (Chrome 92+)
  if (typeof Array.prototype.at !== 'function') {
    Object.defineProperty(Array.prototype, 'at', {
      value: function at<T>(this: T[], index: number): T | undefined {
        const len = this.length;
        const k = Math.trunc(Number(index)) || 0;
        const pos = k < 0 ? len + k : k;
        return pos < 0 || pos >= len ? undefined : this[pos];
      },
      configurable: true,
      writable: true,
    });
  }

  // 6. String.prototype.at (Chrome 92+)
  if (typeof String.prototype.at !== 'function') {
    Object.defineProperty(String.prototype, 'at', {
      value: function at(this: string, index: number): string | undefined {
        const len = this.length;
        const k = Math.trunc(Number(index)) || 0;
        const pos = k < 0 ? len + k : k;
        return pos < 0 || pos >= len ? undefined : this.charAt(pos);
      },
      configurable: true,
      writable: true,
    });
  }

  // 7. Array.prototype.findLast (Chrome 97+)
  if (typeof (Array.prototype as { findLast?: unknown }).findLast !== 'function') {
    Object.defineProperty(Array.prototype, 'findLast', {
      value: function findLast<T>(
        this: T[],
        predicate: (value: T, index: number, obj: T[]) => unknown,
        thisArg?: unknown,
      ): T | undefined {
        for (let i = this.length - 1; i >= 0; i -= 1) {
          if (predicate.call(thisArg, this[i], i, this)) return this[i];
        }
        return undefined;
      },
      configurable: true,
      writable: true,
    });
  }

  // 8. Array.prototype.findLastIndex (Chrome 97+)
  if (typeof (Array.prototype as { findLastIndex?: unknown }).findLastIndex !== 'function') {
    Object.defineProperty(Array.prototype, 'findLastIndex', {
      value: function findLastIndex<T>(
        this: T[],
        predicate: (value: T, index: number, obj: T[]) => unknown,
        thisArg?: unknown,
      ): number {
        for (let i = this.length - 1; i >= 0; i -= 1) {
          if (predicate.call(thisArg, this[i], i, this)) return i;
        }
        return -1;
      },
      configurable: true,
      writable: true,
    });
  }

  // 9. Promise.withResolvers (Chrome 119+)
  if (typeof (Promise as { withResolvers?: unknown }).withResolvers !== 'function') {
    Object.defineProperty(Promise, 'withResolvers', {
      value: function withResolvers<T>() {
        let resolve!: (value: T | PromiseLike<T>) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new Promise<T>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        return { promise, resolve, reject };
      },
      configurable: true,
      writable: true,
    });
  }

  // 10. structuredClone (Chrome 98+)
  if (typeof (scope as { structuredClone?: unknown }).structuredClone !== 'function') {
    const cloneValue = (val: unknown, seen: WeakMap<object, unknown>): unknown => {
      if (val === null || typeof val !== 'object') return val;
      if (seen.has(val as object)) return seen.get(val as object);
      if (val instanceof Date) return new Date(val.getTime());
      if (val instanceof RegExp) return new RegExp(val.source, val.flags);
      if (typeof Blob !== 'undefined' && val instanceof Blob) {
        return val.slice(0, val.size, val.type);
      }
      if (val instanceof ArrayBuffer) {
        return val.slice(0);
      }
      if (ArrayBuffer.isView(val)) {
        const view = val as Uint8Array;
        const copyBuf = view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
        if (val instanceof DataView) return new DataView(copyBuf);
        const Ctor = (val as unknown as { constructor: new (b: ArrayBufferLike) => unknown }).constructor;
        return new Ctor(copyBuf);
      }
      if (Array.isArray(val)) {
        const arr: unknown[] = [];
        seen.set(val, arr);
        for (let i = 0; i < val.length; i += 1) {
          arr[i] = cloneValue(val[i], seen);
        }
        return arr;
      }
      if (val instanceof Map) {
        const m = new Map();
        seen.set(val, m);
        val.forEach((v, k) => {
          m.set(cloneValue(k, seen), cloneValue(v, seen));
        });
        return m;
      }
      if (val instanceof Set) {
        const s = new Set();
        seen.set(val, s);
        val.forEach((v) => {
          s.add(cloneValue(v, seen));
        });
        return s;
      }
      const out: Record<string, unknown> = {};
      seen.set(val as object, out);
      const keys = Object.keys(val as Record<string, unknown>);
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        out[k] = cloneValue((val as Record<string, unknown>)[k], seen);
      }
      return out;
    };

    try {
      Object.defineProperty(scope, 'structuredClone', {
        value: function structuredClone<T>(value: T): T {
          return cloneValue(value, new WeakMap()) as T;
        },
        configurable: true,
        writable: true,
      });
    } catch {
      // 忽略只读环境
    }
  }

  // 11. AbortSignal.timeout (Chrome 103+)
  if (
    typeof AbortSignal !== 'undefined' &&
    typeof AbortController !== 'undefined' &&
    typeof (AbortSignal as { timeout?: unknown }).timeout !== 'function'
  ) {
    try {
      Object.defineProperty(AbortSignal, 'timeout', {
        value: function timeout(ms: number): AbortSignal {
          const controller = new AbortController();
          const timer = setTimeout(() => {
            try {
              const err =
                typeof DOMException !== 'undefined'
                  ? new DOMException('The operation timed out.', 'TimeoutError')
                  : new Error('The operation timed out.');
              (controller as { abort: (reason?: unknown) => void }).abort(err);
            } catch {
              controller.abort();
            }
          }, ms);
          if (typeof (timer as { unref?: () => void }).unref === 'function') {
            (timer as { unref: () => void }).unref();
          }
          return controller.signal;
        },
        configurable: true,
        writable: true,
      });
    } catch {
      // 忽略只读环境
    }
  }

  // 12. URL.canParse (Chrome 120+)
  if (typeof URL !== 'undefined' && typeof (URL as { canParse?: unknown }).canParse !== 'function') {
    try {
      Object.defineProperty(URL, 'canParse', {
        value: function canParse(url: string, base?: string): boolean {
          try {
            // eslint-disable-next-line no-new
            new URL(url, base);
            return true;
          } catch {
            return false;
          }
        },
        configurable: true,
        writable: true,
      });
    } catch {
      // 忽略只读环境
    }
  }

  // 13. crypto.randomUUID (Chrome 92+)
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID !== 'function') {
    try {
      Object.defineProperty(crypto, 'randomUUID', {
        value: function randomUUID(): `${string}-${string}-${string}-${string}-${string}` {
          const bytes = new Uint8Array(16);
          if (typeof crypto.getRandomValues === 'function') {
            crypto.getRandomValues(bytes);
          } else {
            for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
          }
          bytes[6] = (bytes[6] & 0x0f) | 0x40;
          bytes[8] = (bytes[8] & 0x3f) | 0x80;
          const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
          return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as `${string}-${string}-${string}-${string}-${string}`;
        },
        configurable: true,
        writable: true,
      });
    } catch {
      // 忽略只读环境
    }
  }

  // 14. PointerEvent.prototype.getCoalescedEvents 老设备降级为单点数组
  if (
    typeof PointerEvent !== 'undefined' &&
    typeof PointerEvent.prototype.getCoalescedEvents !== 'function'
  ) {
    try {
      Object.defineProperty(PointerEvent.prototype, 'getCoalescedEvents', {
        value: function getCoalescedEvents(this: PointerEvent): PointerEvent[] {
          return [this];
        },
        configurable: true,
        writable: true,
      });
    } catch {
      // 忽略只读环境
    }
  }
}

const resolvedGlobal = (function () {
  if (typeof globalThis !== 'undefined') return globalThis;
  if (typeof window !== 'undefined') return window;
  if (typeof self !== 'undefined') return self;
  return {};
})() as Record<string, unknown>;

applyCorePolyfills(resolvedGlobal);

export {};
