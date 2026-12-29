import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';
import { openMoreMenu, openReadingSettings } from './toolbar-helpers';

function createReflowableTypographyEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:66666666-7777-4888-8999-aaaaaaaaaaaa</dc:identifier>
    <dc:title>The Lantern Harbor</dc:title>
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
    <p id="prose-lead">The harbor bells rang softly across the water at dusk, their low bronze notes muffled by the creeping sea mist.</p>
    <p><a id="ch1-link" href="#ch1-note">Pier note</a></p>
    <p id="ch1-note">Inside the harbormaster's cottage, a kettle was just beginning to hum, and the warm scent of cedar smoke drifted through the half-open window.</p>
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

function createFixedLayoutTypographyEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-1111-4222-8333-444444444444</dc:identifier>
    <dc:title>Atlas of Lanterns</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="p1" href="page1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="p1"/>
  </spine>
</package>`;

  const page1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Plate 1</title>
    <meta name="viewport" content="width=600, height=800"/>
  </head>
  <body>
    <h1>Plate 1</h1>
    <p>First fixed-layout plate.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page1.xhtml', data: page1, method: ZIP_METHOD_DEFLATE },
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

test.describe('typography settings disclosure panel', () => {
  test('opens via keyboard, exposes labelled controls, mutually excludes TOC, updates chapter live without iframe reload, persists across reload, and has zero CSP violations', async ({
    page,
    offlineGuard,
  }) => {
    const cspConsoleMessages: string[] = [];
    page.on('console', (msg) => {
      if (/content security policy|csp/i.test(msg.text())) {
        cspConsoleMessages.push(msg.text());
      }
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
      name: 'lantern-harbor.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableTypographyEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    const initialFrame = await waitForChapterFrameWithText(
      page,
      'The harbor bells rang softly across the water at dusk',
    );
    const initialFrameUrl = initialFrame.url();

    const moreButton = page.locator('#more-menu-button');
    const settingsToggle = page.locator('#typography-toggle');
    const tocToggle = page.getByRole('button', { name: 'Table of contents' });
    const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
    const tocPanel = page.getByRole('navigation', { name: 'Table of contents' });

    await expect(moreButton).toBeVisible();
    await expect(settingsPanel).toBeHidden();

    // Open TOC first, then open Reading settings via keyboard through More menu -> TOC closes automatically
    await tocToggle.click();
    await expect(tocPanel).toBeVisible();
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'true');

    await moreButton.focus();
    await page.keyboard.press('Enter');
    await expect(settingsToggle).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(settingsPanel).toBeVisible();
    await expect(tocPanel).toBeHidden();
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'false');

    // Verify native labelled controls in the accessibility tree
    const panelSnapshot = await settingsPanel.ariaSnapshot();
    expect(panelSnapshot).toContain('combobox "Theme"');
    expect(panelSnapshot).toContain('combobox "Font"');
    expect(panelSnapshot).toContain('button "A- Decrease font size"');
    expect(panelSnapshot).toContain('button "A+ Increase font size"');
    expect(panelSnapshot).toContain('combobox "Line spacing"');
    expect(panelSnapshot).toContain('combobox "Margins"');
    expect(panelSnapshot).toContain('button "Reset defaults"');

    const getComputedProse = () =>
      initialFrame.evaluate(() => {
        const prose = document.getElementById('prose-lead')!;
        const proseStyle = getComputedStyle(prose);
        const bodyStyle = getComputedStyle(document.body);
        return {
          fontFamily: proseStyle.fontFamily,
          fontSizePx: Number.parseFloat(proseStyle.fontSize),
          lineHeightPx: Number.parseFloat(proseStyle.lineHeight),
          bodyPaddingLeftPx: Number.parseFloat(bodyStyle.paddingLeft),
          styleTagCount: document.querySelectorAll('style').length,
        };
      });

    const baseline = await getComputedProse();

    // Change Font -> Sans-serif
    const fontSelect = settingsPanel.getByLabel('Font', { exact: true });
    await fontSelect.selectOption('sans-serif');
    await expect(page.getByRole('status')).toHaveText('Font set to Sans-serif.');

    // Increase Font size -> 120%
    const increaseBtn = settingsPanel.getByRole('button', { name: 'Increase font size' });
    await increaseBtn.click();
    await increaseBtn.click();
    await expect(page.locator('#typography-font-size-value')).toHaveText('120%');
    await expect(page.getByRole('status')).toHaveText('Font size set to 120%.');

    // Change Line spacing -> Wide
    const lineSpacingSelect = settingsPanel.getByLabel('Line spacing');
    await lineSpacingSelect.selectOption('wide');
    await expect(page.getByRole('status')).toHaveText('Line spacing set to Wide.');

    // Change Margins -> Wide
    const marginsSelect = settingsPanel.getByLabel('Margins');
    await marginsSelect.selectOption('wide');
    await expect(page.getByRole('status')).toHaveText('Margins set to Wide.');

    // Verify live updates in the chapter iframe without reloading the iframe URL
    await expect
      .poll(async () => {
        const after = await getComputedProse();
        return {
          fontChanged: after.fontFamily !== baseline.fontFamily,
          sizeLarger: after.fontSizePx > baseline.fontSizePx * 1.15,
          lineHeightLarger: after.lineHeightPx > baseline.lineHeightPx * 1.2,
          paddingWider: after.bodyPaddingLeftPx > baseline.bodyPaddingLeftPx,
          noInlineStyles: after.styleTagCount === 0,
        };
      })
      .toEqual({
        fontChanged: true,
        sizeLarger: true,
        lineHeightLarger: true,
        paddingWider: true,
        noInlineStyles: true,
      });

    expect(initialFrame.url()).toBe(initialFrameUrl);
    await expect(page.locator('foliate-paginator')).toHaveAttribute('margin', '72px');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('max-inline-size', '560px');

    // Press Escape while focused inside panel -> panel closes and focus returns to More menu button
    await marginsSelect.focus();
    await page.keyboard.press('Escape');
    await expect(settingsPanel).toBeHidden();
    await expect(moreButton).toBeFocused();

    // Open again via Space on More button + Space on Reading settings, focus inside chapter iframe, press Escape -> closes and restores focus
    await page.keyboard.press('Space');
    await expect(settingsToggle).toBeFocused();
    await page.keyboard.press('Space');
    await expect(settingsPanel).toBeVisible();
    await initialFrame.locator('#ch1-link').focus();
    await expect(initialFrame.locator('#ch1-link')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(settingsPanel).toBeHidden();
    await expect(moreButton).toBeFocused();

    // Reload browser -> all typography settings persist under katha:reading-preferences
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk');

    await openReadingSettings(page);
    await expect(settingsPanel).toBeVisible();
    await expect(settingsPanel.getByLabel('Font', { exact: true })).toHaveValue('sans-serif');
    await expect(page.locator('#typography-font-size-value')).toHaveText('120%');
    await expect(settingsPanel.getByLabel('Line spacing')).toHaveValue('wide');
    await expect(settingsPanel.getByLabel('Margins')).toHaveValue('wide');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('margin', '72px');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('max-inline-size', '560px');

    // Reset defaults restores baseline values
    await settingsPanel.getByRole('button', { name: 'Reset defaults' }).click();
    await expect(page.getByRole('status')).toHaveText('Reset reading settings to defaults.');
    await expect(settingsPanel.getByLabel('Font', { exact: true })).toHaveValue('publisher');
    await expect(page.locator('#typography-font-size-value')).toHaveText('100%');
    await expect(settingsPanel.getByLabel('Line spacing')).toHaveValue('normal');
    await expect(settingsPanel.getByLabel('Margins')).toHaveValue('normal');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('margin', '48px');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('max-inline-size', '720px');

    const violations = await page.evaluate(
      () => (window as unknown as { __kathaCspViolations: string[] }).__kathaCspViolations,
    );
    expect(violations).toEqual([]);
    expect(cspConsoleMessages).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });

  test('migrates legacy v1 layout-only preferences cleanly with default typography values', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('katha:reading-preferences', JSON.stringify({ version: 1, layout: 'paginated' }));
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor-v1.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableTypographyEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk');

    await openMoreMenu(page);
    await expect(page.locator('#layout-paginated')).toHaveAttribute('aria-checked', 'true');
    await page.locator('#typography-toggle').click();
    const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
    await expect(settingsPanel).toBeVisible();
    await expect(settingsPanel.getByLabel('Font', { exact: true })).toHaveValue('publisher');
    await expect(page.locator('#typography-font-size-value')).toHaveText('100%');
    await expect(settingsPanel.getByLabel('Line spacing')).toHaveValue('normal');
    await expect(settingsPanel.getByLabel('Margins')).toHaveValue('normal');
  });

  test('keeps Reading settings and Theme enabled on fixed-layout books while disabling typography controls, and re-enables typography for reflowable books', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'atlas-of-lanterns.epub',
      mimeType: 'application/epub+zip',
      buffer: createFixedLayoutTypographyEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First fixed-layout plate.');

    const settingsToggle = page.locator('#typography-toggle');
    const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
    await openMoreMenu(page);
    await expect(settingsToggle).toBeEnabled();
    expect(await settingsToggle.getAttribute('aria-describedby')).toBeNull();
    await expect(page.getByRole('status')).toContainText('Typography settings are unavailable.');
    await expect(settingsPanel).toBeHidden();

    const expectedHint = 'Fixed-layout book: typography settings are unavailable. Theme still applies.';
    const disabledHint = page.locator('#typography-disabled-hint');
    const themeSelect = settingsPanel.getByLabel('Theme', { exact: true });
    const resetButton = settingsPanel.getByRole('button', { name: 'Reset defaults' });
    const disabledControls = [
      settingsPanel.getByLabel('Font', { exact: true }),
      settingsPanel.getByRole('button', { name: 'Decrease font size' }),
      settingsPanel.getByRole('button', { name: 'Increase font size' }),
      settingsPanel.getByLabel('Line spacing'),
      settingsPanel.getByLabel('Margins'),
    ];

    await settingsToggle.click();
    await expect(settingsPanel).toBeVisible();
    await expect(disabledHint).toBeVisible();
    await expect(disabledHint).toHaveText(expectedHint);
    await expect(themeSelect).toBeEnabled();
    expect(await themeSelect.getAttribute('aria-describedby')).toBeNull();
    expect(await themeSelect.getAttribute('title')).toBeNull();
    await expect(resetButton).toBeEnabled();
    expect(await resetButton.getAttribute('aria-describedby')).toBeNull();
    expect(await resetButton.getAttribute('title')).toBeNull();

    for (const control of disabledControls) {
      await expect(control).toBeDisabled();
      await expect(control).toHaveAttribute('aria-describedby', 'typography-disabled-hint');
      await expect(control).toHaveAttribute('title', expectedHint);
    }

    // Return to library and open a reflowable book -> typography controls re-enable and hint hides
    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.locator('#library-view')).toBeVisible();

    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor-reflow.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableTypographyEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk');

    await openMoreMenu(page);
    await expect(settingsToggle).toBeEnabled();
    await settingsToggle.click();
    await expect(settingsPanel).toBeVisible();
    await expect(disabledHint).toBeHidden();
    await expect(themeSelect).toBeEnabled();
    await expect(settingsPanel.getByLabel('Font', { exact: true })).toBeEnabled();
    await expect(settingsPanel.getByLabel('Line spacing')).toBeEnabled();
    await expect(settingsPanel.getByLabel('Margins')).toBeEnabled();

    for (const control of disabledControls) {
      expect(await control.getAttribute('aria-describedby')).toBeNull();
      expect(await control.getAttribute('title')).toBeNull();
    }
  });

  for (const mode of [
    {
      name: 'narrow phone (360px)',
      viewport: { width: 360, height: 667 },
      colorScheme: 'light' as const,
      forcedColors: 'none' as const,
      reducedMotion: 'no-preference' as const,
    },
    {
      name: '200% zoom (640x360)',
      viewport: { width: 640, height: 360 },
      colorScheme: 'light' as const,
      forcedColors: 'none' as const,
      reducedMotion: 'no-preference' as const,
    },
    {
      name: 'forced-colors high contrast',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'light' as const,
      forcedColors: 'active' as const,
      reducedMotion: 'no-preference' as const,
    },
  ]) {
    test(`fixed-layout Reading settings hint is accessible with zero overflow in ${mode.name}`, async ({
      browser,
    }, testInfo) => {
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
        await page.goto('/');

        await page.locator('#epub-file-input').setInputFiles({
          name: 'atlas-of-lanterns-a11y.epub',
          mimeType: 'application/epub+zip',
          buffer: createFixedLayoutTypographyEpub(),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
        await waitForChapterFrameWithText(page, 'First fixed-layout plate.');

        await openReadingSettings(page);
        await expect(page.getByRole('complementary', { name: 'Reading settings' })).toBeVisible();
        await expect(page.locator('#typography-disabled-hint')).toBeVisible();

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          ...mode,
          name: `${mode.name} (fixed-layout Reading settings hint open)`,
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }

  for (const mode of A11Y_MODES) {
    test(`Reading settings disclosure panel is accessible in ${mode.name}`, async ({ browser }, testInfo) => {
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
        await page.goto('/');

        await page.locator('#epub-file-input').setInputFiles({
          name: 'lantern-harbor-a11y.epub',
          mimeType: 'application/epub+zip',
          buffer: createReflowableTypographyEpub(),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
        await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk');

        await openReadingSettings(page);
        await expect(page.getByRole('complementary', { name: 'Reading settings' })).toBeVisible();

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          ...mode,
          name: `${mode.name} (reader with Reading settings open)`,
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }
});
