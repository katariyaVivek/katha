import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';
import { openMoreMenu, selectReadingLayout } from './toolbar-helpers';

function createReflowableMultiPageEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:22222222-3333-4444-8555-666666666666</dc:identifier>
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

function createFixedLayoutEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-8888-4999-8aaa-bbbbbbbbbbbb</dc:identifier>
    <dc:title>Atlas of Lanterns</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="p1" href="page1.xhtml" media-type="application/xhtml+xml"/>
    <item id="p2" href="page2.xhtml" media-type="application/xhtml+xml"/>
    <item id="p3" href="page3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="p1"/>
    <itemref idref="p2"/>
    <itemref idref="p3"/>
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
    { name: 'OEBPS/page3.xhtml', data: makePage(3, 'Third fixed-layout plate.'), method: ZIP_METHOD_DEFLATE },
  ]);
}

function createFixedLayoutContrastEpub(): Buffer {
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
    <dc:title>Contrast Atlas</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="p1" href="page1.xhtml" media-type="application/xhtml+xml"/>
    <item id="p2" href="page2.xhtml" media-type="application/xhtml+xml"/>
    <item id="dark-css" href="dark-plate.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="p1"/>
    <itemref idref="p2"/>
  </spine>
</package>`;

  const page1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Daylight Plate</title>
    <meta name="viewport" content="width=600, height=800"/>
  </head>
  <body>
    <h1>Daylight Plate</h1>
    <p>Unstyled fixed-layout plate.</p>
    <p><a href="page2.xhtml">Jump to night plate</a></p>
  </body>
</html>`;

  const darkCss = `html {
  background-color: #10141c;
  color: #f4f6fa;
}
a {
  color: #9cc2ff;
}
`;

  const page2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Night Plate</title>
    <meta name="viewport" content="width=600, height=800"/>
    <link rel="stylesheet" href="dark-plate.css"/>
  </head>
  <body>
    <h1>Night Plate</h1>
    <p>Author-styled night plate.</p>
    <p><a href="page1.xhtml">Return to daylight plate</a></p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page1.xhtml', data: page1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page2.xhtml', data: page2, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/dark-plate.css', data: darkCss, method: ZIP_METHOD_DEFLATE },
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

test.describe('reading mode select and adaptive page navigation', () => {
  test('switches live between scrolled and paginated via keyboard without reloading chapter blob iframe and persists across reload', async ({
    page,
  }) => {
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableMultiPageEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    const initialFrame = await waitForChapterFrameWithText(
      page,
      'The harbor bells rang softly across the water at dusk.',
    );
    const initialFrameUrl = initialFrame.url();

    // Verify More menu Layout radio group and footer navigation in accessibility tree
    const footer = page.getByRole('navigation', { name: 'Reading navigation' });
    const footerSnapshot = await footer.ariaSnapshot();
    expect(footerSnapshot).toContain('button "Previous section"');
    expect(footerSnapshot).toContain('button "Next section"');

    const moreButton = page.locator('#more-menu-button');
    await moreButton.focus();
    await expect(moreButton).toBeFocused();
    await page.keyboard.press('ArrowDown');

    const moreMenu = page.locator('#reader-more-menu');
    await expect(moreMenu).toBeVisible();
    const menuSnapshot = await moreMenu.ariaSnapshot();
    expect(menuSnapshot).toContain('menuitemradio "Scrolled" [checked]');
    expect(menuSnapshot).toContain('menuitemradio "Paginated"');

    await expect(page.locator('#layout-scrolled')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#layout-paginated')).toHaveAttribute('aria-checked', 'false');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'scrolled');
    await expect(page.locator('foliate-paginator')).not.toHaveAttribute('animated', /.*/);

    // Operate the menu via keyboard (ArrowDown to Paginated + Enter)
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#layout-paginated')).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(moreMenu).toBeHidden();
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');
    await expect(page.getByRole('status')).toHaveText('Switched to paginated mode.');

    // Verify the chapter blob: iframe was NOT reloaded on live mode switch
    const afterSwitchFrame = await waitForChapterFrameWithText(
      page,
      'The harbor bells rang softly across the water at dusk.',
    );
    expect(afterSwitchFrame.url()).toBe(initialFrameUrl);

    // Navigation buttons adapt to Previous page / Next page
    const prevPageBtn = page.getByRole('button', { name: 'Previous page' });
    const nextPageBtn = page.getByRole('button', { name: 'Next page' });
    await expect(prevPageBtn).toBeVisible();
    await expect(nextPageBtn).toBeVisible();

    // Turn page forward via button click across section boundary
    await nextPageBtn.click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'Lanterns flickered along the stone steps above the quay.');

    // Allow foliate-paginator's post-turn lock (100ms) to release before pressing ArrowLeft
    await page.waitForTimeout(150);

    // Turn page backward via keyboard ArrowLeft when focus is on main (not a form control)
    await page.locator('main#app').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    await page.waitForTimeout(150);

    // Turn page forward via ArrowRight
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'Lanterns flickered along the stone steps above the quay.');

    // Reload browser -> should auto-reopen the active book in Paginated mode at Section 2 of 2
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await openMoreMenu(page);
    await expect(page.locator('#layout-paginated')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#layout-scrolled')).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');
    await expect(page.getByRole('button', { name: 'Next page' })).toBeVisible();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
  });

  test('keeps fixed-layout EPUB playable, disables Layout controls with status note, and turns spreads', async ({
    page,
  }) => {
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'atlas-of-lanterns.epub',
      mimeType: 'application/epub+zip',
      buffer: createFixedLayoutEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
    await expect(page.locator('foliate-fxl')).toBeVisible();
    await openMoreMenu(page);
    await expect(page.locator('#layout-scrolled')).toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator('#layout-paginated')).toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator('#layout-paginated')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('status')).toContainText('Fixed-layout book: layout switching is unavailable.');
    await waitForChapterFrameWithText(page, 'First fixed-layout plate.');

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

      const spread1Names = await getIframeNames();
      expect(spread1Names.length, 'Expected at least one fixed-layout Iframe node in the accessibility tree').toBeGreaterThan(0);
      for (const name of spread1Names) {
        expect(name.length, 'Expected every fixed-layout Iframe node to have a non-empty accessible name').toBeGreaterThan(0);
      }
      expect(spread1Names).toContain('Plate 1');

      await page.getByRole('button', { name: 'Next page' }).click();
      await waitForChapterFrameWithText(page, 'Second fixed-layout plate.');

      await expect
        .poll(async () => getIframeNames(), {
          timeout: 5_000,
          message: 'Expected fixed-layout iframe accessible name to update after turning to the next spread',
        })
        .toContain('Plate 3');

      const spread2Names = await getIframeNames();
      expect(spread2Names.length).toBeGreaterThan(0);
      for (const name of spread2Names) {
        expect(name.length, 'Expected every fixed-layout Iframe node to remain named after turning forward').toBeGreaterThan(0);
      }
      expect(spread2Names).not.toEqual(spread1Names);

      await page.getByRole('button', { name: 'Previous page' }).click();
      await waitForChapterFrameWithText(page, 'First fixed-layout plate.');

      await expect
        .poll(async () => getIframeNames(), {
          timeout: 5_000,
          message: 'Expected fixed-layout iframe accessible name to return to Plate 1 after turning back',
        })
        .toContain('Plate 1');

      const returnedNames = await getIframeNames();
      expect(returnedNames.length).toBeGreaterThan(0);
      for (const name of returnedNames) {
        expect(name.length, 'Expected every fixed-layout Iframe node to remain named after turning back').toBeGreaterThan(0);
      }
    } finally {
      await cdp.detach();
    }

    // Verify ArrowRight, ArrowLeft, and Escape work when focus is inside a fixed-layout chapter iframe
    const plate1Frame = await waitForChapterFrameWithText(page, 'First fixed-layout plate.');
    const plate1Link = plate1Frame.locator('#plate-1-link');
    await plate1Link.focus();
    await expect(plate1Link).toBeFocused();
    await page.keyboard.press('ArrowRight');
    const plate2Frame = await waitForChapterFrameWithText(page, 'Second fixed-layout plate.');

    const plate2Link = plate2Frame.locator('#plate-2-link');
    await plate2Link.focus();
    await expect(plate2Link).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    const returnedPlate1Frame = await waitForChapterFrameWithText(page, 'First fixed-layout plate.');

    const tocToggle = page.getByRole('button', { name: 'Table of contents' });
    const tocNav = page.getByRole('navigation', { name: 'Table of contents' });
    await tocToggle.click();
    await expect(tocNav).toBeVisible();

    const returnedPlate1Link = returnedPlate1Frame.locator('#plate-1-link');
    await returnedPlate1Link.focus();
    await expect(returnedPlate1Link).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(tocNav).toBeHidden();
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(tocToggle).toBeFocused();
  });

  test('forwards ArrowRight, ArrowLeft, PageDown, PageUp, and Escape when focus is inside a paginated chapter iframe', async ({
    page,
  }) => {
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor-iframe-keys.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableMultiPageEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    // Switch to paginated mode
    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');

    // Focus an in-chapter link inside the chapter 1 iframe and press ArrowRight
    let ch1Frame = await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');
    await ch1Frame.locator('#ch1-link').focus();
    await expect(ch1Frame.locator('#ch1-link')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    let ch2Frame = await waitForChapterFrameWithText(page, 'Lanterns flickered along the stone steps above the quay.');

    // Allow foliate-paginator's post-turn lock (100ms) to release
    await page.waitForTimeout(150);

    // Focus an in-chapter link inside the chapter 2 iframe and press ArrowLeft
    await ch2Frame.locator('#ch2-link').focus();
    await expect(ch2Frame.locator('#ch2-link')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    ch1Frame = await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    await page.waitForTimeout(150);

    // Focus the chapter 1 link and press PageDown
    await ch1Frame.locator('#ch1-link').focus();
    await expect(ch1Frame.locator('#ch1-link')).toBeFocused();
    await page.keyboard.press('PageDown');
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    ch2Frame = await waitForChapterFrameWithText(page, 'Lanterns flickered along the stone steps above the quay.');

    await page.waitForTimeout(150);

    // Focus the chapter 2 link and press PageUp
    await ch2Frame.locator('#ch2-link').focus();
    await expect(ch2Frame.locator('#ch2-link')).toBeFocused();
    await page.keyboard.press('PageUp');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    ch1Frame = await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

    // Open TOC panel, focus chapter 1 iframe link, and dismiss TOC with Escape
    const tocToggle = page.getByRole('button', { name: 'Table of contents' });
    const tocNav = page.getByRole('navigation', { name: 'Table of contents' });
    await tocToggle.click();
    await expect(tocNav).toBeVisible();

    await ch1Frame.locator('#ch1-link').focus();
    await expect(ch1Frame.locator('#ch1-link')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(tocNav).toBeHidden();
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(tocToggle).toBeFocused();
  });

  test('passes accessibility, instant page turns, and viewport bounds at 200% zoom and prefers-reduced-motion: reduce', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const zoomMode = A11Y_MODES.find((m) => m.name === '200% zoom')!;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: zoomMode.viewport,
      colorScheme: zoomMode.colorScheme,
      forcedColors: zoomMode.forcedColors,
      reducedMotion: 'reduce',
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');

      await page.locator('#epub-file-input').setInputFiles({
        name: 'lantern-harbor.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableMultiPageEpub(),
      });

      await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

      // Switch to paginated mode
      await selectReadingLayout(page, 'paginated');
      await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');
      await expect(page.locator('foliate-paginator')).not.toHaveAttribute('animated', /.*/);

      // Verify instant page turns under prefers-reduced-motion: reduce (at 640x360 chapters may span multiple pages)
      const nextPageBtn = page.getByRole('button', { name: 'Next page' });
      for (let i = 0; i < 6; i += 1) {
        if (
          (await page.locator('#section-indicator').textContent()) === 'Section 2 of 2' &&
          (await nextPageBtn.isDisabled())
        ) {
          break;
        }
        await nextPageBtn.click();
        await page.waitForTimeout(150);
      }
      await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
      await expect(nextPageBtn).toBeDisabled();
      await waitForChapterFrameWithText(page, 'Lanterns flickered along the stone steps above the quay.');

      // Reset sequential focus starting point to the top of the document, then check full accessibility
      // (landmarks, zero overflow, Tab traversal across all toolbar controls within 640x360 bounds, zero axe violations)
      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        ...zoomMode,
        reducedMotion: 'reduce',
        name: '200% zoom + reduced motion (paginated reader)',
      });

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('disables paginated boundary buttons with focus transfer and announces intra-chapter page turns', async ({
    page,
  }) => {
    const longParagraphs = Array.from(
      { length: 28 },
      (_, idx) =>
        `<p>Paragraph ${idx + 1}: The harbor bells rang softly across the water at dusk while lanterns flickered along the wet stone steps above the quay, guiding every skiff home through the silver mist.</p>`,
    ).join('\n    ');

    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:99999999-3333-4444-8555-666666666666</dc:identifier>
    <dc:title>Long Harbor Chronicle</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;

    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Long Crossing</h1>
    ${longParagraphs}
  </body>
</html>`;

    const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: Harbor Dawn</h1>
    <p>Morning light settled quietly over the empty pier.</p>
  </body>
</html>`;

    const longBookBuffer = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
    ]);

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'long-harbor.epub',
      mimeType: 'application/epub+zip',
      buffer: longBookBuffer,
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Long Harbor Chronicle' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Paragraph 1:');

    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');
    await expect(page.getByRole('status')).toHaveText('Switched to paginated mode.');

    const prevPageBtn = page.getByRole('button', { name: 'Previous page' });
    const nextPageBtn = page.getByRole('button', { name: 'Next page' });

    // At book start: Previous page is disabled, Next page is enabled
    await expect(prevPageBtn).toBeDisabled();
    await expect(nextPageBtn).toBeEnabled();

    // Intra-chapter page turn announces progress in #status-region and enables Previous page
    await nextPageBtn.click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(page.getByRole('status')).toHaveText(/Section 1 of 2, \d+%/);
    await expect(prevPageBtn).toBeEnabled();

    // Turn forward until book end using focused Next page button -> Next page disables and transfers focus to Previous page
    for (let step = 0; step < 25; step += 1) {
      if (await nextPageBtn.isDisabled()) {
        break;
      }
      // Allow foliate-paginator's post-turn lock (100ms) to release after the previous relocate
      await page.waitForTimeout(200);
      if (await nextPageBtn.isDisabled()) {
        break;
      }
      const previousStatus = (await page.getByRole('status').textContent()) ?? '';
      await nextPageBtn.focus();
      await expect(nextPageBtn).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('status')).not.toHaveText(previousStatus);
    }

    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'Morning light settled quietly over the empty pier.');
    await expect(nextPageBtn).toBeDisabled();
    await expect(prevPageBtn).toBeEnabled();
    await expect(prevPageBtn).toBeFocused();
  });

  test('keeps disabled Layout select legible in forced-colors mode, explains why it is disabled, and resets for reflowable books', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      colorScheme: 'light',
      forcedColors: 'active',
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
      await waitForChapterFrameWithText(page, 'First fixed-layout plate.');

      await openMoreMenu(page);
      const layoutScrolled = page.locator('#layout-scrolled');
      const layoutPaginated = page.locator('#layout-paginated');
      const layoutHint = page.locator('#reading-mode-hint');

      await expect(layoutScrolled).toHaveAttribute('aria-disabled', 'true');
      await expect(layoutPaginated).toHaveAttribute('aria-disabled', 'true');
      await expect(layoutScrolled).toHaveAttribute('title', 'Fixed-layout book: layout switching is unavailable.');
      await expect(layoutScrolled).toHaveAttribute('aria-describedby', 'reading-mode-hint');
      await expect(layoutHint).toBeVisible();
      await expect(layoutHint).toHaveText('Fixed layout');

      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme, forcedColors: 'active' });

        const [disabledStyles, enabledItemStyles] = await Promise.all([
          layoutScrolled.evaluate((el) => {
            const style = getComputedStyle(el);
            return {
              color: style.color,
              opacity: style.opacity,
              cursor: style.cursor,
            };
          }),
          page.locator('#typography-toggle').evaluate((el) => {
            const style = getComputedStyle(el);
            return {
              color: style.color,
            };
          }),
        ]);

        expect(disabledStyles.opacity).toBe('1');
        expect(disabledStyles.cursor).toBe('not-allowed');
        expect(disabledStyles.color).not.toBe(enabledItemStyles.color);
      }

      await page.keyboard.press('Escape');

      // Verify zero horizontal overflow at narrow viewports
      for (const viewport of [
        { width: 375, height: 667 },
        { width: 640, height: 360 },
      ]) {
        await page.setViewportSize(viewport);
        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
      }

      // Return to library and open a reflowable book -> Layout items re-enable and clear hint/attributes
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.getByRole('button', { name: 'Back to library' }).click();
      await expect(page.locator('#library-view')).toBeVisible();

      await page.locator('#epub-file-input').setInputFiles({
        name: 'lantern-harbor.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableMultiPageEpub(),
      });

      await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

      await openMoreMenu(page);
      expect(await layoutScrolled.getAttribute('aria-disabled')).toBeNull();
      expect(await layoutPaginated.getAttribute('aria-disabled')).toBeNull();
      await expect(layoutHint).toBeHidden();
      expect(await layoutScrolled.getAttribute('title')).toBeNull();
      expect(await layoutScrolled.getAttribute('aria-describedby')).toBeNull();

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('gives unstyled fixed-layout pages WCAG AA contrast in dark and dark high-contrast modes while preserving author dark backgrounds', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      colorScheme: 'dark',
    });
    const guard = await installOfflineGuard(context);

    const measureFrameContrast = async (frame: Frame) =>
      frame.evaluate(() => {
        const parseRgba = (color: string): [number, number, number, number] => {
          const match = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
          if (!match) {
            throw new Error(`Unexpected CSS color format: ${color}`);
          }
          return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] !== undefined ? Number(match[4]) : 1];
        };

        const relativeLuminance = (r: number, g: number, b: number): number => {
          const channel = (v: number): number => {
            const srgb = v / 255;
            return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
        };

        const contrastRatio = (fg: [number, number, number, number], bg: [number, number, number, number]): number => {
          const l1 = relativeLuminance(fg[0], fg[1], fg[2]);
          const l2 = relativeLuminance(bg[0], bg[1], bg[2]);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };

        const resolveOpaqueBackground = (el: Element): { color: string; rgba: [number, number, number, number] } => {
          let current: Element | null = el;
          while (current) {
            const bgStr = getComputedStyle(current).backgroundColor;
            const rgba = parseRgba(bgStr);
            if (rgba[3] > 0) {
              return { color: bgStr, rgba };
            }
            current = current.parentElement;
          }
          return { color: 'rgba(0, 0, 0, 0)', rgba: [0, 0, 0, 0] };
        };

        const htmlStyle = getComputedStyle(document.documentElement);
        const paragraph = document.querySelector('p');
        const link = document.querySelector('a');
        if (!paragraph || !link) {
          throw new Error('Expected paragraph and link in fixed-layout frame');
        }

        const textBg = resolveOpaqueBackground(paragraph);
        const linkBg = resolveOpaqueBackground(link);
        const textFg = parseRgba(getComputedStyle(paragraph).color);
        const linkFg = parseRgba(getComputedStyle(link).color);

        return {
          hasInjectedStylesheet:
            document.adoptedStyleSheets.length > 0 ||
            document.head.querySelector('link[data-katha-reader-styles]') !== null,
          htmlColorScheme: htmlStyle.colorScheme,
          htmlBackgroundColor: htmlStyle.backgroundColor,
          textBgAlpha: textBg.rgba[3],
          linkBgAlpha: linkBg.rgba[3],
          textContrast: contrastRatio(textFg, textBg.rgba),
          linkContrast: contrastRatio(linkFg, linkBg.rgba),
        };
      });

    try {
      const page = await context.newPage();
      await page.goto('/');

      await page.locator('#epub-file-input').setInputFiles({
        name: 'contrast-atlas.epub',
        mimeType: 'application/epub+zip',
        buffer: createFixedLayoutContrastEpub(),
      });

      await expect(page.getByRole('heading', { level: 1, name: 'Contrast Atlas' })).toBeVisible();
      await expect(page.locator('foliate-fxl')).toBeVisible();

      const unstyledFrame = await waitForChapterFrameWithText(page, 'Unstyled fixed-layout plate.');

      for (const mode of [
        { label: 'dark mode', contrast: 'no-preference' as const },
        { label: 'dark prefers-contrast: more', contrast: 'more' as const },
      ]) {
        await page.emulateMedia({ colorScheme: 'dark', contrast: mode.contrast, forcedColors: 'none' });
        const metrics = await measureFrameContrast(unstyledFrame);

        expect(metrics.hasInjectedStylesheet, `Expected base paper stylesheet in ${mode.label}`).toBe(true);
        expect(metrics.htmlColorScheme, `Expected light color-scheme in ${mode.label}`).toBe('light');
        expect(metrics.htmlBackgroundColor, `Expected opaque white paper background in ${mode.label}`).toBe(
          'rgb(255, 255, 255)',
        );
        expect(metrics.textBgAlpha, `Expected opaque text background in ${mode.label}`).toBe(1);
        expect(metrics.linkBgAlpha, `Expected opaque link background in ${mode.label}`).toBe(1);
        expect(metrics.textContrast, `Expected >= 4.5:1 text contrast in ${mode.label}`).toBeGreaterThanOrEqual(4.5);
        expect(metrics.linkContrast, `Expected >= 4.5:1 link contrast in ${mode.label}`).toBeGreaterThanOrEqual(4.5);
      }

      // Advance to the author-styled dark fixed-layout page and verify author styles override the default paper color
      await page.getByRole('button', { name: 'Next page' }).click();
      const authorDarkFrame = await waitForChapterFrameWithText(page, 'Author-styled night plate.');

      for (const mode of [
        { label: 'author dark plate in dark mode', contrast: 'no-preference' as const },
        { label: 'author dark plate in dark prefers-contrast: more', contrast: 'more' as const },
      ]) {
        await page.emulateMedia({ colorScheme: 'dark', contrast: mode.contrast, forcedColors: 'none' });
        const metrics = await measureFrameContrast(authorDarkFrame);

        expect(metrics.hasInjectedStylesheet, `Expected base stylesheet injected on ${mode.label}`).toBe(true);
        expect(metrics.htmlBackgroundColor, `Expected author dark background to override default paper in ${mode.label}`).toBe(
          'rgb(16, 20, 28)',
        );
        expect(metrics.textContrast, `Expected >= 4.5:1 text contrast on ${mode.label}`).toBeGreaterThanOrEqual(4.5);
        expect(metrics.linkContrast, `Expected >= 4.5:1 link contrast on ${mode.label}`).toBeGreaterThanOrEqual(4.5);
      }

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('does not throw when flow or viewport changes occur while foliate-paginator is navigating between sections', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'rapid-layout-switch.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableMultiPageEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await expect(page.locator('foliate-paginator')).toBeVisible();
    await waitForChapterFrameWithText(page, 'Chapter 1: Fog at the Pier');

    // Trigger rapid section navigation concurrently with flow attribute toggles and container resizes
    await page.evaluate(async () => {
      const paginator = document.querySelector('foliate-paginator') as
        | (HTMLElement & { goTo?: (target: { index: number }) => Promise<void> })
        | null;
      if (!paginator || typeof paginator.goTo !== 'function') {
        throw new Error('foliate-paginator not found or missing goTo');
      }
      for (let round = 0; round < 6; round += 1) {
        const goToPromise = paginator.goTo({ index: round % 2 });
        for (let step = 0; step < 10; step += 1) {
          paginator.setAttribute('flow', step % 2 === 0 ? 'scrolled' : 'paginated');
          paginator.style.width = `${720 + (step % 4) * 30}px`;
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        await goToPromise;
      }
      paginator.style.width = '';
    });

    await expect(page.locator('foliate-paginator')).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
