import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility, runThemeMatrixAxeSweep } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';

function createSampleBookEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:88888888-1111-4222-8333-444444444444</dc:identifier>
    <dc:title>Harbor Watch</dc:title>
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
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Fog at the Pier</h1>
    <p>Captain Rowan stood at the pier beside Clara Vance as fog rolled over the harbor.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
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

async function openSampleBookAndAiTab(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('#epub-file-input').setInputFiles({
    name: 'harbor-watch.epub',
    mimeType: 'application/epub+zip',
    buffer: createSampleBookEpub(),
  });
  await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
  await waitForChapterFrameWithText(page, 'Captain Rowan stood at the pier');

  await page.getByRole('button', { name: 'Reading settings' }).click();
  await expect(page.getByRole('complementary', { name: 'Reading settings' })).toBeVisible();

  await page.getByRole('tab', { name: 'AI' }).click();
  await expect(page.locator('#settings-tabpanel-ai')).toBeVisible();
}

test.describe('Settings › AI (BYO Anthropic key, offline & browser-only)', () => {
  test('is off by default, discloses data/recipient/cost, stores masked key only in IndexedDB with zero network calls, persists across reload, and removes in one step', async ({
    page,
    offlineGuard,
  }) => {
    const consoleMessages: string[] = [];
    page.on('console', (msg) => {
      consoleMessages.push(msg.text());
    });

    await page.addInitScript(() => {
      const violations: string[] = [];
      (window as unknown as Record<string, unknown>).__kathaCspViolations = violations;
      document.addEventListener('securitypolicyviolation', (event) => {
        violations.push(`${event.effectiveDirective}:${event.blockedURI}`);
      });
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'harbor-watch-ai.epub',
      mimeType: 'application/epub+zip',
      buffer: createSampleBookEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Captain Rowan stood at the pier');

    // Open Reading settings and switch to AI tab via keyboard ArrowRight
    await page.getByRole('button', { name: 'Reading settings' }).click();
    const displayTab = page.getByRole('tab', { name: 'Display' });
    const aiTab = page.getByRole('tab', { name: 'AI' });
    await expect(displayTab).toHaveAttribute('aria-selected', 'true');

    await displayTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(aiTab).toBeFocused();
    await expect(aiTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#settings-tabpanel-ai')).toBeVisible();

    // Off by default with plain-language disclosure before saving any key
    await expect(page.locator('#ai-settings-status')).toContainText('Off');
    await expect(page.locator('#ai-enabled-toggle')).toBeDisabled();
    await expect(page.locator('#ai-enabled-toggle')).not.toBeChecked();
    await expect(page.locator('#ai-remove-key')).toBeHidden();
    await expect(page.locator('#ai-api-key-input')).toHaveAttribute('type', 'password');

    const disclosure = page.locator('#ai-disclosure-summary');
    await expect(disclosure).toContainText(/chapter text up to your reading position/i);
    await expect(disclosure).toContainText(/Anthropic/i);
    await expect(disclosure).toContainText(/cost you money/i);
    await expect(disclosure).toContainText(/only in this browser/i);

    // Submitting blank key shows accessible alert
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(page.locator('#ai-key-error')).toBeVisible();
    await expect(page.locator('#ai-api-key-input')).toHaveAttribute('aria-invalid', 'true');

    // Save a synthetic placeholder API key
    const testPlaceholderKey = 'example-key-local-browser-7890';
    await page.locator('#ai-api-key-input').fill(testPlaceholderKey);
    await page.getByRole('button', { name: 'Save key' }).click();

    // Key is masked in UI, input is cleared, plaintext never appears in DOM, URL, console, or Web Storage
    await expect(page.locator('#ai-api-key-input')).toHaveValue('');
    await expect(page.locator('#ai-saved-key-box')).toBeVisible();
    await expect(page.locator('#ai-saved-key-mask')).toHaveText('Saved key: ••••••••7890');
    await expect(page.locator('#ai-settings-status')).toContainText('••••••••7890');
    await expect(page.locator('#ai-remove-key')).toBeVisible();
    await expect(page.locator('#ai-enabled-toggle')).toBeEnabled();
    await expect(page.locator('#ai-enabled-toggle')).not.toBeChecked();

    const leakCheck = await page.evaluate((key) => {
      const localDump = JSON.stringify(Object.entries(window.localStorage));
      const sessionDump = JSON.stringify(Object.entries(window.sessionStorage));
      const bodyText = document.body.textContent ?? '';
      return {
        inLocalStorage: localDump.includes(key),
        inSessionStorage: sessionDump.includes(key),
        inBodyText: bodyText.includes(key),
        inUrl: window.location.href.includes(key),
      };
    }, testPlaceholderKey);
    expect(leakCheck).toEqual({
      inLocalStorage: false,
      inSessionStorage: false,
      inBodyText: false,
      inUrl: false,
    });
    expect(consoleMessages.some((msg) => msg.includes(testPlaceholderKey))).toBe(false);

    // Verify stored in IndexedDB katha-library v6 aiSettings store
    const storedRecord = await page.evaluate(
      () =>
        new Promise<{ version: number; record: Record<string, unknown> | null }>((resolve, reject) => {
          const req = indexedDB.open('katha-library');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const version = db.version;
            const tx = db.transaction('aiSettings', 'readonly');
            const getReq = tx.objectStore('aiSettings').get('ai');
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
    expect(storedRecord.version).toBe(6);
    expect(storedRecord.record?.apiKey).toBe(testPlaceholderKey);
    expect(storedRecord.record?.enabled).toBe(false);
    expect(storedRecord.record?.provider).toBe('anthropic');

    // Toggle AI assistance on and verify persistence across reload
    await page.locator('#ai-enabled-toggle').check();
    await expect(page.locator('#ai-settings-status')).toContainText('On — Anthropic (••••••••7890)');

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Captain Rowan stood at the pier');

    await page.getByRole('button', { name: 'Reading settings' }).click();
    await page.getByRole('tab', { name: 'AI' }).click();
    await expect(page.locator('#ai-settings-status')).toContainText('On — Anthropic (••••••••7890)');
    await expect(page.locator('#ai-enabled-toggle')).toBeChecked();
    await expect(page.locator('#ai-saved-key-mask')).toHaveText('Saved key: ••••••••7890');

    // One-step removal deletes the key and turns AI off
    await page.getByRole('button', { name: 'Remove key' }).click();
    await expect(page.locator('#ai-settings-status')).toContainText('Off — no API key saved');
    await expect(page.locator('#ai-enabled-toggle')).toBeDisabled();
    await expect(page.locator('#ai-enabled-toggle')).not.toBeChecked();
    await expect(page.locator('#ai-saved-key-box')).toBeHidden();
    await expect(page.locator('#ai-remove-key')).toBeHidden();
    await expect(page.locator('#ai-api-key-input')).toBeFocused();

    // Removal persists across reload
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Captain Rowan stood at the pier');
    await page.getByRole('button', { name: 'Reading settings' }).click();
    await page.getByRole('tab', { name: 'AI' }).click();
    await expect(page.locator('#ai-settings-status')).toContainText('Off — no API key saved');
    await expect(page.locator('#ai-remove-key')).toBeHidden();

    const cspViolations = await page.evaluate(
      () => (window as unknown as { __kathaCspViolations?: string[] }).__kathaCspViolations ?? [],
    );
    expect(cspViolations).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });

  for (const mode of A11Y_MODES) {
    test(`Settings › AI screen is accessible in ${mode.name}`, async ({ browser }, testInfo) => {
      const baseURL = testInfo.project.use.baseURL;
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: mode.viewport,
        colorScheme: mode.colorScheme,
        forcedColors: mode.forcedColors,
        reducedMotion: mode.reducedMotion,
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await openSampleBookAndAiTab(page);

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          ...mode,
          name: `${mode.name} (Settings › AI open)`,
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }

  test('Settings › AI passes axe-core across all five theme modes (default and saved-key states)', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBookAndAiTab(page);

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix Settings › AI (no key)', {
      beforeScan: async (p) => {
        await expect(p.locator('#settings-tabpanel-ai')).toBeVisible();
      },
    });

    await page.locator('#ai-api-key-input').fill('example-key-theme-matrix-1234');
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(page.locator('#ai-saved-key-mask')).toHaveText('Saved key: ••••••••1234');

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix Settings › AI (key saved)', {
      beforeScan: async (p) => {
        await expect(p.locator('#ai-saved-key-box')).toBeVisible();
      },
    });
  });
});
