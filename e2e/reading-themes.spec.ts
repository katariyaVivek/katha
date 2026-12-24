import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { checkAccessibility, runAxeScan } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';

function createReflowableThemeEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:88888888-1111-4222-8333-bbbbbbbbbbbb</dc:identifier>
    <dc:title>The Amber Compass</dc:title>
    <dc:creator>Clara North</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: Dusk over the Quay</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: The Lighthouse</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Dusk over the Quay</h1>
    <p id="prose-lead">Warm lantern light spilled across the cobblestones as the tide began to turn.</p>
    <p><a id="ch1-link" href="#ch1-note">Compass note</a></p>
    <p id="ch1-note">The brass needle trembled once, then pointed steadily toward the outer reef.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: The Lighthouse</h1>
    <p>High above the headland, the Fresnel lens began its slow rotation.</p>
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

function createFixedLayoutThemeEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:99999999-1111-4222-8333-cccccccccccc</dc:identifier>
    <dc:title>Fixed Plate Folio</dc:title>
    <dc:creator>Clara North</dc:creator>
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
    <p id="plate-text">Unaltered fixed-layout plate.</p>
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

const EXPECTED_THEMES = [
  {
    value: 'sepia' as const,
    label: 'Sepia',
    shellBg: 'rgb(244, 236, 216)',
    shellFg: 'rgb(44, 33, 21)',
    chapterBg: 'rgb(244, 236, 216)',
    chapterFg: 'rgb(44, 33, 21)',
  },
  {
    value: 'dark' as const,
    label: 'Dark',
    shellBg: 'rgb(23, 20, 15)',
    shellFg: 'rgb(236, 230, 220)',
    chapterBg: 'rgb(23, 20, 15)',
    chapterFg: 'rgb(236, 230, 220)',
  },
  {
    value: 'high-contrast' as const,
    label: 'High contrast',
    shellBg: 'rgb(0, 0, 0)',
    shellFg: 'rgb(255, 255, 255)',
    chapterBg: 'rgb(0, 0, 0)',
    chapterFg: 'rgb(255, 255, 255)',
  },
  {
    value: 'light' as const,
    label: 'Light',
    shellBg: 'rgb(251, 247, 240)',
    shellFg: 'rgb(31, 27, 22)',
    chapterBg: 'rgb(251, 247, 240)',
    chapterFg: 'rgb(31, 27, 22)',
  },
];

test.describe('reading themes', () => {
  test('switches themes via keyboard without reloading chapter iframe, announces changes, persists across reloads, and clears on Reset defaults', async ({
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
      name: 'amber-compass.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableThemeEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Amber Compass' })).toBeVisible();
    const chapterFrame = await waitForChapterFrameWithText(
      page,
      'Warm lantern light spilled across the cobblestones',
    );
    const initialFrameUrl = chapterFrame.url();

    // Fresh load has no explicit data-theme attribute
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');

    const settingsToggle = page.getByRole('button', { name: 'Reading settings' });
    const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });

    // Open Reading settings via keyboard
    await settingsToggle.focus();
    await page.keyboard.press('Enter');
    await expect(settingsPanel).toBeVisible();

    const themeSelect = settingsPanel.getByLabel('Theme', { exact: true });
    await expect(themeSelect).toHaveValue('light');
    await themeSelect.focus();
    await expect(themeSelect).toBeFocused();

    // Step through Sepia -> Dark -> High contrast -> Light via keyboard Arrow keys
    for (const expected of EXPECTED_THEMES) {
      if (expected.value === 'light') {
        await page.keyboard.press('Home');
      } else {
        await page.keyboard.press('ArrowDown');
      }

      await expect(themeSelect).toHaveValue(expected.value);
      await expect(page.locator('html')).toHaveAttribute('data-theme', expected.value);
      await expect(page.getByRole('status')).toHaveText(`Theme set to ${expected.label}.`);

      const shellColors = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return {
          bg: style.backgroundColor,
          fg: style.color,
          parentStyleTags: document.querySelectorAll('style').length,
        };
      });
      expect(shellColors.bg).toBe(expected.shellBg);
      expect(shellColors.fg).toBe(expected.shellFg);
      expect(shellColors.parentStyleTags).toBe(0);

      await expect
        .poll(async () =>
          chapterFrame.evaluate(() => {
            const bodyStyle = getComputedStyle(document.body);
            const proseStyle = getComputedStyle(document.getElementById('prose-lead')!);
            return {
              bg: bodyStyle.backgroundColor,
              fg: proseStyle.color,
              styleTagCount: document.querySelectorAll('style').length,
            };
          }),
        )
        .toEqual({
          bg: expected.chapterBg,
          fg: expected.chapterFg,
          styleTagCount: 0,
        });

      // Same iframe instance (no reload)
      expect(chapterFrame.url()).toBe(initialFrameUrl);
    }

    // Switch to Sepia and reload -> persists in localStorage and applies immediately on reload
    await themeSelect.selectOption('sepia');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'sepia');

    const storedPrefs = await page.evaluate(() =>
      JSON.parse(window.localStorage.getItem('katha:reading-preferences') ?? '{}'),
    );
    expect(storedPrefs.version).toBe(1);
    expect(storedPrefs.theme).toBe('sepia');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'sepia');
    await expect(page.getByRole('heading', { level: 1, name: 'The Amber Compass' })).toBeVisible();
    const reloadedFrame = await waitForChapterFrameWithText(
      page,
      'Warm lantern light spilled across the cobblestones',
    );
    await expect
      .poll(async () =>
        reloadedFrame.evaluate(() => ({
          bg: getComputedStyle(document.body).backgroundColor,
          fg: getComputedStyle(document.getElementById('prose-lead')!).color,
        })),
      )
      .toEqual({
        bg: 'rgb(244, 236, 216)',
        fg: 'rgb(44, 33, 21)',
      });

    await settingsToggle.click();
    await expect(settingsPanel.getByLabel('Theme', { exact: true })).toHaveValue('sepia');

    // Reset defaults clears data-theme and removes theme from persisted preferences
    await settingsPanel.getByRole('button', { name: 'Reset defaults' }).click();
    await expect(page.getByRole('status')).toHaveText('Reset reading settings to defaults.');
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    await expect(settingsPanel.getByLabel('Theme', { exact: true })).toHaveValue('light');

    const clearedPrefs = await page.evaluate(() =>
      JSON.parse(window.localStorage.getItem('katha:reading-preferences') ?? '{}'),
    );
    expect('theme' in clearedPrefs).toBe(false);

    const violations = await page.evaluate(
      () => (window as unknown as { __kathaCspViolations: string[] }).__kathaCspViolations,
    );
    expect(violations).toEqual([]);
    expect(cspConsoleMessages).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });

  test('loads legacy v1 preferences without theme cleanly and preserves OS color-scheme defaults', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark', contrast: 'no-preference' });
    await page.addInitScript(() => {
      window.localStorage.setItem(
        'katha:reading-preferences',
        JSON.stringify({
          version: 1,
          layout: 'scrolled',
          fontFamily: 'serif',
          fontSize: 110,
          lineHeight: 'relaxed',
          margins: 'normal',
        }),
      );
    });

    await page.goto('/');
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');

    // OS dark mode applies when no theme is saved
    const darkShell = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return { bg: style.backgroundColor, fg: style.color };
    });
    expect(darkShell.bg).toBe('rgb(23, 20, 15)');
    expect(darkShell.fg).toBe('rgb(236, 230, 220)');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'amber-compass-legacy.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableThemeEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Amber Compass' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Warm lantern light spilled across the cobblestones');

    await page.getByRole('button', { name: 'Reading settings' }).click();
    const themeSelect = page.getByLabel('Theme', { exact: true });
    // Reflects OS dark default so switching to Light triggers a real change
    await expect(themeSelect).toHaveValue('dark');

    await themeSelect.selectOption('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const explicitLightShell = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return { bg: style.backgroundColor, fg: style.color };
    });
    expect(explicitLightShell.bg).toBe('rgb(251, 247, 240)');
    expect(explicitLightShell.fg).toBe('rgb(31, 27, 22)');
  });

  test('updates shell theme on fixed-layout books while disabling typography controls and leaving fixed-layout pages unaltered', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'fixed-plate-folio.epub',
      mimeType: 'application/epub+zip',
      buffer: createFixedLayoutThemeEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Fixed Plate Folio' })).toBeVisible();
    const fixedFrame = await waitForChapterFrameWithText(page, 'Unaltered fixed-layout plate.');

    const beforePlate = await fixedFrame.evaluate(() => ({
      htmlBg: getComputedStyle(document.documentElement).backgroundColor,
      textColor: getComputedStyle(document.getElementById('plate-text')!).color,
    }));

    const settingsToggle = page.getByRole('button', { name: 'Reading settings' });
    const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
    await expect(settingsToggle).toBeEnabled();
    await settingsToggle.click();
    await expect(settingsPanel).toBeVisible();

    const themeSelect = settingsPanel.getByLabel('Theme', { exact: true });
    await expect(themeSelect).toBeEnabled();
    await expect(settingsPanel.getByLabel('Font', { exact: true })).toBeDisabled();
    await expect(settingsPanel.getByRole('button', { name: 'Decrease font size' })).toBeDisabled();
    await expect(settingsPanel.getByRole('button', { name: 'Increase font size' })).toBeDisabled();
    await expect(settingsPanel.getByLabel('Line spacing')).toBeDisabled();
    await expect(settingsPanel.getByLabel('Margins')).toBeDisabled();

    await themeSelect.selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('status')).toHaveText('Theme set to Dark.');

    const shellBg = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    expect(shellBg).toBe('rgb(23, 20, 15)');

    // Fixed-layout chapter styling remains untouched
    const afterPlate = await fixedFrame.evaluate(() => ({
      htmlBg: getComputedStyle(document.documentElement).backgroundColor,
      textColor: getComputedStyle(document.getElementById('plate-text')!).color,
    }));
    expect(afterPlate).toEqual(beforePlate);
  });

  for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
    test(`passes keyboard, accessibility tree, 200% zoom, and axe-core WCAG 2.2 AA checks in ${theme} theme`, async ({
      browser,
    }, testInfo) => {
      const baseURL = testInfo.project.use.baseURL;
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: 1280, height: 720 },
        colorScheme: 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: `amber-compass-${theme}.epub`,
          mimeType: 'application/epub+zip',
          buffer: createReflowableThemeEpub(),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'The Amber Compass' })).toBeVisible();
        await waitForChapterFrameWithText(page, 'Warm lantern light spilled across the cobblestones');

        await page.getByRole('button', { name: 'Reading settings' }).click();
        const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
        await expect(settingsPanel).toBeVisible();

        const themeSelect = settingsPanel.getByLabel('Theme', { exact: true });
        if (theme === 'light') {
          await themeSelect.selectOption('sepia');
          await themeSelect.selectOption('light');
        } else {
          await themeSelect.selectOption(theme);
        }
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

        // Desktop full accessibility check (landmarks, overflow, Tab traversal, axe-core)
        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          name: `desktop theme=${theme}`,
          viewport: { width: 1280, height: 720 },
          colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
          forcedColors: 'none',
          reducedMotion: 'no-preference',
        });

        // 200% zoom (640x360) with zero horizontal overflow and axe-core
        await page.setViewportSize({ width: 640, height: 360 });
        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          name: `200% zoom theme=${theme}`,
          viewport: { width: 640, height: 360 },
          colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
          forcedColors: 'none',
          reducedMotion: 'no-preference',
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }

  test('respects prefers-reduced-motion: reduce and forced-colors: active over explicit themes', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 1280, height: 720 },
      colorScheme: 'light',
      forcedColors: 'active',
      reducedMotion: 'reduce',
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'amber-compass-forced.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableThemeEpub(),
      });

      await expect(page.getByRole('heading', { level: 1, name: 'The Amber Compass' })).toBeVisible();
      const chapterFrame = await waitForChapterFrameWithText(
        page,
        'Warm lantern light spilled across the cobblestones',
      );

      await page.getByRole('button', { name: 'Reading settings' }).click();
      await page.getByLabel('Theme', { exact: true }).selectOption('sepia');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'sepia');

      // Forced colors must override the sepia palette in both shell and chapter iframe
      const chapterBg = await chapterFrame.evaluate(() => getComputedStyle(document.body).backgroundColor);
      expect(chapterBg).not.toBe('rgb(244, 236, 216)');

      await runAxeScan(page, testInfo, 'forced-colors + reduced-motion with explicit sepia theme');
      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });
});
