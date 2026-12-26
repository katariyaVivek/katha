import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility, runThemeMatrixAxeSweep } from './a11y';
import { expect, test } from './fixtures';

const CHAPTER_2_SPOILER = 'SPOILER_SECRET_VOLCANO_ERUPTION';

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

async function enableIllustrationsInSettings(page: Page, apiKey = 'sk-img-test-placeholder-4321'): Promise<void> {
  await page.getByRole('button', { name: 'Reading settings' }).click();
  await expect(page.getByRole('complementary', { name: 'Reading settings' })).toBeVisible();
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
  await page.getByRole('button', { name: 'Reading settings' }).click();
  await expect(page.getByRole('complementary', { name: 'Reading settings' })).toBeHidden();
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
    await expect(page.getByRole('button', { name: 'Illustrate this scene' })).toBeDisabled();

    await page.getByRole('button', { name: 'Reading settings' }).click();
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-illustrations-heading').click();
    await expect(page.locator('#ai-illustrations-disclosure')).toBeVisible();

    // Default state: off, toggle disabled until key saved, plain-language disclosure visible
    await expect(page.locator('#ai-illustrations-enabled-toggle')).not.toBeChecked();
    await expect(page.locator('#ai-illustrations-enabled-toggle')).toBeDisabled();
    await expect(page.locator('#ai-illustrations-disclosure')).toContainText('short scene description');
    await expect(page.locator('#ai-illustrations-disclosure')).toContainText('OpenAI (api.openai.com)');
    await expect(page.locator('#ai-illustrations-disclosure')).toContainText('costs you money');

    // Switching provider updates model list and disclosure recipient
    await page.locator('#ai-illustrations-provider').selectOption('google');
    await expect(page.locator('#ai-illustrations-disclosure')).toContainText('Google (generativelanguage.googleapis.com)');
    await page.locator('#ai-illustrations-model').selectOption('imagen-3.0-fast-generate-001');

    // Save a placeholder key — zero network calls, masked in UI, IndexedDB-only
    const secretKey = 'img-placeholder-secret-7890';
    await page.locator('#ai-illustrations-api-key-input').fill(secretKey);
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
    expect(stored.record?.provider).toBe('google');
    expect(stored.record?.model).toBe('imagen-3.0-fast-generate-001');
    expect(stored.record?.enabled).toBe(false);

    // Enable illustrations and verify persistence across reload
    await page.locator('#ai-illustrations-enabled-toggle').check();
    await expect(page.getByRole('button', { name: 'Illustrate this scene' })).toBeEnabled();

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Captain Rowan stood at the weathered stone pier');
    await expect(page.getByRole('button', { name: 'Illustrate this scene' })).toBeEnabled();

    // One-step removal clears key and disables action
    await page.getByRole('button', { name: 'Reading settings' }).click();
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-illustrations-heading').click();
    await page.getByRole('button', { name: 'Remove illustration key' }).click();
    await expect(page.locator('#ai-illustrations-saved-key-box')).toBeHidden();
    await expect(page.locator('#ai-illustrations-enabled-toggle')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Illustrate this scene' })).toBeDisabled();

    expect(cspViolations).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });

  test('Illustrate this scene opens AI-made dialog without spoilers, supports Discard and Save, lists in Map Timeline, and deletes with book', async ({
    page,
    offlineGuard,
  }) => {
    await openSampleBook(page);
    await enableIllustrationsInSettings(page);

    const illustrateButton = page.getByRole('button', { name: 'Illustrate this scene' });
    await expect(illustrateButton).toBeEnabled();

    // Generate scene illustration in Chapter 1
    await illustrateButton.click();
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
    await illustrateButton.click();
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
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBook(page);

    // 1. Open Settings › AI › Illustrations (expanded) and verify axe-core across all five themes
    await page.getByRole('button', { name: 'Reading settings' }).click();
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-illustrations-heading').click();
    await expect(page.locator('#ai-illustrations-disclosure')).toBeVisible();
    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix Settings › AI › Illustrations', {
      beforeScan: async (p) => {
        await expect(p.locator('#ai-illustrations-disclosure')).toBeVisible();
      },
    });
    await page.getByRole('button', { name: 'Reading settings' }).click();
    await expect(page.getByRole('complementary', { name: 'Reading settings' })).toBeHidden();

    await enableIllustrationsInSettings(page);

    // 2. Open Scene Illustration dialog and run full theme matrix + all A11Y_MODES
    await page.getByRole('button', { name: 'Illustrate this scene' }).click();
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
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBook(page);
    await enableIllustrationsInSettings(page);

    await page.getByRole('button', { name: 'Illustrate this scene' }).click();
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
});
