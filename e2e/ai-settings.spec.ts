import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility, runThemeMatrixAxeSweep } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';
import { openReadingSettings } from './toolbar-helpers';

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

  await openReadingSettings(page);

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
    await openReadingSettings(page);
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

    // Submitting blank key shows accessible alert linked via aria-describedby
    const aiKeyInput = page.locator('#ai-api-key-input');
    const aiKeyError = page.locator('#ai-key-error');
    await expect(aiKeyInput).toHaveAttribute('aria-describedby', 'ai-key-error');
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(aiKeyError).toBeVisible();
    await expect(aiKeyInput).toHaveAttribute('aria-invalid', 'true');
    await expect(aiKeyInput).toHaveAttribute('aria-errormessage', 'ai-key-error');

    // Whitespace-only input keeps the validation error; typing a key clears it immediately
    await aiKeyInput.fill('   ');
    await expect(aiKeyError).toBeVisible();
    await expect(aiKeyInput).toHaveAttribute('aria-invalid', 'true');

    // Save a synthetic placeholder API key (mock /v1/models so offline guard stays clean)
    await page.route('https://api.anthropic.com/v1/models', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            { id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' },
            { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5' },
          ],
        }),
      });
    });
    const testPlaceholderKey = 'example-key-local-browser-7890';
    await aiKeyInput.fill(testPlaceholderKey);
    await expect(aiKeyError).toBeHidden();
    await expect(aiKeyInput).not.toHaveAttribute('aria-invalid', 'true');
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

    // Verify stored in IndexedDB katha-library v7 aiSettings store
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
    expect(storedRecord.version).toBe(7);
    expect(storedRecord.record?.apiKey).toBe(testPlaceholderKey);
    expect(storedRecord.record?.enabled).toBe(false);
    expect(storedRecord.record?.provider).toBe('anthropic');

    // Toggle AI assistance on and verify persistence across reload
    await page.locator('#ai-enabled-toggle').check();
    await expect(page.locator('#ai-settings-status')).toContainText('On — Anthropic (••••••••7890)');

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Captain Rowan stood at the pier');

    await openReadingSettings(page);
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
    await openReadingSettings(page);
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

    await page.route('https://api.anthropic.com/v1/models', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            { id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' },
            { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5' },
          ],
        }),
      });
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

  test('routes Test key to recorded Anthropic responses, validates headers/model/cost-note, announces errors once without key leaks, keeps book CSP connect-src none, and never caches in SW', async ({
    page,
    offlineGuard,
  }) => {
    const consoleMessages: string[] = [];
    page.on('console', (msg) => {
      consoleMessages.push(msg.text());
    });

    await openSampleBookAndAiTab(page);

    // Verify book frame CSP still enforces connect-src 'none' and does NOT allow api.anthropic.com
    const chapterFrame = await waitForChapterFrameWithText(page, 'Captain Rowan stood at the pier');
    const bookCsp = await chapterFrame.evaluate(
      () => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
    );
    expect(bookCsp).toContain("connect-src 'none'");
    expect(bookCsp).not.toContain('api.anthropic.com');

    // Model dropdown defaults to claude-sonnet-5-6 and persists across reload
    const modelSelect = page.locator('#ai-model-select');
    await expect(modelSelect).toHaveValue('claude-sonnet-5-6');

    await page.route('https://api.anthropic.com/v1/models', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            { id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' },
            { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5' },
          ],
        }),
      });
    });

    const secretKey = 'sk-ant-e2e-recorded-test-key-4321';
    await page.locator('#ai-api-key-input').fill(secretKey);
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(page.locator('#ai-saved-key-mask')).toHaveText('Saved key: ••••••••4321');

    // Cost note is shown before Test key button and associated via aria-describedby
    const costNote = page.locator('#ai-test-key-note');
    const testKeyButton = page.locator('#ai-test-key');
    await expect(costNote).toBeVisible();
    await expect(costNote).toContainText(/small request.*bills your account/i);
    await expect(testKeyButton).toHaveAttribute('aria-describedby', 'ai-test-key-note');
    const noteBox = await costNote.boundingBox();
    const buttonBox = await testKeyButton.boundingBox();
    expect(noteBox).not.toBeNull();
    expect(buttonBox).not.toBeNull();
    expect(noteBox!.y).toBeLessThan(buttonBox!.y);

    // Change model and verify it persists across reload
    await modelSelect.selectOption('claude-haiku-4-5');
    await expect(modelSelect).toHaveValue('claude-haiku-4-5');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Captain Rowan stood at the pier');
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await expect(page.locator('#ai-model-select')).toHaveValue('claude-haiku-4-5');

    // Route api.anthropic.com to recorded responses (the context offline guard still blocks any other host)
    const capturedRequests: Array<{
      method: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }> = [];
    let nextScenario: 'ok' | '401' | '429' | '529' | 'offline' | 'invalid' = 'ok';

    await page.route('https://api.anthropic.com/v1/messages', async (route) => {
      const req = route.request();
      capturedRequests.push({
        method: req.method(),
        headers: req.headers(),
        body: req.postDataJSON() as Record<string, unknown>,
      });

      if (nextScenario === 'offline') {
        await route.abort('internetdisconnected');
        return;
      }
      if (nextScenario === '401') {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({
            type: 'error',
            error: { type: 'authentication_error', message: `invalid key ${secretKey}` },
          }),
        });
        return;
      }
      if (nextScenario === '429') {
        await route.fulfill({
          status: 429,
          contentType: 'application/json',
          body: JSON.stringify({
            type: 'error',
            error: { type: 'rate_limit_error', message: 'Rate limit exceeded' },
          }),
        });
        return;
      }
      if (nextScenario === '529') {
        await route.fulfill({
          status: 529,
          contentType: 'application/json',
          body: JSON.stringify({
            type: 'error',
            error: { type: 'overloaded_error', message: 'Overloaded' },
          }),
        });
        return;
      }
      if (nextScenario === 'invalid') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: 'not-valid-json{{{',
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'msg_e2e_ok',
          type: 'message',
          role: 'assistant',
          model: 'claude-haiku-4-5',
          content: [{ type: 'text', text: 'OK' }],
        }),
      });
    });

    // 1. Success path
    nextScenario = 'ok';
    await page.locator('#ai-test-key').click();
    await expect(page.locator('#ai-test-status')).toBeVisible();
    await expect(page.locator('#ai-test-status')).toContainText('Connection succeeded with claude-haiku-4-5.');
    await expect(page.locator('#ai-test-error')).toBeHidden();
    // Not duplicated into top #error-region
    await expect(page.locator('#error-region')).toBeHidden();

    expect(capturedRequests).toHaveLength(1);
    const firstReq = capturedRequests[0]!;
    expect(firstReq.method).toBe('POST');
    expect(firstReq.headers['x-api-key']).toBe(secretKey);
    expect(firstReq.headers['anthropic-version']).toBe('2023-06-01');
    expect(firstReq.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(firstReq.headers['content-type']).toBe('application/json');
    expect(firstReq.body.model).toBe('claude-haiku-4-5');
    expect(firstReq.body.max_tokens).toBe(1024);

    // 2. Every error path is shown accessibly in #ai-test-error, announced once (not in #error-region), without leaking key
    const errorCases: ReadonlyArray<{
      readonly scenario: '401' | '429' | '529' | 'offline' | 'invalid';
      readonly pattern: RegExp;
    }> = [
      { scenario: '401', pattern: /401|API key/i },
      { scenario: '429', pattern: /429|rate limit/i },
      { scenario: '529', pattern: /overloaded/i },
      { scenario: 'offline', pattern: /offline|network/i },
      { scenario: 'invalid', pattern: /invalid answer|valid JSON/i },
    ];

    for (const errCase of errorCases) {
      nextScenario = errCase.scenario;
      await page.locator('#ai-test-key').click();
      const errorBox = page.locator('#ai-test-error');
      await expect(errorBox).toBeVisible();
      await expect(errorBox).toHaveAttribute('role', 'alert');
      await expect(errorBox).toContainText(errCase.pattern);
      await expect(page.locator('#ai-test-status')).toBeHidden();
      // Announced once: top-level #error-region must NOT duplicate the Settings > AI error
      await expect(page.locator('#error-region')).toBeHidden();

      const domText = (await page.locator('body').textContent()) ?? '';
      expect(domText).not.toContain(secretKey);
    }

    // Verify service worker caches never contain any api.anthropic.com entry
    const cachedApiUrls = await page.evaluate(async () => {
      if (!('caches' in window)) return [];
      const names = await caches.keys();
      const hits: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const keys = await cache.keys();
        for (const req of keys) {
          if (req.url.includes('api.anthropic.com')) {
            hits.push(req.url);
          }
        }
      }
      return hits;
    });
    expect(cachedApiUrls).toEqual([]);
    expect(consoleMessages.some((msg) => msg.includes(secretKey))).toBe(false);
    expect(page.url()).not.toContain(secretKey);
    offlineGuard.assertNoBlockedRequests();
  });

  test('offline network guard still blocks unrouted real outbound requests to api.anthropic.com', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({ ...(baseURL ? { baseURL } : {}) });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await openSampleBookAndAiTab(page);

      await page.locator('#ai-api-key-input').fill('sk-ant-unrouted-guard-test-5555');
      await page.getByRole('button', { name: 'Save key' }).click();
      await page.locator('#ai-test-key').click();

      await expect(page.locator('#ai-test-error')).toBeVisible();
      expect(guard.blockedUrls.some((url) => url.startsWith('https://api.anthropic.com/v1/messages'))).toBe(true);
      expect(() => guard.assertNoBlockedRequests()).toThrow(/Offline test guard blocked external network request/);
    } finally {
      await context.close();
    }
  });

  test('Settings › AI error state passes axe-core at 200% zoom and across all five theme modes', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBookAndAiTab(page);

    await page.route('https://api.anthropic.com/v1/models', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'error',
          error: { type: 'authentication_error', message: 'invalid api key' },
        }),
      });
    });

    await page.route('https://api.anthropic.com/v1/messages', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'error',
          error: { type: 'authentication_error', message: 'invalid api key' },
        }),
      });
    });

    await page.locator('#ai-api-key-input').fill('sk-ant-axe-error-state-6789');
    await page.getByRole('button', { name: 'Save key' }).click();
    await page.locator('#ai-test-key').click();
    await expect(page.locator('#ai-test-error')).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix Settings › AI (error state)', {
      beforeScan: async (p) => {
        await expect(p.locator('#ai-test-error')).toBeVisible();
      },
    });

    // Also verify at 200% zoom (640x360) with axe scan and keyboard traversal
    await page.emulateMedia({
      colorScheme: 'light',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });
    await page.setViewportSize({ width: 640, height: 360 });
    const settingsDialog = page.getByRole('dialog', { name: 'Reading settings' });
    await expect(settingsDialog).toBeVisible();
    await expect(page.locator('#ai-test-error')).toBeVisible();
    await settingsDialog.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await checkAccessibility(page, testInfo, {
      name: '200% zoom (Settings › AI error state)',
      viewport: { width: 640, height: 360 },
      colorScheme: 'light',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });
  });

  test('keeps keyboard focus on #ai-test-key during and after key verification while preventing duplicate requests', async ({
    page,
    offlineGuard,
  }) => {
    await openSampleBookAndAiTab(page);

    await page.route('https://api.anthropic.com/v1/models', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [{ id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' }],
        }),
      });
    });

    await page.locator('#ai-api-key-input').fill('example-key-focus-check-4321');
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(page.locator('#ai-saved-key-mask')).toHaveText('Saved key: ••••••••4321');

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

    await page.route('https://api.anthropic.com/v1/messages', async (route) => {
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
          body: JSON.stringify({
            type: 'error',
            error: { type: 'authentication_error', message: 'invalid api key' },
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'msg_e2e_focus_ok',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-5-6',
          content: [{ type: 'text', text: 'OK' }],
        }),
      });
    });

    const testKeyButton = page.locator('#ai-test-key');
    await testKeyButton.focus();
    await expect(testKeyButton).toBeFocused();

    // Success flow: focus stays on #ai-test-key during and after testing, and repeated Enter/Space does not fire a duplicate request
    responseMode = 'ok';
    await page.keyboard.press('Enter');
    await expect(testKeyButton).toHaveAttribute('aria-busy', 'true');
    await expect(testKeyButton).toHaveAttribute('aria-disabled', 'true');
    await expect(testKeyButton).toHaveJSProperty('disabled', false);
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-test-key');
    await requestReceived;

    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    expect(requestCount).toBe(1);

    releaseResponse!();
    releaseResponse = null;

    await expect(page.locator('#ai-test-status')).toContainText('Connection succeeded');
    await expect(testKeyButton).not.toHaveAttribute('aria-busy', 'true');
    await expect(testKeyButton).not.toHaveAttribute('aria-disabled', 'true');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-test-key');

    // Error flow: focus also stays on #ai-test-key during and after a failed check
    resetRequestBarrier();
    responseMode = '401';
    await page.keyboard.press('Enter');
    await expect(testKeyButton).toHaveAttribute('aria-busy', 'true');
    await expect(testKeyButton).toHaveAttribute('aria-disabled', 'true');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-test-key');
    await requestReceived;

    releaseResponse!();
    releaseResponse = null;

    await expect(page.locator('#ai-test-error')).toBeVisible();
    await expect(testKeyButton).not.toHaveAttribute('aria-busy', 'true');
    await expect(testKeyButton).not.toHaveAttribute('aria-disabled', 'true');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-test-key');
    expect(requestCount).toBe(2);

    offlineGuard.assertNoBlockedRequests();
  });

  test('rejects oversized 513-character API keys without deleting an existing saved key', async ({
    page,
    offlineGuard,
  }) => {
    await openSampleBookAndAiTab(page);

    await page.route('https://api.anthropic.com/v1/models', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [{ id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' }],
        }),
      });
    });

    const aiKeyInput = page.locator('#ai-api-key-input');
    const aiKeyError = page.locator('#ai-key-error');

    // Save an initial valid key and enable AI assistance
    const initialKey = 'example-key-preserve-existing-5678';
    await aiKeyInput.fill(initialKey);
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(page.locator('#ai-saved-key-mask')).toHaveText('Saved key: ••••••••5678');

    await page.locator('#ai-enabled-toggle').check();
    await expect(page.locator('#ai-settings-status')).toContainText('On — Anthropic (••••••••5678)');

    // Submitting a 513-character key shows #ai-key-error, keeps focus and input value, and preserves saved key + enabled state
    const oversizedKey = 'k'.repeat(513);
    await aiKeyInput.fill(oversizedKey);
    await page.getByRole('button', { name: 'Save key' }).click();

    await expect(aiKeyError).toBeVisible();
    await expect(aiKeyError).toContainText('512');
    await expect(aiKeyInput).toHaveAttribute('aria-invalid', 'true');
    await expect(aiKeyInput).toBeFocused();
    await expect(aiKeyInput).toHaveValue(oversizedKey);

    await expect(page.locator('#ai-saved-key-mask')).toHaveText('Saved key: ••••••••5678');
    await expect(page.locator('#ai-enabled-toggle')).toBeChecked();
    await expect(page.locator('#ai-settings-status')).toContainText('On — Anthropic (••••••••5678)');

    // Keeping input oversized retains the error; trimming to 512 characters clears it
    await aiKeyInput.fill('k'.repeat(514));
    await expect(aiKeyError).toBeVisible();
    await expect(aiKeyInput).toHaveAttribute('aria-invalid', 'true');

    await aiKeyInput.fill('k'.repeat(512));
    await expect(aiKeyError).toBeHidden();
    await expect(aiKeyInput).not.toHaveAttribute('aria-invalid', 'true');

    // Verify IndexedDB still holds the original saved key with enabled: true
    const storedRecord = await page.evaluate(
      () =>
        new Promise<Record<string, unknown> | null>((resolve, reject) => {
          const req = indexedDB.open('katha-library');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('aiSettings', 'readonly');
            const getReq = tx.objectStore('aiSettings').get('ai');
            getReq.onsuccess = () => {
              const record = (getReq.result as Record<string, unknown> | undefined) ?? null;
              db.close();
              resolve(record);
            };
            getReq.onerror = () => {
              db.close();
              reject(getReq.error);
            };
          };
        }),
    );
    expect(storedRecord?.apiKey).toBe(initialKey);
    expect(storedRecord?.enabled).toBe(true);

    offlineGuard.assertNoBlockedRequests();
  });

  test('restores focus to model selects on custom model commit and Escape, never drops focus to BODY, and resets on panel close', async ({
    page,
    offlineGuard,
  }) => {
    await openSampleBookAndAiTab(page);

    const settingsPanel = page.locator('#typography-panel');
    const aiModelSelect = page.locator('#ai-model-select');
    const aiModelCustomField = page.locator('#ai-model-custom-field');
    const aiModelInput = page.locator('#ai-model-input');
    const aiKeyInput = page.locator('#ai-api-key-input');

    const imgModelSelect = page.locator('#ai-illustrations-model');
    const imgModelCustomField = page.locator('#ai-illustrations-model-custom-field');
    const imgModelInput = page.locator('#ai-illustrations-model-input');

    // Text AI custom model: Escape cancels without closing Reading Settings and returns focus to #ai-model-select
    const initialAiModel = await aiModelSelect.inputValue();
    await aiModelSelect.selectOption('__other__');
    await expect(aiModelCustomField).toBeVisible();
    await expect(aiModelInput).toBeFocused();

    await aiModelInput.fill('unsaved-text-model');
    await page.keyboard.press('Escape');
    await expect(settingsPanel).toBeVisible();
    await expect(aiModelCustomField).toBeHidden();
    await expect(aiModelSelect).toHaveValue(initialAiModel);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-model-select');

    // Text AI custom model: Enter commits and returns focus to #ai-model-select (never BODY)
    await aiModelSelect.selectOption('__other__');
    await expect(aiModelCustomField).toBeVisible();
    await expect(aiModelInput).toBeFocused();

    await aiModelInput.fill('claude-custom-focus-test');
    await page.keyboard.press('Enter');
    await expect(aiModelCustomField).toBeHidden();
    await expect(aiModelSelect).toHaveValue('claude-custom-focus-test');
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-model-select');

    // Text AI custom model: clicking another control commits without pulling focus back to #ai-model-select
    await aiModelSelect.selectOption('__other__');
    await expect(aiModelInput).toBeFocused();
    await aiModelInput.fill('claude-custom-blur-test');
    await aiKeyInput.click();
    await expect(aiModelCustomField).toBeHidden();
    await expect(aiModelSelect).toHaveValue('claude-custom-blur-test');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-api-key-input');

    // Expand Illustrations section before testing illustration custom model input
    await page.locator('#ai-illustrations-heading').click();
    await expect(imgModelSelect).toBeVisible();

    // Illustrations custom model: Escape cancels without closing Reading Settings and returns focus to #ai-illustrations-model
    const initialImgModel = await imgModelSelect.inputValue();
    await imgModelSelect.selectOption('__other__');
    await expect(imgModelCustomField).toBeVisible();
    await expect(imgModelInput).toBeFocused();

    await imgModelInput.fill('unsaved-image-model');
    await page.keyboard.press('Escape');
    await expect(settingsPanel).toBeVisible();
    await expect(imgModelCustomField).toBeHidden();
    await expect(imgModelSelect).toHaveValue(initialImgModel);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-illustrations-model');

    // Illustrations custom model: Enter commits and returns focus to #ai-illustrations-model (never BODY)
    await imgModelSelect.selectOption('__other__');
    await expect(imgModelCustomField).toBeVisible();
    await expect(imgModelInput).toBeFocused();

    await imgModelInput.fill('gpt-image-custom-focus');
    await page.keyboard.press('Enter');
    await expect(imgModelCustomField).toBeHidden();
    await expect(imgModelSelect).toHaveValue('gpt-image-custom-focus');
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('ai-illustrations-model');

    // Re-opening custom entry and closing Reading Settings resets custom entry state on reopen
    await aiModelSelect.selectOption('__other__');
    await expect(aiModelCustomField).toBeVisible();
    await imgModelSelect.selectOption('__other__');
    await expect(imgModelCustomField).toBeVisible();

    // Press Escape from outside the custom input (e.g. after focusing the AI tab) to close Reading Settings
    await page.getByRole('tab', { name: 'AI' }).focus();
    await page.keyboard.press('Escape');
    await expect(settingsPanel).toBeHidden();

    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await expect(aiModelCustomField).toBeHidden();
    await expect(aiModelSelect).toHaveValue('claude-custom-blur-test');
    await expect(imgModelCustomField).toBeHidden();
    await expect(imgModelSelect).toHaveValue('gpt-image-custom-focus');

    offlineGuard.assertNoBlockedRequests();
  });

  test('preserves typed text in focused #ai-model-input and #ai-illustrations-model-input when delayed model list fetches resolve', async ({
    page,
    offlineGuard,
  }) => {
    await openSampleBookAndAiTab(page);

    // Delayed Anthropic /v1/models barrier
    let releaseTextModels: (() => void) | null = null;
    let notifyTextModelsRequested: (() => void) | null = null;
    const textModelsRequested = new Promise<void>((resolve) => {
      notifyTextModelsRequested = resolve;
    });
    await page.route('https://api.anthropic.com/v1/models', async (route) => {
      await new Promise<void>((resolve) => {
        releaseTextModels = resolve;
        notifyTextModelsRequested?.();
        notifyTextModelsRequested = null;
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            { id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' },
            { id: 'claude-opus-4-6', display_name: 'Claude Opus 4.6' },
          ],
        }),
      });
    });

    // Save a placeholder key to trigger the async Anthropic model list fetch
    await page.locator('#ai-api-key-input').fill('example-key-delayed-models-1234');
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(page.locator('#ai-saved-key-mask')).toHaveText('Saved key: ••••••••1234');
    await textModelsRequested;
    await expect(page.locator('#ai-model-list-status')).toBeVisible();

    // Open custom model entry and type draft text while focused
    const aiModelSelect = page.locator('#ai-model-select');
    const aiModelCustomField = page.locator('#ai-model-custom-field');
    const aiModelInput = page.locator('#ai-model-input');
    await aiModelSelect.selectOption('__other__');
    await expect(aiModelCustomField).toBeVisible();
    await expect(aiModelInput).toBeFocused();
    await aiModelInput.fill('claude-draft-in-progress');
    await expect(aiModelInput).toBeFocused();

    // Resolve delayed model fetch and verify draft text & focus stay intact while options & status update
    releaseTextModels!();
    releaseTextModels = null;
    await expect(page.locator('#ai-model-list-status')).toBeHidden();
    await expect(aiModelInput).toBeFocused();
    await expect(aiModelInput).toHaveValue('claude-draft-in-progress');
    await expect(aiModelCustomField).toBeVisible();
    await expect(aiModelSelect).toHaveValue('__other__');
    const aiOptions = await aiModelSelect.locator('option').evaluateAll((opts) =>
      opts.map((opt) => (opt as HTMLOptionElement).value),
    );
    expect(aiOptions).toContain('claude-opus-4-6');

    // Delayed OpenAI /v1/models barrier for Illustrations
    let releaseImgModels: (() => void) | null = null;
    let notifyImgModelsRequested: (() => void) | null = null;
    const imgModelsRequested = new Promise<void>((resolve) => {
      notifyImgModelsRequested = resolve;
    });
    await page.route('https://api.openai.com/v1/models', async (route) => {
      await new Promise<void>((resolve) => {
        releaseImgModels = resolve;
        notifyImgModelsRequested?.();
        notifyImgModelsRequested = null;
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            { id: 'gpt-image-1' },
            { id: 'gpt-image-1.5' },
            { id: 'dall-e-3' },
          ],
        }),
      });
    });

    // Expand Illustrations and save a placeholder OpenAI key to trigger the async image model list fetch
    await page.locator('#ai-illustrations-heading').click();
    const imgModelSelect = page.locator('#ai-illustrations-model');
    const imgModelCustomField = page.locator('#ai-illustrations-model-custom-field');
    const imgModelInput = page.locator('#ai-illustrations-model-input');
    await expect(imgModelSelect).toBeVisible();

    await page.locator('#ai-illustrations-api-key-input').fill('example-key-delayed-img-5678');
    await page.locator('#ai-illustrations-key-form button[type="submit"]').click();
    await expect(page.locator('#ai-illustrations-saved-key-mask')).toHaveText('Saved illustration key: ••••••••5678');
    await imgModelsRequested;
    await expect(page.locator('#ai-illustrations-model-list-status')).toBeVisible();

    // Open illustration custom model entry and type draft text while focused
    await imgModelSelect.selectOption('__other__');
    await expect(imgModelCustomField).toBeVisible();
    await expect(imgModelInput).toBeFocused();
    await imgModelInput.fill('gpt-image-draft-in-progress');
    await expect(imgModelInput).toBeFocused();

    // Resolve delayed image model fetch and verify draft text & focus stay intact while options & status update
    releaseImgModels!();
    releaseImgModels = null;
    await expect(page.locator('#ai-illustrations-model-list-status')).toBeHidden();
    await expect(imgModelInput).toBeFocused();
    await expect(imgModelInput).toHaveValue('gpt-image-draft-in-progress');
    await expect(imgModelCustomField).toBeVisible();
    await expect(imgModelSelect).toHaveValue('__other__');
    const imgOptions = await imgModelSelect.locator('option').evaluateAll((opts) =>
      opts.map((opt) => (opt as HTMLOptionElement).value),
    );
    expect(imgOptions).toContain('gpt-image-1.5');

    offlineGuard.assertNoBlockedRequests();
  });

  test('announces validation errors first in AI settings aria-describedby and CDP AX description with correct a/an grammar', async ({
    page,
    offlineGuard,
  }) => {
    await openSampleBookAndAiTab(page);

    const cdp = await page.context().newCDPSession(page);
    try {
      const getFocusedAxNode = async (): Promise<{
        name: string;
        description: string;
        role: string;
      }> => {
        const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as {
          nodes: Array<{
            ignored?: boolean;
            role?: { value?: string };
            name?: { value?: string };
            description?: { value?: string };
            properties?: Array<{ name: string; value?: { value?: unknown } }>;
          }>;
        };
        const focused = nodes.find(
          (node) =>
            !node.ignored &&
            node.role?.value !== 'RootWebArea' &&
            node.properties?.some((prop) => prop.name === 'focused' && prop.value?.value === true),
        );
        expect(focused, 'Expected a focused node in the Chromium AX tree').toBeDefined();
        return {
          role: focused?.role?.value ?? '',
          name: focused?.name?.value ?? '',
          description: focused?.description?.value ?? '',
        };
      };

      // 1. Toggle keeps the 70-word privacy disclosure; key input does not repeat it and has a clean description when valid
      await expect(page.locator('#ai-enabled-toggle')).toHaveAttribute('aria-describedby', 'ai-disclosure-summary');
      const aiKeyInput = page.locator('#ai-api-key-input');
      const aiKeyError = page.locator('#ai-key-error');
      await expect(aiKeyInput).toHaveAttribute('aria-describedby', 'ai-key-error');
      await expect(aiKeyInput).not.toHaveAttribute('aria-errormessage', /.+/);

      await aiKeyInput.focus();
      const cleanKeyAx = await getFocusedAxNode();
      expect(cleanKeyAx.name).toBe('Anthropic API key');
      expect(cleanKeyAx.description).toBe('');
      expect(cleanKeyAx.description).toBe(cleanKeyAx.description.trim());

      // 2. Submitting blank Anthropic key announces "Enter an Anthropic API key before saving." first in AX description
      await page.getByRole('button', { name: 'Save key' }).click();
      await expect(aiKeyError).toBeVisible();
      await expect(aiKeyError).toHaveText('Enter an Anthropic API key before saving.');
      await expect(aiKeyInput).toBeFocused();
      await expect(aiKeyInput).toHaveAttribute('aria-invalid', 'true');
      await expect(aiKeyInput).toHaveAttribute('aria-errormessage', 'ai-key-error');

      const invalidKeyAx = await getFocusedAxNode();
      expect(invalidKeyAx.name).toBe('Anthropic API key');
      expect(invalidKeyAx.description.startsWith('Enter an Anthropic API key before saving.')).toBe(true);
      expect(invalidKeyAx.description).not.toContain('Before you save a key:');

      // 3. Invalid local port 99999 puts the port validation error ahead of OLLAMA_ORIGINS setup help in AX description
      await page.locator('#ai-provider-select').selectOption('local');
      const localPortInput = page.locator('#ai-local-port');
      const localPortError = page.locator('#ai-local-port-error');
      await expect(localPortInput).toBeVisible();
      await expect(localPortInput).toHaveAttribute('aria-describedby', 'ai-local-port-error ai-local-help');

      await localPortInput.fill('99999');
      await localPortInput.dispatchEvent('change');
      await expect(localPortError).toBeVisible();
      await expect(localPortError).toHaveText('Enter a port number between 1 and 65535.');
      await expect(localPortInput).toHaveAttribute('aria-invalid', 'true');
      await expect(localPortInput).toHaveAttribute('aria-errormessage', 'ai-local-port-error');

      await localPortInput.focus();
      const invalidPortAx = await getFocusedAxNode();
      expect(invalidPortAx.name).toBe('Local port');
      expect(invalidPortAx.description.startsWith('Enter a port number between 1 and 65535.')).toBe(true);
      expect(invalidPortAx.description).toContain('OLLAMA_ORIGINS');

      // 4. Illustrations key input also puts its error first without repeating the 70-word illustrations disclosure
      await page.locator('#ai-illustrations-heading').click();
      await expect(page.locator('#ai-illustrations-enabled-toggle')).toHaveAttribute(
        'aria-describedby',
        'ai-illustrations-disclosure',
      );
      const imgKeyInput = page.locator('#ai-illustrations-api-key-input');
      const imgKeyError = page.locator('#ai-illustrations-key-error');
      await expect(imgKeyInput).toHaveAttribute('aria-describedby', 'ai-illustrations-key-error');

      await page.locator('#ai-illustrations-save-key').click();
      await expect(imgKeyError).toBeVisible();
      await expect(imgKeyInput).toBeFocused();
      await expect(imgKeyInput).toHaveAttribute('aria-invalid', 'true');
      await expect(imgKeyInput).toHaveAttribute('aria-errormessage', 'ai-illustrations-key-error');

      const invalidImgKeyAx = await getFocusedAxNode();
      expect(invalidImgKeyAx.description.startsWith('Enter an image provider API key before saving.')).toBe(true);
      expect(invalidImgKeyAx.description).not.toContain('Before you save an illustration key:');
    } finally {
      await cdp.detach();
    }

    offlineGuard.assertNoBlockedRequests();
  });
});
