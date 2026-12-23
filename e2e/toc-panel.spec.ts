import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';

function createNestedEpub3WithFragments(): Buffer {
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
        <li>
          <span>Part I: The Coast</span>
          <ol>
            <li>
              <a href="chapter1.xhtml">Chapter 1: Fog at the Pier</a>
              <ol>
                <li><a href="chapter1.xhtml#lighthouse">1.1 The Lighthouse</a></li>
              </ol>
            </li>
            <li>
              <a href="chapter2.xhtml">Chapter 2: The Bell Tower</a>
              <ol>
                <li><a href="chapter2.xhtml#night-watch">2.1 Night Watch</a></li>
              </ol>
            </li>
          </ol>
        </li>
      </ol>
    </nav>
  </body>
</html>`;

  const filler = Array.from(
    { length: 24 },
    (_, i) => `<p>Harbor log entry ${i + 1}: the tide rolled gently beneath the wooden pilings while gulls circled overhead.</p>`,
  ).join('\n');

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Fog at the Pier</h1>
    <p>The harbor bells rang softly across the water at dusk.</p>
    <p><a id="ch1-note-link" href="#lighthouse">Jump to lighthouse</a></p>
    ${filler}
    <h2 id="lighthouse">1.1 The Lighthouse</h2>
    <p>At the end of the breakwater, the brass lamp turned in steady intervals.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: The Bell Tower</h1>
    <p>Lanterns flickered along the stone steps above the quay.</p>
    ${filler}
    <h2 id="night-watch">2.1 Night Watch</h2>
    <p>From the highest arch, the watchman counted every vessel entering the bay.</p>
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

function createEpub2NcxFixture(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:44444444-5555-4666-8777-888888888888</dc:identifier>
    <dc:title>Chronicles of the Quay</dc:title>
    <dc:creator>A. Mercer</dc:creator>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="s1" href="part1.xhtml" media-type="application/xhtml+xml"/>
    <item id="s2" href="part2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="s1"/>
    <itemref idref="s2"/>
  </spine>
</package>`;

  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:44444444-5555-4666-8777-888888888888"/>
  </head>
  <docTitle><text>Chronicles of the Quay</text></docTitle>
  <navMap>
    <navPoint id="np-1" playOrder="1">
      <navLabel><text>Book One: Arrival</text></navLabel>
      <content src="part1.xhtml"/>
      <navPoint id="np-1-1" playOrder="2">
        <navLabel><text>Dockside Notes</text></navLabel>
        <content src="part1.xhtml#dockside"/>
      </navPoint>
    </navPoint>
    <navPoint id="np-2" playOrder="3">
      <navLabel><text>Book Two: Departure</text></navLabel>
      <content src="part2.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`;

  const p1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Book One</title></head>
  <body>
    <h1>Book One: Arrival</h1>
    <p>First morning at the old quay.</p>
    <h2 id="dockside">Dockside Notes</h2>
    <p>Cargo crates stacked neatly beside the crane.</p>
  </body>
</html>`;

  const p2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Book Two</title></head>
  <body>
    <h1>Book Two: Departure</h1>
    <p>Sails filled with the autumn wind.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/toc.ncx', data: tocNcx, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/part1.xhtml', data: p1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/part2.xhtml', data: p2, method: ZIP_METHOD_DEFLATE },
  ]);
}

function createNoTocEpubFixture(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:55555555-6666-4777-8888-999999999999</dc:identifier>
    <dc:title>Untitled Notebook</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="s1" href="sec1.xhtml" media-type="application/xhtml+xml"/>
    <item id="s2" href="sec2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="s1"/>
    <itemref idref="s2"/>
  </spine>
</package>`;

  const s1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>First Entry</title></head>
  <body><p>First spine section without a table of contents.</p></body>
</html>`;

  const s2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Second Entry</title></head>
  <body><p>Second spine section without a table of contents.</p></body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/sec1.xhtml', data: s1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/sec2.xhtml', data: s2, method: ZIP_METHOD_DEFLATE },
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

test.describe('table of contents disclosure panel', () => {
  test('renders nested EPUB 3 TOC, jumps to chapter and #fragment anchors, syncs aria-current, and manages focus', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor-toc.epub',
      mimeType: 'application/epub+zip',
      buffer: createNestedEpub3WithFragments(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    const tocToggle = page.getByRole('button', { name: 'Table of contents' });
    await expect(tocToggle).toBeVisible();
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(tocToggle).toHaveAttribute('aria-controls', 'toc-panel');

    const tocNav = page.getByRole('navigation', { name: 'Table of contents' });
    await expect(tocNav).toBeHidden();

    // Open TOC panel
    await tocToggle.click();
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(tocNav).toBeVisible();

    // Semantic nested <ol> structure with non-link group label and <button> items
    await expect(tocNav.locator('ol ol ol button')).toHaveCount(2);
    await expect(tocNav).toContainText('Part I: The Coast');

    const ch1Btn = tocNav.getByRole('button', { name: 'Chapter 1: Fog at the Pier' });
    const sub1Btn = tocNav.getByRole('button', { name: '1.1 The Lighthouse' });
    const ch2Btn = tocNav.getByRole('button', { name: 'Chapter 2: The Bell Tower' });
    const sub2Btn = tocNav.getByRole('button', { name: '2.1 Night Watch' });

    await expect(ch1Btn).toHaveAttribute('aria-current', 'location');
    await expect(ch2Btn).not.toHaveAttribute('aria-current', 'location');

    // Jump to nested #fragment anchor in Chapter 2
    await sub2Btn.click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'From the highest arch, the watchman counted every vessel entering the bay.');
    await expect(sub2Btn).toHaveAttribute('aria-current', 'location');
    await expect(ch1Btn).not.toHaveAttribute('aria-current', 'location');

    // Focus moves to the reading viewport and status announces the jump
    await expect(page.locator('#reader-viewport')).toBeFocused();
    await expect(page.getByRole('status')).toContainText('Moved to "2.1 Night Watch"');

    // On desktop viewport, TOC panel remains open beside the book
    await expect(tocNav).toBeVisible();

    // Verify aria-current stays synchronized when navigating via Previous section button
    await page.getByRole('button', { name: 'Previous section' }).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');
    await expect(ch1Btn).toHaveAttribute('aria-current', 'location');
    await expect(sub2Btn).not.toHaveAttribute('aria-current', 'location');

    // Jump to same-section #fragment anchor in Chapter 1
    await sub1Btn.click();
    await expect(sub1Btn).toHaveAttribute('aria-current', 'location');
    await expect(page.locator('#reader-viewport')).toBeFocused();
    await expect(page.getByRole('status')).toContainText('Moved to "1.1 The Lighthouse"');
  });

  test('supports keyboard-only operation with Enter/Space toggle, Tab navigation, and Escape focus return', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor-kbd.epub',
      mimeType: 'application/epub+zip',
      buffer: createNestedEpub3WithFragments(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    const tocToggle = page.getByRole('button', { name: 'Table of contents' });
    const tocNav = page.getByRole('navigation', { name: 'Table of contents' });

    // Focus toggle button and open via Enter
    await tocToggle.focus();
    await expect(tocToggle).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(tocNav).toBeVisible();

    // Tab forward until focus enters a TOC button
    let reachedTocButton = false;
    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.press('Tab');
      const inToc = await page.evaluate(() => {
        const panel = document.getElementById('toc-panel');
        return Boolean(panel && document.activeElement && panel.contains(document.activeElement));
      });
      if (inToc) {
        reachedTocButton = true;
        break;
      }
    }
    expect(reachedTocButton, 'Expected Tab to move focus into the TOC panel').toBe(true);

    // Press Escape to dismiss panel and return focus to Table of contents toggle button
    await page.keyboard.press('Escape');
    await expect(tocNav).toBeHidden();
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(tocToggle).toBeFocused();

    // Open again via Space, focus a link inside the chapter iframe, and dismiss via Escape
    await page.keyboard.press('Space');
    await expect(tocNav).toBeVisible();
    const ch1Frame = await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');
    const iframeLink = ch1Frame.locator('#ch1-note-link');
    await iframeLink.focus();
    await expect(iframeLink).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(tocNav).toBeHidden();
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(tocToggle).toBeFocused();

    // Open again via Space and activate an entry via Enter
    await page.keyboard.press('Space');
    await expect(tocNav).toBeVisible();
    const ch2Btn = tocNav.getByRole('button', { name: 'Chapter 2: The Bell Tower' });
    await ch2Btn.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await expect(page.locator('#reader-viewport')).toBeFocused();
  });

  test('renders EPUB 2 NCX hierarchy and falls back to linear spine sections when TOC is absent', async ({ page }) => {
    await page.goto('/');

    // 1. EPUB 2 NCX fixture
    await page.locator('#epub-file-input').setInputFiles({
      name: 'chronicles-ncx.epub',
      mimeType: 'application/epub+zip',
      buffer: createEpub2NcxFixture(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Chronicles of the Quay' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First morning at the old quay.');

    await page.getByRole('button', { name: 'Table of contents' }).click();
    const tocNav = page.getByRole('navigation', { name: 'Table of contents' });
    await expect(tocNav).toBeVisible();
    await expect(tocNav.getByRole('button', { name: 'Book One: Arrival' })).toHaveAttribute('aria-current', 'location');
    await expect(tocNav.locator('ol ol button', { hasText: 'Dockside Notes' })).toBeVisible();

    await tocNav.getByRole('button', { name: 'Book Two: Departure' }).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'Sails filled with the autumn wind.');
    await expect(tocNav.getByRole('button', { name: 'Book Two: Departure' })).toHaveAttribute(
      'aria-current',
      'location',
    );

    // 2. Return to library and open EPUB with no TOC at all
    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();

    await page.locator('#epub-file-input').setInputFiles({
      name: 'no-toc.epub',
      mimeType: 'application/epub+zip',
      buffer: createNoTocEpubFixture(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Untitled Notebook' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First spine section without a table of contents.');

    await page.getByRole('button', { name: 'Table of contents' }).click();
    await expect(tocNav).toBeVisible();
    await expect(tocNav.getByRole('button', { name: 'Section 1' })).toHaveAttribute('aria-current', 'location');
    await expect(tocNav.getByRole('button', { name: 'Section 2' })).toBeVisible();

    await tocNav.getByRole('button', { name: 'Section 2' }).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'Second spine section without a table of contents.');
  });

  test('closes the TOC panel after selecting an entry on narrow viewports', async ({ browser }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 375, height: 667 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'lantern-harbor-mobile.epub',
        mimeType: 'application/epub+zip',
        buffer: createNestedEpub3WithFragments(),
      });

      await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

      const tocToggle = page.getByRole('button', { name: 'Table of contents' });
      const tocNav = page.getByRole('navigation', { name: 'Table of contents' });

      await tocToggle.click();
      await expect(tocNav).toBeVisible();

      await tocNav.getByRole('button', { name: 'Chapter 2: The Bell Tower' }).click();
      await expect(tocNav).toBeHidden();
      await expect(tocToggle).toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
      await expect(page.locator('#reader-viewport')).toBeFocused();

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  for (const mode of A11Y_MODES) {
    test(`TOC disclosure panel is accessible in ${mode.name}`, async ({ browser }, testInfo) => {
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
          buffer: createNestedEpub3WithFragments(),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
        await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

        // Open TOC panel, reset sequential focus start to top of document, and run full a11y suite
        await page.getByRole('button', { name: 'Table of contents' }).click();
        await expect(page.getByRole('navigation', { name: 'Table of contents' })).toBeVisible();

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, { ...mode, name: `${mode.name} (reader with TOC open)` });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }
});
