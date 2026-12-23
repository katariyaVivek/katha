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

function createTwoChapterEpub(): Buffer {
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

    // Reload and verify persistence in IndexedDB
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

        // Check reader screen accessibility (verify focus moved into main landmark first)
        await expect(page.locator('main#app')).toBeFocused();
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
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
