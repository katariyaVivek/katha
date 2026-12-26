import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility } from './a11y';
import { expect, test } from './fixtures';

function createExportTestEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:dddddddd-eeee-4fff-8000-222222222222</dc:identifier>
    <dc:title>Moby-Dick; or, The Whale</dc:title>
    <dc:creator>Herman Melville</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: Loomings</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: The Spouter-Inn</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Loomings</title></head>
  <body>
    <h1>Chapter 1: Loomings</h1>
    <p id="opening">Call me Ishmael. Some years ago—never mind how long precisely—having little or no money in my purse, I thought I would sail about a little and see the watery part of the world.</p>
    <p>Whenever I find myself growing grim about the mouth; whenever it is a damp, drizzly November in my soul; then, I account it high time to get to sea as soon as I can.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: The Spouter-Inn</title></head>
  <body>
    <h1>Chapter 2: The Spouter-Inn</h1>
    <p id="ch2-opening">Entering that gable-ended Spouter-Inn, you found yourself in a wide, low, straggling entry with old-fashioned wainscots.</p>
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

async function openEpubBuffer(page: Page, buffer: Buffer, name: string): Promise<void> {
  await page.goto('/');
  await page.locator('#epub-file-input').setInputFiles({
    name,
    mimeType: 'application/epub+zip',
    buffer,
  });
  await expect(page.locator('#reader-view')).toBeVisible();
  await expect
    .poll(async () => page.frames().filter((frame) => frame !== page.mainFrame()).length)
    .toBeGreaterThan(0);
}

test.describe('Offline Markdown export for bookmarks and highlights', () => {
  test('keeps Export notes disabled when zero annotations exist and moves focus safely to heading when last annotation is removed', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createExportTestEpub(), 'moby-export-empty.epub');

    // Bookmarks panel: button is visible and disabled before any annotations exist
    await page.locator('#bookmarks-toggle').click();
    const bookmarksExport = page.locator('#bookmarks-export-button');
    await expect(bookmarksExport).toBeVisible();
    await expect(bookmarksExport).toHaveText('Export notes');
    await expect(bookmarksExport).toBeDisabled();

    // Highlights panel: button is also visible and disabled
    await page.locator('#highlights-toggle').click();
    const highlightsExport = page.locator('#highlights-export-button');
    await expect(highlightsExport).toBeVisible();
    await expect(highlightsExport).toHaveText('Export notes');
    await expect(highlightsExport).toBeDisabled();

    // Save a bookmark: both panels' export buttons become enabled
    await page.locator('#bookmark-toggle').click();
    await expect(highlightsExport).toBeEnabled();

    await page.locator('#bookmarks-toggle').click();
    await expect(bookmarksExport).toBeEnabled();

    // Focus Export notes button, then remove the last annotation via Alt+B shortcut
    await bookmarksExport.focus();
    await expect(bookmarksExport).toBeFocused();
    await page.keyboard.press('Alt+b');

    await expect(bookmarksExport).toBeDisabled();
    await expect(page.locator('#bookmarks-heading')).toBeFocused();
  });

  test('downloads UTF-8 Markdown offline via pointer and keyboard with title, author, bookmarks, highlights, notes, and polite status announcement', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createExportTestEpub(), 'moby-export-full.epub');

    // Save a bookmark in Chapter 1
    await page.locator('#bookmark-toggle').click();
    await expect(page.locator('#status-region')).toContainText('Bookmarked');

    // Open Highlights panel, select the opening sentence ("Call me Ishmael."), and save with a multiline note
    await page.locator('#highlights-toggle').click();
    await page.locator('#highlight-select-current').click();
    await page.locator('#highlight-select-next').click();
    await expect(page.locator('#highlight-selection-preview')).toContainText('Call me Ishmael.');
    await expect(page.locator('#highlight-save-button')).toBeEnabled();
    await page.locator('#highlight-note-input').fill('Opening narrator introduction.\nKey theme: going to sea.');
    await page.locator('#highlight-save-button').click();
    await expect(page.locator('#highlights-list .highlight-item')).toHaveCount(1);

    // Activate Export notes from Highlights panel by pointer
    const highlightsExport = page.locator('#highlights-export-button');
    await expect(highlightsExport).toBeEnabled();
    const [pointerDownload] = await Promise.all([
      page.waitForEvent('download'),
      highlightsExport.click(),
    ]);

    expect(pointerDownload.suggestedFilename()).toBe('moby-dick-or-the-whale-notes.md');
    const pointerPath = await pointerDownload.path();
    expect(pointerPath).toBeTruthy();
    const markdown = await readFile(pointerPath!, 'utf8');

    expect(markdown).toContain('# Moby-Dick; or, The Whale');
    expect(markdown).toContain('- **Author:** Herman Melville');
    expect(markdown).toMatch(/- \*\*Exported:\*\* \d{4}-\d{2}-\d{2}/);
    expect(markdown).toContain('## Bookmarks');
    expect(markdown).toContain('- **Chapter 1: Loomings**');
    expect(markdown).toContain('## Highlights');
    expect(markdown).toContain('### Chapter 1: Loomings');
    expect(markdown).toContain('> Call me Ishmael.');
    expect(markdown).toContain('**Note:**\nOpening narrator introduction.\nKey theme: going to sea.');

    await expect(page.locator('#status-region')).toHaveText(
      'Exported 1 bookmark and 1 highlight to moby-dick-or-the-whale-notes.md.',
    );

    // Activate Export notes from Bookmarks panel by keyboard (Enter)
    await page.locator('#bookmarks-toggle').click();
    const bookmarksExport = page.locator('#bookmarks-export-button');
    await expect(bookmarksExport).toBeEnabled();
    await bookmarksExport.focus();
    await expect(bookmarksExport).toBeFocused();

    const [keyboardDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.keyboard.press('Enter'),
    ]);

    expect(keyboardDownload.suggestedFilename()).toBe('moby-dick-or-the-whale-notes.md');
    const keyboardPath = await keyboardDownload.path();
    expect(keyboardPath).toBeTruthy();
    const keyboardMarkdown = await readFile(keyboardPath!, 'utf8');
    expect(keyboardMarkdown).toBe(markdown);
    await expect(page.locator('#status-region')).toHaveText(
      'Exported 1 bookmark and 1 highlight to moby-dick-or-the-whale-notes.md.',
    );
  });

  for (const mode of A11Y_MODES) {
    test(`passes accessibility checks with Export notes enabled in Highlights panel in ${mode.name}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(mode.viewport);
      await page.emulateMedia({
        colorScheme: mode.colorScheme,
        forcedColors: mode.forcedColors,
        reducedMotion: mode.reducedMotion,
      });

      await openEpubBuffer(page, createExportTestEpub(), 'moby-export-a11y.epub');
      await page.locator('#bookmark-toggle').click();
      await page.locator('#highlights-toggle').click();
      await expect(page.locator('#highlights-export-button')).toBeEnabled();

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, mode);
    });
  }

  for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
    test(`passes axe-core checks with Export notes in ${theme} theme`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await openEpubBuffer(page, createExportTestEpub(), `moby-export-${theme}.epub`);

      await page.locator('#typography-toggle').click();
      await page.locator('#typography-theme').selectOption(theme);

      await page.locator('#bookmark-toggle').click();
      await page.locator('#highlights-toggle').click();
      await expect(page.locator('#highlights-export-button')).toBeEnabled();

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `notes-export ${theme} theme`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
    });
  }
});
