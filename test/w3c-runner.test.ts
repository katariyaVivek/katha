import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inflateZipEntryBounded, parseZipEntries } from './security/zip-builder';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const ZIP_MODULE = join(REPO_ROOT, 'scripts', 'w3c-zip.mjs');
const CHECKS_MODULE = join(REPO_ROOT, 'scripts', 'w3c-checks.mjs');
const RUN_SCRIPT = join(REPO_ROOT, 'scripts', 'w3c-run.mjs');
const REPORT_MODULE = join(REPO_ROOT, 'scripts', 'w3c-report.mjs');
const TEST_SUITES_DOC = join(REPO_ROOT, 'docs', 'TEST_SUITES.md');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-w3c-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/w3c-zip.mjs', () => {
  it('packages an unpacked EPUB directory with mimetype first (STORE) and other files deflated', async () => {
    const dir = createTempDir();
    writeFileSync(join(dir, 'mimetype'), 'application/epub+zip');
    mkdirSync(join(dir, 'META-INF'), { recursive: true });
    writeFileSync(join(dir, 'META-INF', 'container.xml'), '<container/>');
    mkdirSync(join(dir, 'EPUB', 'nested'), { recursive: true });
    writeFileSync(join(dir, 'EPUB', 'nested', 'content.xhtml'), '<html/>');

    const mod = (await import(ZIP_MODULE)) as {
      packageEpubDirectory: (dir: string) => Buffer;
      ZIP_METHOD_STORE: number;
      ZIP_METHOD_DEFLATE: number;
    };

    const zipBuf = mod.packageEpubDirectory(dir);
    const parsed = parseZipEntries(zipBuf);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.entries.map((e) => e.name)).toEqual([
      'mimetype',
      'EPUB/nested/content.xhtml',
      'META-INF/container.xml',
    ]);

    const first = parsed.entries[0]!;
    expect(first.method).toBe(mod.ZIP_METHOD_STORE);
    const inflatedMime = inflateZipEntryBounded(first, 1024);
    expect(inflatedMime.ok).toBe(true);
    if (inflatedMime.ok) {
      expect(inflatedMime.data.toString('utf8')).toBe('application/epub+zip');
    }

    for (const entry of parsed.entries.slice(1)) {
      expect(entry.method).toBe(mod.ZIP_METHOD_DEFLATE);
      const inflated = inflateZipEntryBounded(entry, 1024);
      expect(inflated.ok).toBe(true);
    }
  });

  it('supports non-Deflate compressionMethod and multiDisk EOCD packaging options', async () => {
    const dir = createTempDir();
    writeFileSync(join(dir, 'mimetype'), 'application/epub+zip');
    mkdirSync(join(dir, 'META-INF'), { recursive: true });
    writeFileSync(join(dir, 'META-INF', 'container.xml'), '<container/>');
    mkdirSync(join(dir, 'EPUB'), { recursive: true });
    writeFileSync(join(dir, 'EPUB', 'content.xhtml'), '<html/>');

    const mod = (await import(ZIP_MODULE)) as {
      packageEpubDirectory: (dir: string, options?: { compressionMethod?: number; multiDisk?: boolean }) => Buffer;
      ZIP_METHOD_STORE: number;
      ZIP_METHOD_BZIP2: number;
    };

    const nonDeflateBuf = mod.packageEpubDirectory(dir, { compressionMethod: mod.ZIP_METHOD_BZIP2 });
    const parsedNonDeflate = parseZipEntries(nonDeflateBuf);
    expect(parsedNonDeflate.ok).toBe(true);
    if (parsedNonDeflate.ok) {
      expect(parsedNonDeflate.entries[0]?.method).toBe(mod.ZIP_METHOD_STORE);
      for (const entry of parsedNonDeflate.entries.slice(1)) {
        expect(entry.method).toBe(mod.ZIP_METHOD_BZIP2);
      }
    }

    const multiDiskBuf = mod.packageEpubDirectory(dir, { multiDisk: true });
    expect(multiDiskBuf.readUInt32LE(multiDiskBuf.length - 22)).toBe(0x06054b50);
    expect(multiDiskBuf.readUInt16LE(multiDiskBuf.length - 22 + 4)).toBe(1);
  });
});

describe('scripts/w3c-run.mjs', () => {
  it('deletes stale .scores/w3c.json and exits non-zero when .suites/w3c-epub-tests is missing', () => {
    const dir = createTempDir();
    mkdirSync(join(dir, '.scores'), { recursive: true });
    writeFileSync(
      join(dir, '.scores', 'w3c.json'),
      JSON.stringify({
        'w3c.passRate': { value: 0.5, better: 'higher' },
        'w3c.covered': { value: 0.2, better: 'higher' },
      }),
    );

    const res = spawnSync(process.execPath, [RUN_SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('Missing W3C test suite');
    expect(existsSync(join(dir, '.scores', 'w3c.json'))).toBe(false);
  });

  it('excludes xx-* template directories when listing non-template W3C tests', async () => {
    const dir = createTempDir();
    mkdirSync(join(dir, 'cnt-xhtml-support'));
    mkdirSync(join(dir, 'pkg-spine-order'));
    mkdirSync(join(dir, 'xx-epub-template'));
    mkdirSync(join(dir, 'xx-lay-pp-template'));
    mkdirSync(join(dir, 'xx-lay-roll-template'));

    const mod = (await import(RUN_SCRIPT)) as {
      listNonTemplateW3cTests: (testsDir: string) => string[];
    };

    expect(mod.listNonTemplateW3cTests(dir)).toEqual(['cnt-xhtml-support', 'pkg-spine-order']);
  });

  it('parses --skip-build CLI flag and rejects unknown arguments', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      parseW3cRunArgs: (argv?: string[]) => { skipBuild: boolean };
    };

    expect(mod.parseW3cRunArgs([])).toEqual({ skipBuild: false });
    expect(mod.parseW3cRunArgs(['--skip-build'])).toEqual({ skipBuild: true });
    expect(() => mod.parseW3cRunArgs(['--unknown-flag'])).toThrow(/Unknown argument: --unknown-flag/);
  });

  it('rebuilds dist by default even when dist/index.html exists, and handles --skip-build', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      ensureDistBuilt: (
        cwd: string,
        options?: { skipBuild?: boolean; runBuild?: (cwd: string) => void },
      ) => boolean;
    };

    const dirWithDist = createTempDir();
    mkdirSync(join(dirWithDist, 'dist'), { recursive: true });
    writeFileSync(join(dirWithDist, 'dist', 'index.html'), '<!doctype html>');

    let buildCalls = 0;
    const ranDefault = mod.ensureDistBuilt(dirWithDist, {
      runBuild: () => {
        buildCalls += 1;
      },
    });
    expect(ranDefault).toBe(true);
    expect(buildCalls).toBe(1);

    const ranSkipped = mod.ensureDistBuilt(dirWithDist, {
      skipBuild: true,
      runBuild: () => {
        buildCalls += 1;
      },
    });
    expect(ranSkipped).toBe(false);
    expect(buildCalls).toBe(1);

    const dirWithoutDist = createTempDir();
    expect(() => mod.ensureDistBuilt(dirWithoutDist, { skipBuild: true })).toThrow(
      /dist\/index\.html.*--skip-build/,
    );
  });

  it('exits non-zero under --skip-build when dist/index.html is missing', async () => {
    const dir = createTempDir();
    const checksMod = (await import(CHECKS_MODULE)) as {
      W3C_CHECKS: Array<{ id: string }>;
    };
    for (const check of checksMod.W3C_CHECKS) {
      mkdirSync(join(dir, '.suites', 'w3c-epub-tests', 'tests', check.id), { recursive: true });
    }
    mkdirSync(join(dir, '.scores'), { recursive: true });
    writeFileSync(
      join(dir, '.scores', 'w3c.json'),
      JSON.stringify({
        'w3c.passRate': { value: 0.5, better: 'higher' },
        'w3c.covered': { value: 0.2, better: 'higher' },
      }),
    );

    const res = spawnSync(process.execPath, [RUN_SCRIPT, '--skip-build'], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('--skip-build');
    expect(existsSync(join(dir, '.scores', 'w3c.json'))).toBe(false);
  });

  it('allow-lists only preview loopback origin and safe local protocols for HTTP requests', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      isAllowedRequestUrl: (rawUrl: string, allowedOrigin: string) => boolean;
    };
    const origin = 'http://127.0.0.1:4173';

    expect(mod.isAllowedRequestUrl('http://127.0.0.1:4173/', origin)).toBe(true);
    expect(mod.isAllowedRequestUrl('http://127.0.0.1:4173/assets/index.js', origin)).toBe(true);
    expect(mod.isAllowedRequestUrl('data:text/plain;base64,SGk=', origin)).toBe(true);
    expect(mod.isAllowedRequestUrl('blob:http://127.0.0.1:4173/abc', origin)).toBe(true);
    expect(mod.isAllowedRequestUrl('about:blank', origin)).toBe(true);

    expect(mod.isAllowedRequestUrl('https://example.com/script.js', origin)).toBe(false);
    expect(mod.isAllowedRequestUrl('http://127.0.0.1:9999/other', origin)).toBe(false);
    expect(mod.isAllowedRequestUrl('http://localhost:4173/', origin)).toBe(false);
    expect(mod.isAllowedRequestUrl('https://127.0.0.1:4173/', origin)).toBe(false);
    expect(mod.isAllowedRequestUrl('not-a-url', origin)).toBe(false);
  });

  it('allow-lists only ws: connections to the preview loopback origin for WebSockets', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      isAllowedWebSocketUrl: (rawUrl: string, allowedOrigin: string) => boolean;
    };
    const origin = 'http://127.0.0.1:4173';

    expect(mod.isAllowedWebSocketUrl('ws://127.0.0.1:4173/', origin)).toBe(true);
    expect(mod.isAllowedWebSocketUrl('ws://127.0.0.1:4173/hmr', origin)).toBe(true);

    expect(mod.isAllowedWebSocketUrl('wss://127.0.0.1:4173/hmr', origin)).toBe(false);
    expect(mod.isAllowedWebSocketUrl('ws://127.0.0.1:9999/hmr', origin)).toBe(false);
    expect(mod.isAllowedWebSocketUrl('ws://localhost:4173/hmr', origin)).toBe(false);
    expect(mod.isAllowedWebSocketUrl('ws://example.com/socket', origin)).toBe(false);
    expect(mod.isAllowedWebSocketUrl('http://127.0.0.1:4173/', origin)).toBe(false);
    expect(mod.isAllowedWebSocketUrl('not-a-url', origin)).toBe(false);
  });

  it('fails passing checks when blockedUrls is non-empty while preserving existing failure details', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      finalizeCheckOutcome: (
        outcome: { pass: boolean; detail: string },
        blockedUrls: string[],
      ) => { pass: boolean; detail: string };
    };

    expect(mod.finalizeCheckOutcome({ pass: true, detail: 'Rendered chapter' }, [])).toEqual({
      pass: true,
      detail: 'Rendered chapter',
    });

    const forcedFail = mod.finalizeCheckOutcome(
      { pass: true, detail: 'Rendered chapter' },
      ['https://evil.example/a.js', 'wss://evil.example/ws'],
    );
    expect(forcedFail.pass).toBe(false);
    expect(forcedFail.detail).toContain('https://evil.example/a.js');
    expect(forcedFail.detail).toContain('wss://evil.example/ws');

    const preservedFail = mod.finalizeCheckOutcome(
      {
        pass: false,
        detail: 'Reader attempted outbound network request(s) without consent: https://evil.example/a.js',
      },
      ['https://evil.example/a.js'],
    );
    expect(preservedFail).toEqual({
      pass: false,
      detail: 'Reader attempted outbound network request(s) without consent: https://evil.example/a.js',
    });
  });

  it('fulfills only exact allowlisted top-level document navigations locally and aborts all other outbound requests', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      SYNTHETIC_DOCUMENT_HTML: string;
      createContextRouteHandler: (
        allowedOrigin: string,
        blockedUrls: string[],
        syntheticDocumentUrls?: string[],
      ) => (route: {
        request: () => {
          url: () => string;
          resourceType: () => string;
          isNavigationRequest: () => boolean;
          frame: () => { parentFrame: () => unknown };
        };
        continue: () => Promise<void>;
        fulfill: (opts: { status: number; contentType: string; body: string }) => Promise<void>;
        abort: (reason: string) => Promise<void>;
      }) => Promise<void>;
    };

    const allowedOrigin = 'http://127.0.0.1:4173';
    const allowlistedUrl = 'https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links';
    const blockedUrls: string[] = [];
    const handler = mod.createContextRouteHandler(allowedOrigin, blockedUrls, [allowlistedUrl]);

    const invoke = async (opts: {
      url: string;
      resourceType?: string;
      isNavigationRequest?: boolean;
      hasParentFrame?: boolean;
    }) => {
      const actions: Array<{ type: string; payload?: unknown }> = [];
      await handler({
        request: () => ({
          url: () => opts.url,
          resourceType: () => opts.resourceType ?? 'document',
          isNavigationRequest: () => opts.isNavigationRequest ?? true,
          frame: () => ({
            parentFrame: () => (opts.hasParentFrame ? {} : null),
          }),
        }),
        continue: async () => {
          actions.push({ type: 'continue' });
        },
        fulfill: async (payload) => {
          actions.push({ type: 'fulfill', payload });
        },
        abort: async (reason) => {
          actions.push({ type: 'abort', payload: reason });
        },
      });
      return actions;
    };

    // 1. Loopback origin still continues normally
    expect(await invoke({ url: 'http://127.0.0.1:4173/index.html' })).toEqual([{ type: 'continue' }]);

    // 2. Exact allowlisted top-level document request (without #fragment, as sent over HTTP) is fulfilled locally
    const fulfilled = await invoke({ url: 'https://www.w3.org/TR/epub-rs-33/' });
    expect(fulfilled).toEqual([
      {
        type: 'fulfill',
        payload: {
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: mod.SYNTHETIC_DOCUMENT_HTML,
        },
      },
    ]);
    expect(blockedUrls).toEqual([]);

    // 3. Subresource request to the exact same URL is aborted and recorded in blockedUrls
    expect(await invoke({ url: 'https://www.w3.org/TR/epub-rs-33/', resourceType: 'script', isNavigationRequest: false })).toEqual([
      { type: 'abort', payload: 'blockedbyclient' },
    ]);

    // 4. Subframe (iframe) document request to the allowlisted URL is aborted and recorded
    expect(await invoke({ url: 'https://www.w3.org/TR/epub-rs-33/', hasParentFrame: true })).toEqual([
      { type: 'abort', payload: 'blockedbyclient' },
    ]);

    // 5. Other external URLs (different path/query/origin) are aborted and recorded
    expect(await invoke({ url: 'https://www.w3.org/TR/epub-rs-33/?extra=1' })).toEqual([
      { type: 'abort', payload: 'blockedbyclient' },
    ]);
    expect(await invoke({ url: 'https://www.w3.org/favicon.ico', resourceType: 'image', isNavigationRequest: false })).toEqual([
      { type: 'abort', payload: 'blockedbyclient' },
    ]);
    expect(await invoke({ url: 'https://example.com/' })).toEqual([
      { type: 'abort', payload: 'blockedbyclient' },
    ]);

    expect(blockedUrls).toEqual([
      'https://www.w3.org/TR/epub-rs-33/',
      'https://www.w3.org/TR/epub-rs-33/',
      'https://www.w3.org/TR/epub-rs-33/?extra=1',
      'https://www.w3.org/favicon.ico',
      'https://example.com/',
    ]);
  });
});

describe('scripts/w3c-report.mjs', () => {
  it('parses vendor reports (true vs true+false, ignoring null and n/a) and generates SCORES.md', async () => {
    const dir = createTempDir();
    const reportsDir = join(dir, 'reports');
    mkdirSync(reportsDir, { recursive: true });

    writeFileSync(
      join(reportsDir, 'alpha.json'),
      JSON.stringify({
        name: 'Alpha Reader',
        variant: 'Web',
        date: '2026-01-01',
        tests: {
          a: true,
          b: true,
          c: false,
          d: null,
          e: 'n/a',
        },
      }),
    );
    writeFileSync(
      join(reportsDir, 'beta.json'),
      JSON.stringify({
        name: 'Beta Reader',
        variant: 'iOS',
        date: '2026-02-01',
        tests: {
          a: false,
          b: true,
          c: null,
        },
      }),
    );

    const outPath = join(dir, 'docs', 'SCORES.md');
    const mod = (await import(REPORT_MODULE)) as {
      generateW3cReport: (opts: Record<string, unknown>) => {
        outputPath: string;
        vendorCount: number;
        markdown: string;
      };
    };

    const res = mod.generateW3cReport({
      cwd: dir,
      reportsDir,
      outputPath: outPath,
      totalTests: 206,
      coveredCount: 53,
      commitSha: 'a5cbe27869c1dcf5c93f28852d89f735a38e14c7',
      katha: { passRate: 0.660377, covered: 0.257282 },
    });

    expect(res.vendorCount).toBe(2);
    expect(existsSync(outPath)).toBe(true);
    const md = readFileSync(outPath, 'utf8');
    expect(md).toContain('**Katha**');
    expect(md).toContain('Alpha Reader');
    expect(md).toContain('66.7%'); // 2 / 3
    expect(md).toContain('2 / 3');
    expect(md).toContain('Beta Reader');
    expect(md).toContain('50.0%'); // 1 / 2
    expect(md).toContain('1 / 2');
  });
});

describe('W3C automated check inventory consistency', () => {
  it('lists every automated check in scripts/w3c-checks.mjs uniquely in docs/TEST_SUITES.md', async () => {
    const mod = (await import(CHECKS_MODULE)) as {
      W3C_CHECKS: Array<{ id: string; group: string; description: string; initPage?: unknown }>;
    };
    const doc = readFileSync(TEST_SUITES_DOC, 'utf8');

    expect(mod.W3C_CHECKS.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    for (const check of mod.W3C_CHECKS) {
      expect(seen.has(check.id), `Duplicate check ID "${check.id}"`).toBe(false);
      seen.add(check.id);
      expect(check.initPage, `W3C check "${check.id}" must not define a pre-load initPage hook`).toBeUndefined();
      expect(doc, `docs/TEST_SUITES.md must list W3C test ID "${check.id}"`).toContain(
        `| \`${check.id}\` |`,
      );
    }
  });
});
