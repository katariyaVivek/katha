import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { checkAccessibility, runAxeScan } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';
import { openMoreMenu, openReadingSettings, selectReadingLayout } from './toolbar-helpers';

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
    shellBg: 'rgb(27, 25, 23)',
    shellFg: 'rgb(230, 224, 214)',
    chapterBg: 'rgb(27, 25, 23)',
    chapterFg: 'rgb(230, 224, 214)',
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
    shellBg: 'rgb(249, 246, 240)',
    shellFg: 'rgb(44, 40, 36)',
    chapterBg: 'rgb(249, 246, 240)',
    chapterFg: 'rgb(44, 40, 36)',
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

    const moreButton = page.locator('#more-menu-button');
    const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });

    // Open Reading settings via keyboard through More menu
    await moreButton.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#typography-toggle')).toBeFocused();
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

    await openReadingSettings(page);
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
    expect(darkShell.bg).toBe('rgb(27, 25, 23)');
    expect(darkShell.fg).toBe('rgb(230, 224, 214)');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'amber-compass-legacy.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableThemeEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Amber Compass' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Warm lantern light spilled across the cobblestones');

    await openReadingSettings(page);
    const themeSelect = page.getByLabel('Theme', { exact: true });
    // Reflects OS dark default so switching to Light triggers a real change
    await expect(themeSelect).toHaveValue('dark');

    await themeSelect.selectOption('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const explicitLightShell = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return { bg: style.backgroundColor, fg: style.color };
    });
    expect(explicitLightShell.bg).toBe('rgb(249, 246, 240)');
    expect(explicitLightShell.fg).toBe('rgb(44, 40, 36)');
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

    const settingsToggle = page.locator('#typography-toggle');
    const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
    await openMoreMenu(page);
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
    expect(shellBg).toBe('rgb(27, 25, 23)');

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

        await openReadingSettings(page);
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
        const settingsDialog = page.getByRole('dialog', { name: 'Reading settings' });
        await expect(settingsDialog).toBeVisible();
        await page.mouse.click(0, 0);
        await expect(settingsDialog).toBeHidden();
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

      await openReadingSettings(page);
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

  test('maintains >= 4.5:1 contrast on author-styled callouts, blockquotes, tables, code, figures, and marks in Dark and High contrast themes', async ({
    page,
    offlineGuard,
  }, testInfo) => {
    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-2222-4333-8444-dddddddddddd</dc:identifier>
    <dc:title>Author Styled Compendium</dc:title>
    <dc:creator>Clara North</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Styled Elements</title>
    <style>
      .callout { background-color: #f4f4f4; color: #111111; padding: 8px; border: 1px solid #cccccc; }
      blockquote { background-color: #eef2f7; color: #222222; padding: 8px; margin: 8px 0; }
      table { background-color: #ffffff; border-collapse: collapse; }
      caption { color: #222222; background-color: #f0f0f0; }
      th, td { background-color: #fafafa; color: #1a1a1a; padding: 4px 8px; border: 1px solid #cccccc; }
      pre { background-color: #f5f5f5; color: #1f1f1f; padding: 6px; }
      code { background-color: #eeeeee; color: #1f1f1f; }
      figcaption { background-color: #f8f8f8; color: #222222; }
      mark { background-color: #fff59d; color: #111111; }
      details, summary { background-color: #f3f3f3; color: #1a1a1a; }
    </style>
  </head>
  <body>
    <h1>Author Styled Compendium</h1>
    <div id="callout-box" class="callout">
      <p id="callout-p">Callout note with light publisher background.</p>
    </div>
    <blockquote id="styled-bq">
      <p id="bq-p">Blockquote with light publisher background.</p>
    </blockquote>
    <table>
      <caption id="tbl-caption">Compass Bearings</caption>
      <thead><tr><th id="tbl-th">Point</th></tr></thead>
      <tbody><tr><td id="tbl-td">North-East</td></tr></tbody>
    </table>
    <pre><code id="styled-code">heading = 045</code></pre>
    <figure>
      <svg id="inline-svg" xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="0 0 40 20" role="img" aria-label="Beacon diagram">
        <rect id="svg-rect" width="40" height="20" fill="#2e7d32"/>
      </svg>
      <figcaption id="fig-cap">Figure 1: Harbor beacon schematic.</figcaption>
    </figure>
    <p>Highlighted <mark id="styled-mark">reef marker</mark> and <a id="styled-link" href="#callout-box"><em id="styled-link-em">styled link text</em></a>.</p>
    <details open="open">
      <summary id="styled-summary">Chart legend</summary>
      <p id="details-p">Depths in fathoms.</p>
    </details>
  </body>
</html>`;

    const styledEpub = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    ]);

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'author-styled-compendium.epub',
      mimeType: 'application/epub+zip',
      buffer: styledEpub,
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Author Styled Compendium' })).toBeVisible();
    const chapterFrame = await waitForChapterFrameWithText(
      page,
      'Callout note with light publisher background.',
    );

    await openReadingSettings(page);
    const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
    await expect(settingsPanel).toBeVisible();
    const themeSelect = settingsPanel.getByLabel('Theme', { exact: true });

    const targets = [
      'callout-p',
      'bq-p',
      'tbl-caption',
      'tbl-th',
      'tbl-td',
      'styled-code',
      'fig-cap',
      'styled-mark',
      'styled-summary',
    ];

    for (const theme of ['dark', 'high-contrast'] as const) {
      await themeSelect.selectOption(theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      const expectedBodyBg = theme === 'dark' ? 'rgb(27, 25, 23)' : 'rgb(0, 0, 0)';
      await expect
        .poll(async () => chapterFrame.evaluate(() => getComputedStyle(document.body).backgroundColor))
        .toBe(expectedBodyBg);

      const audit = await chapterFrame.evaluate((ids) => {
        function parseRgba(cssColor: string): [number, number, number, number] {
          const match = cssColor.match(/rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)/);
          if (!match) return [0, 0, 0, 1];
          return [
            Number(match[1]),
            Number(match[2]),
            Number(match[3]),
            match[4] === undefined ? 1 : Number(match[4]),
          ];
        }

        function effectiveBg(el: Element): [number, number, number] {
          const layers: Array<[number, number, number, number]> = [];
          let cur: Element | null = el;
          while (cur) {
            const bg = parseRgba(getComputedStyle(cur).backgroundColor);
            if (bg[3] > 0) {
              layers.unshift(bg);
            }
            cur = cur.parentElement;
          }
          let r = 255;
          let g = 255;
          let b = 255;
          for (const [lr, lg, lb, la] of layers) {
            r = lr * la + r * (1 - la);
            g = lg * la + g * (1 - la);
            b = lb * la + b * (1 - la);
          }
          return [r, g, b];
        }

        function luminance([r, g, b]: [number, number, number]): number {
          const toLinear = (c: number) => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
        }

        function contrastRatio(fg: [number, number, number], bg: [number, number, number]): number {
          const l1 = luminance(fg);
          const l2 = luminance(bg);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        }

        const ratios: Record<string, number> = {};
        for (const id of ids) {
          const el = document.getElementById(id)!;
          const fg = parseRgba(getComputedStyle(el).color);
          const bg = effectiveBg(el);
          ratios[id] = Number(contrastRatio([fg[0], fg[1], fg[2]], bg).toFixed(2));
        }

        const svgRectFill = getComputedStyle(document.getElementById('svg-rect')!).fill;
        const linkEmColor = getComputedStyle(document.getElementById('styled-link-em')!).color;
        const linkColor = getComputedStyle(document.getElementById('styled-link')!).color;

        return { ratios, svgRectFill, linkEmColor, linkColor };
      }, targets);

      for (const id of targets) {
        expect(
          audit.ratios[id],
          `expected >= 4.5:1 contrast on #${id} in ${theme} theme (got ${audit.ratios[id]}:1)`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      // Inline SVG fill remains intact and inline elements inside links retain link color
      expect(audit.svgRectFill).toBe('rgb(46, 125, 50)');
      expect(audit.linkEmColor).toBe(audit.linkColor);
      expect(audit.linkEmColor).toBe('rgb(156, 194, 255)');

      await runAxeScan(page, testInfo, `author-styled epub theme=${theme}`);
    }

    offlineGuard.assertNoBlockedRequests();
  });

  test('reports light under OS light prefers-contrast: more and allows direct switch to High contrast and Reset defaults', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 1280, height: 720 },
      colorScheme: 'light',
      contrast: 'more',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'amber-compass-light-hc.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableThemeEpub(),
      });

      await expect(page.getByRole('heading', { level: 1, name: 'The Amber Compass' })).toBeVisible();
      const chapterFrame = await waitForChapterFrameWithText(
        page,
        'Warm lantern light spilled across the cobblestones',
      );

      // Fresh load under OS light + prefers-contrast: more leaves data-theme unset and renders black on white
      await expect(page.locator('html')).not.toHaveAttribute('data-theme');
      const initialShell = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return { bg: style.backgroundColor, fg: style.color };
      });
      expect(initialShell).toEqual({ bg: 'rgb(255, 255, 255)', fg: 'rgb(0, 0, 0)' });

      await expect
        .poll(async () =>
          chapterFrame.evaluate(() => {
            const style = getComputedStyle(document.body);
            return { bg: style.backgroundColor, fg: style.color };
          }),
        )
        .toEqual({ bg: 'rgb(255, 255, 255)', fg: 'rgb(0, 0, 0)' });

      await openReadingSettings(page);
      const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
      await expect(settingsPanel).toBeVisible();

      const themeSelect = settingsPanel.locator('#typography-theme');
      await expect(themeSelect).toHaveValue('light');
      await runAxeScan(page, testInfo, 'os light prefers-contrast: more default');

      // Reader can directly select High contrast in one step
      await themeSelect.selectOption('high-contrast');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'high-contrast');
      await expect(themeSelect).toHaveValue('high-contrast');
      await expect(page.getByRole('status')).toHaveText('Theme set to High contrast.');

      const darkHcShell = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return { bg: style.backgroundColor, fg: style.color };
      });
      expect(darkHcShell).toEqual({ bg: 'rgb(0, 0, 0)', fg: 'rgb(255, 255, 255)' });

      await expect
        .poll(async () =>
          chapterFrame.evaluate(() => {
            const style = getComputedStyle(document.body);
            return { bg: style.backgroundColor, fg: style.color };
          }),
        )
        .toEqual({ bg: 'rgb(0, 0, 0)', fg: 'rgb(255, 255, 255)' });

      await runAxeScan(page, testInfo, 'os light prefers-contrast: more explicit high-contrast');

      // Reset defaults clears data-theme, restores black-on-white OS contrast, and resets select to light
      await settingsPanel.getByRole('button', { name: 'Reset defaults' }).click();
      await expect(page.locator('html')).not.toHaveAttribute('data-theme');
      await expect(themeSelect).toHaveValue('light');

      const resetShell = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return { bg: style.backgroundColor, fg: style.color };
      });
      expect(resetShell).toEqual({ bg: 'rgb(255, 255, 255)', fg: 'rgb(0, 0, 0)' });

      await expect
        .poll(async () =>
          chapterFrame.evaluate(() => {
            const style = getComputedStyle(document.body);
            return { bg: style.backgroundColor, fg: style.color };
          }),
        )
        .toEqual({ bg: 'rgb(255, 255, 255)', fg: 'rgb(0, 0, 0)' });

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('applies prefers-contrast: more tokens and borders to explicit light, sepia, dark, and high-contrast themes and restores standard colors under no-preference', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 1280, height: 720 },
      colorScheme: 'light',
      contrast: 'more',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'amber-compass-explicit-prefers-contrast.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableThemeEpub(),
      });

      await expect(page.getByRole('heading', { level: 1, name: 'The Amber Compass' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'Warm lantern light spilled across the cobblestones');

      await openReadingSettings(page);
      const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
      await expect(settingsPanel).toBeVisible();
      const themeSelect = settingsPanel.locator('#typography-theme');

      const readRootTokens = async () =>
        page.evaluate(() => {
          const resolveToken = (token: string): string => {
            const probe = document.createElement('span');
            probe.style.color = `var(${token})`;
            document.body.appendChild(probe);
            const resolved = getComputedStyle(probe).color;
            probe.remove();
            return resolved;
          };
          const rootStyle = getComputedStyle(document.documentElement);
          const toolbarButtonStyle = getComputedStyle(document.getElementById('back-to-library')!);
          const selectedTabStyle = getComputedStyle(document.getElementById('settings-tab-display')!);
          return {
            bgToken: resolveToken('--bg'),
            fgToken: resolveToken('--fg'),
            borderToken: resolveToken('--border'),
            accentToken: resolveToken('--accent'),
            rootBg: rootStyle.backgroundColor,
            rootFg: rootStyle.color,
            toolbarBorderColor: toolbarButtonStyle.borderTopColor,
            selectedTabBg: selectedTabStyle.backgroundColor,
            selectedTabFg: selectedTabStyle.color,
          };
        });

      // Select sepia before light so switching to light fires change and sets data-theme="light"
      const highContrastExpectations = [
        {
          theme: 'sepia',
          bgToken: 'rgb(255, 255, 255)',
          fgToken: 'rgb(0, 0, 0)',
          borderToken: 'rgb(0, 0, 0)',
          accentToken: 'rgb(0, 68, 204)',
          rootBg: 'rgb(255, 255, 255)',
          rootFg: 'rgb(0, 0, 0)',
          toolbarBorderColor: 'rgb(0, 0, 0)',
          selectedTabBg: 'rgb(0, 68, 204)',
          selectedTabFg: 'rgb(255, 255, 255)',
        },
        {
          theme: 'light',
          bgToken: 'rgb(255, 255, 255)',
          fgToken: 'rgb(0, 0, 0)',
          borderToken: 'rgb(0, 0, 0)',
          accentToken: 'rgb(0, 68, 204)',
          rootBg: 'rgb(255, 255, 255)',
          rootFg: 'rgb(0, 0, 0)',
          toolbarBorderColor: 'rgb(0, 0, 0)',
          selectedTabBg: 'rgb(0, 68, 204)',
          selectedTabFg: 'rgb(255, 255, 255)',
        },
        {
          theme: 'dark',
          bgToken: 'rgb(0, 0, 0)',
          fgToken: 'rgb(255, 255, 255)',
          borderToken: 'rgb(255, 255, 255)',
          accentToken: 'rgb(255, 255, 0)',
          rootBg: 'rgb(0, 0, 0)',
          rootFg: 'rgb(255, 255, 255)',
          toolbarBorderColor: 'rgb(255, 255, 255)',
          selectedTabBg: 'rgb(255, 255, 0)',
          selectedTabFg: 'rgb(0, 0, 0)',
        },
        {
          theme: 'high-contrast',
          bgToken: 'rgb(0, 0, 0)',
          fgToken: 'rgb(255, 255, 255)',
          borderToken: 'rgb(255, 255, 255)',
          accentToken: 'rgb(255, 255, 0)',
          rootBg: 'rgb(0, 0, 0)',
          rootFg: 'rgb(255, 255, 255)',
          toolbarBorderColor: 'rgb(255, 255, 255)',
          selectedTabBg: 'rgb(255, 255, 0)',
          selectedTabFg: 'rgb(0, 0, 0)',
        },
      ] as const;

      for (const expected of highContrastExpectations) {
        await themeSelect.selectOption(expected.theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', expected.theme);

        const actual = await readRootTokens();
        expect(actual, `prefers-contrast: more tokens for explicit theme=${expected.theme}`).toEqual({
          bgToken: expected.bgToken,
          fgToken: expected.fgToken,
          borderToken: expected.borderToken,
          accentToken: expected.accentToken,
          rootBg: expected.rootBg,
          rootFg: expected.rootFg,
          toolbarBorderColor: expected.toolbarBorderColor,
          selectedTabBg: expected.selectedTabBg,
          selectedTabFg: expected.selectedTabFg,
        });

        await runAxeScan(page, testInfo, `prefers-contrast: more explicit theme=${expected.theme}`);
      }

      // Under dark OS color scheme + prefers-contrast: more, explicit light and sepia remain light high-contrast
      await page.emulateMedia({
        colorScheme: 'dark',
        contrast: 'more',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });

      await themeSelect.selectOption('light');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      expect((await readRootTokens()).bgToken).toBe('rgb(255, 255, 255)');
      expect((await readRootTokens()).fgToken).toBe('rgb(0, 0, 0)');

      await themeSelect.selectOption('dark');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      expect((await readRootTokens()).bgToken).toBe('rgb(0, 0, 0)');
      expect((await readRootTokens()).fgToken).toBe('rgb(255, 255, 255)');

      // Restoring prefers-contrast: no-preference restores standard theme tokens
      await page.emulateMedia({
        colorScheme: 'light',
        contrast: 'no-preference',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });

      const standardExpectations = [
        { theme: 'light', bgToken: 'rgb(249, 246, 240)', fgToken: 'rgb(44, 40, 36)' },
        { theme: 'sepia', bgToken: 'rgb(244, 236, 216)', fgToken: 'rgb(44, 33, 21)' },
        { theme: 'dark', bgToken: 'rgb(27, 25, 23)', fgToken: 'rgb(230, 224, 214)' },
        { theme: 'high-contrast', bgToken: 'rgb(0, 0, 0)', fgToken: 'rgb(255, 255, 255)' },
      ] as const;

      for (const expected of standardExpectations) {
        await themeSelect.selectOption(expected.theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', expected.theme);

        const actual = await readRootTokens();
        expect(
          { bgToken: actual.bgToken, fgToken: actual.fgToken },
          `prefers-contrast: no-preference tokens for explicit theme=${expected.theme}`,
        ).toEqual({
          bgToken: expected.bgToken,
          fgToken: expected.fgToken,
        });
      }

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('enforces default prefers-contrast: more over author stylesheet colors in light and dark schemes', async ({
    browser,
  }, testInfo) => {
    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:bbbbbbbb-2222-4333-8444-dddddddddddd</dc:identifier>
    <dc:title>Author Contrast Folio</dc:title>
    <dc:creator>Clara North</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="css" href="author.css" media-type="text/css"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const authorCss = `body { color: #767676; background-color: #f4f4f4; }
p { color: #666666; }`;

    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Chapter 1</title>
    <link rel="stylesheet" type="text/css" href="author.css"/>
  </head>
  <body>
    <h1>Chapter 1: Low-Contrast Author Styles</h1>
    <p id="author-styled-p">Soft grey publisher prose on an off-white background must yield to OS high contrast.</p>
    <p><a id="author-styled-link" href="#author-styled-p"><em id="author-styled-link-em">Contrast link</em></a></p>
  </body>
</html>`;

    const authorStyledEpub = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/author.css', data: authorCss, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    ]);

    const baseURL = testInfo.project.use.baseURL;
    const schemes = [
      {
        colorScheme: 'light' as const,
        expectedBg: 'rgb(255, 255, 255)',
        expectedFg: 'rgb(0, 0, 0)',
        expectedLink: 'rgb(0, 0, 238)',
      },
      {
        colorScheme: 'dark' as const,
        expectedBg: 'rgb(0, 0, 0)',
        expectedFg: 'rgb(255, 255, 255)',
        expectedLink: 'rgb(156, 194, 255)',
      },
    ];

    for (const { colorScheme, expectedBg, expectedFg, expectedLink } of schemes) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: 1280, height: 720 },
        colorScheme,
        contrast: 'more',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: `author-contrast-${colorScheme}.epub`,
          mimeType: 'application/epub+zip',
          buffer: authorStyledEpub,
        });

        await expect(page.getByRole('heading', { level: 1, name: 'Author Contrast Folio' })).toBeVisible();
        const chapterFrame = await waitForChapterFrameWithText(
          page,
          'Soft grey publisher prose on an off-white background',
        );

        await expect(page.locator('html')).not.toHaveAttribute('data-theme');

        await expect
          .poll(async () =>
            chapterFrame.evaluate(() => {
              const bodyStyle = getComputedStyle(document.body);
              const pStyle = getComputedStyle(document.getElementById('author-styled-p')!);
              const linkStyle = getComputedStyle(document.getElementById('author-styled-link')!);
              const linkEmStyle = getComputedStyle(document.getElementById('author-styled-link-em')!);
              return {
                bodyBg: bodyStyle.backgroundColor,
                bodyFg: bodyStyle.color,
                pFg: pStyle.color,
                linkFg: linkStyle.color,
                linkEmFg: linkEmStyle.color,
              };
            }),
          )
          .toEqual({
            bodyBg: expectedBg,
            bodyFg: expectedFg,
            pFg: expectedFg,
            linkFg: expectedLink,
            linkEmFg: expectedLink,
          });

        await runAxeScan(page, testInfo, `author-styled epub default prefers-contrast: more (${colorScheme})`);

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('renders distinct >= 4.5:1 active states for expanded and pressed toolbar buttons across themes and forced-colors mode', async ({
    browser,
  }, testInfo) => {
    const parseRgb = (rgb: string): [number, number, number] => {
      const match = rgb.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
      if (!match) {
        throw new Error(`Expected rgb() color, got: ${rgb}`);
      }
      return [Number(match[1]), Number(match[2]), Number(match[3])];
    };
    const luminance = ([r, g, b]: [number, number, number]): number => {
      const linearize = (channel: number): number => {
        const s = channel / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
    };
    const contrastRatio = (c1: [number, number, number], c2: [number, number, number]): number => {
      const l1 = luminance(c1);
      const l2 = luminance(c2);
      const lighter = Math.max(l1, l2);
      const darker = Math.min(l1, l2);
      return (lighter + 0.05) / (darker + 0.05);
    };

    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 1280, height: 720 },
      colorScheme: 'light',
      forcedColors: 'none',
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'amber-compass-toolbar-states.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableThemeEpub(),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Amber Compass' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'Warm lantern light spilled across the cobblestones');

      const tocBtn = page.locator('#toc-toggle');
      const bookmarkBtn = page.locator('#bookmark-toggle');
      const searchBtn = page.locator('#search-toggle');

      await bookmarkBtn.click();
      await expect(bookmarkBtn).toHaveAttribute('aria-pressed', 'true');

      for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
        await openReadingSettings(page);
        await page.locator('#typography-theme').selectOption(theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

        await tocBtn.click();
        await expect(tocBtn).toHaveAttribute('aria-expanded', 'true');
        await expect(searchBtn).toHaveAttribute('aria-expanded', 'false');

        const styles = await page.evaluate(() => {
          const read = (selector: string) => {
            const el = document.querySelector(selector)!;
            const cs = getComputedStyle(el);
            let bg = cs.backgroundColor;
            if (bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') {
              bg = getComputedStyle(document.documentElement).backgroundColor;
            }
            return { bg, fg: cs.color };
          };
          return {
            expanded: read('#toc-toggle'),
            pressed: read('#bookmark-toggle'),
            inactive: read('#search-toggle'),
          };
        });

        expect(styles.expanded.bg).not.toBe(styles.inactive.bg);
        expect(styles.pressed.bg).toBe(styles.expanded.bg);
        expect(contrastRatio(parseRgb(styles.expanded.bg), parseRgb(styles.inactive.bg))).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(parseRgb(styles.expanded.fg), parseRgb(styles.expanded.bg))).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(parseRgb(styles.pressed.bg), parseRgb(styles.inactive.bg))).toBeGreaterThanOrEqual(4.5);

        // Hovering an expanded button preserves its inverted active background
        await tocBtn.hover();
        const hoveredBg = await tocBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
        expect(hoveredBg).toBe(styles.expanded.bg);
        await page.mouse.move(0, 0);
      }

      // Forced-colors mode gives Highlight/HighlightText to expanded and pressed buttons
      await page.emulateMedia({ colorScheme: 'dark', forcedColors: 'active' });
      const forcedStyles = await page.evaluate(() => {
        const probe = document.createElement('div');
        probe.style.forcedColorAdjust = 'none';
        probe.style.backgroundColor = 'Highlight';
        probe.style.backgroundColor = 'rgb(from Highlight r g b / 1)';
        probe.style.color = 'HighlightText';
        document.body.appendChild(probe);
        const probeCs = getComputedStyle(probe);
        const highlightBg = probeCs.backgroundColor;
        const highlightFg = probeCs.color;
        probe.remove();

        const read = (selector: string) => {
          const el = document.querySelector(selector)!;
          const cs = getComputedStyle(el);
          return { bg: cs.backgroundColor, fg: cs.color };
        };
        return {
          highlightBg,
          highlightFg,
          expanded: read('#toc-toggle'),
          pressed: read('#bookmark-toggle'),
          inactive: read('#search-toggle'),
        };
      });

      expect(forcedStyles.expanded.bg).toBe(forcedStyles.highlightBg);
      expect(forcedStyles.expanded.fg).toBe(forcedStyles.highlightFg);
      expect(forcedStyles.pressed.bg).toBe(forcedStyles.highlightBg);
      expect(forcedStyles.pressed.fg).toBe(forcedStyles.highlightFg);
      expect(forcedStyles.expanded.bg).not.toBe(forcedStyles.inactive.bg);

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('renders >= 3:1 track contrast and >= 4.5:1 text contrast on selected segmented tabs across all visual modes', async ({
    browser,
  }, testInfo) => {
    const parseRgb = (rgb: string): [number, number, number] => {
      const match = rgb.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
      if (!match) {
        throw new Error(`Expected rgb() color, got: ${rgb}`);
      }
      return [Number(match[1]), Number(match[2]), Number(match[3])];
    };
    const luminance = ([r, g, b]: [number, number, number]): number => {
      const linearize = (channel: number): number => {
        const s = channel / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
    };
    const contrastRatio = (c1: [number, number, number], c2: [number, number, number]): number => {
      const l1 = luminance(c1);
      const l2 = luminance(c2);
      const lighter = Math.max(l1, l2);
      const darker = Math.min(l1, l2);
      return (lighter + 0.05) / (darker + 0.05);
    };

    const assertSelectedTabContrast = async (
      page: Page,
      trackSelector: string,
      selectedSelector: string,
      modeLabel: string,
    ) => {
      const selectedTab = page.locator(selectedSelector);
      await expect(selectedTab).toHaveAttribute('aria-selected', 'true');

      const styles = await page.evaluate(
        ({ trackSel, tabSel }) => {
          const track = document.querySelector(trackSel)!;
          const tab = document.querySelector(tabSel)!;
          const trackCs = getComputedStyle(track);
          const tabCs = getComputedStyle(tab);
          return {
            trackBg: trackCs.backgroundColor,
            tabBg: tabCs.backgroundColor,
            tabFg: tabCs.color,
            boxShadow: tabCs.boxShadow,
          };
        },
        { trackSel: trackSelector, tabSel: selectedSelector },
      );

      expect(styles.boxShadow, `${modeLabel}: selected tab should not rely on box-shadow`).toBe('none');
      expect(
        contrastRatio(parseRgb(styles.tabBg), parseRgb(styles.trackBg)),
        `${modeLabel}: selected tab vs track contrast`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(parseRgb(styles.tabFg), parseRgb(styles.tabBg)),
        `${modeLabel}: selected tab text vs background contrast`,
      ).toBeGreaterThanOrEqual(4.5);

      // Hovering a selected tab must preserve its selected contrast tokens
      await selectedTab.hover();
      const hovered = await selectedTab.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { bg: cs.backgroundColor, fg: cs.color };
      });
      expect(hovered.bg, `${modeLabel}: hovered selected tab bg`).toBe(styles.tabBg);
      expect(hovered.fg, `${modeLabel}: hovered selected tab fg`).toBe(styles.tabFg);
      await page.mouse.move(0, 0);

      // Keyboard focus on a selected tab must separate the focus ring with outline-offset
      await selectedTab.focus();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowLeft');
      await expect(selectedTab).toBeFocused();
      await expect(selectedTab).toHaveAttribute('aria-selected', 'true');
      const focusStyle = await selectedTab.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          matchesFocusVisible: el.matches(':focus-visible'),
          outlineOffset: cs.outlineOffset,
        };
      });
      expect(focusStyle.matchesFocusVisible, `${modeLabel}: :focus-visible active`).toBe(true);
      expect(focusStyle.outlineOffset, `${modeLabel}: focus-visible outline-offset`).toBe('2px');
    };

    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 1280, height: 720 },
      colorScheme: 'dark',
      contrast: 'no-preference',
      forcedColors: 'none',
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'amber-compass-segmented-tabs.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableThemeEpub(),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Amber Compass' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'Warm lantern light spilled across the cobblestones');

      await page.locator('#toc-toggle').click();
      await expect(page.locator('#toc-tab-contents')).toBeVisible();
      await expect(page.locator('html')).not.toHaveAttribute('data-theme');

      // 1. System Dark (prefers-color-scheme: dark, no data-theme)
      await assertSelectedTabContrast(page, '.toc-tabs', '#toc-tab-contents', 'system dark');

      // 2. Light prefers-contrast: more
      await page.emulateMedia({ colorScheme: 'light', contrast: 'more', forcedColors: 'none' });
      await assertSelectedTabContrast(page, '.toc-tabs', '#toc-tab-contents', 'prefers-contrast: more (light)');

      // 3. Dark prefers-contrast: more
      await page.emulateMedia({ colorScheme: 'dark', contrast: 'more', forcedColors: 'none' });
      await assertSelectedTabContrast(page, '.toc-tabs', '#toc-tab-contents', 'prefers-contrast: more (dark)');

      // 4-7. Explicit themes: Light, Sepia, Dark, High-Contrast
      await page.emulateMedia({ colorScheme: 'light', contrast: 'no-preference', forcedColors: 'none' });
      for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
        await openReadingSettings(page);
        await page.locator('#typography-theme').selectOption(theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await assertSelectedTabContrast(page, '.settings-tabs', '#settings-tab-display', `theme=${theme}`);
      }

      // 8. Forced-colors mode preserves Highlight/HighlightText on selected tabs (idle and hovered)
      await page.locator('#toc-toggle').click();
      await expect(page.locator('#toc-tab-contents')).toBeVisible();
      await page.emulateMedia({ colorScheme: 'dark', contrast: 'no-preference', forcedColors: 'active' });
      const forcedStyles = await page.evaluate(() => {
        const probe = document.createElement('div');
        probe.style.forcedColorAdjust = 'none';
        probe.style.backgroundColor = 'Highlight';
        probe.style.backgroundColor = 'rgb(from Highlight r g b / 1)';
        probe.style.color = 'HighlightText';
        document.body.appendChild(probe);
        const probeCs = getComputedStyle(probe);
        const highlightBg = probeCs.backgroundColor;
        const highlightFg = probeCs.color;
        probe.remove();

        const read = (selector: string) => {
          const el = document.querySelector(selector)!;
          const cs = getComputedStyle(el);
          return { bg: cs.backgroundColor, fg: cs.color };
        };
        return {
          highlightBg,
          highlightFg,
          selected: read('#toc-tab-contents'),
          unselected: read('#toc-tab-headings'),
        };
      });

      expect(forcedStyles.selected.bg).toBe(forcedStyles.highlightBg);
      expect(forcedStyles.selected.fg).toBe(forcedStyles.highlightFg);
      expect(forcedStyles.selected.bg).not.toBe(forcedStyles.unselected.bg);

      await page.locator('#toc-tab-contents').hover();
      const forcedHovered = await page.locator('#toc-tab-contents').evaluate((el) => {
        const cs = getComputedStyle(el);
        return { bg: cs.backgroundColor, fg: cs.color };
      });
      expect(forcedHovered.bg).toBe(forcedStyles.highlightBg);
      expect(forcedHovered.fg).toBe(forcedStyles.highlightFg);
      await page.mouse.move(0, 0);

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('hides quiet status banner border in forced-colors mode without layout shift or losing live-region text', async ({
    browser,
  }) => {
    const paragraphs = Array.from(
      { length: 40 },
      (_, idx) =>
        `<p>Paragraph ${idx + 1}: Warm lantern light spilled across the cobblestones as the tide began to turn along the harbor wall.</p>`,
    ).join('\n    ');
    const multiPageEpub = buildZipBuffer([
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
    <dc:identifier id="bookid">urn:uuid:77777777-1111-4222-8333-dddddddddddd</dc:identifier>
    <dc:title>Harbor Tide</dc:title>
    <dc:creator>Clara North</dc:creator>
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
      <ol><li><a href="chapter1.xhtml">Chapter 1: The Harbor</a></li></ol>
    </nav>
  </body>
</html>`,
        method: ZIP_METHOD_DEFLATE,
      },
      {
        name: 'OEBPS/chapter1.xhtml',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: The Harbor</h1>
    ${paragraphs}
  </body>
</html>`,
        method: ZIP_METHOD_DEFLATE,
      },
    ]);

    for (const colorScheme of ['dark', 'light'] as const) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        forcedColors: 'active',
        colorScheme,
      });
      const guard = await installOfflineGuard(context);
      const page = await context.newPage();

      try {
        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: 'harbor-tide.epub',
          mimeType: 'application/epub+zip',
          buffer: multiPageEpub,
        });

        await expect(page.getByRole('heading', { level: 1, name: 'Harbor Tide' })).toBeVisible();
        await waitForChapterFrameWithText(page, 'Paragraph 1: Warm lantern light');
        await expect(page.locator('#status-region')).toContainText(
          'Opened "Harbor Tide" and saved to your library.',
        );

        await selectReadingLayout(page, 'paginated');
        await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');
        await expect(page.locator('#next-section')).toBeEnabled();

        // Trigger a visible status banner via Bookmark toggle
        await page.locator('#bookmark-toggle').click();
        const statusBar = page.locator('#status-bar');
        const statusRegion = page.locator('#status-region');
        await expect(statusBar).toBeVisible();
        await expect(statusBar).not.toHaveClass(/\bis-quiet\b/);
        await expect(statusRegion).toContainText(/bookmark/i);

        const visibleMetrics = await page.evaluate(() => {
          const probe = document.createElement('div');
          probe.style.backgroundColor = 'Canvas';
          probe.style.color = 'CanvasText';
          document.body.appendChild(probe);
          const probeCs = getComputedStyle(probe);
          const canvas = probeCs.backgroundColor;
          const canvasText = probeCs.color;
          probe.remove();

          const bar = document.getElementById('status-bar')!;
          const cs = getComputedStyle(bar);
          const rect = bar.getBoundingClientRect();
          return {
            canvas,
            canvasText,
            height: rect.height,
            borderTopColor: cs.borderTopColor,
            borderTopWidth: cs.borderTopWidth,
          };
        });

        expect(visibleMetrics.canvas).not.toBe(visibleMetrics.canvasText);
        expect(visibleMetrics.borderTopWidth).toBe('2px');
        expect(visibleMetrics.borderTopColor).toBe(visibleMetrics.canvasText);
        expect(visibleMetrics.height).toBeGreaterThan(0);

        // Turn the page so the status banner transitions to .is-quiet
        await page.locator('#next-section').click();
        await expect(statusBar).toHaveClass(/\bis-quiet\b/);
        await expect(statusRegion).not.toHaveText('');

        const quietMetrics = await page.evaluate(() => {
          const bar = document.getElementById('status-bar')!;
          const region = document.getElementById('status-region')!;
          const cs = getComputedStyle(bar);
          const regionCs = getComputedStyle(region);
          const rect = bar.getBoundingClientRect();
          return {
            hidden: bar.hidden,
            display: cs.display,
            visibility: cs.visibility,
            height: rect.height,
            backgroundColor: cs.backgroundColor,
            borderTopColor: cs.borderTopColor,
            borderRightColor: cs.borderRightColor,
            borderBottomColor: cs.borderBottomColor,
            borderLeftColor: cs.borderLeftColor,
            borderTopWidth: cs.borderTopWidth,
            regionOpacity: regionCs.opacity,
            regionText: region.textContent?.trim() ?? '',
          };
        });

        expect(quietMetrics.hidden).toBe(false);
        expect(quietMetrics.display).not.toBe('none');
        expect(quietMetrics.visibility).not.toBe('hidden');
        expect(Math.abs(quietMetrics.height - visibleMetrics.height)).toBeLessThanOrEqual(0.5);
        expect(quietMetrics.borderTopWidth).toBe('2px');
        expect(quietMetrics.backgroundColor).toBe(visibleMetrics.canvas);
        expect(quietMetrics.borderTopColor).toBe(visibleMetrics.canvas);
        expect(quietMetrics.borderRightColor).toBe(visibleMetrics.canvas);
        expect(quietMetrics.borderBottomColor).toBe(visibleMetrics.canvas);
        expect(quietMetrics.borderLeftColor).toBe(visibleMetrics.canvas);
        expect(quietMetrics.regionOpacity).toBe('0');
        expect(quietMetrics.regionText.length).toBeGreaterThan(0);

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('applies theme-matched scrollbar-color and color-scheme to reader scroll containers and panels, respecting prefers-contrast and forced-colors', async ({
    browser,
    page,
    offlineGuard,
  }) => {
    const createScrollableEpub = (continuous = false): Buffer => {
      const paragraphs = Array.from(
        { length: 30 },
        (_, i) =>
          `<p>Paragraph ${i + 1}: Warm lantern light spilled across the cobblestones as the tide turned along the quay.</p>`,
      ).join('\n');
      const flowMeta = continuous ? '<meta property="rendition:flow">scrolled-continuous</meta>' : '';
      return buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        {
          name: 'META-INF/container.xml',
          data: `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
          method: ZIP_METHOD_DEFLATE,
        },
        {
          name: 'OEBPS/content.opf',
          data: `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">urn:uuid:77777777-1111-4222-8333-${continuous ? 'dddddddddddd' : 'eeeeeeeeeeee'}</dc:identifier><dc:title>Scrollbar Tide</dc:title><dc:creator>Clara North</dc:creator><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>${flowMeta}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/><item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/><itemref idref="ch2"/></spine></package>`,
          method: ZIP_METHOD_DEFLATE,
        },
        {
          name: 'OEBPS/nav.xhtml',
          data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/ops" lang="en"><head><title>Nav</title></head><body><nav epub:type="toc"><h1>Contents</h1><ol><li><a href="chapter1.xhtml">Chapter 1</a></li><li><a href="chapter2.xhtml">Chapter 2</a></li></ol></nav></body></html>`,
          method: ZIP_METHOD_DEFLATE,
        },
        {
          name: 'OEBPS/chapter1.xhtml',
          data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>Chapter 1</title></head><body><h1>Chapter 1: Tide</h1>${paragraphs}</body></html>`,
          method: ZIP_METHOD_DEFLATE,
        },
        {
          name: 'OEBPS/chapter2.xhtml',
          data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>Chapter 2</title></head><body><h1>Chapter 2: Harbor</h1>${paragraphs}</body></html>`,
          method: ZIP_METHOD_DEFLATE,
        },
      ]);
    };

    const readContainerScrollbar = async (frame: Frame) =>
      frame.evaluate(() => {
        const container = window.frameElement?.closest('#container');
        const containerStyle = container ? getComputedStyle(container) : null;
        const iframeStyle = getComputedStyle(document.documentElement);
        return {
          hasContainer: container !== null,
          hostTag: (container?.getRootNode() as ShadowRoot | undefined)?.host?.tagName ?? '',
          scrollable: container ? container.scrollHeight > container.clientHeight : false,
          containerScrollbarColor: containerStyle?.scrollbarColor ?? '',
          containerScrollbarWidth: containerStyle?.scrollbarWidth ?? '',
          containerColorScheme: containerStyle?.colorScheme ?? '',
          iframeScrollbarColor: iframeStyle.scrollbarColor,
          iframeScrollbarWidth: iframeStyle.scrollbarWidth,
          iframeColorScheme: iframeStyle.colorScheme,
        };
      });

    const expectedByTheme = [
      {
        theme: 'light' as const,
        colorScheme: 'light',
        scrollbarColor: 'rgb(133, 124, 114) rgb(249, 246, 240)',
      },
      {
        theme: 'sepia' as const,
        colorScheme: 'light',
        scrollbarColor: 'rgb(126, 107, 82) rgb(244, 236, 216)',
      },
      {
        theme: 'dark' as const,
        colorScheme: 'dark',
        scrollbarColor: 'rgb(127, 120, 110) rgb(27, 25, 23)',
      },
      {
        theme: 'high-contrast' as const,
        colorScheme: 'dark',
        scrollbarColor: 'rgb(255, 255, 255) rgb(0, 0, 0)',
      },
    ];

    // 1. Scrolled mode (foliate-paginator) across all themes + scrollable settings panel
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'scrollbar-tide.epub',
      mimeType: 'application/epub+zip',
      buffer: createScrollableEpub(false),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Scrollbar Tide' })).toBeVisible();
    const scrolledFrame = await waitForChapterFrameWithText(page, 'Paragraph 1: Warm lantern light');

    await openReadingSettings(page);
    const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
    const themeSelect = settingsPanel.getByLabel('Theme', { exact: true });

    for (const expected of expectedByTheme) {
      await themeSelect.selectOption(expected.theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', expected.theme);

      await expect
        .poll(() => readContainerScrollbar(scrolledFrame), {
          message: `Expected ${expected.theme} scrollbar styles on foliate-paginator #container and iframe`,
        })
        .toEqual({
          hasContainer: true,
          hostTag: 'FOLIATE-PAGINATOR',
          scrollable: true,
          containerScrollbarColor: expected.scrollbarColor,
          containerScrollbarWidth: 'auto',
          containerColorScheme: expected.colorScheme,
          iframeScrollbarColor: expected.scrollbarColor,
          iframeScrollbarWidth: 'auto',
          iframeColorScheme: expected.colorScheme,
        });

      const panelStyles = await settingsPanel.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          scrollbarColor: cs.scrollbarColor,
          scrollbarWidth: cs.scrollbarWidth,
          colorScheme: cs.colorScheme,
        };
      });
      expect(panelStyles.scrollbarColor).toBe(expected.scrollbarColor);
      expect(panelStyles.scrollbarColor).not.toBe('auto');
      expect(panelStyles.scrollbarWidth).toBe('auto');
      expect(panelStyles.colorScheme).toBe(expected.colorScheme);
    }

    offlineGuard.assertNoBlockedRequests();

    // 2. Continuous mode (foliate-roll) inherits active theme scrollbar styles
    {
      const rollContext = await browser.newContext();
      const rollGuard = await installOfflineGuard(rollContext);
      const rollPage = await rollContext.newPage();
      try {
        await rollPage.goto('/');
        await rollPage.locator('#epub-file-input').setInputFiles({
          name: 'scrollbar-tide-continuous.epub',
          mimeType: 'application/epub+zip',
          buffer: createScrollableEpub(true),
        });
        await expect(rollPage.getByRole('heading', { level: 1, name: 'Scrollbar Tide' })).toBeVisible();
        const rollFrame = await waitForChapterFrameWithText(rollPage, 'Paragraph 1: Warm lantern light');

        await openReadingSettings(rollPage);
        await rollPage.getByLabel('Theme', { exact: true }).selectOption('sepia');
        await expect(rollPage.locator('html')).toHaveAttribute('data-theme', 'sepia');
        await expect
          .poll(() => readContainerScrollbar(rollFrame), {
            message: 'Expected sepia scrollbar styles on foliate-roll #container',
          })
          .toEqual({
            hasContainer: true,
            hostTag: 'FOLIATE-ROLL',
            scrollable: true,
            containerScrollbarColor: 'rgb(126, 107, 82) rgb(244, 236, 216)',
            containerScrollbarWidth: 'auto',
            containerColorScheme: 'light',
            iframeScrollbarColor: 'rgb(126, 107, 82) rgb(244, 236, 216)',
            iframeScrollbarWidth: 'auto',
            iframeColorScheme: 'light',
          });

        rollGuard.assertNoBlockedRequests();
      } finally {
        await rollContext.close();
      }
    }

    // 3. prefers-contrast: more (light & dark) and forced-colors: active
    for (const scenario of [
      {
        label: 'prefers-contrast: more (light)',
        media: { colorScheme: 'light' as const, contrast: 'more' as const, forcedColors: 'none' as const },
        expectedColor: 'rgb(0, 0, 0) rgb(255, 255, 255)',
        expectedScheme: 'light',
      },
      {
        label: 'prefers-contrast: more (dark)',
        media: { colorScheme: 'dark' as const, contrast: 'more' as const, forcedColors: 'none' as const },
        expectedColor: 'rgb(255, 255, 255) rgb(0, 0, 0)',
        expectedScheme: 'dark',
      },
      {
        label: 'forced-colors: active',
        media: { colorScheme: 'light' as const, contrast: 'no-preference' as const, forcedColors: 'active' as const },
        expectedColor: 'auto',
        expectedScheme: 'light dark',
      },
    ]) {
      const context = await browser.newContext();
      const guard = await installOfflineGuard(context);
      const mediaPage = await context.newPage();
      try {
        await mediaPage.emulateMedia(scenario.media);
        await mediaPage.goto('/');
        await mediaPage.locator('#epub-file-input').setInputFiles({
          name: 'scrollbar-media.epub',
          mimeType: 'application/epub+zip',
          buffer: createScrollableEpub(false),
        });
        await expect(mediaPage.getByRole('heading', { level: 1, name: 'Scrollbar Tide' })).toBeVisible();
        const mediaFrame = await waitForChapterFrameWithText(mediaPage, 'Paragraph 1: Warm lantern light');

        await expect
          .poll(() => readContainerScrollbar(mediaFrame), {
            message: `Expected ${scenario.label} scrollbar styles`,
          })
          .toMatchObject({
            hasContainer: true,
            containerScrollbarColor: scenario.expectedColor,
            containerScrollbarWidth: 'auto',
            containerColorScheme: scenario.expectedScheme,
            iframeScrollbarColor: scenario.expectedColor,
            iframeColorScheme: scenario.expectedScheme,
          });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('applies prefers-contrast: more high-contrast tokens inside reflowable and fixed-layout EPUB iframes for explicit light, sepia, dark, and high-contrast themes', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 1280, height: 720 },
      colorScheme: 'light',
      contrast: 'more',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'amber-compass-iframe-contrast.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableThemeEpub(),
      });

      await expect(page.getByRole('heading', { level: 1, name: 'The Amber Compass' })).toBeVisible();
      const chapterFrame = await waitForChapterFrameWithText(
        page,
        'Warm lantern light spilled across the cobblestones',
      );

      await openReadingSettings(page);
      const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
      await expect(settingsPanel).toBeVisible();
      const themeSelect = settingsPanel.locator('#typography-theme');

      const readIframeTokens = async () =>
        chapterFrame.evaluate(() => {
          const rootStyle = getComputedStyle(document.documentElement);
          const bodyStyle = getComputedStyle(document.body);
          const proseStyle = getComputedStyle(document.getElementById('prose-lead')!);
          const linkStyle = getComputedStyle(document.getElementById('ch1-link')!);
          return {
            bodyBg: bodyStyle.backgroundColor,
            bodyFg: bodyStyle.color,
            proseFg: proseStyle.color,
            linkFg: linkStyle.color,
            colorScheme: rootStyle.colorScheme,
            scrollbarColor: rootStyle.scrollbarColor,
          };
        });

      const highContrastExpectations = [
        {
          theme: 'sepia' as const,
          bodyBg: 'rgb(255, 255, 255)',
          bodyFg: 'rgb(0, 0, 0)',
          proseFg: 'rgb(0, 0, 0)',
          linkFg: 'rgb(0, 0, 238)',
          colorScheme: 'light',
          scrollbarColor: 'rgb(0, 0, 0) rgb(255, 255, 255)',
        },
        {
          theme: 'light' as const,
          bodyBg: 'rgb(255, 255, 255)',
          bodyFg: 'rgb(0, 0, 0)',
          proseFg: 'rgb(0, 0, 0)',
          linkFg: 'rgb(0, 0, 238)',
          colorScheme: 'light',
          scrollbarColor: 'rgb(0, 0, 0) rgb(255, 255, 255)',
        },
        {
          theme: 'dark' as const,
          bodyBg: 'rgb(0, 0, 0)',
          bodyFg: 'rgb(255, 255, 255)',
          proseFg: 'rgb(255, 255, 255)',
          linkFg: 'rgb(156, 194, 255)',
          colorScheme: 'dark',
          scrollbarColor: 'rgb(255, 255, 255) rgb(0, 0, 0)',
        },
        {
          theme: 'high-contrast' as const,
          bodyBg: 'rgb(0, 0, 0)',
          bodyFg: 'rgb(255, 255, 255)',
          proseFg: 'rgb(255, 255, 255)',
          linkFg: 'rgb(156, 194, 255)',
          colorScheme: 'dark',
          scrollbarColor: 'rgb(255, 255, 255) rgb(0, 0, 0)',
        },
      ];

      for (const expected of highContrastExpectations) {
        await themeSelect.selectOption(expected.theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', expected.theme);

        await expect
          .poll(readIframeTokens, {
            message: `Expected prefers-contrast: more iframe tokens for explicit theme=${expected.theme}`,
          })
          .toEqual({
            bodyBg: expected.bodyBg,
            bodyFg: expected.bodyFg,
            proseFg: expected.proseFg,
            linkFg: expected.linkFg,
            colorScheme: expected.colorScheme,
            scrollbarColor: expected.scrollbarColor,
          });

        if (expected.theme !== 'high-contrast') {
          await runAxeScan(page, testInfo, `prefers-contrast: more iframe explicit theme=${expected.theme}`);
        }
      }

      // Under OS dark color scheme + prefers-contrast: more, explicit light and sepia remain black-on-white
      await page.emulateMedia({
        colorScheme: 'dark',
        contrast: 'more',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
      await themeSelect.selectOption('sepia');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'sepia');
      await expect.poll(readIframeTokens).toMatchObject({
        bodyBg: 'rgb(255, 255, 255)',
        bodyFg: 'rgb(0, 0, 0)',
        linkFg: 'rgb(0, 0, 238)',
      });

      await themeSelect.selectOption('dark');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect.poll(readIframeTokens).toMatchObject({
        bodyBg: 'rgb(0, 0, 0)',
        bodyFg: 'rgb(255, 255, 255)',
        linkFg: 'rgb(156, 194, 255)',
      });

      // forced-colors: active still takes precedence over prefers-contrast: more
      await page.emulateMedia({
        colorScheme: 'light',
        contrast: 'more',
        forcedColors: 'active',
        reducedMotion: 'no-preference',
      });
      await themeSelect.selectOption('dark');
      await expect
        .poll(() =>
          chapterFrame.evaluate(() => ({
            scrollbarColor: getComputedStyle(document.documentElement).scrollbarColor,
            colorScheme: getComputedStyle(document.documentElement).colorScheme,
          })),
        )
        .toEqual({
          scrollbarColor: 'auto',
          colorScheme: 'light dark',
        });

      // Restoring prefers-contrast: no-preference restores standard theme colors inside the iframe
      await page.emulateMedia({
        colorScheme: 'light',
        contrast: 'no-preference',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
      const standardExpectations = [
        { theme: 'light' as const, bodyBg: 'rgb(249, 246, 240)', bodyFg: 'rgb(44, 40, 36)' },
        { theme: 'sepia' as const, bodyBg: 'rgb(244, 236, 216)', bodyFg: 'rgb(44, 33, 21)' },
        { theme: 'dark' as const, bodyBg: 'rgb(27, 25, 23)', bodyFg: 'rgb(230, 224, 214)' },
        { theme: 'high-contrast' as const, bodyBg: 'rgb(0, 0, 0)', bodyFg: 'rgb(255, 255, 255)' },
      ];
      for (const expected of standardExpectations) {
        await themeSelect.selectOption(expected.theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', expected.theme);
        await expect.poll(readIframeTokens).toMatchObject({
          bodyBg: expected.bodyBg,
          bodyFg: expected.bodyFg,
        });
      }

      // Fixed-layout EPUB also honors prefers-contrast: more for link contrast and focus outlines
      const fixedWithLinkEpub = buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        {
          name: 'META-INF/container.xml',
          data: `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
          method: ZIP_METHOD_DEFLATE,
        },
        {
          name: 'OEBPS/content.opf',
          data: `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">urn:uuid:99999999-2222-4222-8333-cccccccccccc</dc:identifier><dc:title>Fixed Contrast Plate</dc:title><dc:creator>Clara North</dc:creator><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta><meta property="rendition:layout">pre-paginated</meta></metadata><manifest><item id="p1" href="page1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="p1"/></spine></package>`,
          method: ZIP_METHOD_DEFLATE,
        },
        {
          name: 'OEBPS/page1.xhtml',
          data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>Plate 1</title><meta name="viewport" content="width=600, height=800"/><style>a { color: #777777; }</style></head><body><h1>Plate 1</h1><p id="plate-text">Fixed plate text.</p><p><a id="plate-link" href="#plate-text">Plate link</a></p></body></html>`,
          method: ZIP_METHOD_DEFLATE,
        },
      ]);

      await page.locator('#back-to-library').click();
      await page.emulateMedia({
        colorScheme: 'light',
        contrast: 'more',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
      await page.locator('#epub-file-input').setInputFiles({
        name: 'fixed-contrast-plate.epub',
        mimeType: 'application/epub+zip',
        buffer: fixedWithLinkEpub,
      });
      await expect(page.getByRole('heading', { level: 1, name: 'Fixed Contrast Plate' })).toBeVisible();
      const fixedFrame = await waitForChapterFrameWithText(page, 'Fixed plate text.');

      await expect
        .poll(() =>
          fixedFrame.evaluate(() => ({
            htmlColor: getComputedStyle(document.documentElement).color,
            htmlBg: getComputedStyle(document.documentElement).backgroundColor,
            linkColor: getComputedStyle(document.getElementById('plate-link')!).color,
          })),
        )
        .toEqual({
          htmlColor: 'rgb(0, 0, 0)',
          htmlBg: 'rgb(255, 255, 255)',
          linkColor: 'rgb(0, 0, 238)',
        });

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });
});
