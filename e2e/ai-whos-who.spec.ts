import type { Frame, Locator, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { runAxeScan, runThemeMatrixAxeSweep } from './a11y';
import { expect, test } from './fixtures';
import { closeReadingSettings, openReadingSettings } from './toolbar-helpers';

/**
 * Offline two-chapter EPUB fixture.
 * Chapter 1 introduces Clara Vance and Captain Rowan with an unattributed reply.
 * Chapter 2 introduces Inspector Hale (must never leak into Chapter 1 AI requests or UI).
 */
function createHarborMysteryEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:99999999-2222-4333-8444-555555555555</dc:identifier>
    <dc:title>Harbor Watch Mystery</dc:title>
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
        <li><a href="chapter2.xhtml">Chapter 2: The Harbor Master</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Fog at the Pier</title></head>
  <body>
    <h1>Chapter 1: Fog at the Pier</h1>
    <p>Clara Vance stood at the lantern pier while Captain Rowan checked the mooring ropes in the fog.</p>
    <p>"Keep the lantern steady," said Clara Vance.</p>
    <p>"The tide is turning fast tonight."</p>
    <p>Rain drummed across the timber boards as Captain Rowan and Clara Vance watched the dark water.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: The Harbor Master</title></head>
  <body>
    <h1>Chapter 2: The Harbor Master</h1>
    <p>The next morning, Inspector Hale arrived at the customs house with a sealed warrant.</p>
    <p>"Tell me what happened on the pier," demanded Inspector Hale.</p>
    <p>Inspector Hale questioned Clara Vance beside the dock.</p>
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

async function installRecordedFixtureHook(page: Page, mode: 'success' | 'empty-fail' = 'success'): Promise<void> {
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
  await page.addInitScript((fixtureMode: 'success' | 'empty-fail') => {
    const capturedRequests: unknown[] = [];
    (window as unknown as Record<string, unknown>).__kathaAiCapturedRequests = capturedRequests;

    (window as unknown as Record<string, unknown>).__KATHA_AI_TEST_FIXTURES__ = (
      request: {
        chapterTextUpToPosition: string;
        ruleBasedCharacters: Array<{ id: string; mainName: string }>;
        ruleBasedAttributions: Array<{ quoteId: string; characterId: string | null; confidence?: string }>;
      },
      requestKey: string,
    ) => {
      capturedRequests.push({
        requestKey,
        chapterTextUpToPosition: request.chapterTextUpToPosition,
      });

      if (fixtureMode === 'empty-fail') {
        return [];
      }

      const clara = request.ruleBasedCharacters.find((c) => c.mainName.includes('Clara'));
      const rowan = request.ruleBasedCharacters.find((c) => c.mainName.includes('Rowan'));
      const targetQuote = request.ruleBasedAttributions.find(
        (a) => a.characterId === null || a.confidence === 'low',
      );

      const speakerSuggestions =
        targetQuote && rowan
          ? [
              {
                quoteId: targetQuote.quoteId,
                speaker: rowan.mainName,
                characterId: rowan.id,
                confidence: 'medium',
              },
            ]
          : [];

      const characterSuggestions = [];
      if (clara) {
        characterSuggestions.push({
          characterId: clara.id,
          mainName: clara.mainName,
          descriptionSoFar: 'Stands at the lantern pier watching the dark harbor water with Captain Rowan.',
        });
      }
      if (rowan) {
        characterSuggestions.push({
          characterId: rowan.id,
          mainName: rowan.mainName,
          descriptionSoFar: 'Checks the mooring ropes at the pier during the fog.',
        });
      }

      return [
        {
          id: 'harbor-ch1-fixture',
          requestKey,
          response: {
            provider: 'fixture',
            model: 'fixture-v1',
            source: 'ai',
            speakerSuggestions,
            characterSuggestions,
          },
        },
      ];
    };
  }, mode);
}

async function openBookAndEnableAi(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('#epub-file-input').setInputFiles({
    name: 'harbor-mystery.epub',
    mimeType: 'application/epub+zip',
    buffer: createHarborMysteryEpub(),
  });
  await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch Mystery' })).toBeVisible();
  await waitForChapterFrameWithText(page, 'Clara Vance stood at the lantern pier');

  // Enable AI in Settings > AI with a local synthetic placeholder key (fixture provider intercepts offline)
  await openReadingSettings(page);
  await page.getByRole('tab', { name: 'AI' }).click();
  await page.locator('#ai-api-key-input').fill('example-key-fixture-offline-1234');
  await page.getByRole('button', { name: 'Save key' }).click();
  await page.locator('#ai-enabled-toggle').check();
  await expect(page.locator('#ai-enabled-toggle')).toBeChecked();
  await closeReadingSettings(page);
}

test.describe('M4 AI speaker attribution & character descriptions (offline fixture)', () => {
  test('improves Who\'s who & relationship map with AI badges, caches per chapter, persists reader corrections, and deletes with book', async ({
    page,
    offlineGuard,
  }) => {
    await installRecordedFixtureHook(page, 'success');

    // Open book with AI off first -> verify rules-only output and 0 requests
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'harbor-mystery.epub',
      mimeType: 'application/epub+zip',
      buffer: createHarborMysteryEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch Mystery' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Clara Vance stood at the lantern pier');

    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(page.locator('#whos-who-list')).toContainText('Clara Vance');
    await expect(page.locator('#whos-who-list')).toContainText('Captain Rowan');
    await expect(page.locator('#whos-who-list .ai-badge')).toHaveCount(0);
    await expect(page.locator('#whos-who-list')).not.toContainText('Inspector Hale');

    // Turn AI on in Settings > AI
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-api-key-input').fill('example-key-fixture-offline-1234');
    await page.getByRole('button', { name: 'Save key' }).click();
    await page.locator('#ai-enabled-toggle').check();
    await closeReadingSettings(page);

    // Open Who's who -> AI descriptions, AI badges (visible + sr-only), request count = 1
    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-ai-status')).toContainText('AI on · 1 request');
    await expect(page.locator('#whos-who-list')).toContainText(
      'Stands at the lantern pier watching the dark harbor water with Captain Rowan.',
    );

    // Every AI item is visibly marked AND has screen-reader text
    const aiBadges = page.locator('#whos-who-list .ai-badge');
    expect(await aiBadges.count()).toBeGreaterThanOrEqual(2);
    await expect(page.locator('#whos-who-list .ai-badge .sr-only').first()).toContainText('AI-generated');

    // No-spoiler rule: Inspector Hale from Chapter 2 must NOT appear in UI or in captured request
    await expect(page.locator('#whos-who-list')).not.toContainText('Inspector Hale');
    const captured = await page.evaluate(
      () => (window as unknown as { __kathaAiCapturedRequests: Array<{ chapterTextUpToPosition: string }> }).__kathaAiCapturedRequests,
    );
    expect(captured).toHaveLength(1);
    expect(captured[0]!.chapterTextUpToPosition).not.toContain('Inspector Hale');

    // Capture screenshot of List view with AI badges and inline Edit/Remove controls
    await page.screenshot({ path: '/tmp/ai-whos-who-list.png' });

    // Switch to Relationship Map view -> verify AI markers and capture screenshot
    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.locator('#whos-who-tabpanel-map')).toBeVisible();
    await expect(page.locator('#whos-who-map-list')).toContainText('Clara Vance');
    await page.screenshot({ path: '/tmp/ai-whos-who-map.png' });

    // Switch back to List view, close and reopen Who's who -> request count must STAY 1 (cached!)
    await page.getByRole('tab', { name: 'List' }).click();
    await page.getByRole('button', { name: "Who's who" }).click();
    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-ai-status')).toContainText('AI on · 1 request');

    // Check Settings > AI also shows the request count
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await expect(page.locator('#ai-request-count')).toContainText('AI requests this session: 1');
    await closeReadingSettings(page);

    // Edit Clara Vance's AI description -> persists with "Edited" badge and 0 extra AI requests
    await page.getByRole('button', { name: "Who's who" }).click();
    const editClaraBtn = page.getByRole('button', { name: 'Edit description for Clara Vance' });
    await editClaraBtn.click();
    const editInput = page.getByRole('textbox', { name: 'Edit description for Clara Vance' });
    await editInput.fill('Harbor keeper holding the pier lantern.');
    await page.getByRole('button', { name: 'Save' }).click();

    await expect(page.locator('#whos-who-list')).toContainText('Harbor keeper holding the pier lantern.');
    await expect(page.locator('#whos-who-list .whos-who-edited-badge')).toContainText('Edited');
    await expect(page.locator('#whos-who-ai-status')).toContainText('AI on · 1 request');

    // Reload page -> edited description persists from IndexedDB without re-sending unchanged text
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch Mystery' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Clara Vance stood at the lantern pier');
    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-list')).toContainText('Harbor keeper holding the pier lantern.');
    await expect(page.locator('#whos-who-ai-status')).toContainText('AI on · 0 requests');

    // Return to library and delete book -> IndexedDB AI cache & corrections are deleted with the book
    await page.getByRole('button', { name: 'Library' }).click();
    await page.getByRole('button', { name: /Remove Harbor Watch Mystery/i }).click();
    await expect(page.locator('#library-view')).not.toContainText('Harbor Watch Mystery');

    const remainingAiRecords = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('katha-library');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        const tx = db.transaction('analysisCache', 'readonly');
        const all = await new Promise<Array<{ recordKind?: string }>>((resolve, reject) => {
          const req = tx.objectStore('analysisCache').getAll();
          req.onsuccess = () => resolve((req.result as Array<{ recordKind?: string }>) ?? []);
          req.onerror = () => reject(req.error);
        });
        return all.filter((r) => r.recordKind === 'ai-chapter' || r.recordKind === 'ai-corrections').length;
      } finally {
        db.close();
      }
    });
    expect(remainingAiRecords).toBe(0);

    // Offline network guard guarantees zero real outbound requests were attempted
    expect(offlineGuard.blockedUrls).toEqual([]);
  });

  test('falls back silently to rules when AI provider fails', async ({ page, offlineGuard }) => {
    await installRecordedFixtureHook(page, 'empty-fail');
    await openBookAndEnableAi(page);

    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(page.locator('#whos-who-list')).toContainText('Clara Vance');
    await expect(page.locator('#whos-who-list')).toContainText('Captain Rowan');
    await expect(page.locator('#whos-who-list .ai-badge')).toHaveCount(0);
    await expect(page.locator('#error-region')).toHaveText('');
    expect(offlineGuard.blockedUrls).toEqual([]);
  });

  test('passes axe accessibility checks in every theme for AI Who\'s who list and relationship map', async ({
    page,
    offlineGuard,
  }, testInfo) => {
    await installRecordedFixtureHook(page, 'success');
    await openBookAndEnableAi(page);

    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-list .ai-badge').first()).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, "AI Who's who list");

    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.locator('#whos-who-tabpanel-map')).toBeVisible();
    await runThemeMatrixAxeSweep(page, testInfo, "AI Who's who relationship map");

    expect(offlineGuard.blockedUrls).toEqual([]);
  });

  test("preserves keyboard focus across Who's who AI inline edits, Escape, and Alt+Shift+W", async ({
    page,
    offlineGuard,
  }) => {
    await installRecordedFixtureHook(page, 'success');
    await openBookAndEnableAi(page);

    // Open Who's who via Alt+Shift+W -> focuses panel heading
    await page.keyboard.press('Alt+Shift+KeyW');
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(page.locator('#whos-who-list .ai-badge').first()).toBeVisible();

    const editClaraBtn = page.getByRole('button', { name: 'Edit description for Clara Vance' });
    const editClaraControls = await editClaraBtn.getAttribute('aria-controls');
    expect(editClaraControls).toBeTruthy();
    await expect(editClaraBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator(`[id="${editClaraControls!}"]`)).toBeHidden();

    await editClaraBtn.focus();
    await page.keyboard.press('Enter');
    const editInput = page.getByRole('textbox', { name: 'Edit description for Clara Vance' });
    await expect(editClaraBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator(`[id="${editClaraControls!}"]`)).toBeVisible();
    await expect(editInput).toBeVisible();
    await expect(editInput).toBeFocused();

    // 1. Escape cancels only the inline edit form and restores focus to the Edit button
    await page.keyboard.press('Escape');
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(editInput).toBeHidden();
    await expect(editClaraBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(editClaraBtn).toBeFocused();

    // 2. Empty submit keeps form open with inline alert error and focus on input; typing clears error; tab switch closes editor
    await page.keyboard.press('Enter');
    await expect(editClaraBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(editInput).toBeFocused();
    await editInput.fill('   ');
    await page.keyboard.press('Enter');
    await expect(editInput).toBeVisible();
    await expect(editInput).toBeFocused();
    await expect(editInput).toHaveAttribute('aria-invalid', 'true');
    const errorId = await editInput.getAttribute('aria-describedby');
    expect(errorId).toBeTruthy();
    const errorAlert = page.locator(`[id="${errorId!}"]`);
    await expect(errorAlert).toBeVisible();
    await expect(errorAlert).toHaveAttribute('role', 'alert');
    await page.screenshot({ path: '/tmp/whos-who-edit-validation-error.png' });
    await editInput.fill('Harbor keeper');
    await expect(errorAlert).toBeHidden();
    await expect(editInput).not.toHaveAttribute('aria-invalid', 'true');
    await page.getByRole('tab', { name: 'Map' }).click();
    await page.getByRole('tab', { name: 'List' }).click();
    await expect(editInput).toBeHidden();
    await expect(editClaraBtn).toHaveAttribute('aria-expanded', 'false');
    await editClaraBtn.focus();

    // 3. Saving a description preserves focus on the replacement Edit button (not BODY)
    await page.keyboard.press('Enter');
    await expect(editClaraBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(editInput).toBeFocused();
    await editInput.fill('Harbor keeper holding the pier lantern.');
    await page.keyboard.press('Enter');
    await expect(page.locator('#whos-who-list')).toContainText('Harbor keeper holding the pier lantern.');
    const replacementEditClaraBtn = page.getByRole('button', { name: 'Edit description for Clara Vance' });
    await expect(replacementEditClaraBtn).toBeFocused();
    await expect(replacementEditClaraBtn).toHaveAttribute('aria-expanded', 'false');
    await page.screenshot({ path: '/tmp/whos-who-focus-after-save.png' });

    // 4. Removing the description restores focus to Clara Vance's character heading (not BODY)
    const removeDescBtn = page.getByRole('button', { name: 'Remove description for Clara Vance' });
    await removeDescBtn.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#whos-who-list')).not.toContainText('Harbor keeper holding the pier lantern.');
    const activeAfterRemove = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      text: document.activeElement?.textContent?.trim(),
    }));
    expect(activeAfterRemove.tag).toBe('H3');
    expect(activeAfterRemove.text).toBe('Clara Vance');

    // 5. Alt+Shift+W closes Who's who and restores focus to #whos-who-toggle (not BODY)
    await page.keyboard.press('Alt+Shift+KeyW');
    await expect(page.locator('#whos-who-panel')).toBeHidden();
    await expect(page.locator('#whos-who-toggle')).toBeFocused();

    expect(offlineGuard.blockedUrls).toEqual([]);
  });

  test('renders visible borders on .ai-badge and opaque backgrounds on .whos-who-edit-input across themes and forced-colors modes', async ({
    page,
    offlineGuard,
  }) => {
    await installRecordedFixtureHook(page, 'success');
    await openBookAndEnableAi(page);

    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-list .ai-badge').first()).toBeVisible();

    const readBadgeAndInputStyles = () =>
      page.evaluate(() => {
        const badge = document.querySelector<HTMLElement>('#whos-who-list .ai-badge');
        const input = document.querySelector<HTMLElement>('#whos-who-list .whos-who-edit-input');
        const badgeStyle = badge ? getComputedStyle(badge) : null;
        const inputStyle = input ? getComputedStyle(input) : null;
        return {
          badgeBorderStyle: badgeStyle?.borderTopStyle ?? null,
          badgeBorderWidth: badgeStyle ? parseFloat(badgeStyle.borderTopWidth) : 0,
          inputBg: inputStyle?.backgroundColor ?? null,
          inputBorderStyle: inputStyle?.borderTopStyle ?? null,
          inputBorderWidth: inputStyle ? parseFloat(inputStyle.borderTopWidth) : 0,
        };
      });

    const openEditForm = async () => {
      const editInput = page.locator('#whos-who-list .whos-who-edit-input').first();
      if (!(await editInput.isVisible())) {
        await page.getByRole('button', { name: 'Edit description for Clara Vance' }).click();
      }
      await expect(editInput).toBeVisible();
    };

    const themeExpectations = [
      { theme: 'light', bg: 'rgb(249, 246, 240)' },
      { theme: 'sepia', bg: 'rgb(244, 236, 216)' },
      { theme: 'dark', bg: 'rgb(27, 25, 23)' },
      { theme: 'high-contrast', bg: 'rgb(0, 0, 0)' },
    ] as const;

    for (const { theme, bg } of themeExpectations) {
      await openReadingSettings(page);
      await page.locator('#settings-tab-display').click();
      await page.locator('#typography-theme').selectOption(theme);
      await page.getByRole('button', { name: "Who's who" }).click();
      await expect(page.locator('#whos-who-list .ai-badge').first()).toBeVisible();
      await openEditForm();

      const styles = await readBadgeAndInputStyles();
      expect(styles.badgeBorderStyle).not.toBe('none');
      expect(styles.badgeBorderWidth).toBeGreaterThan(0);
      expect(styles.inputBg).toBe(bg);
      expect(styles.inputBorderStyle).not.toBe('none');
      expect(styles.inputBorderWidth).toBeGreaterThan(0);
    }

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, forcedColors: 'active' });
      await openEditForm();

      const styles = await readBadgeAndInputStyles();
      expect(styles.badgeBorderStyle).not.toBe('none');
      expect(styles.badgeBorderWidth).toBeGreaterThan(0);
      expect(styles.inputBg).not.toBe('rgba(0, 0, 0, 0)');
      expect(styles.inputBg).not.toBe('transparent');
      expect(styles.inputBorderStyle).not.toBe('none');
      expect(styles.inputBorderWidth).toBeGreaterThan(0);
    }

    await page.emulateMedia({ colorScheme: 'light', forcedColors: 'none' });
    expect(offlineGuard.blockedUrls).toEqual([]);
  });

  test('announces AI provenance once per link across List, Map, and Timeline views without duplicate badge text', async ({
    page,
    offlineGuard,
  }, testInfo) => {
    await page.route('https://api.anthropic.com/v1/models', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [{ id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' }],
        }),
      });
    });
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__KATHA_AI_TEST_FIXTURES__ = (
        request: {
          ruleBasedCharacters: Array<{ id: string; mainName: string }>;
          ruleBasedAttributions: Array<{ quoteId: string; characterId: string | null; confidence?: string }>;
        },
        requestKey: string,
      ) => {
        const clara = request.ruleBasedCharacters.find((c) => c.mainName.includes('Clara'));
        const rowan = request.ruleBasedCharacters.find((c) => c.mainName.includes('Rowan'));
        const targetQuote = request.ruleBasedAttributions[0];
        return [
          {
            id: 'harbor-ai-links-fixture',
            requestKey,
            response: {
              provider: 'fixture',
              model: 'fixture-v1',
              source: 'ai',
              speakerSuggestions:
                targetQuote && rowan && clara
                  ? [
                      {
                        quoteId: targetQuote.quoteId,
                        speaker: rowan.mainName,
                        characterId: rowan.id,
                        confidence: 'high',
                        addressee: clara.mainName,
                        addresseeCharacterId: clara.id,
                        addresseeConfidence: 'high',
                      },
                    ]
                  : [],
              characterSuggestions: [
                ...(clara
                  ? [
                      {
                        characterId: clara.id,
                        mainName: clara.mainName,
                        descriptionSoFar: 'Watches the lantern pier through the evening fog.',
                      },
                    ]
                  : []),
                ...(rowan
                  ? [
                      {
                        characterId: rowan.id,
                        mainName: rowan.mainName,
                        descriptionSoFar: 'Checks the harbor mooring ropes before the tide turns.',
                      },
                    ]
                  : []),
              ],
            },
          },
        ];
      };
    });

    const epubWithUnattributedQuote = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      {
        name: 'META-INF/container.xml',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
        method: ZIP_METHOD_DEFLATE,
      },
      {
        name: 'OEBPS/content.opf',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:88888888-1111-4222-8333-444444444444</dc:identifier>
    <dc:title>Lantern Pier Notes</dc:title>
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
</package>`,
        method: ZIP_METHOD_DEFLATE,
      },
      {
        name: 'OEBPS/nav.xhtml',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol><li><a href="chapter1.xhtml">Chapter 1: Fog at the Pier</a></li></ol>
    </nav>
  </body>
</html>`,
        method: ZIP_METHOD_DEFLATE,
      },
      {
        name: 'OEBPS/chapter1.xhtml',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Fog at the Pier</title></head>
  <body>
    <h1>Chapter 1: Fog at the Pier</h1>
    <p>Clara Vance stood at the lantern pier while Captain Rowan checked the mooring ropes in the fog.</p>
    <p>"The tide is turning fast tonight."</p>
    <p>Rain drummed across the timber boards as Captain Rowan and Clara Vance watched the dark water.</p>
  </body>
</html>`,
        method: ZIP_METHOD_DEFLATE,
      },
    ]);

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-pier-notes.epub',
      mimeType: 'application/epub+zip',
      buffer: epubWithUnattributedQuote,
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Lantern Pier Notes' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Clara Vance stood at the lantern pier');

    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-api-key-input').fill('example-key-fixture-offline-1234');
    await page.getByRole('button', { name: 'Save key' }).click();
    await page.locator('#ai-enabled-toggle').check();
    await expect(page.locator('#ai-enabled-toggle')).toBeChecked();
    await closeReadingSettings(page);

    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(page.locator('#whos-who-ai-status')).toContainText('AI on · 1 request');
    await expect(page.locator('#whos-who-list .ai-badge').first()).toBeVisible();

    const assertDecorativeLinkItems = async (container: Locator, viewLabel: string) => {
      const aiLinkItems = container.locator('li.whos-who-relation-item[data-ai-source="ai"]');
      const count = await aiLinkItems.count();
      expect(count, `expected at least one AI link item in ${viewLabel} view`).toBeGreaterThan(0);

      for (let i = 0; i < count; i += 1) {
        const item = aiLinkItems.nth(i);
        const link = item.locator('a').first();
        await expect(link).toHaveAttribute('aria-label', /\(AI-generated\)/);

        const badge = item.locator('.ai-badge');
        await expect(badge).toHaveCount(1);
        await expect(badge).toBeVisible();
        await expect(badge).toHaveAttribute('aria-hidden', 'true');
        await expect(badge).toHaveAttribute('data-ai-origin', 'true');
        await expect(badge).toHaveText('AI');
        await expect(badge.locator('.sr-only')).toHaveCount(0);

        const snapshot = await item.ariaSnapshot();
        const occurrences = snapshot.match(/AI-generated/g) ?? [];
        expect(
          occurrences,
          `expected AI provenance announced once in ${viewLabel} item ${i}, got:\n${snapshot}`,
        ).toHaveLength(1);
        expect(snapshot).not.toMatch(/AI-generated (?:connection|speaker attribution|character|family link)/);
      }
    };

    // 1. List view: non-link description badge keeps sr-only; AI relation link badges are decorative
    const descBadge = page.locator('#whos-who-list .whos-who-description .ai-badge').first();
    await expect(descBadge).toBeVisible();
    await expect(descBadge).not.toHaveAttribute('aria-hidden', 'true');
    await expect(descBadge.locator('.sr-only')).toHaveText('AI-generated description');
    await assertDecorativeLinkItems(page.locator('#whos-who-list'), 'List');
    await page.screenshot({ path: '/tmp/ai-whos-who-decorative-list.png' });
    await runAxeScan(page, testInfo, "AI Who's who List decorative link badges");

    // 2. Map view: AI relation link badges are decorative
    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.locator('#whos-who-tabpanel-map')).toBeVisible();
    await assertDecorativeLinkItems(page.locator('#whos-who-map-list'), 'Map');
    await page.screenshot({ path: '/tmp/ai-whos-who-decorative-map.png' });
    await runAxeScan(page, testInfo, "AI Who's who Map decorative link badges");

    // 3. Timeline view: AI speaker/first-appearance link badges are decorative
    await page.getByRole('tab', { name: 'Timeline' }).click();
    await expect(page.locator('#whos-who-tabpanel-timeline')).toBeVisible();
    await assertDecorativeLinkItems(page.locator('#whos-who-timeline-list'), 'Timeline');
    await page.screenshot({ path: '/tmp/ai-whos-who-decorative-timeline.png' });
    await runAxeScan(page, testInfo, "AI Who's who Timeline decorative link badges");

    expect(offlineGuard.blockedUrls).toEqual([]);
  });
});
