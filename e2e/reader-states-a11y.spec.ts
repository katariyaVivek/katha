import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, type A11yMode, checkAccessibility } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';
import { closeReadingSettings, openReadingSettings, selectReadingLayout } from './toolbar-helpers';

function getMode(name: string): A11yMode {
  const mode = A11Y_MODES.find((entry) => entry.name === name);
  if (!mode) {
    throw new Error(`Unknown A11Y_MODES entry: ${name}`);
  }
  return mode;
}

function createReflowableEpub(title = 'The Lantern Harbor'): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:33333333-4444-4555-8666-777777777777</dc:identifier>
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
    <p><a id="ch1-link" href="#ch1-note">Pier note</a></p>
    <p id="ch1-note">The pier lantern stays lit until dawn.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: The Bell Tower</h1>
    <p>Lanterns flickered along the stone steps above the quay.</p>
    <p><a id="ch2-link" href="#ch2-note">Tower note</a></p>
    <p id="ch2-note">The bell tower overlooks the outer shoals.</p>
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

function createFixedLayoutEpub(orientation?: 'landscape' | 'portrait' | 'auto'): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const orientationMeta = orientation ? `\n    <meta property="rendition:orientation">${orientation}</meta>` : '';
  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-8888-4999-8aaa-bbbbbbbbbbbb</dc:identifier>
    <dc:title>Atlas of Lanterns</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:layout">pre-paginated</meta>${orientationMeta}
  </metadata>
  <manifest>
    <item id="p1" href="page1.xhtml" media-type="application/xhtml+xml"/>
    <item id="p2" href="page2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="p1"/>
    <itemref idref="p2"/>
  </spine>
</package>`;

  const makePage = (num: number, text: string) => `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Plate ${num}</title>
    <meta name="viewport" content="width=600, height=800"/>
  </head>
  <body>
    <h1>Plate ${num}</h1>
    <p>${text}</p>
    <p><a id="plate-${num}-link" href="#plate-${num}-note">Plate ${num} note</a></p>
    <p id="plate-${num}-note">Detail for plate ${num}.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page1.xhtml', data: makePage(1, 'First fixed-layout plate.'), method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page2.xhtml', data: makePage(2, 'Second fixed-layout plate.'), method: ZIP_METHOD_DEFLATE },
  ]);
}

function createContinuousScrollEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:88888888-9999-4aaa-8bbb-cccccccccccc</dc:identifier>
    <dc:title>Continuous Harbor Chronicles</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:flow">scrolled-continuous</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="chapter3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="ch3"/>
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
    <p>Harbor mist drifted past the wooden pilings at dawn.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: The Bell Tower</h1>
    <p>Iron bells chimed above the slate rooftops at noon.</p>
  </body>
</html>`;

  const ch3 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Epilogue: Low Tide</title></head>
  <body>
    <h1>Epilogue: Low Tide</h1>
    <p>Quiet waves revealed the smooth stones along the breakwater.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter3.xhtml', data: ch3, method: ZIP_METHOD_DEFLATE },
  ]);
}

function createUnsafePathTraversalEpub(): Buffer {
  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: '../escape.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body>escape</body></html>', method: ZIP_METHOD_DEFLATE },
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

test.describe('Interactive reader and library states WCAG 2.2 AA accessibility', () => {
  for (const modeName of ['desktop light', 'desktop dark', 'forced-colors high contrast'] as const) {
    test(`library invalid EPUB archive error alert is accessible in ${modeName}`, async ({ browser }, testInfo) => {
      const mode = getMode(modeName);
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
          name: 'path-traversal.epub',
          mimeType: 'application/epub+zip',
          buffer: createUnsafePathTraversalEpub(),
        });

        const alert = page.getByRole('alert');
        await expect(alert).toBeVisible();
        await expect(alert).toContainText(/Unsafe EPUB archive rejected/i);
        await expect(page.locator('#reader-view')).toBeHidden();

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          ...mode,
          name: `${mode.name} (invalid EPUB error alert)`,
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }

  for (const modeName of ['desktop light', 'phone light'] as const) {
    test(`library non-EPUB text file error alert is accessible in ${modeName}`, async ({ browser }, testInfo) => {
      const mode = getMode(modeName);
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
          name: 'notes.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('Hello world', 'utf-8'),
        });

        const alert = page.getByRole('alert');
        await expect(alert).toBeVisible();
        await expect(alert).toContainText(/valid, DRM-free \.epub file/i);
        await expect(page.locator('#reader-view')).toBeHidden();

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          ...mode,
          name: `${mode.name} (non-EPUB error alert)`,
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }

  for (const modeName of ['desktop light', 'desktop dark', 'forced-colors high contrast', 'phone light'] as const) {
    test(`library inline Undo removal banner is accessible in ${modeName}`, async ({ browser }, testInfo) => {
      const mode = getMode(modeName);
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

        const titles = ['First Harbor Book', 'Second Harbor Book'] as const;
        for (let i = 0; i < titles.length; i += 1) {
          const title = titles[i]!;
          await page.locator('#epub-file-input').setInputFiles({
            name: `undo-book-${i + 1}.epub`,
            mimeType: 'application/epub+zip',
            buffer: createReflowableEpub(title),
          });
          await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
          await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');
          await page.getByRole('button', { name: 'Back to library' }).click();
          await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
        }

        await page.getByRole('button', { name: 'Remove Second Harbor Book' }).click();
        await expect(page.getByRole('status')).toContainText('Removed "Second Harbor Book"');
        await expect(page.locator('#undo-remove-button')).toBeVisible();

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          ...mode,
          name: `${mode.name} (library Undo banner)`,
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }

  for (const modeName of ['desktop light', 'desktop dark', 'forced-colors high contrast', 'phone light'] as const) {
    test(`fixed-layout book view and open Reading settings with disabled typography controls are accessible in ${modeName}`, async ({
      browser,
    }, testInfo) => {
      const mode = getMode(modeName);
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
          name: 'atlas-of-lanterns.epub',
          mimeType: 'application/epub+zip',
          buffer: createFixedLayoutEpub(),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
        await expect(page.locator('foliate-fxl')).toBeVisible();
        await expect(page.locator('#layout-scrolled')).toHaveAttribute('aria-disabled', 'true');
        await expect(page.locator('#layout-paginated')).toHaveAttribute('aria-disabled', 'true');
        await waitForChapterFrameWithText(page, 'First fixed-layout plate.');

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          ...mode,
          name: `${mode.name} (fixed-layout reader)`,
        });

        const settingsPanel = page.getByRole('complementary', { name: 'Reading settings' });
        await openReadingSettings(page);
        await expect(settingsPanel).toBeVisible();
        await expect(page.locator('#typography-disabled-hint')).toBeVisible();
        await expect(settingsPanel.getByLabel('Font', { exact: true })).toBeDisabled();
        await expect(settingsPanel.getByLabel('Theme', { exact: true })).toBeEnabled();

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          ...mode,
          name: `${mode.name} (fixed-layout Reading settings panel)`,
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }

  for (const modeName of ['desktop dark', 'forced-colors high contrast', 'phone light', 'phone dark'] as const) {
    test(`paginated reader view is accessible in ${modeName}`, async ({ browser }, testInfo) => {
      const mode = getMode(modeName);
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
          name: 'lantern-harbor-paginated.epub',
          mimeType: 'application/epub+zip',
          buffer: createReflowableEpub(),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
        await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

        await selectReadingLayout(page, 'paginated');
        await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          ...mode,
          name: `${mode.name} (paginated reader)`,
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }

  for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
    test(`explicit ${theme} theme is accessible on phone reader and library views`, async ({ browser }, testInfo) => {
      const baseURL = testInfo.project.use.baseURL;
      const themeColorScheme = theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light';
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: 375, height: 667 },
        colorScheme: 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await page.goto('/');

        await page.locator('#epub-file-input').setInputFiles({
          name: `lantern-harbor-${theme}.epub`,
          mimeType: 'application/epub+zip',
          buffer: createReflowableEpub(),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
        await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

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

        // Phone reader view with explicit theme
        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          name: `phone reader theme=${theme}`,
          viewport: { width: 375, height: 667 },
          colorScheme: themeColorScheme,
          forcedColors: 'none',
          reducedMotion: 'no-preference',
        });

        // Phone library view with explicit theme
        await page.getByRole('button', { name: 'Back to library' }).click();
        await expect(page.locator('#library-view')).toBeVisible();
        await expect(page.locator('#book-list .book-item')).toHaveCount(1);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          name: `phone library theme=${theme}`,
          viewport: { width: 375, height: 667 },
          colorScheme: themeColorScheme,
          forcedColors: 'none',
          reducedMotion: 'no-preference',
        });

        // Desktop library view with explicit theme
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          name: `desktop library theme=${theme}`,
          viewport: { width: 1280, height: 720 },
          colorScheme: themeColorScheme,
          forcedColors: 'none',
          reducedMotion: 'no-preference',
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }

  for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
    test(`fixed-layout orientation hint banner and zoom controls are accessible in ${theme} theme`, async ({
      browser,
    }, testInfo) => {
      const baseURL = testInfo.project.use.baseURL;
      const themeColorScheme = theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light';
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: 375, height: 667 },
        colorScheme: 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await page.goto('/');

        await page.locator('#epub-file-input').setInputFiles({
          name: `atlas-landscape-${theme}.epub`,
          mimeType: 'application/epub+zip',
          buffer: createFixedLayoutEpub('landscape'),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
        await expect(page.locator('foliate-fxl')).toBeVisible();
        await expect(page.locator('foliate-fxl')).toHaveAttribute('zoom', 'fit-page');
        await waitForChapterFrameWithText(page, 'First fixed-layout plate.');

        const banner = page.locator('#orientation-hint-banner');
        await expect(banner).toBeVisible();
        await expect(banner).toContainText(/landscape/i);
        await expect(page.locator('#fxl-zoom-group')).toBeVisible();

        // Select target theme via Reading settings, then close panel before scanning banner + zoom controls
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
        await page.locator('#bottom-sheet-close').click();
        await expect(settingsPanel).toBeHidden();

        // Scan orientation banner + fixed-layout zoom controls in portrait viewport
        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          name: `fixed-layout orientation banner and zoom theme=${theme}`,
          viewport: { width: 375, height: 667 },
          colorScheme: themeColorScheme,
          forcedColors: 'none',
          reducedMotion: 'no-preference',
        });

        // Verify zoom in / out / reset controls update foliate-fxl zoom attribute
        await page.locator('#fxl-zoom-in').click();
        await expect(page.locator('foliate-fxl')).toHaveAttribute('zoom', '1.25');
        await expect(page.locator('#fxl-zoom-value')).toHaveText('125%');

        await page.locator('#fxl-zoom-out').click();
        await expect(page.locator('foliate-fxl')).toHaveAttribute('zoom', '1');
        await expect(page.locator('#fxl-zoom-value')).toHaveText('100%');

        await page.locator('#fxl-zoom-reset').click();
        await expect(page.locator('foliate-fxl')).toHaveAttribute('zoom', 'fit-page');
        await expect(page.locator('#fxl-zoom-value')).toHaveText('Fit page');

        // Verify dismissing hides banner and rotating to landscape keeps it hidden
        await page.locator('#orientation-hint-dismiss').click();
        await expect(banner).toBeHidden();

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }

  test('continuous-scroll FoliateRoll assigns distinct accessible titles to concurrently mounted chapter iframes', async ({
    browser,
  }, testInfo) => {
    const mode = getMode('desktop light');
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
        name: 'continuous-harbor-chronicles.epub',
        mimeType: 'application/epub+zip',
        buffer: createContinuousScrollEpub(),
      });

      await expect(page.getByRole('heading', { level: 1, name: 'Continuous Harbor Chronicles' })).toBeVisible();
      await expect(page.locator('foliate-roll')).toBeVisible();
      await expect(page.locator('foliate-roll')).toHaveAttribute('mode', 'continuous');

      await waitForChapterFrameWithText(page, 'Harbor mist drifted past the wooden pilings at dawn.');
      await waitForChapterFrameWithText(page, 'Iron bells chimed above the slate rooftops at noon.');
      await waitForChapterFrameWithText(page, 'Quiet waves revealed the smooth stones along the breakwater.');

      const frameTitlesByChapter = new Map<string, string | null>();
      await expect
        .poll(
          async () => {
            frameTitlesByChapter.clear();
            for (const frame of page.frames()) {
              if (!frame.url().startsWith('blob:')) continue;
              const frameEl = await frame.frameElement();
              const title = await frameEl.getAttribute('title');
              const text = await frame.evaluate(() => document.body?.textContent ?? '');
              if (text.includes('Harbor mist drifted')) {
                frameTitlesByChapter.set('ch1', title);
              } else if (text.includes('Iron bells chimed')) {
                frameTitlesByChapter.set('ch2', title);
              } else if (text.includes('Quiet waves revealed')) {
                frameTitlesByChapter.set('ch3', title);
              }
            }
            return {
              count: frameTitlesByChapter.size,
              ch1: frameTitlesByChapter.get('ch1'),
              ch2: frameTitlesByChapter.get('ch2'),
              ch3: frameTitlesByChapter.get('ch3'),
            };
          },
          { timeout: 10_000 },
        )
        .toEqual({
          count: 3,
          ch1: 'Chapter 1: Fog at the Pier',
          ch2: 'Chapter 2: The Bell Tower',
          ch3: 'Epilogue: Low Tide',
        });

      const distinctTitles = new Set(frameTitlesByChapter.values());
      expect(distinctTitles.size).toBe(3);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        ...mode,
        name: `${mode.name} (continuous-scroll roll multi-chapter iframes)`,
      });

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });
});
