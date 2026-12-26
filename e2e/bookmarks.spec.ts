import type { Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility } from './a11y';
import { expect, test } from './fixtures';

function createBookmarkableEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:bbbbbbbb-cccc-4ddd-8eee-ffffffffffff</dc:identifier>
    <dc:title>Moby-Dick</dc:title>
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

  const fillerParagraphs = Array.from(
    { length: 16 },
    (_, i) =>
      `<p>Passage ${i + 1} along the wharves of the Manhattoes, where mortal men stand fixed in ocean reveries gazing seaward past the ships from China.</p>`,
  ).join('\n');

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Loomings</title></head>
  <body>
    <h1>Chapter 1: Loomings</h1>
    <p>Call me Ishmael. Some years ago—never mind how long precisely—having little or no money in my purse, I thought I would sail about a little and see the watery part of the world.</p>
    ${fillerParagraphs}
    <p>Circumambulate the city of a dreamy Sabbath afternoon. Posted like silent sentinels all around the town, stand thousands upon thousands of mortal men fixed in ocean reveries.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: The Spouter-Inn</title></head>
  <body>
    <h1>Chapter 2: The Spouter-Inn</h1>
    <p>Entering that gable-ended Spouter-Inn, you found yourself in a wide, low, straggling entry with old-fashioned wainscots.</p>
    <p>It was a boggy, soggy, squitchy picture truly, enough to drive a nervous man distracted.</p>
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

async function countStoredBookmarksInIdb(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('katha-library');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const tx = db.transaction('bookmarks', 'readonly');
      const count = await new Promise<number>((resolve, reject) => {
        const req = tx.objectStore('bookmarks').count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return count;
    } finally {
      db.close();
    }
  });
}

test.describe('Docked bookmarks panel and IndexedDB v3 persistence', () => {
  test('saves, lists, jumps to, toggles, and removes bookmarks via pointer and keyboard', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createBookmarkableEpub(), 'moby-bookmarks.epub');

    const bookmarkToggle = page.locator('#bookmark-toggle');
    const bookmarksToggle = page.locator('#bookmarks-toggle');
    const bookmarksPanel = page.locator('#bookmarks-panel');
    const statusRegion = page.locator('#status-region');

    await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'false');
    await expect(bookmarksToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(bookmarksPanel).toBeHidden();

    // Add bookmark in Chapter 1 via toolbar button
    await bookmarkToggle.click();
    await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(statusRegion).toContainText('Bookmarked Chapter 1: Loomings');
    await expect.poll(() => countStoredBookmarksInIdb(page)).toBe(1);

    // Toggle off via Alt+B removes bookmark at same location
    await page.keyboard.press('Alt+b');
    await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'false');
    await expect(statusRegion).toContainText('Removed bookmark in Chapter 1: Loomings');
    await expect.poll(() => countStoredBookmarksInIdb(page)).toBe(0);

    // Re-add via Alt+B
    await page.keyboard.press('Alt+b');
    await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => countStoredBookmarksInIdb(page)).toBe(1);

    // Navigate to Chapter 2 and add a second bookmark
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'false');

    await bookmarkToggle.click();
    await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(statusRegion).toContainText('Bookmarked Chapter 2: The Spouter-Inn');
    await expect.poll(() => countStoredBookmarksInIdb(page)).toBe(2);

    // Open #bookmarks-panel via Alt+Shift+B
    await page.keyboard.press('Alt+Shift+b');
    await expect(bookmarksPanel).toBeVisible();
    await expect(bookmarksToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#bookmarks-count')).toHaveText('2 bookmarks');

    const items = page.locator('#bookmarks-list .bookmark-item');
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText('Chapter 1: Loomings');
    await expect(items.nth(0)).toContainText('Call me Ishmael');
    await expect(items.nth(1)).toContainText('Chapter 2: The Spouter-Inn');
    await expect(items.nth(1)).toContainText('Entering that gable-ended Spouter-Inn');

    // Jump to Chapter 1 bookmark
    await items.nth(0).locator('.bookmark-jump-button').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(statusRegion).toContainText('Moved to bookmark in Chapter 1: Loomings, Section 1 of 2');
    await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'true');

    // Remove first bookmark from panel; focus moves to remaining bookmark
    await items.nth(0).locator('.bookmark-remove-button').click();
    await expect(items).toHaveCount(1);
    await expect(page.locator('#bookmarks-count')).toHaveText('1 bookmark');
    await expect(items.nth(0).locator('.bookmark-jump-button')).toBeFocused();
    await expect(statusRegion).toContainText('Removed bookmark in Chapter 1: Loomings');

    // Remove last bookmark; focus moves to #bookmarks-heading and empty state appears
    await items.nth(0).locator('.bookmark-remove-button').click();
    await expect(items).toHaveCount(0);
    await expect(page.locator('#bookmarks-empty')).toBeVisible();
    await expect(page.locator('#bookmarks-heading')).toBeFocused();

    // Escape closes #bookmarks-panel and returns focus to #bookmarks-toggle
    await page.keyboard.press('Escape');
    await expect(bookmarksPanel).toBeHidden();
    await expect(bookmarksToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(bookmarksToggle).toBeFocused();

    expect(pageErrors).toEqual([]);
  });

  test('preserves bookmarks across typography, theme, layout changes, reload, and book-removal Undo', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createBookmarkableEpub(), 'moby-persist.epub');

    // Bookmark Chapter 1 and Chapter 2
    await page.locator('#bookmark-toggle').click();
    await expect(page.locator('#bookmark-toggle')).toHaveAttribute('aria-pressed', 'true');

    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await page.locator('#bookmark-toggle').click();
    await expect(page.locator('#bookmark-toggle')).toHaveAttribute('aria-pressed', 'true');

    // Change font family, font size, theme, and layout
    await page.locator('#typography-toggle').click();
    await page.locator('#typography-font').selectOption('sans-serif');
    await page.locator('#typography-font-size-increase').click();
    await page.locator('#typography-theme').selectOption('sepia');
    await page.locator('#reading-mode').selectOption('paginated');

    // Open Bookmarks panel and jump back to Chapter 1 in paginated mode
    await page.locator('#bookmarks-toggle').click();
    await expect(page.locator('#bookmarks-panel')).toBeVisible();
    const items = page.locator('#bookmarks-list .bookmark-item');
    await expect(items).toHaveCount(2);
    await items.nth(0).locator('.bookmark-jump-button').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    // Reload the browser and verify bookmarks persist
    await page.reload();
    await expect(page.locator('#reader-view')).toBeVisible();
    await page.locator('#bookmarks-toggle').click();
    await expect(page.locator('#bookmarks-list .bookmark-item')).toHaveCount(2);

    // Return to library, remove the book, verify IndexedDB bookmarks cascade-deleted
    await page.locator('#back-to-library').click();
    await expect(page.locator('#library-view')).toBeVisible();
    await page.locator('.book-item button', { hasText: 'Remove' }).first().click();
    await expect.poll(() => countStoredBookmarksInIdb(page)).toBe(0);

    // Click Undo and verify book + its 2 bookmarks are restored
    await page.locator('#undo-remove-button').click();
    await expect.poll(() => countStoredBookmarksInIdb(page)).toBe(2);

    // Re-open restored book and confirm bookmarks list is intact
    await page.locator('.book-item button', { hasText: 'Read' }).first().click();
    await expect(page.locator('#reader-view')).toBeVisible();
    await page.locator('#bookmarks-toggle').click();
    await expect(page.locator('#bookmarks-list .bookmark-item')).toHaveCount(2);

    expect(pageErrors).toEqual([]);
  });

  test('closes bookmarks panel automatically on narrow viewports after jumping', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openEpubBuffer(page, createBookmarkableEpub(), 'moby-narrow.epub');

    await page.locator('#bookmark-toggle').click();
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');

    await page.locator('#bookmarks-toggle').click();
    await expect(page.locator('#bookmarks-panel')).toBeVisible();

    await page.locator('#bookmarks-list .bookmark-jump-button').first().click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(page.locator('#bookmarks-panel')).toBeHidden();
  });

  test('disambiguates same-chapter bookmark remove labels and restores focus to #bookmarks-toggle on Alt+Shift+B close', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createBookmarkableEpub(), 'moby-bookmarks-same-chapter.epub');

    // Switch to paginated mode so we can create two bookmarks at different places in Chapter 1
    await page.locator('#reading-mode').selectOption('paginated');

    const bookmarkToggle = page.locator('#bookmark-toggle');
    const bookmarksToggle = page.locator('#bookmarks-toggle');
    const bookmarksPanel = page.locator('#bookmarks-panel');

    await bookmarkToggle.click();
    await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => countStoredBookmarksInIdb(page)).toBe(1);

    // Advance one page within Chapter 1 and add a second bookmark in the same chapter
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'false');
    await bookmarkToggle.click();
    await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => countStoredBookmarksInIdb(page)).toBe(2);

    // Open #bookmarks-panel via Alt+Shift+B
    await page.keyboard.press('Alt+Shift+b');
    await expect(bookmarksPanel).toBeVisible();
    await expect(bookmarksToggle).toHaveAttribute('aria-expanded', 'true');

    const removeButtons = page.locator('#bookmarks-list .bookmark-remove-button');
    await expect(removeButtons).toHaveCount(2);

    const firstLabel = await removeButtons.nth(0).getAttribute('aria-label');
    const secondLabel = await removeButtons.nth(1).getAttribute('aria-label');
    expect(firstLabel).toBeTruthy();
    expect(secondLabel).toBeTruthy();
    expect(firstLabel).toContain('Remove bookmark in Chapter 1: Loomings');
    expect(secondLabel).toContain('Remove bookmark in Chapter 1: Loomings');
    expect(firstLabel).not.toBe(secondLabel);

    // Focus a bookmark jump button inside the panel and close via Alt+Shift+B -> focus restores to #bookmarks-toggle
    const firstJumpButton = page.locator('#bookmarks-list .bookmark-jump-button').first();
    await firstJumpButton.focus();
    await expect(firstJumpButton).toBeFocused();

    await page.keyboard.press('Alt+Shift+b');
    await expect(bookmarksPanel).toBeHidden();
    await expect(bookmarksToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(bookmarksToggle).toBeFocused();

    expect(pageErrors).toEqual([]);
  });

  for (const mode of A11Y_MODES) {
    test(`passes accessibility checks with bookmarks panel open in ${mode.name}`, async ({ page }, testInfo) => {
      await page.setViewportSize(mode.viewport);
      await page.emulateMedia({
        colorScheme: mode.colorScheme,
        forcedColors: mode.forcedColors,
        reducedMotion: mode.reducedMotion,
      });

      await openEpubBuffer(page, createBookmarkableEpub(), 'moby-bookmarks-a11y.epub');
      await page.locator('#bookmark-toggle').click();
      await page.locator('#next-section').click();
      await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
      await page.locator('#bookmark-toggle').click();
      await page.locator('#bookmarks-toggle').click();
      await expect(page.locator('#bookmarks-list .bookmark-item')).toHaveCount(2);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, mode);
    });
  }

  for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
    test(`passes axe-core checks with bookmarks panel open in ${theme} theme`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await openEpubBuffer(page, createBookmarkableEpub(), `moby-bookmarks-${theme}.epub`);

      await page.locator('#typography-toggle').click();
      await page.locator('#typography-theme').selectOption(theme);

      await page.locator('#bookmark-toggle').click();
      await page.locator('#next-section').click();
      await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
      await page.locator('#bookmark-toggle').click();
      await page.locator('#bookmarks-toggle').click();
      await expect(page.locator('#bookmarks-list .bookmark-item')).toHaveCount(2);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `bookmarks ${theme} theme`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
    });
  }
});
