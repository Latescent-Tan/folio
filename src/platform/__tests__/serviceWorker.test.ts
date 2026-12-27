import fs from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const scope = 'https://example.org/folio/';
const prefix = 'folio:' + encodeURIComponent(scope) + ':';
const worker = fs.readFileSync('build/service-worker.js', 'utf8');

// Exercise the actual worker, including the allowlist injected by the build.
function setup() {
  const handlers: Record<string, (event: object) => void> = {};
  const response = new Response('from cache');
  const cache = {
    match: vi.fn(async () => response),
    addAll: vi.fn(async () => {}),
    keys: async () => [new Request(scope + 'assets/reader.js')],
    add: vi.fn(async () => {}),
  };
  const caches = {
    open: vi.fn(async () => cache),
    keys: async () => [prefix + 'old', prefix + 'current', 'other', 'folio:somewhere:old'],
    delete: vi.fn(async () => true),
  };
  const clients = { claim: vi.fn(async () => {}) };
  runInNewContext(worker, {
    build: {
      revision: 'current',
      shell: ['index.html', 'assets/main.js'],
      readers: ['assets/reader.js', 'pdfjs/pdf.worker.compat.mjs'],
    },
    self: {
      registration: { scope }, clients,
      addEventListener: (name: string, handler: (event: object) => void) => { handlers[name] = handler; },
    },
    caches, Request, URL,
  });
  function run(type: string, data = {}) {
    const waitUntil = vi.fn();
    handlers[type]({ ...data, respondWith: waitUntil, waitUntil });
    return waitUntil.mock.calls[0]?.[0];
  }
  function request(file: string, options = {}) {
    return run('fetch', {
      request: { url: new URL(file, scope).href, method: 'GET', headers: new Headers(), ...options },
    });
  }
  return { cache, caches, clients, request, run, response };
}

describe('Folio offline cache boundaries', () => {
  it('installs just the shell and serves a subdirectory navigation offline', async () => {
    const { cache, caches, run, request, response } = setup();
    await run('install');
    expect(caches.open).toHaveBeenCalledWith(prefix + 'current');
    expect(cache.addAll).toHaveBeenCalledWith([
      expect.objectContaining({ url: scope + 'index.html', cache: 'reload' }),
      expect.objectContaining({ url: scope + 'assets/main.js' }),
    ]);
    expect(await request('', { mode: 'navigate' })).toBe(response);
    expect(cache.match).toHaveBeenCalledWith(scope + 'index.html');
  });

  it('ignores API, sync, redirect, private, partial and non-build requests', () => {
    const { request, caches } = setup();
    for (const file of ['?code=callback', 'index.html?state=abc', 'api', 'backup.zip', 'assets/private.js',
      '../index.html', 'https://elsewhere.org/folio/assets/main.js']) {
      expect(request(file)).toBeUndefined();
    }
    expect(request('index.html', { method: 'POST' })).toBeUndefined();
    expect(request('assets/main.js', { headers: new Headers({ Authorization: 'test' }) })).toBeUndefined();
    expect(request('assets/main.js', { headers: new Headers({ Range: 'bytes=0-9' }) })).toBeUndefined();
    expect(caches.open).not.toHaveBeenCalled();
  });

  it('only removes old revisions from the same scope', async () => {
    const { caches, clients, run } = setup();
    await run('activate');
    expect(caches.delete).toHaveBeenCalledExactlyOnceWith(prefix + 'old');
    expect(clients.claim).toHaveBeenCalledOnce();
  });

  it('only downloads missing assets from its own list on a trusted client request', async () => {
    const { cache, run } = setup();
    const postMessage = vi.fn();
    const event = { data: 'readers:download', ports: [{ postMessage }], source: { url: scope } };
    expect(run('message', { ...event, data: 'fetch:private' })).toBeUndefined();
    expect(run('message', { ...event, source: { url: 'https://example.org/another/' } })).toBeUndefined();
    await run('message', { ...event, data: 'readers:check' });
    expect(cache.add).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenLastCalledWith({ done: 1, total: 2 });
    await run('message', event);
    expect(cache.add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: scope + 'pdfjs/pdf.worker.compat.mjs' }));
    expect(postMessage).toHaveBeenLastCalledWith({ done: 2, total: 2 });
  });
});
