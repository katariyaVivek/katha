import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { runAxeScan } from './a11y';
import { allowLocalOrigin, expect, test } from './fixtures';

const PAGES_BASE_PATH = '/katha/';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

interface WebAppManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

interface WebAppManifest {
  name: string;
  short_name: string;
  display: string;
  start_url: string;
  scope: string;
  icons: WebAppManifestIcon[];
}

interface RecordedCspViolation {
  violatedDirective: string;
  effectiveDirective: string;
  blockedURI: string;
}

function createPagesFixtureEpub(title = 'Harbor Light'): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:11111111-2222-4333-8444-555555555555</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>Nadia Sen</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: Low Tide</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: Breakwater</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Low Tide</h1>
    <p>Morning mist lifted slowly from the wooden pier.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: Breakwater</h1>
    <p>Seagulls circled above the stone lighthouse at noon.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
  ]);
}

async function waitForChapterFrameWithText(page: Page, expectedText: string): Promise<Frame> {
  let matchedFrame: Frame | null = null;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          try {
            const text = await frame.evaluate(() => document.body?.textContent ?? '');
            if (text.includes(expectedText)) {
              matchedFrame = frame;
              return true;
            }
          } catch {
            // Frame may still be navigating
          }
        }
        return false;
      },
      { timeout: 10_000, message: `Expected blob: chapter iframe containing "${expectedText}"` },
    )
    .toBe(true);
  return matchedFrame!;
}

async function waitForControllingServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const activeWorker = registration.active;
    if (!activeWorker) {
      throw new Error('Expected active service worker registration');
    }
    if (activeWorker.state !== 'activated') {
      await new Promise<void>((resolveReady, rejectReady) => {
        const onStateChange = () => {
          if (activeWorker.state === 'activated') {
            activeWorker.removeEventListener('statechange', onStateChange);
            resolveReady();
          } else if (activeWorker.state === 'redundant') {
            activeWorker.removeEventListener('statechange', onStateChange);
            rejectReady(new Error('Service worker became redundant before activating'));
          }
        };
        activeWorker.addEventListener('statechange', onStateChange);
        onStateChange();
      });
    }
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolveReady) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolveReady(), {
          once: true,
        });
      });
    }
  });
}

function startSubpathStaticServer(rootDir: string, basePath: string): Promise<{
  server: http.Server;
  origin: string;
}> {
  const resolvedRoot = resolve(rootDir);
  const trimmedBase = basePath.replace(/\/$/, '');

  const server = http.createServer((req, res) => {
    const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = requestUrl.pathname;

    // Mirror GitHub Pages behavior: /katha redirects to /katha/
    if (pathname === trimmedBase) {
      res.writeHead(301, { Location: basePath });
      res.end();
      return;
    }

    // Strictly reject anything outside /katha/ so leaked root-relative paths fail loudly
    if (!pathname.startsWith(basePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const relPath = pathname.slice(basePath.length) || 'index.html';
    const candidate = resolve(resolvedRoot, normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, ''));
    if (!candidate.startsWith(resolvedRoot) || !existsSync(candidate)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const finalPath = statSync(candidate).isDirectory() ? join(candidate, 'index.html') : candidate;
    if (!existsSync(finalPath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const contentType = MIME_TYPES[extname(finalPath).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(readFileSync(finalPath));
  });

  return new Promise((resolveServer, rejectServer) => {
    server.once('error', rejectServer);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        rejectServer(new Error('Expected TCP address for subpath static server'));
        return;
      }
      resolveServer({
        server,
        origin: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

test.describe('GitHub Pages /katha/ deployment smoke test', () => {
  let pagesDistDir = '';
  let pagesServer: http.Server | null = null;
  let pagesOrigin = '';
  let releaseOrigin: (() => void) | null = null;

  test.beforeAll(async () => {
    pagesDistDir = mkdtempSync(join(tmpdir(), 'katha-pages-dist-'));
    const viteBin = resolve(process.cwd(), 'node_modules/vite/bin/vite.js');
    execFileSync(
      process.execPath,
      [viteBin, 'build', '--mode', 'pages', '--outDir', pagesDistDir, '--emptyOutDir'],
      {
        cwd: process.cwd(),
        stdio: 'pipe',
      },
    );

    const started = await startSubpathStaticServer(pagesDistDir, PAGES_BASE_PATH);
    pagesServer = started.server;
    pagesOrigin = started.origin;
    releaseOrigin = allowLocalOrigin(pagesOrigin);
  });

  test.afterAll(async () => {
    releaseOrigin?.();
    releaseOrigin = null;
    if (pagesServer) {
      await new Promise<void>((resolveClose) => pagesServer!.close(() => resolveClose()));
      pagesServer = null;
    }
    if (pagesDistDir) {
      rmSync(pagesDistDir, { recursive: true, force: true });
      pagesDistDir = '';
    }
  });

  test('loads under /katha/ with intact CSP, manifest, icons, /katha/ SW scope, fixture book, and offline reload', async ({
    page,
    context,
    request,
  }, testInfo) => {
    const pagesUrl = `${pagesOrigin}${PAGES_BASE_PATH}`;
    const failedResponses: string[] = [];
    const pageErrors: string[] = [];
    const cspConsoleMessages: string[] = [];

    page.on('response', (response) => {
      if (response.status() >= 400) {
        failedResponses.push(`${response.status()} ${response.url()}`);
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('console', (message) => {
      if (/content security policy|csp/i.test(message.text())) {
        cspConsoleMessages.push(`${message.type()}: ${message.text()}`);
      }
    });

    await page.addInitScript(() => {
      const violations: RecordedCspViolation[] = [];
      (window as unknown as { __cspViolations: RecordedCspViolation[] }).__cspViolations = violations;
      document.addEventListener('securitypolicyviolation', (event) => {
        violations.push({
          violatedDirective: event.violatedDirective,
          effectiveDirective: event.effectiveDirective,
          blockedURI: event.blockedURI,
        });
      });
    });

    // Verify /katha redirects cleanly to /katha/ and library loads
    await page.goto(`${pagesOrigin}/katha`, { waitUntil: 'networkidle' });
    expect(page.url()).toBe(pagesUrl);
    await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
    await expect(page.locator('#epub-file-input')).toBeAttached();

    // Verify built index.html references /katha/assets/
    const scriptSrc = await page.locator('head script[type="module"]').getAttribute('src');
    const styleHref = await page.locator('head link[rel="stylesheet"]').getAttribute('href');
    expect(scriptSrc).toMatch(/^\/katha\/assets\/.+\.js$/);
    expect(styleHref).toMatch(/^\/katha\/assets\/.+\.css$/);

    // Verify CSP meta tag still holds with zero violations
    const cspContent =
      (await page.locator('head meta[http-equiv="Content-Security-Policy"]').getAttribute('content')) ?? '';
    expect(cspContent).toContain("default-src 'self'");
    expect(cspContent).toContain("script-src 'self'");
    expect(cspContent).toContain("object-src 'none'");
    expect(cspContent).toContain("base-uri 'self'");
    expect(cspContent).toContain("form-action 'self'");

    // Verify manifest and icons resolve under /katha/
    const manifestHref = await page.locator('head link[rel="manifest"]').getAttribute('href');
    expect(manifestHref).toBeTruthy();
    const resolvedManifestUrl = new URL(manifestHref!, pagesUrl).href;
    expect(resolvedManifestUrl).toBe(`${pagesUrl}manifest.webmanifest`);

    const manifestResponse = await request.get(resolvedManifestUrl);
    expect(manifestResponse.status()).toBe(200);
    const manifest = (await manifestResponse.json()) as WebAppManifest;
    expect(new URL(manifest.start_url, resolvedManifestUrl).href).toBe(pagesUrl);
    expect(new URL(manifest.scope, resolvedManifestUrl).href).toBe(pagesUrl);

    for (const icon of manifest.icons) {
      const iconUrl = new URL(icon.src, resolvedManifestUrl).href;
      expect(iconUrl.startsWith(`${pagesUrl}icons/`)).toBe(true);
      const iconResponse = await request.get(iconUrl);
      expect(iconResponse.status(), `Expected 200 for ${iconUrl}`).toBe(200);
      expect(iconResponse.headers()['content-type']).toContain(icon.type);
    }

    // Verify service worker registers at /katha/sw.js with /katha/ scope
    await waitForControllingServiceWorker(page);
    const swInfo = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return {
        scope: registration.scope,
        scriptURL: registration.active?.scriptURL ?? null,
        state: registration.active?.state ?? null,
        hasController: navigator.serviceWorker.controller !== null,
      };
    });
    expect(swInfo.scope).toBe(pagesUrl);
    expect(swInfo.scriptURL).toBe(`${pagesUrl}sw.js`);
    expect(swInfo.state).toBe('activated');
    expect(swInfo.hasController).toBe(true);

    await runAxeScan(page, testInfo, 'Pages /katha/ library view');

    // Open a fixture book and verify it renders
    await page.locator('#epub-file-input').setInputFiles({
      name: 'harbor-light.epub',
      mimeType: 'application/epub+zip',
      buffer: createPagesFixtureEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Light' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Morning mist lifted slowly from the wooden pier.');

    await runAxeScan(page, testInfo, 'Pages /katha/ reader view');

    // Return to library so we verify reloading the library offline
    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
    await expect(page.locator('#book-list')).toContainText('Harbor Light');

    // Go offline, reload /katha/, and verify library + stored book + navigation work offline
    await context.setOffline(true);
    try {
      await page.reload({ waitUntil: 'load' });
      expect(page.url()).toBe(pagesUrl);
      await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
      await expect(page.locator('#book-list')).toContainText('Harbor Light');

      await page.getByRole('button', { name: 'Read Harbor Light' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Harbor Light' })).toBeVisible();
      await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
      await waitForChapterFrameWithText(page, 'Morning mist lifted slowly from the wooden pier.');

      await page.getByRole('button', { name: 'Next section' }).click();
      await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
      await waitForChapterFrameWithText(page, 'Seagulls circled above the stone lighthouse at noon.');

      // Verify all precached URLs live strictly under /katha/ and no book data is cached
      const cachedUrls = await page.evaluate(async () => {
        const urls: string[] = [];
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          for (const req of await cache.keys()) {
            urls.push(req.url);
          }
        }
        return urls.sort();
      });

      expect(cachedUrls).toContain(pagesUrl);
      expect(cachedUrls).toContain(`${pagesUrl}index.html`);
      expect(cachedUrls).toContain(`${pagesUrl}manifest.webmanifest`);
      expect(cachedUrls.some((url) => url.startsWith(`${pagesUrl}assets/`) && url.endsWith('.js'))).toBe(true);
      expect(cachedUrls.some((url) => url.startsWith(`${pagesUrl}assets/`) && url.endsWith('.css'))).toBe(true);
      for (const cachedUrl of cachedUrls) {
        expect(cachedUrl.startsWith(pagesUrl)).toBe(true);
        expect(cachedUrl).not.toMatch(/\.epub(\?|$)/i);
        expect(cachedUrl).not.toMatch(/^blob:/i);
        expect(cachedUrl).not.toMatch(/^data:/i);
      }
    } finally {
      await context.setOffline(false);
    }

    const cspViolations = await page.evaluate(
      () => (window as unknown as { __cspViolations: RecordedCspViolation[] }).__cspViolations,
    );
    expect(cspViolations).toEqual([]);
    expect(cspConsoleMessages).toEqual([]);
    expect(failedResponses).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
