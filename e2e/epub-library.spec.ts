import type { Frame, Page } from '@playwright/test';
import {
  createContainerPathTraversalEpub,
  createCorruptedCrc32Epub,
  createForgedSizeEpub,
  createLocalHeaderMismatchEpub,
  createOpfManifestTraversalEpub,
  createPathTraversalEpub,
  createZipBombEpub,
} from '../test/security/fixtures';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';

function createTwoChapterEpub(title = 'The Lantern Harbor'): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:11111111-2222-4333-8444-555555555555</dc:identifier>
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

test.describe('EPUB reader and IndexedDB library', () => {
  test('opens an EPUB via file picker, renders chapters, navigates sections, and saves to library', async ({
    page,
  }) => {
    await page.goto('/');

    const epubBuffer = createTwoChapterEpub();
    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor.epub',
      mimeType: 'application/epub+zip',
      buffer: epubBuffer,
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Opened "The Lantern Harbor"');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    // Navigate to Chapter 2
    await page.getByRole('button', { name: 'Next section' }).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'Lanterns flickered along the stone steps above the quay.');

    // Navigate back to Chapter 1
    await page.getByRole('button', { name: 'Previous section' }).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    // Return to library
    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
    await expect(page.locator('#book-list')).toContainText('The Lantern Harbor');
    await expect(page.locator('#book-list')).toContainText('Mira Solis');
  });

  test('navigates to Chapter 2 when clicking an internal chapter link inside the chapter iframe', async ({ page }) => {
    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:88888888-2222-4333-8444-555555555555</dc:identifier>
    <dc:title>Internal Link Harbor</dc:title>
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
    <p><a id="next-chapter-link" href="chapter2.xhtml"><span>Continue to Chapter 2</span></a></p>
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

    const epubBuffer = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
    ]);

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'internal-link-harbor.epub',
      mimeType: 'application/epub+zip',
      buffer: epubBuffer,
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Internal Link Harbor' })).toBeVisible();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    const chapter1Frame = await waitForChapterFrameWithText(
      page,
      'The harbor bells rang softly across the water at dusk.',
    );

    // Click the nested inline span inside the internal chapter link
    await chapter1Frame.locator('#next-chapter-link span').click();

    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'Lanterns flickered along the stone steps above the quay.');
  });

  test('announces section changes with chapter titles in the polite status region', async ({ page }) => {
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor.epub',
      mimeType: 'application/epub+zip',
      buffer: createTwoChapterEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    const statusRegion = page.getByRole('status');
    await expect(statusRegion).toHaveAttribute('aria-live', 'polite');
    await expect(statusRegion).toHaveAttribute('aria-atomic', 'true');
    await expect(statusRegion).toContainText('Opened "The Lantern Harbor"');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    // Navigate to Chapter 2 and verify polite status announcement includes section number and chapter title
    await page.getByRole('button', { name: 'Next section' }).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await expect(statusRegion).toHaveText('Section 2 of 2: Chapter 2: The Bell Tower');
    await waitForChapterFrameWithText(page, 'Lanterns flickered along the stone steps above the quay.');

    // Navigate back to Chapter 1 and verify polite status announcement updates again
    await page.getByRole('button', { name: 'Previous section' }).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(statusRegion).toHaveText('Section 1 of 2: Chapter 1: Fog at the Pier');
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');
  });

  test('transfers keyboard focus when section buttons become disabled at book boundaries', async ({ page }) => {
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor.epub',
      mimeType: 'application/epub+zip',
      buffer: createTwoChapterEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    const prevButton = page.locator('#prev-section');
    const nextButton = page.locator('#next-section');

    await expect(prevButton).toBeDisabled();
    await expect(nextButton).toBeEnabled();

    // Activate Next section via keyboard to reach the last section
    await nextButton.focus();
    await expect(nextButton).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'Lanterns flickered along the stone steps above the quay.');
    await expect(nextButton).toBeDisabled();
    await expect(prevButton).toBeEnabled();
    await expect(prevButton).toBeFocused();

    // Activate Previous section via keyboard to return to the first section
    await page.keyboard.press('Enter');

    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');
    await expect(prevButton).toBeDisabled();
    await expect(nextButton).toBeEnabled();
    await expect(nextButton).toBeFocused();
  });

  test('retargets skip link to reader viewport in reader view and shows inset focus-visible outline on main#app', async ({
    page,
  }) => {
    await page.goto('/');

    const skipLink = page.locator('#skip-link');
    const main = page.locator('main#app');
    const viewport = page.locator('#reader-viewport');

    await expect(skipLink).toHaveAttribute('href', '#app');

    // Activating the skip link in library view focuses main#app with an inset focus-visible ring
    await page.keyboard.press('Tab');
    await expect(skipLink).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();
    const libraryMainFocus = await main.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        outlineStyle: style.outlineStyle,
        outlineOffset: parseFloat(style.outlineOffset) || 0,
      };
    });
    expect(libraryMainFocus.outlineStyle).toBe('solid');
    expect(libraryMainFocus.outlineOffset).toBeLessThan(0);

    // Forced-colors mode also shows the inset focus-visible outline on main#app
    await page.emulateMedia({ forcedColors: 'active' });
    const forcedColorsMainFocus = await main.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        outlineStyle: style.outlineStyle,
        outlineOffset: parseFloat(style.outlineOffset) || 0,
      };
    });
    expect(forcedColorsMainFocus.outlineStyle).toBe('solid');
    expect(forcedColorsMainFocus.outlineOffset).toBeLessThan(0);
    await page.emulateMedia({ forcedColors: 'none' });

    // Open an EPUB and verify skip link retargets to #reader-viewport
    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor.epub',
      mimeType: 'application/epub+zip',
      buffer: createTwoChapterEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');
    await expect(skipLink).toHaveAttribute('href', '#reader-viewport');

    // Pointer focus on main#app in reader view suppresses stray outline
    await main.click({ position: { x: 4, y: 4 } });
    await expect(main).toBeFocused();
    const readerMainOutline = await main.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(readerMainOutline).toBe('none');

    // Keyboard activation of the skip link in reader view jumps directly to #reader-viewport,
    // bypassing #back-to-library and the reader toolbar
    await page.mouse.click(0, 0);
    await page.keyboard.press('Tab');
    await expect(skipLink).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(viewport).toBeFocused();
    await expect(page.locator('#back-to-library')).not.toBeFocused();

    const viewportOutline = await viewport.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(viewportOutline).toBe('solid');

    // Returning to library resets the skip link target back to #app
    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
    await expect(skipLink).toHaveAttribute('href', '#app');
  });

  test('opens an EPUB via drag and drop, persists across reload in IndexedDB, reopens, and removes', async ({
    page,
  }) => {
    await page.goto('/');

    const epubBytes = Array.from(createTwoChapterEpub());
    await page.evaluate((bytes) => {
      const dropzone = document.querySelector('[data-testid="epub-dropzone"]');
      if (!dropzone) throw new Error('Dropzone not found');
      const file = new File([new Uint8Array(bytes)], 'lantern-harbor.epub', {
        type: 'application/epub+zip',
      });
      const dt = new DataTransfer();
      dt.items.add(file);
      dropzone.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dropzone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dropzone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, epubBytes);

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');
    await expect(page.getByRole('status')).toContainText('Opened "The Lantern Harbor" and saved to your library.');

    // Reload while reading restores the active book directly in the reader
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    // Return to library, reload, and verify persistence in IndexedDB
    await page.getByRole('button', { name: 'Back to library' }).click();
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
    await expect(page.locator('#book-list')).toContainText('The Lantern Harbor');
    await expect(page.locator('#book-list')).toContainText('Mira Solis');

    // Reopen saved book from IndexedDB
    await page.getByRole('button', { name: 'Read The Lantern Harbor' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    // Return to library and remove the book
    await page.getByRole('button', { name: 'Back to library' }).click();
    await page.getByRole('button', { name: 'Remove The Lantern Harbor' }).click();
    await expect(page.getByRole('status')).toContainText('Removed "The Lantern Harbor"');
    await expect(page.locator('#library-empty')).toBeVisible();

    // Verify removal persists across reload
    await page.reload();
    await expect(page.locator('#library-empty')).toBeVisible();
  });

  test('rejects SEC-03 and SEC-04 unsafe archives before extraction and announces accessible errors', async ({
    page,
  }) => {
    await page.goto('/');

    const invalidCases: ReadonlyArray<{ name: string; buffer: Buffer }> = [
      { name: 'path-traversal.epub', buffer: createPathTraversalEpub() },
      { name: 'zip-bomb.epub', buffer: createZipBombEpub() },
      { name: 'forged-size.epub', buffer: createForgedSizeEpub() },
      { name: 'corrupted-crc32.epub', buffer: createCorruptedCrc32Epub() },
      { name: 'header-mismatch.epub', buffer: createLocalHeaderMismatchEpub() },
      { name: 'container-traversal.epub', buffer: createContainerPathTraversalEpub() },
      { name: 'opf-traversal.epub', buffer: createOpfManifestTraversalEpub() },
    ];

    for (const invalid of invalidCases) {
      await page.locator('#epub-file-input').setInputFiles({
        name: invalid.name,
        mimeType: 'application/epub+zip',
        buffer: invalid.buffer,
      });

      const alert = page.getByRole('alert');
      await expect(alert, `Expected alert for ${invalid.name}`).toBeVisible();
      await expect(alert).toContainText(/Unsafe EPUB archive rejected/i);
      await expect(page.locator('#reader-view')).toBeHidden();
    }

    await expect(page.locator('#library-empty')).toBeVisible();
  });

  test('rejects oversized files (>100 MiB) fail-fast before reading bytes and announces an alert', async ({ page }) => {
    await page.goto('/');

    const arrayBufferCalled = await page.evaluate(() => {
      const dropzone = document.querySelector('[data-testid="epub-dropzone"]');
      if (!dropzone) throw new Error('Dropzone not found');
      const file = new File([new Uint8Array([1, 2, 3, 4])], 'oversized.epub', {
        type: 'application/epub+zip',
      });
      let called = false;
      Object.defineProperty(file, 'size', { value: 100 * 1024 * 1024 + 1 });
      Object.defineProperty(file, 'arrayBuffer', {
        value: () => {
          called = true;
          return Promise.resolve(new ArrayBuffer(0));
        },
      });
      const dt = new DataTransfer();
      dt.items.add(file);
      dropzone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return called;
    });

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/too large to open safely/i);
    expect(arrayBufferCalled).toBe(false);
    await expect(page.locator('#reader-view')).toBeHidden();
    await expect(page.locator('#library-empty')).toBeVisible();
  });

  test('deduplicates re-imported EPUBs by SHA-256 content hash even under a different file name', async ({ page }) => {
    await page.goto('/');

    const epubBuffer = createTwoChapterEpub('The Lantern Harbor');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-original.epub',
      mimeType: 'application/epub+zip',
      buffer: epubBuffer,
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.locator('#book-list .book-item')).toHaveCount(1);

    const readBooksFromIdb = async () =>
      page.evaluate(
        () =>
          new Promise<
            Array<{
              id: string;
              title: string;
              fileName: string;
              contentHash?: string;
              addedAt: number;
              lastOpenedAt: number;
            }>
          >((resolve, reject) => {
            const req = indexedDB.open('katha-library');
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
              const db = req.result;
              const tx = db.transaction('books', 'readonly');
              const getAll = tx.objectStore('books').getAll();
              getAll.onerror = () => reject(getAll.error);
              getAll.onsuccess = () => {
                const res = getAll.result;
                db.close();
                resolve(res);
              };
            };
          }),
      );

    const firstBooks = await readBooksFromIdb();
    expect(firstBooks).toHaveLength(1);
    const firstRecord = firstBooks[0]!;
    expect(firstRecord.contentHash).toMatch(/^[0-9a-f]{64}$/);

    // Re-import the exact same bytes under a different file name
    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-renamed-copy.epub',
      mimeType: 'application/epub+zip',
      buffer: epubBuffer,
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.locator('#book-list .book-item')).toHaveCount(1);

    const secondBooks = await readBooksFromIdb();
    expect(secondBooks).toHaveLength(1);
    const secondRecord = secondBooks[0]!;
    expect(secondRecord.id).toBe(firstRecord.id);
    expect(secondRecord.contentHash).toBe(firstRecord.contentHash);
    expect(secondRecord.addedAt).toBe(firstRecord.addedAt);
    expect(secondRecord.lastOpenedAt).toBeGreaterThanOrEqual(firstRecord.lastOpenedAt);
    expect(secondRecord.fileName).toBe('lantern-renamed-copy.epub');
  });

  test('clamps hostile multi-megabyte OPF metadata and oversized file names without UI degradation', async ({
    page,
  }) => {
    await page.goto('/');

    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    // Multi-megabyte dc:title (~1.5 MiB) and 150 oversized dc:creator entries.
    // Stored uncompressed (STORE) so the archive stays within SEC-03's 100:1 compression ratio limit.
    const hugeTitle = `HostileTitle_${'A'.repeat(1_500_000)}`;
    const creatorsXml = Array.from(
      { length: 150 },
      (_, i) => `<dc:creator>Creator${i}_${'B'.repeat(300)}</dc:creator>`,
    ).join('\n    ');

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:99999999-2222-4333-8444-555555555555</dc:identifier>
    <dc:title>${hugeTitle}</dc:title>
    ${creatorsXml}
    <dc:language>en-${'x'.repeat(100)}</dc:language>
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
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1</h1>
    <p>Safe readable content inside an EPUB with hostile metadata.</p>
  </body>
</html>`;

    const hostileEpub = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_STORE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    ]);

    const hugeFileName = `${'F'.repeat(400)}.epub`;
    await page.locator('#epub-file-input').setInputFiles({
      name: hugeFileName,
      mimeType: 'application/epub+zip',
      buffer: hostileEpub,
    });

    await waitForChapterFrameWithText(page, 'Safe readable content inside an EPUB with hostile metadata.');

    // Return to library and verify clamped rendering and IndexedDB persistence
    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.locator('#book-list .book-item')).toHaveCount(1);

    const renderedTitle = await page.locator('#book-list .book-title').textContent();
    expect(renderedTitle).not.toBeNull();
    expect(renderedTitle!.startsWith('HostileTitle_')).toBe(true);
    expect(renderedTitle!.length).toBeLessThanOrEqual(256);

    const readAriaLabel = await page.locator('#book-list button[data-action="read"]').getAttribute('aria-label');
    expect(readAriaLabel).toBe(`Read ${renderedTitle}`);

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

    const storedBooks = await page.evaluate(
      () =>
        new Promise<
          Array<{
            title: string;
            authors: string[];
            language?: string;
            fileName: string;
          }>
        >((resolve, reject) => {
          const req = indexedDB.open('katha-library');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('books', 'readonly');
            const getAll = tx.objectStore('books').getAll();
            getAll.onerror = () => reject(getAll.error);
            getAll.onsuccess = () => {
              const res = getAll.result;
              db.close();
              resolve(res);
            };
          };
        }),
    );

    expect(storedBooks).toHaveLength(1);
    const stored = storedBooks[0]!;
    expect(stored.title.length).toBeLessThanOrEqual(256);
    expect(stored.authors.length).toBeLessThanOrEqual(10);
    for (const author of stored.authors) {
      expect(author.length).toBeLessThanOrEqual(128);
    }
    expect((stored.language ?? '').length).toBeLessThanOrEqual(32);
    expect(stored.fileName.length).toBeLessThanOrEqual(255);
  });

  test('moves focus to the next book on removal, supports inline Undo, and focuses Open EPUB when empty', async ({
    page,
  }) => {
    await page.goto('/');

    const titles = ['First Harbor Book', 'Second Harbor Book', 'Third Harbor Book'] as const;
    for (let i = 0; i < titles.length; i++) {
      const title = titles[i]!;
      await page.locator('#epub-file-input').setInputFiles({
        name: `book-${i + 1}.epub`,
        mimeType: 'application/epub+zip',
        buffer: createTwoChapterEpub(title),
      });
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');
      await page.getByRole('button', { name: 'Back to library' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
    }

    // Books are sorted newest-opened first: [Third, Second, First]
    // Removing the middle book ("Second Harbor Book") should move focus to the next book ("First Harbor Book")
    await page.getByRole('button', { name: 'Remove Second Harbor Book' }).click();
    await expect(page.getByRole('status')).toContainText('Removed "Second Harbor Book"');
    await expect(page.getByRole('button', { name: 'Read First Harbor Book' })).toBeFocused();

    const undoButton = page.locator('#undo-remove-button');
    await expect(undoButton).toBeVisible();
    await expect(undoButton).toHaveAccessibleName('Undo removing Second Harbor Book');

    // Clicking Undo restores the removed book, focuses its Read button, and hides Undo
    await undoButton.click();
    await expect(page.getByRole('status')).toContainText('Restored "Second Harbor Book"');
    await expect(undoButton).toBeHidden();
    await expect(page.locator('#book-list')).toContainText('Second Harbor Book');
    await expect(page.getByRole('button', { name: 'Read Second Harbor Book' })).toBeFocused();

    // Now order is [Second, Third, First]; removing the last book ("First Harbor Book") focuses previous ("Third Harbor Book")
    await page.getByRole('button', { name: 'Remove First Harbor Book' }).click();
    await expect(page.getByRole('button', { name: 'Read Third Harbor Book' })).toBeFocused();
    await expect(undoButton).toBeVisible();
    await expect(undoButton).toHaveAccessibleName('Undo removing First Harbor Book');

    // Removing the next last book ("Third Harbor Book") focuses "Second Harbor Book"
    await page.getByRole('button', { name: 'Remove Third Harbor Book' }).click();
    await expect(page.getByRole('button', { name: 'Read Second Harbor Book' })).toBeFocused();

    // Removing the final remaining book ("Second Harbor Book") focuses #open-epub-button
    await page.getByRole('button', { name: 'Remove Second Harbor Book' }).click();
    await expect(page.locator('#library-empty')).toBeVisible();
    await expect(page.locator('#open-epub-button')).toBeFocused();
  });

  test('shows plain-language guidance for non-EPUB text files without ZIP parser jargon', async ({ page }) => {
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Hello world', 'utf-8'),
    });

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/valid, DRM-free \.epub file/i);
    await expect(alert).not.toContainText(/End of Central Directory/i);
    await expect(page.locator('#reader-view')).toBeHidden();
    await expect(page.locator('#undo-remove-button')).toBeHidden();
  });

  test('exposes a descriptive accessible name on the chapter iframe that updates across sections', async ({
    page,
  }) => {
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor.epub',
      mimeType: 'application/epub+zip',
      buffer: createTwoChapterEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    const cdp = await page.context().newCDPSession(page);
    try {
      const getIframeNames = async (): Promise<string[]> => {
        const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as {
          nodes: Array<{
            ignored?: boolean;
            role?: { value?: string };
            name?: { value?: string };
          }>;
        };
        return nodes
          .filter((node) => !node.ignored && node.role?.value === 'Iframe')
          .map((node) => (node.name?.value ?? '').trim());
      };

      const chapter1Names = await getIframeNames();
      expect(chapter1Names.length, 'Expected at least one Iframe node in the accessibility tree').toBeGreaterThan(0);
      for (const name of chapter1Names) {
        expect(name.length, 'Expected every Iframe node to have a non-empty accessible name').toBeGreaterThan(0);
      }
      expect(chapter1Names).toContain('Chapter 1: Fog at the Pier');

      await page.getByRole('button', { name: 'Next section' }).click();
      await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
      await waitForChapterFrameWithText(page, 'Lanterns flickered along the stone steps above the quay.');

      await expect
        .poll(async () => getIframeNames(), {
          timeout: 5_000,
          message: 'Expected chapter iframe accessible name to update to Chapter 2',
        })
        .toContain('Chapter 2: The Bell Tower');

      const chapter2Names = await getIframeNames();
      expect(chapter2Names.length).toBeGreaterThan(0);
      for (const name of chapter2Names) {
        expect(name.length, 'Expected every Iframe node to remain named after navigation').toBeGreaterThan(0);
      }
      expect(chapter2Names).not.toEqual(chapter1Names);
    } finally {
      await cdp.detach();
    }
  });

  test('keeps reader viewport within main and reading chrome compact on small viewports with a long wrapping title', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const longTitle = 'The Extraordinary Chronicles of the Lantern Harbor Watchtower and Its Forgotten Keepers';
    const epubBuffer = createTwoChapterEpub(longTitle);
    const viewports = [
      { name: '640x360', width: 640, height: 360 },
      { name: '360x640', width: 360, height: 640 },
    ] as const;

    for (const vp of viewports) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: vp.width, height: vp.height },
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await page.goto('/');

        await page.locator('#epub-file-input').setInputFiles({
          name: 'long-title.epub',
          mimeType: 'application/epub+zip',
          buffer: epubBuffer,
        });

        await expect(page.getByRole('heading', { level: 1, name: longTitle })).toBeVisible();
        await expect(page.getByRole('status')).toContainText(`Opened "${longTitle}"`);
        await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

        const metrics = await page.evaluate(() => {
          const mainEl = document.querySelector('main.is-reading');
          const viewportEl = document.getElementById('reader-viewport');
          if (!mainEl || !viewportEl) {
            throw new Error('Expected main.is-reading and #reader-viewport to be present');
          }
          const mainRect = mainEl.getBoundingClientRect();
          const viewportRect = viewportEl.getBoundingClientRect();
          const toolbarControlHeights = Array.from(
            document.querySelectorAll<HTMLElement>(
              '.reader-toolbar .button, .reader-toolbar .select-control, .reader-footer .button',
            ),
          )
            .filter((el) => !el.hidden && !el.closest('[hidden]'))
            .map((el) => el.getBoundingClientRect().height);

          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            mainBottom: mainRect.bottom,
            viewportTop: viewportRect.top,
            viewportBottom: viewportRect.bottom,
            chromeRatio: viewportRect.top / window.innerHeight,
            minControlHeight: Math.min(...toolbarControlHeights),
          };
        });

        expect(
          metrics.scrollWidth,
          `expected zero horizontal overflow at ${vp.name} (scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth})`,
        ).toBeLessThanOrEqual(metrics.innerWidth);
        expect(
          metrics.viewportBottom,
          `expected .reader-viewport bottom (${metrics.viewportBottom}) within main.is-reading bottom (${metrics.mainBottom}) at ${vp.name}`,
        ).toBeLessThanOrEqual(metrics.mainBottom + 1);
        expect(
          metrics.chromeRatio,
          `expected reading chrome height (${metrics.viewportTop}px / ${metrics.innerHeight}px = ${(metrics.chromeRatio * 100).toFixed(1)}%) below 40% at ${vp.name}`,
        ).toBeLessThan(0.4);
        expect(
          metrics.minControlHeight,
          `expected toolbar controls to preserve >= 44px touch target at ${vp.name}`,
        ).toBeGreaterThanOrEqual(44);

        // Returning to library restores the visible status banner
        await page.getByRole('button', { name: 'Back to library' }).click();
        await expect(page.getByRole('status')).toBeVisible();
        await expect(page.getByRole('status')).toContainText('Returned to library.');

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  for (const mode of A11Y_MODES) {
    test(`library and reader screens are accessible in ${mode.name}`, async ({ browser }, testInfo) => {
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
          name: 'lantern-harbor.epub',
          mimeType: 'application/epub+zip',
          buffer: createTwoChapterEpub(),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
        await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

        // Check reader screen accessibility (verify focus moved into the reader viewport first,
        // then reset sequential focus starting point to the top of the document for full Tab traversal)
        await expect(page.locator('#reader-viewport')).toBeFocused();
        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, { ...mode, name: `${mode.name} (reader)` });

        // Return to library, verify focus management, then reload to check full Tab traversal on library with saved book
        await page.getByRole('button', { name: 'Back to library' }).click();
        await expect(page.locator('#book-list')).toContainText('The Lantern Harbor');
        await expect(page.getByRole('button', { name: 'Read The Lantern Harbor' })).toBeFocused();
        await page.reload();
        await expect(page.locator('#book-list')).toContainText('The Lantern Harbor');
        await checkAccessibility(page, testInfo, { ...mode, name: `${mode.name} (library with book)` });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }
});
