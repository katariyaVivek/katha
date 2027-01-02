import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Loader, type FoliateManifestItem } from './vendor/foliate-js/epub.js';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('foliate-js Loader pending deduplication and ref counting', () => {
  let createdUrls: string[];
  let revokedUrls: Set<string>;
  let nextUrlId: number;

  beforeEach(() => {
    createdUrls = [];
    revokedUrls = new Set();
    nextUrlId = 1;

    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:test/${nextUrlId++}`;
      createdUrls.push(url);
      return url;
    });

    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.add(url);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function activeUrls(): string[] {
    return createdUrls.filter((url) => !revokedUrls.has(url));
  }

  function makeResources(manifest: FoliateManifestItem[]) {
    return {
      manifest,
      getItemByHref: (href: string) => manifest.find((item) => item.href === href),
      resolveFallback: (item: FoliateManifestItem) => item,
    };
  }

  it('deduplicates concurrent shared-resource loads across two chapters and preserves ref counts across unload', async () => {
    const ch1: FoliateManifestItem = { href: 'ch1.css', mediaType: 'text/css' };
    const ch2: FoliateManifestItem = { href: 'ch2.css', mediaType: 'text/css' };
    const sharedFont: FoliateManifestItem = { href: 'font.woff2', mediaType: 'font/woff2' };
    const manifest = [ch1, ch2, sharedFont];

    const fontDeferred = createDeferred<Blob | null>();
    const loadBlob = vi.fn(async (name: string) => {
      if (name === 'font.woff2') return fontDeferred.promise;
      return null;
    });
    const loadText = vi.fn(async (name: string) => {
      if (name === 'ch1.css' || name === 'ch2.css') {
        return '@font-face { src: url("font.woff2"); }';
      }
      return null;
    });

    const loader = new Loader({
      loadText,
      loadBlob,
      resources: makeResources(manifest),
    });

    const ch1Promise = loader.loadItem(ch1);
    const ch2Promise = loader.loadItem(ch2);

    // Let both chapters reach the shared font.woff2 load concurrently.
    await Promise.resolve();
    await Promise.resolve();

    fontDeferred.resolve(new Blob(['font-bytes'], { type: 'font/woff2' }));

    const [ch1Url, ch2Url] = await Promise.all([ch1Promise, ch2Promise]);
    expect(ch1Url).toBeTruthy();
    expect(ch2Url).toBeTruthy();
    expect(ch1Url).not.toBe(ch2Url);

    // font.woff2 must be fetched once and have exactly one blob URL created.
    expect(loadBlob).toHaveBeenCalledTimes(1);
    // Total blob URLs created: 1 for font.woff2, 1 for ch1.css, 1 for ch2.css.
    expect(createdUrls).toHaveLength(3);
    const sharedFontUrl = createdUrls.find((url) => url !== ch1Url && url !== ch2Url)!;
    expect(sharedFontUrl).toBeDefined();

    // Unloading ch1 must revoke ch1.css, but NOT the shared font while ch2 is active.
    loader.unloadItem(ch1);
    expect(revokedUrls.has(ch1Url!)).toBe(true);
    expect(revokedUrls.has(sharedFontUrl)).toBe(false);
    expect(revokedUrls.has(ch2Url!)).toBe(false);

    // Unloading ch2 must revoke ch2.css and the shared font, leaving zero leaked URLs.
    loader.unloadItem(ch2);
    expect(revokedUrls.has(ch2Url!)).toBe(true);
    expect(revokedUrls.has(sharedFontUrl)).toBe(true);
    expect(activeUrls()).toEqual([]);
  });

  it('deduplicates concurrent shared loadReplaced resources across two chapters without leaking URLs', async () => {
    const ch1: FoliateManifestItem = { href: 'ch1.css', mediaType: 'text/css' };
    const ch2: FoliateManifestItem = { href: 'ch2.css', mediaType: 'text/css' };
    const sharedCss: FoliateManifestItem = { href: 'shared.css', mediaType: 'text/css' };
    const manifest = [ch1, ch2, sharedCss];

    const sharedDeferred = createDeferred<string | null>();
    const loadText = vi.fn(async (name: string) => {
      if (name === 'ch1.css' || name === 'ch2.css') return '@import "shared.css";';
      if (name === 'shared.css') return sharedDeferred.promise;
      return null;
    });

    const loader = new Loader({
      loadText,
      loadBlob: async () => null,
      resources: makeResources(manifest),
    });

    const p1 = loader.loadItem(ch1);
    const p2 = loader.loadItem(ch2);

    await Promise.resolve();
    await Promise.resolve();
    sharedDeferred.resolve('body { color: black; }');

    const [url1, url2] = await Promise.all([p1, p2]);
    expect(loadText).toHaveBeenCalledWith('shared.css');
    expect(loadText.mock.calls.filter(([name]) => name === 'shared.css')).toHaveLength(1);
    expect(createdUrls).toHaveLength(3);

    const sharedUrl = createdUrls.find((url) => url !== url1 && url !== url2)!;
    loader.unloadItem(ch1);
    expect(revokedUrls.has(sharedUrl)).toBe(false);

    loader.unloadItem(ch2);
    expect(revokedUrls.has(sharedUrl)).toBe(true);
    expect(activeUrls()).toEqual([]);
  });

  it('continues to deduplicate repeated references from the same parent', async () => {
    const ch1: FoliateManifestItem = { href: 'ch1.css', mediaType: 'text/css' };
    const img: FoliateManifestItem = { href: 'bg.png', mediaType: 'image/png' };
    const manifest = [ch1, img];

    const loadBlob = vi.fn(async () => new Blob(['png'], { type: 'image/png' }));
    const loadText = vi.fn(async () => '.a { background: url("bg.png"); } .b { background: url("bg.png"); }');

    const loader = new Loader({
      loadText,
      loadBlob,
      resources: makeResources(manifest),
    });

    const ch1Url = await loader.loadItem(ch1);
    expect(ch1Url).toBeTruthy();
    expect(loadBlob).toHaveBeenCalledTimes(1);
    expect(createdUrls).toHaveLength(2);

    loader.unloadItem(ch1);
    expect(activeUrls()).toEqual([]);
  });

  it('counts three top-level loads accurately so two unref calls keep the URL active', async () => {
    const item: FoliateManifestItem = { href: 'cover.png', mediaType: 'image/png' };
    const deferred = createDeferred<Blob | null>();
    const loadBlob = vi.fn(async () => deferred.promise);

    const loader = new Loader({
      loadText: async () => null,
      loadBlob,
      resources: makeResources([item]),
    });

    // Two concurrent top-level loads, followed by a third cached top-level load.
    const p1 = loader.loadItem(item);
    const p2 = loader.loadItem(item);
    deferred.resolve(new Blob(['cover'], { type: 'image/png' }));

    const [u1, u2] = await Promise.all([p1, p2]);
    const u3 = await loader.loadItem(item);

    expect(u1).toBeTruthy();
    expect(u2).toBe(u1);
    expect(u3).toBe(u1);
    expect(loadBlob).toHaveBeenCalledTimes(1);
    expect(createdUrls).toHaveLength(1);

    loader.unref(item.href);
    expect(revokedUrls.has(u1!)).toBe(false);

    loader.unref(item.href);
    expect(revokedUrls.has(u1!)).toBe(false);

    loader.unref(item.href);
    expect(revokedUrls.has(u1!)).toBe(true);
    expect(activeUrls()).toEqual([]);
  });

  it('clears pending entries on rejection so subsequent retries succeed', async () => {
    const item: FoliateManifestItem = { href: 'flaky.png', mediaType: 'image/png' };
    const firstAttempt = createDeferred<Blob | null>();
    let attempts = 0;

    const loadBlob = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) return firstAttempt.promise;
      return new Blob(['recovered'], { type: 'image/png' });
    });

    const loader = new Loader({
      loadText: async () => null,
      loadBlob,
      resources: makeResources([item]),
    });

    const p1 = loader.loadItem(item, ['ch1.xhtml']);
    const p2 = loader.loadItem(item, ['ch2.xhtml']);

    const expectations = Promise.all([
      expect(p1).rejects.toThrow('transient read failure'),
      expect(p2).rejects.toThrow('transient read failure'),
    ]);
    firstAttempt.reject(new Error('transient read failure'));
    await expectations;

    expect(loadBlob).toHaveBeenCalledTimes(1);
    expect(createdUrls).toHaveLength(0);

    // Retry must start a fresh load and succeed.
    const retryUrl = await loader.loadItem(item, ['ch1.xhtml']);
    expect(retryUrl).toBeTruthy();
    expect(loadBlob).toHaveBeenCalledTimes(2);
    expect(createdUrls).toHaveLength(1);

    loader.unref(item.href);
    expect(activeUrls()).toEqual([]);
  });

  it('returns empty results directly to concurrent waiters without wedging retries', async () => {
    const item: FoliateManifestItem = { href: 'empty.css', mediaType: 'text/css' };
    const firstDeferred = createDeferred<string | null>();
    let calls = 0;

    const loadText = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return firstDeferred.promise;
      return 'body {}';
    });

    const loader = new Loader({
      loadText,
      loadBlob: async () => null,
      resources: makeResources([item]),
    });

    const p1 = loader.loadItem(item, ['ch1.xhtml']);
    const p2 = loader.loadItem(item, ['ch2.xhtml']);

    firstDeferred.resolve('');
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBeNull();
    expect(r2).toBeNull();
    expect(createdUrls).toHaveLength(0);

    // Subsequent call is not wedged and loads fresh content.
    const r3 = await loader.loadItem(item, ['ch1.xhtml']);
    expect(r3).toBeTruthy();
    expect(createdUrls).toHaveLength(1);

    loader.unref(item.href);
    expect(activeUrls()).toEqual([]);
  });

  it('starts a fresh load if a cached entry is evicted before a pending waiter resumes', async () => {
    const item: FoliateManifestItem = { href: 'ephemeral.png', mediaType: 'image/png' };
    const firstDeferred = createDeferred<Blob | null>();
    let attempts = 0;

    const loadBlob = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) return firstDeferred.promise;
      return new Blob(['second-load'], { type: 'image/png' });
    });

    const loader = new Loader({
      loadText: async () => null,
      loadBlob,
      resources: makeResources([item]),
    });

    let evictedFirst = false;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:test/${nextUrlId++}`;
      createdUrls.push(url);
      if (!evictedFirst) {
        evictedFirst = true;
        // Evict the entry in the microtask right after createURL populates #cache,
        // before p2 resumes from awaiting #pending.get(href).
        queueMicrotask(() => loader.unref(item.href));
      }
      return url;
    });

    const p1 = loader.loadItem(item);
    const p2 = loader.loadItem(item);

    firstDeferred.resolve(new Blob(['first-load'], { type: 'image/png' }));

    const [url1, url2] = await Promise.all([p1, p2]);
    expect(url1).toBeTruthy();
    expect(url2).toBeTruthy();
    expect(url2).not.toBe(url1);
    expect(revokedUrls.has(url1!)).toBe(true);
    expect(revokedUrls.has(url2!)).toBe(false);
    expect(loadBlob).toHaveBeenCalledTimes(2);

    loader.unref(item.href);
    expect(activeUrls()).toEqual([]);
  });

  it('handles circular subresource references without deadlocking on #pending', async () => {
    const a: FoliateManifestItem = { href: 'a.css', mediaType: 'text/css' };
    const b: FoliateManifestItem = { href: 'b.css', mediaType: 'text/css' };
    const manifest = [a, b];

    const files = new Map<string, string>([
      ['a.css', '@import "b.css"; .a { color: red; }'],
      ['b.css', '@import "a.css"; .b { color: blue; }'],
    ]);

    const loader = new Loader({
      loadText: async (name) => files.get(name) ?? null,
      loadBlob: async (name) => {
        const text = files.get(name);
        return text ? new Blob([text], { type: 'text/css' }) : null;
      },
      resources: makeResources(manifest),
    });

    const urlA = await loader.loadItem(a);
    expect(urlA).toBeTruthy();
    expect(createdUrls.length).toBeGreaterThanOrEqual(2);

    loader.destroy();
  });

  it('revokes cached URLs and clears pending state in destroy()', async () => {
    const cachedItem: FoliateManifestItem = { href: 'cached.png', mediaType: 'image/png' };
    const pendingItem: FoliateManifestItem = { href: 'pending.png', mediaType: 'image/png' };
    const pendingDeferred = createDeferred<Blob | null>();

    const loader = new Loader({
      loadText: async () => null,
      loadBlob: async (name) => {
        if (name === 'cached.png') return new Blob(['cached'], { type: 'image/png' });
        if (name === 'pending.png') return pendingDeferred.promise;
        return null;
      },
      resources: makeResources([cachedItem, pendingItem]),
    });

    const cachedUrl = await loader.loadItem(cachedItem);
    const inFlight = loader.loadItem(pendingItem);

    loader.destroy();
    expect(revokedUrls.has(cachedUrl!)).toBe(true);

    pendingDeferred.resolve(new Blob(['late'], { type: 'image/png' }));
    await inFlight;
  });
});
