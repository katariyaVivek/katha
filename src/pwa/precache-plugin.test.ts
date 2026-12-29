import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CACHE_PREFIX,
  collectPrecacheUrls,
  collectPublicFiles,
  computePrecacheHash,
  generateServiceWorkerSource,
  kathaPrecachePlugin,
} from './precache-plugin';

describe('kathaPrecachePlugin helpers', () => {
  it('collects app shell URLs, includes public files, excludes maps and sw.js, and sorts deterministically', () => {
    const urls = collectPrecacheUrls(
      ['assets/index-abc123.js', 'assets/index-def456.css', 'assets/index-abc123.js.map', 'index.html', 'sw.js'],
      ['./manifest.webmanifest', './icons/icon-192.png', './icons/icon.svg', './sw.js'],
    );

    expect(urls).toEqual([
      './',
      './assets/index-abc123.js',
      './assets/index-def456.css',
      './icons/icon-192.png',
      './icons/icon.svg',
      './index.html',
      './manifest.webmanifest',
    ]);
  });

  it('computes a deterministic content hash that changes when asset bytes change', () => {
    const urls = ['./', './assets/app.js', './index.html'];
    const hashA1 = computePrecacheHash(urls, [
      { url: './assets/app.js', content: 'console.log("v1");' },
      { url: './index.html', content: '<!doctype html>' },
    ]);
    const hashA2 = computePrecacheHash(urls, [
      { url: './index.html', content: '<!doctype html>' },
      { url: './assets/app.js', content: 'console.log("v1");' },
    ]);
    const hashB = computePrecacheHash(urls, [
      { url: './assets/app.js', content: 'console.log("v2");' },
      { url: './index.html', content: '<!doctype html>' },
    ]);

    expect(hashA1).toMatch(/^[0-9a-f]{12}$/);
    expect(hashA1).toBe(hashA2);
    expect(hashB).not.toBe(hashA1);
  });

  it('generates a strict app-shell service worker with precache list and bypass guards', () => {
    const precacheUrls = ['./', './assets/index-123.js', './index.html', './manifest.webmanifest'];
    const source = generateServiceWorkerSource({
      cacheName: `${CACHE_PREFIX}deadbeef1234`,
      precacheUrls,
    });

    expect(source).toContain('const CACHE_PREFIX = "katha-shell-"');
    expect(source).toContain('const CACHE_NAME = "katha-shell-deadbeef1234"');
    expect(source).toContain('"./assets/index-123.js"');
    expect(source).toContain('"./manifest.webmanifest"');
    expect(source).toContain("request.method !== 'GET'");
    expect(source).toContain("url.protocol !== 'http:' && url.protocol !== 'https:'");
    expect(source).toContain('url.origin !== self.location.origin');
    expect(source).toContain('if (!precacheUrlSet.has(url.href))');
    expect(source).toContain('self.skipWaiting()');
    expect(source).toContain('self.clients.claim()');
    expect(source).not.toContain('cache.put(');
  });

  it('never intercepts, caches, or replays Anthropic API POST or GET requests', () => {
    const source = generateServiceWorkerSource({
      cacheName: `${CACHE_PREFIX}deadbeef1234`,
      precacheUrls: ['./', './index.html', './assets/index-123.js'],
    });

    const listeners = new Map<string, (event: unknown) => void>();
    const cacheOpenCalls: string[] = [];
    const mockSelf = {
      location: { origin: 'http://localhost:4173', href: 'http://localhost:4173/sw.js' },
      registration: { scope: 'http://localhost:4173/' },
      addEventListener(type: string, handler: (event: unknown) => void) {
        listeners.set(type, handler);
      },
      skipWaiting: async () => undefined,
      clients: { claim: async () => undefined },
    };
    const mockCaches = {
      open: async (name: string) => {
        cacheOpenCalls.push(name);
        return { match: async () => undefined, addAll: async () => undefined };
      },
      keys: async () => [],
      delete: async () => true,
    };

    const runSw = new Function('self', 'caches', source);
    runSw(mockSelf, mockCaches);

    const fetchListener = listeners.get('fetch');
    expect(fetchListener).toBeTypeOf('function');

    const testRequests = [
      { method: 'POST', url: 'https://api.anthropic.com/v1/messages', mode: 'cors' },
      { method: 'GET', url: 'https://api.anthropic.com/v1/messages', mode: 'cors' },
      { method: 'POST', url: 'http://localhost:4173/api/proxy', mode: 'same-origin' },
    ];

    for (const req of testRequests) {
      let respondWithCalled = false;
      fetchListener!({
        request: req,
        respondWith() {
          respondWithCalled = true;
        },
      });
      expect(respondWithCalled, `SW must not intercept ${req.method} ${req.url}`).toBe(false);
    }
    expect(cacheOpenCalls).toEqual([]);
  });

  it('walks publicDir recursively and emits sw.js via generateBundle', () => {
    const tempPublicDir = mkdtempSync(join(tmpdir(), 'katha-public-'));
    try {
      mkdirSync(join(tempPublicDir, 'icons'), { recursive: true });
      writeFileSync(join(tempPublicDir, 'manifest.webmanifest'), '{"name":"Katha"}');
      writeFileSync(join(tempPublicDir, 'icons', 'icon.svg'), '<svg></svg>');
      writeFileSync(join(tempPublicDir, '.hidden'), 'ignore-me');

      const publicFiles = collectPublicFiles(tempPublicDir);
      expect(publicFiles.map((f) => f.url)).toEqual(['./icons/icon.svg', './manifest.webmanifest']);

      const plugin = kathaPrecachePlugin();
      const configResolved = plugin.configResolved;
      if (typeof configResolved === 'function') {
        configResolved.call({} as never, { publicDir: tempPublicDir } as never);
      }

      const emitted: Array<{ type: string; fileName: string; source: string }> = [];
      const generateBundle = plugin.generateBundle;
      if (typeof generateBundle === 'function') {
        generateBundle.call(
          {
            emitFile(file: { type: string; fileName: string; source: string }) {
              emitted.push(file);
            },
          } as never,
          {} as never,
          {
            'index.html': { type: 'asset', source: '<!doctype html>' },
            'assets/index-111.js': { type: 'chunk', code: 'export const x = 1;' },
            'assets/index-222.css': { type: 'asset', source: 'body{}' },
            'assets/index-111.js.map': { type: 'asset', source: '{}' },
          } as never,
          false,
        );
      }

      expect(emitted).toHaveLength(1);
      expect(emitted[0]?.fileName).toBe('sw.js');
      expect(emitted[0]?.source).toContain('"./assets/index-111.js"');
      expect(emitted[0]?.source).toContain('"./assets/index-222.css"');
      expect(emitted[0]?.source).toContain('"./icons/icon.svg"');
      expect(emitted[0]?.source).toContain('"./manifest.webmanifest"');
      expect(emitted[0]?.source).not.toContain('index-111.js.map');
    } finally {
      rmSync(tempPublicDir, { recursive: true, force: true });
    }
  });

  it('resolves precache URLs and navigation requests under a /katha/ project subpath scope', async () => {
    const source = generateServiceWorkerSource({
      cacheName: `${CACHE_PREFIX}deadbeef1234`,
      precacheUrls: ['./', './assets/index-123.js', './icons/icon.svg', './index.html', './manifest.webmanifest'],
    });

    const listeners = new Map<string, (event: unknown) => void>();
    const addedRequests: string[] = [];
    const matchedUrls: string[] = [];
    const cachedResponses = new Map<string, { url: string }>([
      ['https://katariyavivek.github.io/katha/', { url: 'https://katariyavivek.github.io/katha/' }],
      ['https://katariyavivek.github.io/katha/index.html', { url: 'https://katariyavivek.github.io/katha/index.html' }],
      [
        'https://katariyavivek.github.io/katha/assets/index-123.js',
        { url: 'https://katariyavivek.github.io/katha/assets/index-123.js' },
      ],
    ]);

    const mockSelf = {
      location: {
        origin: 'https://katariyavivek.github.io',
        href: 'https://katariyavivek.github.io/katha/sw.js',
      },
      registration: { scope: 'https://katariyavivek.github.io/katha/' },
      addEventListener(type: string, handler: (event: unknown) => void) {
        listeners.set(type, handler);
      },
      skipWaiting: async () => undefined,
      clients: { claim: async () => undefined },
    };
    const mockCaches = {
      open: async () => ({
        addAll: async (requests: Array<{ url: string }>) => {
          for (const req of requests) {
            addedRequests.push(req.url);
          }
        },
        match: async (url: string) => {
          matchedUrls.push(url);
          return cachedResponses.get(url);
        },
      }),
      keys: async () => [],
      delete: async () => true,
    };

    const runSw = new Function('self', 'caches', source);
    runSw(mockSelf, mockCaches);

    const installListener = listeners.get('install');
    let installPromise: Promise<unknown> | undefined;
    installListener!({
      waitUntil(promise: Promise<unknown>) {
        installPromise = promise;
      },
    });
    await installPromise;

    expect(addedRequests).toEqual([
      'https://katariyavivek.github.io/katha/',
      'https://katariyavivek.github.io/katha/assets/index-123.js',
      'https://katariyavivek.github.io/katha/icons/icon.svg',
      'https://katariyavivek.github.io/katha/index.html',
      'https://katariyavivek.github.io/katha/manifest.webmanifest',
    ]);

    const fetchListener = listeners.get('fetch');
    let assetResponse: Promise<unknown> | undefined;
    fetchListener!({
      request: {
        method: 'GET',
        url: 'https://katariyavivek.github.io/katha/assets/index-123.js',
        mode: 'cors',
      },
      respondWith(promise: Promise<unknown>) {
        assetResponse = promise;
      },
    });
    expect(await assetResponse).toEqual({
      url: 'https://katariyavivek.github.io/katha/assets/index-123.js',
    });

    // Requests outside /katha/ must not be intercepted
    let rootIntercepted = false;
    fetchListener!({
      request: {
        method: 'GET',
        url: 'https://katariyavivek.github.io/other-app/',
        mode: 'navigate',
      },
      respondWith() {
        rootIntercepted = true;
      },
    });
    expect(rootIntercepted).toBe(false);
    expect(matchedUrls).toContain('https://katariyavivek.github.io/katha/assets/index-123.js');
  });

  it('keeps the immediately previous precache generation on activate and serves its hashed chunks to open tabs', async () => {
    const source = generateServiceWorkerSource({
      cacheName: `${CACHE_PREFIX}generation03`,
      precacheUrls: ['./', './assets/index-new12345.js', './index.html'],
    });

    const listeners = new Map<string, (event: unknown) => void>();
    const deletedCaches: string[] = [];
    const oldChunkUrl = 'https://katariyavivek.github.io/katha/assets/text-providers-DLlG9nC0.js';
    const previousChunkResponse = { url: oldChunkUrl, from: 'previous-cache' };
    const matchedUrls: string[] = [];

    const mockSelf = {
      location: {
        origin: 'https://katariyavivek.github.io',
        href: 'https://katariyavivek.github.io/katha/sw.js',
      },
      registration: { scope: 'https://katariyavivek.github.io/katha/' },
      addEventListener(type: string, handler: (event: unknown) => void) {
        listeners.set(type, handler);
      },
      skipWaiting: async () => undefined,
      clients: { claim: async () => undefined },
    };
    const mockCaches = {
      open: async () => ({
        addAll: async () => undefined,
        match: async () => undefined,
      }),
      keys: async () => [
        `${CACHE_PREFIX}generation01`,
        `${CACHE_PREFIX}generation02`,
        `${CACHE_PREFIX}generation03`,
        'unrelated-cache',
      ],
      delete: async (key: string) => {
        deletedCaches.push(key);
        return true;
      },
      match: async (url: string) => {
        matchedUrls.push(url);
        return url === oldChunkUrl ? previousChunkResponse : undefined;
      },
    };

    const runSw = new Function('self', 'caches', source);
    runSw(mockSelf, mockCaches);

    const activateListener = listeners.get('activate');
    let activatePromise: Promise<unknown> | undefined;
    activateListener!({
      waitUntil(promise: Promise<unknown>) {
        activatePromise = promise;
      },
    });
    await activatePromise;

    // Only generation01 is deleted; immediately previous generation02 and current generation03 remain
    expect(deletedCaches).toEqual([`${CACHE_PREFIX}generation01`]);

    // A still-open tab requesting a previous-generation hashed chunk gets it from the kept cache
    const fetchListener = listeners.get('fetch');
    let chunkResponse: Promise<unknown> | undefined;
    fetchListener!({
      request: {
        method: 'GET',
        url: oldChunkUrl,
        mode: 'cors',
      },
      respondWith(promise: Promise<unknown>) {
        chunkResponse = promise;
      },
    });
    expect(await chunkResponse).toEqual(previousChunkResponse);
    expect(matchedUrls).toEqual([oldChunkUrl]);

    // Non-asset same-origin GETs are still bypassed
    let nonAssetIntercepted = false;
    fetchListener!({
      request: {
        method: 'GET',
        url: 'https://katariyavivek.github.io/katha/some-other-endpoint',
        mode: 'cors',
      },
      respondWith() {
        nonAssetIntercepted = true;
      },
    });
    expect(nonAssetIntercepted).toBe(false);
  });
});
