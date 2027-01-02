import type { Frame, Page } from '@playwright/test';
import sampleFixtureData from '../test/fixtures/ai/sample-scene-illustrations.json' with { type: 'json' };
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility, runAxeScan, runThemeMatrixAxeSweep } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';
import { clickIllustrateScene, closeReadingSettings, openMoreMenu, openReadingSettings, toggleWhosWho } from './toolbar-helpers';

const CHAPTER_2_SPOILER = 'SPOILER_SECRET_VOLCANO_ERUPTION';
const RECORDED_PNG_BASE64 = sampleFixtureData.defaultFixture.imageBase64;

async function routeOpenAiSuccess(page: Page): Promise<void> {
  await page.route('https://api.openai.com/v1/images/generations', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        created: 1700000000,
        data: [{ b64_json: RECORDED_PNG_BASE64 }],
      }),
    });
  });
}

function createTwoChapterEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-2222-4333-8444-555555555555</dc:identifier>
    <dc:title>Harbor Watch</dc:title>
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
        <li><a href="chapter2.xhtml">Chapter 2: The Distant Mountain</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Fog at the Pier</h1>
    <p>Captain Rowan stood at the weathered stone pier beside Clara Vance as evening fog rolled over the quiet harbor.</p>
    <p>A brass lantern glowed above the moored skiff while gulls wheeled over the dark water.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: The Distant Mountain</h1>
    <p>Far inland, ${CHAPTER_2_SPOILER} lit up the midnight clouds and startled the valley.</p>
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

async function openSampleBook(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('#epub-file-input').setInputFiles({
    name: 'harbor-watch.epub',
    mimeType: 'application/epub+zip',
    buffer: createTwoChapterEpub(),
  });
  await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
  await waitForChapterFrameWithText(page, 'Captain Rowan stood at the weathered stone pier');
}

async function enableIllustrationsInSettings(
  page: Page,
  apiKey = 'img-demo-placeholder-4321',
): Promise<void> {
  await page.route('https://api.openai.com/v1/models', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [{ id: 'gpt-image-1' }, { id: 'dall-e-3' }] }),
    });
  });
  await openReadingSettings(page);
  await page.getByRole('tab', { name: 'AI' }).click();
  const illustrationsHeading = page.locator('#ai-illustrations-heading');
  await expect(illustrationsHeading).toBeVisible();
  if ((await illustrationsHeading.getAttribute('aria-expanded')) !== 'true') {
    await illustrationsHeading.click();
  }
  await expect(page.locator('#ai-illustrations-api-key-input')).toBeVisible();

  await page.locator('#ai-illustrations-api-key-input').fill(apiKey);
  await page.getByRole('button', { name: 'Save illustration key' }).click();
  await expect(page.locator('#ai-illustrations-saved-key-mask')).toContainText('••••••••4321');
  await page.locator('#ai-illustrations-enabled-toggle').check();
  await expect(page.locator('#ai-illustrations-enabled-toggle')).toBeChecked();

  // Close Reading settings so the reader toolbar and viewport are unobstructed
  const sheetClose = page.locator('#bottom-sheet-close');
  if (await sheetClose.isVisible().catch(() => false)) {
    await sheetClose.click();
    await expect(page.getByRole('complementary', { name: 'Reading settings' })).toBeHidden();
  } else {
    await closeReadingSettings(page);
  }
}

async function countStoredIllustrations(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const req = indexedDB.open('katha-library');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('illustrations', 'readonly');
          const countReq = tx.objectStore('illustrations').count();
          countReq.onsuccess = () => {
            const count = countReq.result;
            db.close();
            resolve(count);
          };
          countReq.onerror = () => {
            db.close();
            reject(countReq.error);
          };
        };
      }),
  );
}

test.describe('Scene illustrations foundation (offline, no-spoiler, AI-labelled)', () => {
  test('Settings › AI › Illustrations is off by default, discloses cost/recipient, stores masked key only in IndexedDB with zero network calls, and removes in one step', async ({
    page,
    offlineGuard,
  }) => {
    const consoleMessages: string[] = [];
    page.on('console', (msg) => consoleMessages.push(msg.text()));
    const cspViolations: string[] = [];
    page.on('pageerror', (err) => cspViolations.push(String(err)));

    await openSampleBook(page);

    // Reader action is disabled when illustrations are off
    await expect(page.locator('#illustrate-scene-button')).toHaveAttribute('aria-disabled', 'true');

    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    const illustrationsButtonRole = page.getByRole('button', {
      name: 'Illustrations',
      exact: true,
    });
    const illustrationsHeadingRole = page.getByRole('heading', {
      level: 3,
      name: 'Illustrations',
      exact: true,
    });
    const illustrationsRegionRole = page.getByRole('region', {
      name: 'Illustrations',
      exact: true,
    });
    await expect(illustrationsButtonRole).toBeVisible();
    await expect(illustrationsHeadingRole).toBeVisible();
    await expect(illustrationsRegionRole).toBeVisible();
    await expect(illustrationsHeadingRole.locator('#ai-illustrations-heading')).toBeVisible();
    await page.locator('#ai-illustrations-heading').click();
    await expect(page.locator('#ai-illustrations-disclosure')).toBeVisible();
    await expect(illustrationsButtonRole).toBeVisible();
    await expect(illustrationsHeadingRole).toBeVisible();
    await expect(illustrationsRegionRole).toBeVisible();

    // Default state: off, toggle disabled until key saved, plain-language disclosure visible
    await expect(page.locator('#ai-illustrations-enabled-toggle')).not.toBeChecked();
    await expect(page.locator('#ai-illustrations-enabled-toggle')).toBeDisabled();
    await expect(page.locator('#ai-illustrations-disclosure')).toContainText('short scene description');
    await expect(page.locator('#ai-illustrations-disclosure')).toContainText('OpenAI (api.openai.com)');
    await expect(page.locator('#ai-illustrations-disclosure')).toContainText('costs you money');

    // Empty submit shows accessible alert linked via aria-describedby; whitespace keeps it; non-empty input clears it
    const illustrationsKeyInput = page.locator('#ai-illustrations-api-key-input');
    const illustrationsKeyError = page.locator('#ai-illustrations-key-error');
    await expect(illustrationsKeyInput).toHaveAttribute('aria-describedby', 'ai-illustrations-key-error');
    await page.getByRole('button', { name: 'Save illustration key' }).click();
    await expect(illustrationsKeyError).toBeVisible();
    await expect(illustrationsKeyInput).toHaveAttribute('aria-invalid', 'true');
    await expect(illustrationsKeyInput).toHaveAttribute('aria-errormessage', 'ai-illustrations-key-error');

    await illustrationsKeyInput.fill('   ');
    await expect(illustrationsKeyError).toBeVisible();
    await expect(illustrationsKeyInput).toHaveAttribute('aria-invalid', 'true');

    await illustrationsKeyInput.fill('draft-key');
    await expect(illustrationsKeyError).toBeHidden();
    await expect(illustrationsKeyInput).not.toHaveAttribute('aria-invalid', 'true');
    await illustrationsKeyInput.fill('');

    // Switching provider updates model list and disclosure recipient
    await page.route('https://generativelanguage.googleapis.com/v1beta/models*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          models: [
            {
              name: 'models/imagen-3.0-generate-002',
              displayName: 'Imagen 3',
              supportedGenerationMethods: ['predict'],
            },
            {
              name: 'models/imagen-3.0-fast-generate-001',
              displayName: 'Imagen 3 Fast',
              supportedGenerationMethods: ['predict'],
            },
          ],
        }),
      });
    });
    await page.locator('#ai-illustrations-provider').selectOption('google');
    await expect(page.locator('#ai-illustrations-disclosure')).toContainText('Google (generativelanguage.googleapis.com)');
    await page.locator('#ai-illustrations-model').selectOption('imagen-3.0-fast-generate-001');

    // Save a placeholder key — zero network calls, masked in UI, IndexedDB-only
    const secretKey = 'img-placeholder-secret-7890';
    await illustrationsKeyInput.fill(secretKey);
    await page.getByRole('button', { name: 'Save illustration key' }).click();

    await expect(page.locator('#ai-illustrations-api-key-input')).toHaveValue('');
    await expect(page.locator('#ai-illustrations-saved-key-mask')).toHaveText('Saved illustration key: ••••••••7890');
    await expect(page.locator('#ai-illustrations-enabled-toggle')).toBeEnabled();

    // Ensure secret key never leaked to Web Storage, URL, DOM text, or console
    const leakCheck = await page.evaluate((secret) => {
      const ls = Object.entries(localStorage).map(([k, v]) => `${k}=${v}`).join('\n');
      const ss = Object.entries(sessionStorage).map(([k, v]) => `${k}=${v}`).join('\n');
      const domText = document.documentElement.textContent ?? '';
      return {
        inLocalStorage: ls.includes(secret),
        inSessionStorage: ss.includes(secret),
        inDomText: domText.includes(secret),
      };
    }, secretKey);
    expect(leakCheck).toEqual({ inLocalStorage: false, inSessionStorage: false, inDomText: false });
    expect(page.url()).not.toContain(secretKey);
    expect(consoleMessages.some((m) => m.includes(secretKey))).toBe(false);

    // Verify stored in IndexedDB katha-library v7 aiSettings store under key 'illustrations'
    const stored = await page.evaluate(
      () =>
        new Promise<{ version: number; record: Record<string, unknown> | null }>((resolve, reject) => {
          const req = indexedDB.open('katha-library');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const version = db.version;
            const tx = db.transaction('aiSettings', 'readonly');
            const getReq = tx.objectStore('aiSettings').get('illustrations');
            getReq.onsuccess = () => {
              const record = (getReq.result as Record<string, unknown> | undefined) ?? null;
              db.close();
              resolve({ version, record });
            };
            getReq.onerror = () => {
              db.close();
              reject(getReq.error);
            };
          };
        }),
    );
    expect(stored.version).toBe(7);
    expect(stored.record?.apiKey).toBe(secretKey);
    expect(stored.record?.apiKeys).toEqual({ google: secretKey });
    expect(stored.record?.provider).toBe('google');
    expect(stored.record?.model).toBe('imagen-3.0-fast-generate-001');
    expect(stored.record?.enabled).toBe(false);

    // Enable illustrations and verify persistence across reload
    await page.locator('#ai-illustrations-enabled-toggle').check();
    await expect(page.locator('#illustrate-scene-button')).not.toHaveAttribute('aria-disabled', 'true');

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Captain Rowan stood at the weathered stone pier');
    await expect(page.locator('#illustrate-scene-button')).not.toHaveAttribute('aria-disabled', 'true');

    // One-step removal clears key and disables action
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-illustrations-heading').click();
    await page.getByRole('button', { name: 'Remove illustration key' }).click();
    await expect(page.locator('#ai-illustrations-saved-key-box')).toBeHidden();
    await expect(page.locator('#ai-illustrations-enabled-toggle')).toBeDisabled();
    await expect(page.locator('#illustrate-scene-button')).toHaveAttribute('aria-disabled', 'true');

    expect(cspViolations).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });

  test('Illustrate this scene opens AI-made dialog without spoilers, supports Discard and Save, lists in Map Timeline, and deletes with book', async ({
    page,
    offlineGuard,
  }) => {
    await routeOpenAiSuccess(page);
    await openSampleBook(page);
    await enableIllustrationsInSettings(page);

    await expect(page.locator('#illustrate-scene-button')).not.toHaveAttribute('aria-disabled', 'true');

    // Generate scene illustration in Chapter 1
    await clickIllustrateScene(page);
    const dialog = page.locator('#illustration-dialog');
    await expect(dialog).toBeVisible();

    // Visible AI-made label
    await expect(page.locator('#illustration-ai-badge')).toBeVisible();
    await expect(page.locator('#illustration-ai-badge')).toHaveText('AI-made');

    // Decoded image via blob: URL
    await expect
      .poll(async () =>
        page.locator('#illustration-dialog-image').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
      )
      .toBe(true);

    // Editable alt text initialized to scene description and synced to <img alt>
    const altInput = page.locator('#illustration-alt-input');
    const initialAlt = await altInput.inputValue();
    expect(initialAlt.length).toBeGreaterThan(10);
    expect(initialAlt).not.toContain(CHAPTER_2_SPOILER);
    await expect(page.locator('#illustration-dialog-image')).toHaveAttribute('alt', initialAlt);

    // Passage shown in dialog is from Chapter 1 with zero Chapter 2 spoilers
    const passageText = await page.locator('#illustration-passage').textContent();
    expect(passageText).toContain('Captain Rowan');
    expect(passageText).not.toContain(CHAPTER_2_SPOILER);

    // Discard closes dialog without saving
    await dialog.getByRole('button', { name: 'Discard' }).click();
    await expect(dialog).toBeHidden();
    expect(await countStoredIllustrations(page)).toBe(0);

    // Generate again, edit alt text, and Save
    await clickIllustrateScene(page);
    await expect(dialog).toBeVisible();
    const editedAlt = 'Lantern light over the foggy stone pier with Captain Rowan and Clara Vance.';
    await altInput.fill(editedAlt);
    await expect(page.locator('#illustration-dialog-image')).toHaveAttribute('alt', editedAlt);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    expect(await countStoredIllustrations(page)).toBe(1);

    // Open Who's who › Map tab and confirm Scene illustrations lists saved illustration under Chapter 1
    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.locator('#whos-who-illustrations-list')).toBeVisible();
    await expect(page.locator('#whos-who-illustrations-list')).toContainText('Chapter 1: Fog at the Pier');
    await expect(page.locator('#whos-who-illustrations-list')).toContainText('AI-made');
    await expect(page.locator('#whos-who-illustrations-list')).toContainText(editedAlt);

    // Persists across reload and View reopens saved illustration dialog
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Captain Rowan stood at the weathered stone pier');

    await page.getByRole('button', { name: "Who's who" }).click();
    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.locator('#whos-who-illustrations-list')).toContainText(editedAlt);
    await page.locator('#whos-who-illustrations-list').getByRole('button', { name: 'View' }).click();
    await expect(dialog).toBeVisible();
    await expect(page.locator('#illustration-alt-input')).toHaveValue(editedAlt);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    // Deleting the book from the library cascades and removes saved illustrations from IndexedDB
    await page.getByRole('button', { name: 'Library' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
    await page.getByRole('button', { name: /Remove Harbor Watch/i }).click();
    await expect(page.getByText('No books in your library yet')).toBeVisible();
    await expect.poll(() => countStoredIllustrations(page)).toBe(0);

    offlineGuard.assertNoBlockedRequests();
  });

  test('Settings › AI › Illustrations and Scene illustration dialog pass axe-core across all accessibility modes and all five themes', async ({
    page,
    offlineGuard,
  }, testInfo) => {
    test.slow();
    await routeOpenAiSuccess(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBook(page);

    // 1. Open Settings › AI › Illustrations (expanded) and verify axe-core across all five themes
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-illustrations-heading').click();
    await expect(page.locator('#ai-illustrations-disclosure')).toBeVisible();
    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix Settings › AI › Illustrations', {
      beforeScan: async (p) => {
        await expect(p.locator('#ai-illustrations-disclosure')).toBeVisible();
      },
    });
    await closeReadingSettings(page);

    await enableIllustrationsInSettings(page);

    // 2. Open Scene Illustration dialog and run full theme matrix + all A11Y_MODES
    await clickIllustrateScene(page);
    await expect(page.locator('#illustration-dialog')).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix Scene Illustration dialog', {
      beforeScan: async (p) => {
        await expect(p.locator('#illustration-dialog')).toBeVisible();
      },
    });

    for (const mode of A11Y_MODES) {
      await checkAccessibility(page, testInfo, {
        ...mode,
        name: `${mode.name} (Scene Illustration dialog)`,
      });
    }

    offlineGuard.assertNoBlockedRequests();
  });

  test('Map Timeline with saved illustration passes axe-core across all five themes and 200% zoom', async ({
    page,
    offlineGuard,
  }, testInfo) => {
    await routeOpenAiSuccess(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBook(page);
    await enableIllustrationsInSettings(page);

    await clickIllustrateScene(page);
    await expect(page.locator('#illustration-dialog')).toBeVisible();
    await page.locator('#illustration-dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('#illustration-dialog')).toBeHidden();

    await page.getByRole('button', { name: "Who's who" }).click();
    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.locator('#whos-who-illustrations-list')).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix Map Timeline (saved illustration)', {
      beforeScan: async (p) => {
        await expect(p.locator('#whos-who-illustrations-list')).toBeVisible();
      },
    });

    await checkAccessibility(page, testInfo, {
      name: '200% zoom (Map Timeline with saved illustration)',
      viewport: { width: 640, height: 360 },
      colorScheme: 'light',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });

    offlineGuard.assertNoBlockedRequests();
  });

  test('routes OpenAI, Google Imagen, and Stability AI Test key and generate flows to recorded fixtures, verifies headers/no-spoilers/errors/SW-no-cache, and runs axe across all five themes', async ({
    page,
    offlineGuard,
  }, testInfo) => {
    test.slow();
    await page.setViewportSize({ width: 1280, height: 720 });
    const consoleMessages: string[] = [];
    page.on('console', (msg) => consoleMessages.push(msg.text()));

    await openSampleBook(page);

    // Book frame CSP must remain locked to connect-src 'none' without any image provider origin
    const chapterFrame = await waitForChapterFrameWithText(page, 'Captain Rowan stood at the weathered stone pier');
    const bookCsp = await chapterFrame.evaluate(
      () => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
    );
    expect(bookCsp).toContain("connect-src 'none'");
    expect(bookCsp).not.toContain('api.openai.com');
    expect(bookCsp).not.toContain('generativelanguage.googleapis.com');
    expect(bookCsp).not.toContain('api.stability.ai');

    const capturedRequests: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      postData: string | null;
    }> = [];

    let openAiGenMode: 'ok' | '401' | '429' | 'refused' | 'offline' = 'ok';
    let openAiTestMode: 'ok' | '401' | '429' | 'offline' = 'ok';

    await page.route('https://api.openai.com/v1/models', async (route) => {
      const req = route.request();
      capturedRequests.push({
        url: req.url(),
        method: req.method(),
        headers: req.headers(),
        postData: req.postData(),
      });
      if (openAiTestMode === 'offline') {
        await route.abort('internetdisconnected');
        return;
      }
      if (openAiTestMode === '401') {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'invalid_api_key', message: 'Invalid key openai-e2e-key-4321' } }),
        });
        return;
      }
      if (openAiTestMode === '429') {
        await route.fulfill({
          status: 429,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'insufficient_quota', message: 'Quota exceeded' } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [{ id: 'gpt-image-1' }] }),
      });
    });

    await page.route('https://api.openai.com/v1/images/generations', async (route) => {
      const req = route.request();
      capturedRequests.push({
        url: req.url(),
        method: req.method(),
        headers: req.headers(),
        postData: req.postData(),
      });
      if (openAiGenMode === 'offline') {
        await route.abort('internetdisconnected');
        return;
      }
      if (openAiGenMode === '401') {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'invalid_api_key', message: 'Invalid key' } }),
        });
        return;
      }
      if (openAiGenMode === '429') {
        await route.fulfill({
          status: 429,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'insufficient_quota', message: 'Quota exceeded' } }),
        });
        return;
      }
      if (openAiGenMode === 'refused') {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'content_policy_violation', message: 'Rejected by safety system' },
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ created: 1700000000, data: [{ b64_json: RECORDED_PNG_BASE64 }] }),
      });
    });

    await page.route(/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models/, async (route) => {
      const req = route.request();
      capturedRequests.push({
        url: req.url(),
        method: req.method(),
        headers: req.headers(),
        postData: req.postData(),
      });
      if (req.url().endsWith(':predict')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            predictions: [{ bytesBase64Encoded: RECORDED_PNG_BASE64, mimeType: 'image/png' }],
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ models: [{ name: 'models/imagen-3.0-generate-002' }] }),
      });
    });

    await page.route('https://api.stability.ai/**', async (route) => {
      const req = route.request();
      capturedRequests.push({
        url: req.url(),
        method: req.method(),
        headers: req.headers(),
        postData: req.postData(),
      });
      if (req.url().endsWith('/v1/user/account')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: 'user_e2e', email: 'reader@example.invalid' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ image: RECORDED_PNG_BASE64, finish_reason: 'SUCCESS', seed: 1 }),
      });
    });

    // 1. Open Settings › AI › Illustrations, save OpenAI key, and test Test key success & errors
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-illustrations-heading').click();

    const openAiKey = 'openai-e2e-key-4321';
    await page.locator('#ai-illustrations-api-key-input').fill(openAiKey);
    await page.getByRole('button', { name: 'Save illustration key' }).click();
    await expect(page.locator('#ai-illustrations-saved-key-mask')).toHaveText('Saved illustration key: ••••••••4321');

    const testKeyBtn = page.locator('#ai-illustrations-test-key');
    await expect(testKeyBtn).toBeEnabled();
    await expect(testKeyBtn).toHaveAttribute('aria-describedby', 'ai-illustrations-test-key-note');

    // Test key success
    openAiTestMode = 'ok';
    await testKeyBtn.click();
    await expect(page.locator('#ai-illustrations-test-status')).toContainText('Connection succeeded with OpenAI');
    await expect(page.locator('#ai-illustrations-test-error')).toBeHidden();
    await expect(page.locator('#error-region')).toBeHidden();

    // Test key errors: 401, 429, offline — announced accessibly without leaking the key
    for (const [mode, pattern] of [
      ['401', /401|API key/i],
      ['429', /429|quota|rate limit/i],
      ['offline', /offline|network/i],
    ] as const) {
      openAiTestMode = mode;
      await testKeyBtn.click();
      const errBox = page.locator('#ai-illustrations-test-error');
      await expect(errBox).toBeVisible();
      await expect(errBox).toHaveAttribute('role', 'alert');
      await expect(errBox).toContainText(pattern);
      await expect(page.locator('#error-region')).toBeHidden();
      expect((await page.locator('body').textContent()) ?? '').not.toContain(openAiKey);
    }

    // Run axe across all five themes on Settings › AI › Illustrations error state
    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix Settings › AI › Illustrations (Test key error)', {
      beforeScan: async (p) => {
        await expect(p.locator('#ai-illustrations-test-error')).toBeVisible();
      },
    });

    // Enable illustrations and close Settings
    await page.locator('#ai-illustrations-enabled-toggle').check();
    await closeReadingSettings(page);

    // 2. Test generate error states (content refused) and then OpenAI generate success
    openAiGenMode = 'refused';
    await clickIllustrateScene(page);
    await expect(page.locator('#error-region')).toBeVisible();
    await expect(page.locator('#error-region')).toContainText(/content policy|refused/i);

    openAiGenMode = 'ok';
    await clickIllustrateScene(page);
    await expect(page.locator('#illustration-dialog')).toBeVisible();
    await expect(page.locator('#illustration-ai-badge')).toHaveText('AI-made');
    await expect(page.locator('#illustration-dialog-meta')).toContainText('OpenAI (gpt-image-1)');
    await page.locator('#illustration-dialog').getByRole('button', { name: 'Discard' }).click();

    // 3. Switch to unconfigured Google Imagen: OpenAI key stays isolated, controls disable immediately
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    const illusHeading = page.locator('#ai-illustrations-heading');
    if ((await illusHeading.getAttribute('aria-expanded')) !== 'true') {
      await illusHeading.click();
    }
    const requestCountBeforeGoogleSwitch = capturedRequests.length;
    await page.locator('#ai-illustrations-provider').selectOption('google');
    await expect(page.locator('#ai-illustrations-saved-key-box')).toBeHidden();
    await expect(page.locator('#ai-illustrations-status')).toContainText('no illustration key saved');
    await expect(page.locator('#ai-illustrations-enabled-toggle')).toBeDisabled();
    await expect(page.locator('#ai-illustrations-enabled-toggle')).not.toBeChecked();
    await expect(page.locator('#ai-illustrations-test-key')).toBeDisabled();
    await expect(page.locator('#illustrate-scene-button')).toHaveAttribute('aria-disabled', 'true');
    expect(capturedRequests.length).toBe(requestCountBeforeGoogleSwitch);

    const googleKey = 'google-e2e-key-5678';
    await page.locator('#ai-illustrations-api-key-input').fill(googleKey);
    await page.getByRole('button', { name: 'Save illustration key' }).click();
    await expect(page.locator('#ai-illustrations-saved-key-mask')).toHaveText('Saved illustration key: ••••••••5678');
    await expect(page.locator('#ai-illustrations-enabled-toggle')).toBeEnabled();
    await page.locator('#ai-illustrations-enabled-toggle').check();
    await page.locator('#ai-illustrations-test-key').click();
    await expect(page.locator('#ai-illustrations-test-status')).toContainText('Connection succeeded with Google Imagen');
    await closeReadingSettings(page);

    await clickIllustrateScene(page);
    await expect(page.locator('#illustration-dialog')).toBeVisible();
    await expect(page.locator('#illustration-ai-badge')).toHaveText('AI-made');
    await expect(page.locator('#illustration-dialog-meta')).toContainText('Google Imagen (imagen-3.0-generate-002)');
    await page.locator('#illustration-dialog').getByRole('button', { name: 'Discard' }).click();

    // 4. Switch to unconfigured Stability AI: blocks Test key & Illustrate until Stability key saved
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    if ((await illusHeading.getAttribute('aria-expanded')) !== 'true') {
      await illusHeading.click();
    }
    const requestCountBeforeStabilitySwitch = capturedRequests.length;
    await page.locator('#ai-illustrations-provider').selectOption('stability');
    await expect(page.locator('#ai-illustrations-saved-key-box')).toBeHidden();
    await expect(page.locator('#ai-illustrations-enabled-toggle')).toBeDisabled();
    await expect(page.locator('#ai-illustrations-test-key')).toBeDisabled();
    await expect(page.locator('#illustrate-scene-button')).toHaveAttribute('aria-disabled', 'true');
    expect(capturedRequests.length).toBe(requestCountBeforeStabilitySwitch);

    const stabilityKey = 'stability-e2e-key-9012';
    await page.locator('#ai-illustrations-api-key-input').fill(stabilityKey);
    await page.getByRole('button', { name: 'Save illustration key' }).click();
    await expect(page.locator('#ai-illustrations-saved-key-mask')).toHaveText('Saved illustration key: ••••••••9012');
    await page.locator('#ai-illustrations-enabled-toggle').check();
    await page.locator('#ai-illustrations-test-key').click();
    await expect(page.locator('#ai-illustrations-test-status')).toContainText('Connection succeeded with Stability AI');
    await closeReadingSettings(page);

    await clickIllustrateScene(page);
    await expect(page.locator('#illustration-dialog')).toBeVisible();
    await expect(page.locator('#illustration-ai-badge')).toHaveText('AI-made');
    await expect(page.locator('#illustration-dialog-meta')).toContainText('Stability AI (stable-image-core)');
    await expect(page.locator('#illustration-alt-input')).toBeVisible();
    await page.locator('#illustration-dialog').getByRole('button', { name: 'Discard' }).click();

    // 5. Switch back to previously configured OpenAI: restores masked key with zero network calls
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    if ((await illusHeading.getAttribute('aria-expanded')) !== 'true') {
      await illusHeading.click();
    }
    const requestCountBeforeOpenAiReturn = capturedRequests.length;
    await page.locator('#ai-illustrations-provider').selectOption('openai');
    await expect(page.locator('#ai-illustrations-saved-key-mask')).toHaveText('Saved illustration key: ••••••••4321');
    await expect(page.locator('#ai-illustrations-enabled-toggle')).toBeEnabled();
    await expect(page.locator('#ai-illustrations-test-key')).toBeEnabled();
    expect(capturedRequests.length).toBe(requestCountBeforeOpenAiReturn);

    // Removing OpenAI key deletes only OpenAI; Google and Stability remain stored
    await page.getByRole('button', { name: 'Remove illustration key' }).click();
    await expect(page.locator('#ai-illustrations-saved-key-box')).toBeHidden();
    await expect(page.locator('#ai-illustrations-test-key')).toBeDisabled();
    await page.locator('#ai-illustrations-provider').selectOption('google');
    await expect(page.locator('#ai-illustrations-saved-key-mask')).toHaveText('Saved illustration key: ••••••••5678');
    await expect(page.locator('#ai-illustrations-test-key')).toBeEnabled();
    expect(capturedRequests.length).toBe(requestCountBeforeOpenAiReturn);

    // Verify headers, cross-vendor key isolation, no keys in URLs, and no Chapter 2 spoiler in any outbound request
    const openAiGenReq = capturedRequests.find((r) => r.url === 'https://api.openai.com/v1/images/generations');
    expect(openAiGenReq?.headers.authorization).toBe(`Bearer ${openAiKey}`);
    const googleGenReq = capturedRequests.find((r) => r.url.endsWith(':predict'));
    expect(googleGenReq?.headers['x-goog-api-key']).toBe(googleKey);
    expect(googleGenReq?.url).not.toContain('key=');
    const stabilityGenReq = capturedRequests.find((r) => r.url.includes('/v2beta/stable-image/generate/core'));
    expect(stabilityGenReq?.headers.authorization).toBe(`Bearer ${stabilityKey}`);

    for (const req of capturedRequests) {
      expect(req.url).not.toContain(openAiKey);
      expect(req.url).not.toContain(googleKey);
      expect(req.url).not.toContain(stabilityKey);
      expect(req.postData ?? '').not.toContain(CHAPTER_2_SPOILER);
      const serializedHeaders = JSON.stringify(req.headers);
      if (req.url.startsWith('https://api.openai.com/')) {
        expect(serializedHeaders).not.toContain(googleKey);
        expect(serializedHeaders).not.toContain(stabilityKey);
      } else if (req.url.startsWith('https://generativelanguage.googleapis.com/')) {
        expect(serializedHeaders).not.toContain(openAiKey);
        expect(serializedHeaders).not.toContain(stabilityKey);
      } else if (req.url.startsWith('https://api.stability.ai/')) {
        expect(serializedHeaders).not.toContain(openAiKey);
        expect(serializedHeaders).not.toContain(googleKey);
      }
    }

    // Verify SW caches never store any image provider origin
    const cachedProviderUrls = await page.evaluate(async () => {
      if (!('caches' in window)) return [];
      const names = await caches.keys();
      const hits: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const keys = await cache.keys();
        for (const req of keys) {
          if (
            req.url.includes('api.openai.com') ||
            req.url.includes('generativelanguage.googleapis.com') ||
            req.url.includes('api.stability.ai')
          ) {
            hits.push(req.url);
          }
        }
      }
      return hits;
    });
    expect(cachedProviderUrls).toEqual([]);
    for (const secret of [openAiKey, googleKey, stabilityKey]) {
      expect(consoleMessages.some((m) => m.includes(secret))).toBe(false);
    }

    offlineGuard.assertNoBlockedRequests();
  });

  test('offline network guard still blocks unrouted real outbound requests to image provider origins', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({ ...(baseURL ? { baseURL } : {}) });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await openSampleBook(page);

      await openReadingSettings(page);
      await page.getByRole('tab', { name: 'AI' }).click();
      await page.locator('#ai-illustrations-heading').click();
      await page.locator('#ai-illustrations-api-key-input').fill('unrouted-image-guard-5555');
      await page.getByRole('button', { name: 'Save illustration key' }).click();
      await page.locator('#ai-illustrations-test-key').click();

      await expect(page.locator('#ai-illustrations-test-error')).toBeVisible();
      expect(guard.blockedUrls.some((url) => url.startsWith('https://api.openai.com/v1/models'))).toBe(true);
      expect(() => guard.assertNoBlockedRequests()).toThrow(/Offline test guard blocked external network request/);
    } finally {
      await context.close();
    }
  });

  test('keeps keyboard focus on #ai-illustrations-test-key during and after key verification while preventing duplicate requests', async ({
    page,
    offlineGuard,
  }) => {
    await openSampleBook(page);

    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-illustrations-heading').click();
    await page.route('https://api.openai.com/v1/models', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [{ id: 'gpt-image-1' }, { id: 'dall-e-3' }] }),
      });
    });
    await page.locator('#ai-illustrations-api-key-input').fill('img-focus-check-placeholder-4321');
    await page.getByRole('button', { name: 'Save illustration key' }).click();
    await expect(page.locator('#ai-illustrations-saved-key-mask')).toHaveText('Saved illustration key: ••••••••4321');
    await expect(page.locator('#ai-illustrations-model-list-status')).toBeHidden();
    await page.unroute('https://api.openai.com/v1/models');

    let requestCount = 0;
    let releaseResponse: (() => void) | null = null;
    let notifyRequestReceived: (() => void) | null = null;
    let requestReceived = new Promise<void>((resolve) => {
      notifyRequestReceived = resolve;
    });
    const resetRequestBarrier = (): void => {
      requestReceived = new Promise<void>((resolve) => {
        notifyRequestReceived = resolve;
      });
    };
    let responseMode: 'ok' | '401' = 'ok';

    await page.route('https://api.openai.com/v1/models', async (route) => {
      requestCount += 1;
      await new Promise<void>((resolve) => {
        releaseResponse = resolve;
        notifyRequestReceived?.();
        notifyRequestReceived = null;
      });
      if (responseMode === '401') {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'invalid_api_key', message: 'Invalid key' } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [{ id: 'gpt-image-1' }] }),
      });
    });

    const testKeyButton = page.locator('#ai-illustrations-test-key');
    await testKeyButton.focus();
    await expect(testKeyButton).toBeFocused();

    // Success flow: focus stays on #ai-illustrations-test-key during and after testing, and repeated Enter/Space does not fire a duplicate request
    responseMode = 'ok';
    await page.keyboard.press('Enter');
    await expect(testKeyButton).toHaveAttribute('aria-busy', 'true');
    await expect(testKeyButton).toHaveAttribute('aria-disabled', 'true');
    await expect(testKeyButton).toHaveJSProperty('disabled', false);
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-illustrations-test-key');
    await requestReceived;

    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    expect(requestCount).toBe(1);

    releaseResponse!();
    releaseResponse = null;

    await expect(page.locator('#ai-illustrations-test-status')).toContainText('Connection succeeded with OpenAI');
    await expect(testKeyButton).not.toHaveAttribute('aria-busy', 'true');
    await expect(testKeyButton).not.toHaveAttribute('aria-disabled', 'true');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-illustrations-test-key');

    // Error flow: focus also stays on #ai-illustrations-test-key during and after a failed check
    resetRequestBarrier();
    responseMode = '401';
    await page.keyboard.press('Enter');
    await expect(testKeyButton).toHaveAttribute('aria-busy', 'true');
    await expect(testKeyButton).toHaveAttribute('aria-disabled', 'true');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-illustrations-test-key');
    await requestReceived;

    releaseResponse!();
    releaseResponse = null;

    await expect(page.locator('#ai-illustrations-test-error')).toBeVisible();
    await expect(testKeyButton).not.toHaveAttribute('aria-busy', 'true');
    await expect(testKeyButton).not.toHaveAttribute('aria-disabled', 'true');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-illustrations-test-key');
    expect(requestCount).toBe(2);

    offlineGuard.assertNoBlockedRequests();
  });

  test('restores keyboard focus after saving, deleting, or removing saved illustrations without dropping to BODY', async ({
    page,
    offlineGuard,
  }) => {
    await routeOpenAiSuccess(page);
    await openSampleBook(page);
    await enableIllustrationsInSettings(page);

    const moreMenuButton = page.locator('#more-menu-button');
    const illustrateButton = page.locator('#illustrate-scene-button');
    const dialog = page.locator('#illustration-dialog');
    const altInput = page.locator('#illustration-alt-input');
    const saveButton = page.locator('#illustration-save-button');
    const deleteButton = page.locator('#illustration-delete-button');

    // 1. Saving a brand-new draft returns keyboard focus to #more-menu-button (trigger for Illustrate this scene)
    await openMoreMenu(page);
    await illustrateButton.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await altInput.fill('First saved harbor pier illustration.');
    await saveButton.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(moreMenuButton).toBeFocused();

    // Save a second illustration so we can test focus moving to a remaining item on delete
    await openMoreMenu(page);
    await illustrateButton.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await altInput.fill('Second saved harbor skiff illustration.');
    await saveButton.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(moreMenuButton).toBeFocused();
    expect(await countStoredIllustrations(page)).toBe(2);

    // Open Who's who › Map tab
    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.locator('#whos-who-illustrations-list')).toBeVisible();

    const viewButtons = page.locator('#whos-who-illustrations-list .whos-who-illustrations-view-button');
    const removeButtons = page.locator('#whos-who-illustrations-list .whos-who-illustrations-remove-button');
    await expect(viewButtons).toHaveCount(2);
    await expect(removeButtons).toHaveCount(2);

    const viewLabels = await viewButtons.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
    const removeLabels = await removeButtons.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
    expect(new Set(viewLabels).size).toBe(2);
    expect(new Set(removeLabels).size).toBe(2);

    // 2. Open the second saved illustration via Enter, edit and Save -> focus returns to that same item's View button
    await viewButtons.nth(1).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(altInput).toHaveValue('Second saved harbor skiff illustration.');
    await altInput.fill('Updated second harbor skiff illustration.');
    await saveButton.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();

    const activeAfterSave = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? '',
      className: document.activeElement?.className ?? '',
      itemText: document.activeElement?.closest('.whos-who-illustrations-item')?.textContent ?? '',
    }));
    expect(activeAfterSave.tag).toBe('BUTTON');
    expect(activeAfterSave.className).toContain('whos-who-illustrations-view-button');
    expect(activeAfterSave.itemText).toContain('Updated second harbor skiff illustration.');

    // 3. Reopen the focused illustration via Enter and Delete -> focus moves to the remaining illustration's View button
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await deleteButton.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(viewButtons).toHaveCount(1);

    const activeAfterFirstDelete = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? '',
      className: document.activeElement?.className ?? '',
      itemText: document.activeElement?.closest('.whos-who-illustrations-item')?.textContent ?? '',
    }));
    expect(activeAfterFirstDelete.tag).toBe('BUTTON');
    expect(activeAfterFirstDelete.className).toContain('whos-who-illustrations-view-button');
    expect(activeAfterFirstDelete.itemText).toContain('First saved harbor pier illustration.');

    // 4. Reopen the final remaining illustration via Enter and Delete -> focus stays in Who's who (never BODY)
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await deleteButton.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.locator('#whos-who-illustrations-list')).toBeHidden();

    const activeAfterFinalDelete = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? '',
      id: document.activeElement?.id ?? '',
      mapHidden: (document.getElementById('whos-who-tabpanel-map') as HTMLElement | null)?.hidden ?? true,
    }));
    expect(activeAfterFinalDelete.tag).not.toBe('BODY');
    expect(activeAfterFinalDelete.id).toBe(
      activeAfterFinalDelete.mapHidden ? 'whos-who-heading' : 'whos-who-illustrations-heading',
    );

    // 5. Inline Remove button via keyboard also restores focus inside Who's who when empty (never BODY)
    await openMoreMenu(page);
    await illustrateButton.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await altInput.fill('Third illustration for inline Remove test.');
    await saveButton.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();

    const removeButton = page.locator('#whos-who-illustrations-list .whos-who-illustrations-remove-button').first();
    await expect(removeButton).toBeVisible();
    await removeButton.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#whos-who-illustrations-list')).toBeHidden();

    const activeAfterInlineRemove = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? '',
      id: document.activeElement?.id ?? '',
      mapHidden: (document.getElementById('whos-who-tabpanel-map') as HTMLElement | null)?.hidden ?? true,
    }));
    expect(activeAfterInlineRemove.tag).not.toBe('BODY');
    expect(activeAfterInlineRemove.id).toBe(
      activeAfterInlineRemove.mapHidden ? 'whos-who-heading' : 'whos-who-illustrations-heading',
    );

    offlineGuard.assertNoBlockedRequests();
  });

  test('migrates legacy single-key illustration records strictly to their stored provider and cancels in-flight key tests on provider switch', async ({
    page,
    offlineGuard,
  }) => {
    let releaseOpenAiTest!: () => void;
    const openAiTestReleased = new Promise<void>((resolve) => {
      releaseOpenAiTest = resolve;
    });
    const openAiTestStarted = new Promise<void>((resolve) => {
      void page.route('https://api.openai.com/v1/models', async (route) => {
        resolve();
        await openAiTestReleased;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: [{ id: 'gpt-image-1' }] }),
        });
      });
    });

    await openSampleBook(page);

    // Seed a legacy v7 record with a single `apiKey` and no `apiKeys` map
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const req = indexedDB.open('katha-library');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('aiSettings', 'readwrite');
            tx.objectStore('aiSettings').put({
              key: 'illustrations',
              enabled: true,
              provider: 'openai',
              model: 'gpt-image-1',
              apiKey: 'legacy-openai-e2e-1234',
              updatedAt: 1000,
            });
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => {
              db.close();
              reject(tx.error);
            };
          };
        }),
    );

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Captain Rowan stood at the weathered stone pier');

    // Legacy key is active only for OpenAI
    await expect(page.locator('#illustrate-scene-button')).not.toHaveAttribute('aria-disabled', 'true');
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-illustrations-heading').click();
    await expect(page.locator('#ai-illustrations-saved-key-mask')).toHaveText('Saved illustration key: ••••••••1234');
    await expect(page.locator('#ai-illustrations-test-key')).toBeEnabled();

    // Start an in-flight OpenAI key test, then switch to unconfigured Google Imagen mid-flight
    await page.locator('#ai-illustrations-test-key').click();
    await openAiTestStarted;
    await expect(page.locator('#ai-illustrations-test-status')).toContainText('Testing OpenAI API key');

    await page.locator('#ai-illustrations-provider').selectOption('google');
    await expect(page.locator('#ai-illustrations-saved-key-box')).toBeHidden();
    await expect(page.locator('#ai-illustrations-enabled-toggle')).toBeDisabled();
    await expect(page.locator('#ai-illustrations-test-key')).toBeDisabled();
    await expect(page.locator('#ai-illustrations-test-status')).toBeHidden();
    await expect(page.locator('#illustrate-scene-button')).toHaveAttribute('aria-disabled', 'true');

    // Even if the deferred OpenAI response completes later, Google stays clean and unconfigured
    releaseOpenAiTest();
    await page.waitForTimeout(100);
    await expect(page.locator('#ai-illustrations-test-status')).toBeHidden();
    await expect(page.locator('#ai-illustrations-test-error')).toBeHidden();
    await expect(page.locator('#ai-illustrations-saved-key-box')).toBeHidden();

    // Switching back to OpenAI restores the migrated legacy key with zero network calls
    await page.locator('#ai-illustrations-provider').selectOption('openai');
    await expect(page.locator('#ai-illustrations-saved-key-mask')).toHaveText('Saved illustration key: ••••••••1234');
    await expect(page.locator('#ai-illustrations-test-key')).toBeEnabled();

    offlineGuard.assertNoBlockedRequests();
  });

  test('Scene illustration dialog body is keyboard-focusable and scrollable without viewport overlap at 640x360 and 360x640', async ({
    browser,
  }, testInfo) => {
    const viewports = [
      { width: 640, height: 360, label: '640x360 (200% zoom)' },
      { width: 360, height: 640, label: '360x640 (mobile)' },
    ] as const;

    const baseURL = testInfo.project.use.baseURL;

    for (const vp of viewports) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: vp.width, height: vp.height },
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await routeOpenAiSuccess(page);
        await openSampleBook(page);
        await enableIllustrationsInSettings(page);

        await clickIllustrateScene(page);
        const dialog = page.locator('#illustration-dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveAttribute('role', 'dialog');
        await expect(dialog).toHaveAttribute('aria-modal', 'true');
        await expect(dialog).toBeFocused();
        await expect(dialog.getByRole('region')).toHaveCount(0);

        const body = page.locator('#illustration-dialog-body');
        await expect(body).not.toHaveAttribute('role');
        await expect(body).not.toHaveAttribute('aria-labelledby');
        await expect(body).toHaveJSProperty('tabIndex', 0);

        // Wait for image decode so layout settles at its real height
        await expect
          .poll(async () =>
            page
              .locator('#illustration-dialog-image')
              .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
          )
          .toBe(true);

        const initialGeometry = await page.evaluate(() => {
          const readerViewport = document.querySelector<HTMLElement>('.reader-viewport');
          const dlg = document.getElementById('illustration-dialog');
          const dlgBody = document.getElementById('illustration-dialog-body');
          if (!readerViewport || !dlg || !dlgBody) {
            throw new Error('Expected .reader-viewport, #illustration-dialog, and #illustration-dialog-body');
          }
          const viewportRect = readerViewport.getBoundingClientRect();
          const dialogRect = dlg.getBoundingClientRect();
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            viewportBottom: viewportRect.bottom,
            dialogTop: dialogRect.top,
            scrollHeight: dlgBody.scrollHeight,
            clientHeight: dlgBody.clientHeight,
            scrollTop: dlgBody.scrollTop,
          };
        });

        expect(initialGeometry.scrollWidth).toBeLessThanOrEqual(vp.width);
        expect(initialGeometry.viewportBottom).toBeLessThanOrEqual(initialGeometry.dialogTop);
        expect(initialGeometry.scrollHeight).toBeGreaterThan(initialGeometry.clientHeight);
        expect(initialGeometry.scrollTop).toBe(0);

        // Repeated Tab and Shift+Tab stay trapped inside #illustration-dialog (skipping hidden #illustration-delete-button)
        await page.keyboard.press('Shift+Tab');
        await expect(page.locator('#illustration-discard-button')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(body).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.locator('#illustration-alt-input')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.locator('#illustration-save-button')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.locator('#illustration-discard-button')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(body).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(page.locator('#illustration-discard-button')).toBeFocused();

        // Reset scrollTop after Tab traversal before testing ArrowDown + PageDown keyboard scrolling
        await body.evaluate((el) => {
          el.scrollTop = 0;
        });

        // Focus #illustration-dialog-body and scroll with keyboard (ArrowDown + PageDown) to bring #illustration-passage into view
        await body.focus();
        await expect(body).toBeFocused();

        await page.keyboard.press('ArrowDown');
        await expect
          .poll(async () => body.evaluate((el) => el.scrollTop))
          .toBeGreaterThan(0);

        await expect
          .poll(
            async () => {
              await page.keyboard.press('PageDown');
              return page.evaluate(() => {
                const dlgBody = document.getElementById('illustration-dialog-body');
                const passage = document.getElementById('illustration-passage');
                if (!dlgBody || !passage) return false;
                const bodyRect = dlgBody.getBoundingClientRect();
                const passageRect = passage.getBoundingClientRect();
                return (
                  dlgBody.scrollTop > 0 &&
                  passageRect.height > 0 &&
                  passageRect.top < bodyRect.bottom &&
                  passageRect.bottom > bodyRect.top
                );
              });
            },
            { timeout: 5_000, intervals: [100, 150, 200] },
          )
          .toBe(true);

        const afterScroll = await page.evaluate(() => {
          const dlgBody = document.getElementById('illustration-dialog-body');
          const passage = document.getElementById('illustration-passage');
          if (!dlgBody || !passage) {
            throw new Error('Expected #illustration-dialog-body and #illustration-passage');
          }
          const bodyRect = dlgBody.getBoundingClientRect();
          const passageRect = passage.getBoundingClientRect();
          return {
            scrollTop: dlgBody.scrollTop,
            bodyTop: bodyRect.top,
            bodyBottom: bodyRect.bottom,
            passageTop: passageRect.top,
            passageBottom: passageRect.bottom,
            passageHeight: passageRect.height,
          };
        });

        expect(afterScroll.scrollTop).toBeGreaterThan(0);
        expect(afterScroll.passageHeight).toBeGreaterThan(0);
        expect(afterScroll.passageTop).toBeLessThan(afterScroll.bodyBottom);
        expect(afterScroll.passageBottom).toBeGreaterThan(afterScroll.bodyTop);

        await checkAccessibility(page, testInfo, {
          name: `${vp.label} (Scene Illustration dialog scrollable body)`,
          viewport: { width: vp.width, height: vp.height },
          colorScheme: 'light',
          forcedColors: 'none',
          reducedMotion: 'no-preference',
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('explains disabled #illustrate-scene-button, shows busy state and start announcement, blocks duplicate clicks, and cleans up on mid-flight disable', async ({
    page,
    offlineGuard,
  }, testInfo) => {
    let requestCount = 0;
    let releaseFirstRequest: () => void = () => {};
    let releaseSecondRequest: () => void = () => {};

    await page.route('https://api.openai.com/v1/images/generations', async (route) => {
      requestCount += 1;
      const currentReq = requestCount;
      if (currentReq === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstRequest = resolve;
        });
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            created: 1700000000,
            data: [{ b64_json: RECORDED_PNG_BASE64 }],
          }),
        });
        return;
      }
      // Second request stays pending until released during cleanup
      await new Promise<void>((resolve) => {
        releaseSecondRequest = resolve;
      });
      await route.abort().catch(() => {});
    });

    try {
      await openSampleBook(page);

      // 1. Default disabled state exposes tooltip, aria-describedby hint, and visible inline hint
      await openMoreMenu(page);
      const illustrateButton = page.locator('#illustrate-scene-button');
      const inlineHint = page.locator('#illustrate-scene-disabled-hint');
      await expect(illustrateButton).toHaveAttribute('aria-disabled', 'true');
      await expect(illustrateButton).not.toHaveAttribute('aria-busy', 'true');
      await expect(illustrateButton).toHaveText('Illustrate this scene');
      await expect(illustrateButton).toHaveAttribute(
        'title',
        /Add an image API key in Reading settings, AI tab/i,
      );
      await expect(illustrateButton).toHaveAttribute('aria-describedby', 'illustrate-scene-hint');
      await expect(page.locator('#illustrate-scene-hint')).toContainText(
        /Add an image API key in Reading settings, AI tab/i,
      );
      await expect(inlineHint).toBeVisible();
      await expect(inlineHint).toContainText(
        /Add an image API key in Reading settings, AI tab/i,
      );

      // Activating disabled illustrate button via click or keyboard announces guidance without closing menu
      await illustrateButton.click({ force: true });
      await expect(page.locator('#reader-more-menu')).toBeVisible();
      await expect(page.locator('#status-region')).toContainText(
        /Add an image API key in Reading settings, AI tab/i,
      );
      await illustrateButton.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('#reader-more-menu')).toBeVisible();
      await expect(page.locator('#status-region')).toContainText(
        /Add an image API key in Reading settings, AI tab/i,
      );

      await runAxeScan(page, testInfo, 'More menu with disabled illustrate button hint');

      // Close More menu before enabling illustrations
      await page.keyboard.press('Escape');
      await enableIllustrationsInSettings(page);

      // Enabled state clears tooltip, aria-describedby, and hides inline hint
      await openMoreMenu(page);
      await expect(illustrateButton).not.toHaveAttribute('aria-disabled', 'true');
      await expect(illustrateButton).not.toHaveAttribute('title', /.+/);
      await expect(illustrateButton).not.toHaveAttribute('aria-describedby', /.+/);
      await expect(inlineHint).toBeHidden();

      // 2. Trigger illustration -> announces start, sets aria-busy="true", aria-disabled="true", label "Illustrating…"
      await illustrateButton.click();
      await expect(page.locator('#status-region')).toContainText('Generating scene illustration…');
      await expect.poll(() => requestCount).toBe(1);

      await openMoreMenu(page);
      await expect(illustrateButton).toHaveAttribute('aria-busy', 'true');
      await expect(illustrateButton).toHaveAttribute('aria-disabled', 'true');
      await expect(illustrateButton).toHaveText('Illustrating…');
      await expect(inlineHint).toBeHidden();
      // Busy illustrate button keeps full opacity (not dimmed to 0.55) in light and sepia themes
      const busyOpacityLight = await illustrateButton.evaluate((el) => getComputedStyle(el).opacity);
      expect(busyOpacityLight).toBe('1');
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'sepia'));
      const busyOpacitySepia = await illustrateButton.evaluate((el) => getComputedStyle(el).opacity);
      expect(busyOpacitySepia).toBe('1');
      await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));

      await runAxeScan(page, testInfo, 'More menu with busy illustrate button');

      // Duplicate click while busy is ignored (no second request)
      await illustrateButton.click({ force: true });
      expect(requestCount).toBe(1);

      // Releasing the first request completes generation, clears busy state, and opens the dialog
      releaseFirstRequest();
      const dialog = page.locator('#illustration-dialog');
      await expect(dialog).toBeVisible();
      await expect(illustrateButton).not.toHaveAttribute('aria-busy', 'true');
      await expect(illustrateButton).not.toHaveAttribute('aria-disabled', 'true');
      await expect(illustrateButton).toHaveText('Illustrate this scene');

      await dialog.getByRole('button', { name: 'Discard' }).click();
      await expect(dialog).toBeHidden();

      // 3. Disabling illustrations in Reading settings while a request is in flight aborts and restores disabled hint
      await clickIllustrateScene(page);
      await expect.poll(() => requestCount).toBe(2);
      await openMoreMenu(page);
      await expect(illustrateButton).toHaveAttribute('aria-busy', 'true');
      await page.keyboard.press('Escape');

      await openReadingSettings(page);
      await page.getByRole('tab', { name: 'AI' }).click();
      const illustrationsHeading = page.locator('#ai-illustrations-heading');
      if ((await illustrationsHeading.getAttribute('aria-expanded')) !== 'true') {
        await illustrationsHeading.click();
      }
      await page.locator('#ai-illustrations-enabled-toggle').uncheck();
      await expect(page.locator('#ai-illustrations-enabled-toggle')).not.toBeChecked();
      await closeReadingSettings(page);

      await openMoreMenu(page);
      await expect(illustrateButton).not.toHaveAttribute('aria-busy', 'true');
      await expect(illustrateButton).toHaveAttribute('aria-disabled', 'true');
      await expect(illustrateButton).toHaveText('Illustrate this scene');
      await expect(illustrateButton).toHaveAttribute('aria-describedby', 'illustrate-scene-hint');
      await expect(illustrateButton).toHaveAttribute('title', /Reading settings/i);
      await expect(inlineHint).toBeVisible();
      await expect(dialog).toBeHidden();

      offlineGuard.assertNoBlockedRequests();
    } finally {
      releaseFirstRequest();
      releaseSecondRequest();
    }
  });

  test('uses high-contrast HighlightText inset focus outline on More menu items in forced-colors mode', async ({
    page,
    offlineGuard,
  }) => {
    await openSampleBook(page);

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, forcedColors: 'active' });
      const moreBtn = page.locator('#more-menu-button');
      await moreBtn.focus();
      await page.keyboard.press('ArrowDown');

      const settingsItem = page.locator('#typography-toggle');
      await expect(settingsItem).toBeFocused();

      const focusStyles = await settingsItem.evaluate((el) => {
        const style = getComputedStyle(el);
        const focusRingVar = getComputedStyle(document.documentElement).getPropertyValue('--focus-ring').trim();
        return {
          color: style.color,
          backgroundColor: style.backgroundColor,
          outlineColor: style.outlineColor,
          outlineWidth: style.outlineWidth,
          outlineStyle: style.outlineStyle,
          outlineOffset: style.outlineOffset,
          focusRingVar,
        };
      });

      expect(focusStyles.outlineWidth).toBe('2px');
      expect(focusStyles.outlineStyle).toBe('solid');
      expect(focusStyles.outlineOffset).toBe('-3px');
      expect(focusStyles.outlineColor).toBe(focusStyles.color);
      expect(focusStyles.outlineColor).not.toBe(focusStyles.backgroundColor);

      // Disabled item also retains HighlightText inset outline and text color when focused
      await page.keyboard.press('End');
      const illustrateItem = page.locator('#illustrate-scene-button');
      await expect(illustrateItem).toBeFocused();
      const disabledFocusStyles = await illustrateItem.evaluate((el) => {
        const style = getComputedStyle(el);
        return {
          color: style.color,
          backgroundColor: style.backgroundColor,
          outlineColor: style.outlineColor,
          outlineOffset: style.outlineOffset,
        };
      });
      expect(disabledFocusStyles.outlineOffset).toBe('-3px');
      expect(disabledFocusStyles.outlineColor).toBe(disabledFocusStyles.color);
      expect(disabledFocusStyles.outlineColor).not.toBe(disabledFocusStyles.backgroundColor);

      await page.keyboard.press('Escape');
    }

    await page.emulateMedia({ colorScheme: 'light', forcedColors: 'none' });
    offlineGuard.assertNoBlockedRequests();
  });

  test('hides future saved illustrations and cancels in-flight generation on backward navigation without losing stored records', async ({
    page,
    offlineGuard,
  }, testInfo) => {
    let holdRequests = false;
    let releaseHeldRequest!: () => void;
    let heldRequestPromise = new Promise<void>((resolve) => {
      releaseHeldRequest = resolve;
    });
    let heldRequestSeen = false;

    await page.route('https://api.openai.com/v1/images/generations', async (route) => {
      if (holdRequests) {
        heldRequestSeen = true;
        await heldRequestPromise;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          created: 1700000000,
          data: [{ b64_json: RECORDED_PNG_BASE64 }],
        }),
      });
    });

    try {
      await openSampleBook(page);
      await enableIllustrationsInSettings(page);

      const dialog = page.locator('#illustration-dialog');
      const altInput = page.locator('#illustration-alt-input');
      const list = page.locator('#whos-who-illustrations-list');

      // 1. Generate and save a Chapter 1 illustration
      await clickIllustrateScene(page);
      await expect(dialog).toBeVisible();
      const ch1Alt = 'Chapter 1 foggy pier scene.';
      await altInput.fill(ch1Alt);
      await dialog.getByRole('button', { name: 'Save' }).click();
      await expect(dialog).toBeHidden();

      // 2. Navigate to Chapter 2, generate and save a Chapter 2 illustration
      await page.getByRole('button', { name: 'Next section' }).click();
      await waitForChapterFrameWithText(page, CHAPTER_2_SPOILER);

      await clickIllustrateScene(page);
      await expect(dialog).toBeVisible();
      const ch2Alt = 'Chapter 2 distant mountain scene.';
      await altInput.fill(ch2Alt);
      await dialog.getByRole('button', { name: 'Save' }).click();
      await expect(dialog).toBeHidden();
      expect(await countStoredIllustrations(page)).toBe(2);

      // Both Chapter 1 and Chapter 2 illustrations are visible in Chapter 2
      await page.getByRole('button', { name: "Who's who" }).click();
      await expect(page.locator('#whos-who-panel')).toBeVisible();
      await page.getByRole('tab', { name: 'Map' }).click();
      await expect(list).toContainText(ch1Alt);
      await expect(list).toContainText(ch2Alt);

      // Open the Chapter 2 illustration dialog -> background is inert; Escape closes and restores focus before navigating back
      await list
        .locator('.whos-who-illustrations-item', { hasText: ch2Alt })
        .getByRole('button', { name: 'View' })
        .click();
      await expect(dialog).toBeVisible();
      await expect(page.locator('.reader-footer')).toHaveAttribute('inert', '');

      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(page.locator('.reader-footer')).not.toHaveAttribute('inert');
      const activeTagAfterClose = await page.evaluate(() => document.activeElement?.tagName ?? '');
      expect(activeTagAfterClose).not.toBe('BODY');

      // 3. Navigate back to Chapter 1 -> Chapter 2 illustration is hidden, Chapter 1 remains visible, IndexedDB intact
      await page.getByRole('button', { name: 'Previous section' }).click();
      await waitForChapterFrameWithText(page, 'Captain Rowan stood at the weathered stone pier');

      await expect(dialog).toBeHidden();
      await expect(list).toContainText(ch1Alt);
      await expect(list).not.toContainText(ch2Alt);
      await expect(list).not.toContainText(CHAPTER_2_SPOILER);
      expect(await countStoredIllustrations(page)).toBe(2);

      await runAxeScan(page, testInfo, 'Who’s who Map tab with Chapter 2 illustration filtered out in Chapter 1');

      // 4. Reloading at Chapter 1 still hides the Chapter 2 illustration
      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'Captain Rowan stood at the weathered stone pier');
      await page.getByRole('button', { name: "Who's who" }).click();
      await page.getByRole('tab', { name: 'Map' }).click();
      await expect(list).toContainText(ch1Alt);
      await expect(list).not.toContainText(ch2Alt);

      // 5. Returning to Chapter 2 reveals the saved Chapter 2 illustration again
      await page.getByRole('button', { name: 'Next section' }).click();
      await waitForChapterFrameWithText(page, CHAPTER_2_SPOILER);
      await expect(list).toContainText(ch1Alt);
      await expect(list).toContainText(ch2Alt);
      await page.getByRole('button', { name: "Who's who" }).click();

      // 6. Start an in-flight generation in Chapter 2, jump back to Chapter 1 -> cancels request and never opens stale dialog
      holdRequests = true;
      await clickIllustrateScene(page);
      await expect.poll(() => heldRequestSeen).toBe(true);

      await page.getByRole('button', { name: 'Previous section' }).click();
      await waitForChapterFrameWithText(page, 'Captain Rowan stood at the weathered stone pier');

      await expect(page.locator('#status-region')).toContainText(/canceled scene illustration/i);
      await openMoreMenu(page);
      await expect(page.locator('#illustrate-scene-button')).not.toHaveAttribute('aria-busy', 'true');
      await page.keyboard.press('Escape');

      releaseHeldRequest();
      await page.waitForTimeout(200);
      await expect(dialog).toBeHidden();

      offlineGuard.assertNoBlockedRequests();
    } finally {
      releaseHeldRequest();
    }
  });

  test('opening a footnote while the scene illustration dialog is open closes the illustration dialog and Escape restores focus', async ({
    page,
    offlineGuard,
  }) => {
    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-3333-4444-8555-666666666666</dc:identifier>
    <dc:title>Harbor Watch Notes</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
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
      </ol>
    </nav>
  </body>
</html>`;

    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Fog at the Pier</h1>
    <p>Captain Rowan stood at the weathered stone pier<a id="ref1" href="#fn1" epub:type="noteref">[1]</a> beside Clara Vance as evening fog rolled over the quiet harbor.</p>
    <p>A brass lantern glowed above the moored skiff while gulls wheeled over the dark water.</p>
    <aside id="fn1" epub:type="footnote">
      <p>The stone pier was built in 1882 to shelter the harbor skiffs. <a href="#ref1" role="doc-backlink">↩</a></p>
    </aside>
  </body>
</html>`;

    const epubBuffer = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    ]);

    await routeOpenAiSuccess(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'harbor-watch-notes.epub',
      mimeType: 'application/epub+zip',
      buffer: epubBuffer,
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch Notes' })).toBeVisible();
    const chapterFrame = await waitForChapterFrameWithText(page, 'Captain Rowan stood at the weathered stone pier');

    await enableIllustrationsInSettings(page);

    const illustrationDialog = page.locator('#illustration-dialog');
    const footnoteDialog = page.locator('#footnote-dialog');

    await clickIllustrateScene(page);
    await expect(illustrationDialog).toBeVisible();
    await expect(footnoteDialog).toBeHidden();

    // Background siblings are inert while #illustration-dialog is open
    await expect(page.locator('.reader-body')).toHaveAttribute('inert', '');
    await expect(page.locator('.reader-toolbar')).toHaveAttribute('inert', '');

    // Closing #illustration-dialog via Escape restores background interactivity and focus
    await page.keyboard.press('Escape');
    await expect(illustrationDialog).toBeHidden();
    await expect(page.locator('.reader-body')).not.toHaveAttribute('inert');
    await expect(page.locator('.reader-toolbar')).not.toHaveAttribute('inert');

    // Now activating a footnote link opens #footnote-dialog cleanly
    await chapterFrame.locator('#ref1').click();

    // Only the footnote dialog should be visible; the illustration dialog remains hidden
    await expect(footnoteDialog).toBeVisible();
    await expect(illustrationDialog).toBeHidden();
    await expect(footnoteDialog).toBeFocused();
    await expect(page.locator('#reader-view')).not.toHaveClass(/has-illustration-open/);

    // A single Escape press closes the footnote dialog and restores focus without dropping to BODY
    await page.keyboard.press('Escape');
    await expect(footnoteDialog).toBeHidden();
    await expect(illustrationDialog).toBeHidden();
    const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? '');
    expect(activeTag).not.toBe('BODY');

    offlineGuard.assertNoBlockedRequests();
  });

  test('saved illustration thumbnail uses decorative empty alt text so caption is announced once without axe violations', async ({
    page,
    offlineGuard,
  }, testInfo) => {
    await routeOpenAiSuccess(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBook(page);
    await enableIllustrationsInSettings(page);

    const dialog = page.locator('#illustration-dialog');
    await clickIllustrateScene(page);
    await expect(dialog).toBeVisible();

    const editedAlt =
      'Lantern light over the foggy stone pier with Captain Rowan and Clara Vance watching the quiet harbor skiff.';
    await page.locator('#illustration-alt-input').fill(editedAlt);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.locator('#whos-who-illustrations-list')).toBeVisible();

    const thumb = page.locator('#whos-who-illustrations-list .whos-who-illustrations-thumb');
    await expect(thumb).toHaveCount(1);
    await expect(thumb).toHaveAttribute('alt', '');

    const item = page.locator('#whos-who-illustrations-list .whos-who-illustrations-item').first();
    await expect(item.locator('.whos-who-illustrations-caption')).toHaveText(editedAlt);

    const itemSnapshot = await item.ariaSnapshot();
    const captionOccurrences = itemSnapshot.split(editedAlt).length - 1;
    expect(captionOccurrences).toBe(1);
    expect(itemSnapshot).not.toContain(`img "${editedAlt}"`);

    await checkAccessibility(page, testInfo, {
      name: 'Saved illustration thumbnail decorative alt (Who\'s who Map tab)',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'light',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });

    offlineGuard.assertNoBlockedRequests();
  });

  test('opening a saved illustration from Who\'s who on mobile closes the bottom sheet so #illustration-dialog is visible, non-inert, focused, and closes cleanly on Escape', async ({
    page,
    offlineGuard,
  }) => {
    await routeOpenAiSuccess(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await openSampleBook(page);
    await enableIllustrationsInSettings(page);

    const dialog = page.locator('#illustration-dialog');
    const bottomSheet = page.locator('#reader-bottom-sheet');

    // Generate and save an illustration
    await clickIllustrateScene(page);
    await expect(dialog).toBeVisible();
    const editedAlt = 'Mobile lantern glow over the harbor pier with Captain Rowan and Clara Vance.';
    await page.locator('#illustration-alt-input').fill(editedAlt);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();

    // Open Who's who inside the mobile bottom sheet and navigate to the Map tab
    await toggleWhosWho(page);
    await expect(bottomSheet).toBeVisible();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.locator('#whos-who-illustrations-list')).toBeVisible();

    // Activate the saved illustration from inside the bottom sheet
    await page.locator('#whos-who-illustrations-list .whos-who-illustrations-view-button').first().click();

    // Bottom sheet must close and #illustration-dialog must be visible, non-inert, and receive focus
    await expect(bottomSheet).toBeHidden();
    await expect(dialog).toBeVisible();
    const dialogState = await page.evaluate(() => {
      const el = document.getElementById('illustration-dialog');
      const active = document.activeElement;
      return {
        inert: el ? el.inert || el.hasAttribute('inert') : null,
        focusInsideDialog: Boolean(el && active && (active === el || el.contains(active))),
        activeId: active?.id ?? '',
      };
    });
    expect(dialogState.inert).toBe(false);
    expect(dialogState.focusInsideDialog).toBe(true);
    await expect(page.locator('#illustration-alt-input')).toHaveValue(editedAlt);

    // Pressing Escape closes #illustration-dialog cleanly and restores focus to #whos-who-toggle (not BODY)
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(bottomSheet).toBeHidden();
    const afterEscape = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? '',
      id: document.activeElement?.id ?? '',
    }));
    expect(afterEscape.tag).not.toBe('BODY');
    expect(afterEscape.id).toBe('whos-who-toggle');

    offlineGuard.assertNoBlockedRequests();
  });
});
