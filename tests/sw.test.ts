import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

interface MockResponse {
  ok: boolean;
  status: number;
  type: string;
  body: string;
  clone(): MockResponse;
}

function makeResp(body: string, status = 200): MockResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    type: 'basic',
    body,
    clone() {
      return makeResp(body, status);
    },
  };
}

const ROOT = 'https://example.test/room/';
const CACHE = 'fitting-room-shell-v3:' + ROOT;
const assets = ['assets/index-D01zIPyD.js', 'assets/index-abcdef12.css', 'assets/share-AbCDeF12.js'];

function loadSw(fetchImpl: (req: { url: string; method: string }) => Promise<MockResponse>, modelQuery = '') {
  const store = new Map<string, Map<string, MockResponse>>();
  const listeners = new Map<string, (e: unknown) => void>();

  const caches = {
    async open(name: string) {
      let bucket = store.get(name);
      if (!bucket) {
        bucket = new Map();
        store.set(name, bucket);
      }
      return {
        async addAll(urls: (string | Request)[]) {
          const requests = urls.map(url => new Request(url));
          const responses = await Promise.all(requests.map(fetchImpl));
          if (responses.some(res => !res.ok)) throw new Error('precache failed');
          requests.forEach((req, i) => bucket!.set(req.url, responses[i]));
        },
        async add(url: string) {
          await this.addAll([url]);
        },
        async keys() {
          return [...bucket!.keys()].map(url => new Request(url));
        },
        async delete(req: Request) {
          return bucket!.delete(req.url);
        },
        async put(req: { url: string }, res: MockResponse) {
          bucket!.set(req.url, res);
        },
      };
    },
    async delete(name: string) {
      return store.delete(name);
    },
    async match(req: string | { url: string }, { cacheName }: { cacheName: string }) {
      return store.get(cacheName)?.get(typeof req === 'string' ? req : req.url);
    },
  };

  const selfObj: Record<string, unknown> = {
    location: { origin: 'https://example.test' },
    registration: { scope: ROOT },
    appAssets: assets,
    modelQuery,
    clients: { claim: async () => {} },
    addEventListener(type: string, fn: (e: unknown) => void) {
      listeners.set(type, fn);
    },
  };

  const code = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  vm.runInNewContext(code, { self: selfObj, caches, fetch: fetchImpl, URL, Request });

  async function dispatchFetch(url: string): Promise<MockResponse | undefined> {
    let out: Promise<MockResponse | undefined> | undefined;
    const pending: Promise<unknown>[] = [];
    listeners.get('fetch')!({
      request: { url, method: 'GET' },
      waitUntil(p: Promise<unknown>) {
        pending.push(p);
      },
      respondWith(p: Promise<MockResponse | undefined>) {
        out = p;
      },
    });
    const response = await out;
    await Promise.all(pending);
    return response;
  }

  async function dispatchLifecycle(type: 'install' | 'activate') {
    let pending: Promise<unknown> | undefined;
    listeners.get(type)!({
      waitUntil(p: Promise<unknown>) {
        pending = p;
      },
    });
    if (pending) await pending;
  }

  async function checkOffline() {
    const messages: string[] = [];
    let pending: Promise<unknown> | undefined;
    listeners.get('message')!({
      data: 'check-offline',
      source: { postMessage: (message: string) => messages.push(message) },
      waitUntil(p: Promise<unknown>) {
        pending = p;
      },
    });
    await pending;
    return messages;
  }

  return { store, dispatchFetch, dispatchLifecycle, checkOffline };
}

describe('Service Worker caching strategy (public/sw.js)', () => {
  it('prunes obsolete bundles and legacy caches but leaves other apps and scopes alone', async () => {
    const sw = loadSw(async () => makeResp('ok'));
    sw.store.set('fitting-room-shell-v1', new Map([['https://example.test/index.html', makeResp('old')]]));
    sw.store.set('fitting-room-shell-v2', new Map());
    sw.store.set('another-app', new Map());
    sw.store.set(CACHE + 'another/', new Map());
    const stale = ROOT + 'assets/old-abc12345.js';
    sw.store.set(CACHE, new Map([[stale, makeResp('old')]]));
    await sw.dispatchLifecycle('install');
    await sw.dispatchLifecycle('activate');
    expect(sw.store.has('fitting-room-shell-v1')).toBe(false);
    expect(sw.store.has('fitting-room-shell-v2')).toBe(false);
    expect(sw.store.has('another-app')).toBe(true);
    expect(sw.store.has(CACHE + 'another/')).toBe(true);
    expect(sw.store.get(CACHE)?.has(stale)).toBe(false);
    expect(sw.store.get(CACHE)?.has(ROOT + assets[0])).toBe(true);
  });

  it('reopens offline after the first install, even with a query or explicit index.html', async () => {
    let online = true;
    const sw = loadSw(async req => {
      if (!online) throw new Error('offline');
      return makeResp(req.url);
    });
    await sw.dispatchLifecycle('install');
    await sw.dispatchLifecycle('activate');
    online = false;
    expect(await sw.checkOffline()).toEqual(['offline-ready']);
    for (const path of ['', 'index.html', '?diag', 'index.html?diag']) {
      expect((await sw.dispatchFetch(ROOT + path))?.body).toBe(ROOT);
    }
    for (const path of [...assets, 'models/mannequin-a.glb', 'models/mannequin-b.glb', 'models/mannequin-b-ao.webp']) {
      expect((await sw.dispatchFetch(ROOT + path))?.body).toBe(ROOT + path);
    }
    expect(await sw.dispatchFetch('https://example.test/other/assets/index-abc12345.js')).toBeUndefined();
    expect(await sw.dispatchFetch(ROOT + 'other/assets/index-abc12345.js')).toBeUndefined();
    expect(await sw.dispatchFetch('https://other.test/room/')).toBeUndefined();
    expect(await sw.dispatchFetch(ROOT + 'private')).toBeUndefined();
  });

  it('only announces readiness after both figures are saved, retrying missing files alone', async () => {
    const model = ROOT + 'models/mannequin-b.glb';
    const requests: string[] = [];
    let broken = true;
    const sw = loadSw(async req => {
      requests.push(req.url);
      return makeResp(req.url, broken && req.url === model ? 503 : 200);
    });
    await sw.dispatchLifecycle('install');
    expect(await sw.checkOffline()).toEqual([]);
    broken = false;
    requests.length = 0;
    expect(await sw.checkOffline()).toEqual(['offline-ready']);
    expect(requests).toEqual([model]);
    sw.store.get(CACHE)!.delete(ROOT + assets[0]);
    expect(await sw.checkOffline()).toEqual([]);
  });

  it('preserves the last complete offline page on failed updates and falls back on server errors', async () => {
    let broken = false;
    const sw = loadSw(async req => {
      if (req.url.endsWith('-ao.webp')) return makeResp('absent', 404);
      if (!broken) return makeResp('v1');
      return req.url === ROOT ? makeResp('v2') : makeResp('error', 503);
    });
    await sw.dispatchLifecycle('install');
    broken = true;
    expect((await sw.dispatchFetch(ROOT))?.body).toBe('v2');
    await expect(sw.dispatchLifecycle('install')).rejects.toThrow('precache failed');
    expect((await sw.dispatchFetch(ROOT + 'index.html'))?.body).toBe('v1');
    expect((await sw.dispatchFetch(ROOT + 'models/mannequin-a.glb'))?.body).toBe('v1');
    expect((await sw.dispatchFetch(ROOT + 'models/mannequin-a-ao.webp'))?.status).toBe(404);
  });

  it('uses network-first for index.html and unhashed GLB models, with offline fallback', async () => {
    let online = true;
    let version = 1;
    const sw = loadSw(async () => {
      if (!online) throw new Error('offline');
      return makeResp(`v${version}`);
    });
    await sw.dispatchLifecycle('install');

    const html1 = await sw.dispatchFetch(ROOT + 'index.html');
    expect(html1?.body).toBe('v1');

    // New deployment arrives: online fetch must NOT be stuck on stale cache.
    version = 2;
    const html2 = await sw.dispatchFetch(ROOT + 'index.html');
    expect(html2?.body).toBe('v2');
    await sw.dispatchLifecycle('install');
    version = 3;
    const glb2 = await sw.dispatchFetch(ROOT + 'models/mannequin-a.glb');
    expect(glb2?.body).toBe('v3');

    // Offline: falls back to the cached copy.
    online = false;
    const htmlOffline = await sw.dispatchFetch(ROOT + 'index.html');
    expect(htmlOffline?.body).toBe('v2');
    const glbOffline = await sw.dispatchFetch(ROOT + 'models/mannequin-a.glb');
    expect(glbOffline?.body).toBe('v3');
  });

  it('reuses the exact model revision across visits and app-only updates, without pinning HTML', async () => {
    const requests: string[] = [];
    const sw = loadSw(async req => {
      requests.push(req.url);
      return makeResp(req.url);
    }, '?v=current');
    await sw.dispatchLifecycle('install');
    const models = requests.filter(url => url.includes('/models/'));
    expect(models).toHaveLength(6);
    expect(models.every(url => url.endsWith('?v=current'))).toBe(true);
    requests.length = 0;
    for (const url of models) expect((await sw.dispatchFetch(url))?.body).toBe(url);
    expect(await sw.dispatchFetch(ROOT + 'models/mannequin-a.glb?v=next')).toBeUndefined();
    expect(await sw.dispatchFetch(ROOT + 'models/mannequin-a.glb')).toBeUndefined();
    await sw.dispatchFetch(ROOT);
    expect(requests).toEqual([ROOT]);
    await sw.dispatchLifecycle('install');
    expect(requests.filter(url => url.includes('/models/'))).toEqual([]);
  });

  it('never substitutes an old model for a missing revision and prunes it only on activation', async () => {
    const model = ROOT + 'models/mannequin-b-normal.webp';
    const current = model + '?v=new';
    let broken = true;
    const sw = loadSw(async req => req.url === current && broken ? makeResp('missing', 503) : makeResp('new'), '?v=new');
    const saved = new Map([[model, makeResp('legacy')], [model + '?v=old', makeResp('old')]]);
    sw.store.set(CACHE, saved);
    await sw.dispatchLifecycle('install');
    expect(saved.has(model + '?v=old')).toBe(true);
    expect((await sw.dispatchFetch(current))?.status).toBe(503);
    expect(await sw.checkOffline()).toEqual([]);
    await sw.dispatchLifecycle('activate');
    expect(saved.has(model)).toBe(false);
    expect(saved.has(model + '?v=old')).toBe(false);
    broken = false;
    expect((await sw.dispatchFetch(current))?.body).toBe('new');
    broken = true;
    expect(await sw.checkOffline()).toEqual(['offline-ready']);
    expect((await sw.dispatchFetch(current))?.body).toBe('new');
  });

  it('uses cache-first for immutable Vite-hashed assets/*', async () => {
    let fetchCount = 0;
    const sw = loadSw(async () => {
      fetchCount++;
      return makeResp(`bundle-${fetchCount}`);
    });
    const url = ROOT + assets[0];
    const first = await sw.dispatchFetch(url);
    const second = await sw.dispatchFetch(url);
    expect(first?.body).toBe('bundle-1');
    expect(second?.body).toBe('bundle-1');
    expect(fetchCount).toBe(1);
  });

  it('never caches non-OK error responses', async () => {
    const sw = loadSw(async () => makeResp('error', 503));
    const url = ROOT + 'models/mannequin-a.glb';
    const res = await sw.dispatchFetch(url);
    expect(res?.status).toBe(503);
    expect(sw.store.get(CACHE)?.has(url) ?? false).toBe(false);
  });
});
