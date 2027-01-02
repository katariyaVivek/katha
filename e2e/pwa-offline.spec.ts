import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { expect, test } from './fixtures';

interface WebAppManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

interface WebAppManifest {
  name: string;
  short_name: string;
  description: string;
  display: string;
  start_url: string;
  scope: string;
  background_color: string;
  theme_color: string;
  icons: WebAppManifestIcon[];
}

function createOfflineTestEpub(title = 'The Lantern Harbor'): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>Mira Solis</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: Fog at the Pier</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: The Bell Tower</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Fog at the Pier</h1>
    <p>The harbor bells rang softly across the water at dusk.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: The Bell Tower</h1>
    <p>Lanterns flickered along the stone steps above the quay.</p>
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
      await new Promise<void>((resolve, reject) => {
        const onStateChange = () => {
          if (activeWorker.state === 'activated') {
            activeWorker.removeEventListener('statechange', onStateChange);
            resolve();
          } else if (activeWorker.state === 'redundant') {
            activeWorker.removeEventListener('statechange', onStateChange);
            reject(new Error('Service worker became redundant before activating'));
          }
        };
        activeWorker.addEventListener('statechange', onStateChange);
        onStateChange();
      });
    }
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
      });
    }
  });
}

test.describe('installable PWA and offline reading', () => {
  test('serves a valid relative web app manifest, icons, theme-color, and active service worker', async ({
    page,
    request,
  }) => {
    await page.goto('/');

    const manifestLink = page.locator('head link[rel="manifest"]');
    await expect(manifestLink).toHaveCount(1);
    await expect(manifestLink).toHaveAttribute('href', './manifest.webmanifest');

    const themeColorMeta = page.locator('head meta[name="theme-color"]');
    await expect(themeColorMeta).toHaveCount(1);
    await expect(themeColorMeta).toHaveAttribute('content', '#1b1917');

    const manifestResponse = await request.get('/manifest.webmanifest');
    expect(manifestResponse.status()).toBe(200);
    const manifest = (await manifestResponse.json()) as WebAppManifest;

    expect(manifest.name).toBe('Katha');
    expect(manifest.short_name).toBe('Katha');
    expect(manifest.description.length).toBeGreaterThan(0);
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('./');
    expect(manifest.scope).toBe('./');
    expect(manifest.background_color).toBe('#f9f6f0');
    expect(manifest.theme_color).toBe('#1b1917');

    expect(manifest.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          src: './icons/icon-192.png',
          sizes: '192x192',
          type: 'image/png',
        }),
        expect.objectContaining({
          src: './icons/icon-512.png',
          sizes: '512x512',
          type: 'image/png',
        }),
        expect.objectContaining({
          src: './icons/icon-maskable-512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        }),
        expect.objectContaining({
          src: './icons/icon.svg',
          type: 'image/svg+xml',
        }),
      ]),
    );

    for (const icon of manifest.icons) {
      const iconPath = icon.src.replace(/^\.\//, '/');
      const iconResponse = await request.get(iconPath);
      expect(iconResponse.status(), `Expected 200 for ${icon.src}`).toBe(200);
      expect(iconResponse.headers()['content-type']).toContain(icon.type);
      const body = await iconResponse.body();
      expect(body.byteLength, `Expected non-empty body for ${icon.src}`).toBeGreaterThan(0);
    }

    await waitForControllingServiceWorker(page);

    const swState = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return {
        scriptURL: registration.active?.scriptURL ?? null,
        state: registration.active?.state ?? null,
        hasController: navigator.serviceWorker.controller !== null,
      };
    });

    expect(swState.scriptURL).toMatch(/\/sw\.js$/);
    expect(swState.state).toBe('activated');
    expect(swState.hasController).toBe(true);
  });

  test('reloads offline from the service worker, opens a stored EPUB, navigates sections, and keeps book data out of Cache Storage', async ({
    page,
    context,
    baseURL,
  }) => {
    expect(baseURL).toBeDefined();
    const expectedOrigin = new URL(baseURL!).origin;

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.goto('/');
    await waitForControllingServiceWorker(page);

    // Import an EPUB while online so it is stored in IndexedDB, then return to library
    const epubBuffer = createOfflineTestEpub();
    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor.epub',
      mimeType: 'application/epub+zip',
      buffer: epubBuffer,
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
    await expect(page.locator('#book-list')).toContainText('The Lantern Harbor');

    // Switch browser context offline and reload the app shell from the service worker
    await context.setOffline(true);
    try {
      await page.reload({ waitUntil: 'load' });
      await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
      await expect(page.locator('#book-list')).toContainText('The Lantern Harbor');

      // Open the stored EPUB and navigate sections completely offline
      await page.getByRole('button', { name: 'Read The Lantern Harbor' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
      await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
      await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

      await page.getByRole('button', { name: 'Next section' }).click();
      await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
      await waitForChapterFrameWithText(page, 'Lanterns flickered along the stone steps above the quay.');

      await page.getByRole('button', { name: 'Previous section' }).click();
      await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
      await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

      // Inspect Cache Storage to ensure only app shell assets are cached and no book data exists
      const cacheSummary = await page.evaluate(async () => {
        const cacheNames = await caches.keys();
        const entries: Record<string, string[]> = {};
        for (const name of cacheNames) {
          const cache = await caches.open(name);
          const requests = await cache.keys();
          entries[name] = requests.map((req) => req.url).sort();
        }
        return { cacheNames, entries };
      });

      expect(cacheSummary.cacheNames.length).toBeGreaterThanOrEqual(1);
      for (const name of cacheSummary.cacheNames) {
        expect(name).toMatch(/^katha-shell-[0-9a-f]{12}$/);
      }

      const allCachedUrls = Object.values(cacheSummary.entries).flat();
      expect(allCachedUrls.length).toBeGreaterThan(0);
      expect(allCachedUrls).toContain(`${expectedOrigin}/`);
      expect(allCachedUrls).toContain(`${expectedOrigin}/index.html`);
      expect(allCachedUrls).toContain(`${expectedOrigin}/manifest.webmanifest`);
      expect(allCachedUrls.some((url) => url.startsWith(`${expectedOrigin}/assets/`) && url.endsWith('.js'))).toBe(
        true,
      );
      expect(allCachedUrls.some((url) => url.startsWith(`${expectedOrigin}/assets/`) && url.endsWith('.css'))).toBe(
        true,
      );

      for (const cachedUrl of allCachedUrls) {
        expect(cachedUrl.startsWith(expectedOrigin)).toBe(true);
        expect(cachedUrl).not.toMatch(/\.epub(\?|$)/i);
        expect(cachedUrl).not.toMatch(/^blob:/i);
        expect(cachedUrl).not.toMatch(/^data:/i);
      }

      expect(pageErrors).toEqual([]);
    } finally {
      await context.setOffline(false);
    }
  });
});
