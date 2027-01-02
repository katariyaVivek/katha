import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';
import { selectReadingLayout } from './toolbar-helpers';

function createFootnotesEpubFixture(): Buffer {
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
    <dc:title>Notes from the Harbor</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="endnotes" href="endnotes.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="endnotes"/>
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
        <li><a href="endnotes.xhtml">Endnotes</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const filler = Array.from(
    { length: 18 },
    (_, i) =>
      `<p>Harbor log entry ${i + 1}: the tide rolled gently beneath the wooden pilings while gulls circled overhead.</p>`,
  ).join('\n');

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Fog at the Pier</h1>
    <p>
      The harbor bells rang softly<a id="ref1" href="#fn1" epub:type="noteref">[1]</a> across the water at dusk,
      while the lantern keeper checked the tide chart<a id="ref2" href="#fn2" role="doc-noteref">[2]</a>
      and consulted the archive<a id="ref-en1" href="endnotes.xhtml#en1" epub:type="noteref">[3]</a>.
    </p>
    <p><a id="normal-xref" href="#lighthouse">Jump to lighthouse</a></p>
    ${filler}
    <h2 id="lighthouse">The Lighthouse</h2>
    <p>At the end of the breakwater, the brass lamp turned in steady intervals.</p>
    <aside id="fn1" epub:type="footnote">
      <p>The bronze bells were cast in <em>1882</em> with <strong>heavy</strong> oak yokes and code <code>B-12</code><sup>a</sup><sub>0</sub>.<br/>They rang every half-hour. <a href="#ref1" role="doc-backlink">↩</a></p>
    </aside>
    <aside id="fn2" role="doc-footnote">
      <p>Tide charts were updated weekly by the harbor master. <a href="#ref2" epub:type="backlink">Back</a></p>
    </aside>
  </body>
</html>`;

  const endnotes = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Endnotes</title></head>
  <body>
    <h1>Endnotes</h1>
    <ol>
      <li id="en1" epub:type="endnote">
        <script>window.__footnoteXss = true;</script>
        <img src="x" onerror="window.__footnoteXss = true"/>
        <p>Preserved in the <em>Municipal Harbor Archive</em>, folio <strong>IV</strong>. <a href="chapter1.xhtml#ref-en1" role="doc-backlink">↩</a></p>
      </li>
    </ol>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/endnotes.xhtml', data: endnotes, method: ZIP_METHOD_DEFLATE },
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

test.describe('Docked non-modal footnote dialog', () => {
  test('opens same-chapter EPUB 3 and ARIA footnotes without navigating, strips backlinks, and preserves allowlisted inline formatting', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'notes-harbor.epub',
      mimeType: 'application/epub+zip',
      buffer: createFootnotesEpubFixture(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Notes from the Harbor' })).toBeVisible();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    const chapterFrame = await waitForChapterFrameWithText(page, 'The harbor bells rang softly');

    const dialog = page.locator('#footnote-dialog');
    await expect(dialog).toBeHidden();

    // 1. Activate epub:type="noteref" same-chapter footnote
    await chapterFrame.locator('#ref1').click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('role', 'dialog');
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(dialog).toBeFocused();
    await expect(dialog.getByRole('region')).toHaveCount(0);
    await expect(page.locator('#footnote-dialog-heading')).toHaveText('Footnote 1');
    await expect(page.locator('#footnote-go-to-button')).toBeHidden();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    // Repeated Tab and Shift+Tab stay trapped inside #footnote-dialog (skipping hidden #footnote-go-to-button)
    await page.keyboard.press('Tab');
    await expect(page.locator('#footnote-close-button')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#footnote-dialog-body')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#footnote-close-button')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#footnote-dialog-body')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#footnote-close-button')).toBeFocused();

    // Allowlisted inline nodes rendered, back-link stripped
    const body = page.locator('#footnote-dialog-body');
    await expect(body).toContainText('The bronze bells were cast in 1882 with heavy oak yokes and code B-12a0.');
    await expect(body).not.toContainText('↩');
    await expect(body.locator('em')).toHaveText('1882');
    await expect(body.locator('strong')).toHaveText('heavy');
    await expect(body.locator('code')).toHaveText('B-12');
    await expect(body.locator('sup')).toHaveText('a');
    await expect(body.locator('sub')).toHaveText('0');
    await expect(body.locator('br')).toHaveCount(1);

    // Close via Close button returns focus to originating link in chapter iframe
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(async () => chapterFrame.evaluate(() => document.activeElement?.id ?? null))
      .toBe('ref1');

    // 2. Activate role="doc-noteref" same-chapter footnote
    await chapterFrame.locator('#ref2').click();
    await expect(dialog).toBeVisible();
    await expect(page.locator('#footnote-dialog-heading')).toHaveText('Footnote 2');
    await expect(body).toContainText('Tide charts were updated weekly by the harbor master.');
    await expect(body).not.toContainText('Back');
    await expect(page.locator('#footnote-go-to-button')).toBeHidden();

    // Close via Escape while focus is in the dialog -> returns focus to #ref2
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect
      .poll(async () => chapterFrame.evaluate(() => document.activeElement?.id ?? null))
      .toBe('ref2');
  });

  test('marks background siblings inert and blocks Ctrl+F while #footnote-dialog is open, then restores both on close', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'notes-harbor-modal.epub',
      mimeType: 'application/epub+zip',
      buffer: createFootnotesEpubFixture(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Notes from the Harbor' })).toBeVisible();
    const chapterFrame = await waitForChapterFrameWithText(page, 'The harbor bells rang softly');
    const dialog = page.locator('#footnote-dialog');
    const searchPanel = page.locator('#search-panel');

    await chapterFrame.locator('#ref1').click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toBeFocused();

    // Background siblings (.reader-toolbar, .reader-body, .reader-footer) must be inert while #footnote-dialog is not
    const openInertState = await page.evaluate(() => {
      const toolbar = document.querySelector<HTMLElement>('.reader-toolbar');
      const body = document.querySelector<HTMLElement>('.reader-body');
      const footer = document.querySelector<HTMLElement>('.reader-footer');
      const footnoteDialog = document.getElementById('footnote-dialog');
      const statusBar = document.getElementById('status-bar');
      return {
        toolbarInert: Boolean(toolbar && (toolbar.inert || toolbar.hasAttribute('inert'))),
        bodyInert: Boolean(body && (body.inert || body.hasAttribute('inert'))),
        footerInert: Boolean(footer && (footer.inert || footer.hasAttribute('inert'))),
        dialogInert: Boolean(footnoteDialog && (footnoteDialog.inert || footnoteDialog.hasAttribute('inert'))),
        statusBarInert: Boolean(statusBar && (statusBar.inert || statusBar.hasAttribute('inert'))),
      };
    });
    expect(openInertState.toolbarInert).toBe(true);
    expect(openInertState.bodyInert).toBe(true);
    expect(openInertState.footerInert).toBe(true);
    expect(openInertState.dialogInert).toBe(false);
    expect(openInertState.statusBarInert).toBe(false);

    // Pressing Ctrl+F inside the open modal dialog must not open #search-panel or steal focus
    await page.keyboard.press('Control+f');
    await expect(searchPanel).toBeHidden();
    const focusStayedInDialog = await page.evaluate(() => {
      const footnoteDialog = document.getElementById('footnote-dialog');
      const active = document.activeElement;
      return Boolean(footnoteDialog && active && (active === footnoteDialog || footnoteDialog.contains(active)));
    });
    expect(focusStayedInDialog).toBe(true);

    // Closing via Escape restores background inert state and re-enables Ctrl+F
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    const closedInertState = await page.evaluate(() => {
      const toolbar = document.querySelector<HTMLElement>('.reader-toolbar');
      const body = document.querySelector<HTMLElement>('.reader-body');
      const footer = document.querySelector<HTMLElement>('.reader-footer');
      return {
        toolbarInert: Boolean(toolbar && (toolbar.inert || toolbar.hasAttribute('inert'))),
        bodyInert: Boolean(body && (body.inert || body.hasAttribute('inert'))),
        footerInert: Boolean(footer && (footer.inert || footer.hasAttribute('inert'))),
      };
    });
    expect(closedInertState.toolbarInert).toBe(false);
    expect(closedInertState.bodyInert).toBe(false);
    expect(closedInertState.footerInert).toBe(false);

    await page.keyboard.press('Control+f');
    await expect(searchPanel).toBeVisible();
    await expect(page.locator('#search-input')).toBeFocused();
  });

  test('opens cross-chapter endnotes safely with Go to note button and navigates normally for non-footnote links', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'notes-harbor-endnotes.epub',
      mimeType: 'application/epub+zip',
      buffer: createFootnotesEpubFixture(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Notes from the Harbor' })).toBeVisible();
    const chapterFrame = await waitForChapterFrameWithText(page, 'The harbor bells rang softly');
    const dialog = page.locator('#footnote-dialog');

    // 1. Cross-chapter endnote opens dialog without changing section and rejects XSS
    await chapterFrame.locator('#ref-en1').click();
    await expect(dialog).toBeVisible();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(page.locator('#footnote-dialog-heading')).toHaveText('Footnote 3');
    await expect(page.locator('#footnote-dialog-body')).toContainText(
      'Preserved in the Municipal Harbor Archive, folio IV.',
    );
    await expect(page.locator('#footnote-dialog-body script')).toHaveCount(0);
    await expect(page.locator('#footnote-dialog-body img')).toHaveCount(0);
    expect(await page.evaluate(() => Boolean((window as unknown as { __footnoteXss?: boolean }).__footnoteXss))).toBe(
      false,
    );

    const goToButton = page.getByRole('button', { name: 'Go to note' });
    await expect(goToButton).toBeVisible();

    // Cross-chapter footnote includes #footnote-go-to-button in the trapped Tab cycle
    await expect(dialog).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#footnote-dialog-body')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#footnote-go-to-button')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#footnote-close-button')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#footnote-dialog-body')).toBeFocused();

    // 2. Activating Go to note navigates to the endnotes section and closes the dialog
    await goToButton.click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'Municipal Harbor Archive');

    // 3. Navigate back to Chapter 1 and verify normal internal link navigates without opening dialog
    await page.getByRole('button', { name: 'Previous section' }).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    const chapter1Again = await waitForChapterFrameWithText(page, 'The harbor bells rang softly');

    await chapter1Again.locator('#normal-xref').click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
  });

  test('closes on Escape from chapter iframe, falls back to #reader-viewport when detached, and auto-closes on navigation/library return', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'notes-harbor-keyboard.epub',
      mimeType: 'application/epub+zip',
      buffer: createFootnotesEpubFixture(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Notes from the Harbor' })).toBeVisible();
    const chapterFrame = await waitForChapterFrameWithText(page, 'The harbor bells rang softly');
    const dialog = page.locator('#footnote-dialog');

    // 1. While #footnote-dialog is open, background .reader-body is inert; Escape closes dialog and returns focus to #ref1
    await chapterFrame.locator('#ref1').click();
    await expect(dialog).toBeVisible();
    await expect(page.locator('.reader-body')).toHaveAttribute('inert', '');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.locator('.reader-body')).not.toHaveAttribute('inert');
    await expect
      .poll(async () => chapterFrame.evaluate(() => document.activeElement?.id ?? null))
      .toBe('ref1');

    // 2. Detached originating link falls back focus to #reader-viewport on Escape
    await chapterFrame.locator('#ref2').click();
    await expect(dialog).toBeVisible();
    await chapterFrame.evaluate(() => {
      document.getElementById('ref2')?.remove();
    });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.locator('#reader-viewport')).toBeFocused();

    // 3. Background navigation controls are inert while open and work cleanly after closing
    await chapterFrame.locator('#ref1').click();
    await expect(dialog).toBeVisible();
    await expect(page.locator('.reader-footer')).toHaveAttribute('inert', '');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Next section' }).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await expect(dialog).toBeHidden();

    // 4. Toolbar is inert while open and returning to library works cleanly after closing
    await page.getByRole('button', { name: 'Previous section' }).click();
    const ch1Reloaded = await waitForChapterFrameWithText(page, 'The harbor bells rang softly');
    await ch1Reloaded.locator('#ref1').click();
    await expect(dialog).toBeVisible();
    await expect(page.locator('.reader-toolbar')).toHaveAttribute('inert', '');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
    await expect(dialog).toBeHidden();
  });

  test('hides #reader-chrome-toggle and prevents overlap with #footnote-close-button in paginated mode at 1280x720', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'notes-harbor-paginated.epub',
      mimeType: 'application/epub+zip',
      buffer: createFootnotesEpubFixture(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Notes from the Harbor' })).toBeVisible();
    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');
    const chapterFrame = await waitForChapterFrameWithText(page, 'The harbor bells rang softly');

    const chromeToggle = page.locator('#reader-chrome-toggle');
    const dialog = page.locator('#footnote-dialog');
    const closeButton = page.locator('#footnote-close-button');

    await expect(chromeToggle).toBeVisible();

    // Open footnote dialog -> #reader-chrome-toggle must be hidden and must not overlap or intercept #footnote-close-button
    await chapterFrame.locator('#ref1').click();
    await expect(dialog).toBeVisible();
    await expect(closeButton).toBeVisible();
    await expect(chromeToggle).toBeHidden();

    const overlapAndHitTest = await page.evaluate(() => {
      const toggle = document.getElementById('reader-chrome-toggle');
      const closeBtn = document.getElementById('footnote-close-button');
      if (!toggle || !closeBtn) {
        return { overlapArea: -1, hitId: null, hitInsideClose: false };
      }
      const tRect = toggle.getBoundingClientRect();
      const cRect = closeBtn.getBoundingClientRect();
      const overlapX = Math.max(0, Math.min(tRect.right, cRect.right) - Math.max(tRect.left, cRect.left));
      const overlapY = Math.max(0, Math.min(tRect.bottom, cRect.bottom) - Math.max(tRect.top, cRect.top));
      const centerX = cRect.left + cRect.width / 2;
      const centerY = cRect.top + cRect.height / 2;
      const hitEl = document.elementFromPoint(centerX, centerY);
      return {
        overlapArea: overlapX * overlapY,
        hitId: hitEl?.id ?? null,
        hitInsideClose: hitEl === closeBtn || closeBtn.contains(hitEl),
      };
    });
    expect(overlapAndHitTest.overlapArea).toBe(0);
    expect(overlapAndHitTest.hitInsideClose).toBe(true);

    // Closing via Close button restores #reader-chrome-toggle visibility
    await closeButton.click();
    await expect(dialog).toBeHidden();
    await expect(chromeToggle).toBeVisible();

    // Re-open and close via Escape -> #reader-chrome-toggle restores cleanly
    await chapterFrame.locator('#ref2').click();
    await expect(dialog).toBeVisible();
    await expect(chromeToggle).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(chromeToggle).toBeVisible();

    // Re-open cross-chapter endnote and navigate via "Go to note" -> #reader-chrome-toggle restores cleanly
    await chapterFrame.locator('#ref-en1').click();
    await expect(dialog).toBeVisible();
    await expect(chromeToggle).toBeHidden();
    await page.getByRole('button', { name: 'Go to note' }).click();
    await expect(dialog).toBeHidden();
    await expect(chromeToggle).toBeVisible();
  });

function createOverflowingFootnoteFixture(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:99999999-aaaa-4bbb-8ccc-dddddddddddd</dc:identifier>
    <dc:title>Long Footnote Archive</dc:title>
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
        <li><a href="chapter1.xhtml">Chapter 1</a></li>
        <li><a href="chapter2.xhtml">Chapter 2</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const longNoteParagraphs = Array.from(
    { length: 18 },
    (_, i) =>
      `<p>Archive annotation paragraph ${i + 1}: detailed harbour soundings, tidal coefficients, and lighthouse keeper remarks recorded during the winter gales.</p>`,
  ).join('\n');

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1</h1>
    <p>
      The archivist opened the ledger<a id="ref-long" href="#fn-long" epub:type="noteref">[1]</a>
      and compared it with the second entry<a id="ref-short" href="#fn-short" epub:type="noteref">[2]</a>.
    </p>
    <aside id="fn-long" epub:type="footnote">
      ${longNoteParagraphs}
    </aside>
    <aside id="fn-short" epub:type="footnote">
      <p>Second footnote entry confirming the spring tide measurement.</p>
    </aside>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2</h1>
    <p>Morning light returned to the harbour wall.</p>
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

  test('focuses and scrolls an overflowing footnote body via keyboard without changing sections and resets scroll on new footnote', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'long-footnote-archive.epub',
      mimeType: 'application/epub+zip',
      buffer: createOverflowingFootnoteFixture(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Long Footnote Archive' })).toBeVisible();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    const chapterFrame = await waitForChapterFrameWithText(page, 'The archivist opened the ledger');

    await chapterFrame.locator('#ref-long').click();
    const dialog = page.locator('#footnote-dialog');
    const body = page.locator('#footnote-dialog-body');
    await expect(dialog).toBeVisible();
    await expect(dialog).toBeFocused();

    await expect(body).toHaveAttribute('tabindex', '0');
    await expect(body).not.toHaveAttribute('role');
    await expect(body).not.toHaveAttribute('aria-labelledby');
    await expect(dialog.getByRole('region')).toHaveCount(0);

    const overflowMetrics = await body.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollTop: el.scrollTop,
    }));
    expect(overflowMetrics.scrollHeight).toBeGreaterThan(overflowMetrics.clientHeight);
    expect(overflowMetrics.scrollTop).toBe(0);

    // Tab from dialog root -> Close button -> #footnote-dialog-body so :focus-visible applies
    await page.keyboard.press('Tab');
    await expect(page.locator('#footnote-close-button')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(body).toBeFocused();

    const focusStyle = await body.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        matchesFocusVisible: el.matches(':focus-visible'),
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
      };
    });
    expect(focusStyle.matchesFocusVisible).toBe(true);
    expect(focusStyle.outlineStyle).not.toBe('none');
    expect(focusStyle.outlineWidth).toBeGreaterThanOrEqual(2);

    // Scroll with ArrowDown and PageDown without changing sections
    await page.keyboard.press('ArrowDown');
    await expect
      .poll(async () => body.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    const afterArrowDown = await body.evaluate((el) => el.scrollTop);
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    await page.keyboard.press('PageDown');
    await expect
      .poll(async () => body.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(afterArrowDown);
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    // Closing and opening another footnote resets scrollTop to 0
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await chapterFrame.locator('#ref-short').click();
    await expect(page.locator('#footnote-dialog-heading')).toHaveText('Footnote 2');
    await expect(body).toContainText('Second footnote entry confirming the spring tide measurement.');
    expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
  });

function createSingleFootnoteA11yFixture(): Buffer {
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
    <dc:title>Harbor Endnotes</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="endnotes" href="endnotes.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="endnotes"/>
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1</a></li>
        <li><a href="endnotes.xhtml">Endnotes</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1</h1>
    <p>The lantern keeper consulted the archive<a id="ref-en1" href="endnotes.xhtml#en1" epub:type="noteref">[1]</a> before dusk.</p>
  </body>
</html>`;

  const endnotes = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Endnotes</title></head>
  <body>
    <h1>Endnotes</h1>
    <ol>
      <li id="en1" epub:type="endnote">
        <p>Preserved in the <em>Municipal Harbor Archive</em>, folio <strong>IV</strong>.</p>
      </li>
    </ol>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/endnotes.xhtml', data: endnotes, method: ZIP_METHOD_DEFLATE },
  ]);
}

  for (const mode of A11Y_MODES) {
    test(`footnote dialog is accessible in ${mode.name}`, async ({ browser }, testInfo) => {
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
          name: 'harbor-endnotes-a11y.epub',
          mimeType: 'application/epub+zip',
          buffer: createSingleFootnoteA11yFixture(),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'Harbor Endnotes' })).toBeVisible();
        const chapterFrame = await waitForChapterFrameWithText(page, 'The lantern keeper consulted the archive');

        // Open cross-chapter endnote so both Go to note and Close buttons are visible
        await chapterFrame.locator('#ref-en1').click();
        await expect(page.locator('#footnote-dialog')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Go to note' })).toBeVisible();

        // Reset sequential focus to top of document before full keyboard + axe check
        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, { ...mode, name: `${mode.name} (reader with footnote dialog open)` });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }
});
