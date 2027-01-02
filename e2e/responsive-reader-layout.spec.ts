import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { checkAccessibility, runAxeScan } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';
import { openNotesTab, openReadingSettings, toggleNotesPanel, toggleReadAloud, toggleWhosWho } from './toolbar-helpers';

function createReflowableWithExternalLinkEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:679c025c-e64c-459f-9e47-4e1dd6b603a7</dc:identifier>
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
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Fog at the Pier</h1>
    <p id="opening">The harbor bells rang softly across the water at dusk. A warm lantern glowed above the pier.</p>
    <p>See the <a id="ext-link" href="https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links">EPUB specification</a> for details.<a id="fn-ref" href="#fn1" epub:type="noteref">[1]</a></p>
    <aside id="fn1" epub:type="footnote">
      <p>Harbor log footnote: the bronze bells were cast in 1882 with heavy oak yokes and rang every half-hour across the outer breakwater whenever coastal fog rolled in.</p>
    </aside>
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

function createFixedLayoutEpub(orientation: 'landscape' | 'portrait'): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-8888-4999-8aaa-bbbbbbbbbbbc</dc:identifier>
    <dc:title>Atlas of Lanterns</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:layout">pre-paginated</meta>
    <meta property="rendition:orientation">${orientation}</meta>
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

async function selectTextInContentFrame(
  page: Page,
  selector: string,
  startOffset: number,
  endOffset: number,
): Promise<void> {
  const frame = await waitForChapterFrameWithText(page, 'harbor bells');
  await frame.evaluate(
    ({ sel, start, end }) => {
      const el = document.querySelector(sel);
      if (!el || !el.firstChild) {
        throw new Error(`Unable to find text node inside ${sel}`);
      }
      const range = document.createRange();
      range.setStart(el.firstChild, start);
      range.setEnd(el.firstChild, end);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    },
    { sel: selector, start: startOffset, end: endOffset },
  );
}

interface LayoutMetrics {
  readonly scrollWidth: number;
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly toolbarHeight: number;
  readonly toolbarScrollWidth: number;
  readonly toolbarClientWidth: number;
  readonly minControlHeight: number;
  readonly viewportTop: number;
  readonly viewportBottom: number;
  readonly viewportHeight: number;
}

async function measureReaderLayout(page: Page): Promise<LayoutMetrics> {
  return page.evaluate(() => {
    const toolbar = document.querySelector<HTMLElement>('.reader-toolbar');
    const viewport = document.getElementById('reader-viewport');
    if (!toolbar || !viewport) {
      throw new Error('Expected .reader-toolbar and #reader-viewport to be present');
    }
    const toolbarRect = toolbar.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    const controlHeights = Array.from(
      toolbar.querySelectorAll<HTMLElement>('.button, .select-control'),
    )
      .filter((el) => {
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && !el.closest('[hidden]');
      })
      .map((el) => el.getBoundingClientRect().height);

    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      toolbarHeight: toolbarRect.height,
      toolbarScrollWidth: toolbar.scrollWidth,
      toolbarClientWidth: toolbar.clientWidth,
      minControlHeight: Math.min(...controlHeights),
      viewportTop: viewportRect.top,
      viewportBottom: viewportRect.bottom,
      viewportHeight: viewportRect.height,
    };
  });
}

test.describe('Compact scrollable reader toolbar and responsive viewport bounds', () => {
  test('360x640 reflowable: single-row scrollable toolbar, non-redundant selection bar, and bounded viewport', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 360, height: 640 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');

      await page.locator('#epub-file-input').setInputFiles({
        name: 'lantern-harbor.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableWithExternalLinkEpub(),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'The harbor bells rang softly across the water at dusk.');

      const defaultMetrics = await measureReaderLayout(page);
      expect(defaultMetrics.scrollWidth).toBeLessThanOrEqual(360);
      expect(defaultMetrics.toolbarHeight).toBeLessThan(64);
      expect(defaultMetrics.toolbarScrollWidth).toBeLessThanOrEqual(defaultMetrics.toolbarClientWidth);
      expect(defaultMetrics.minControlHeight).toBeGreaterThanOrEqual(44);
      expect(defaultMetrics.viewportBottom).toBeLessThanOrEqual(640);
      expect(defaultMetrics.viewportHeight).toBeGreaterThanOrEqual(140);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: '360x640 reflowable default',
        viewport: { width: 360, height: 640 },
        colorScheme: 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });

      // Selecting text shows #highlight-selection-bar while #notes-panel (Highlights tab) is closed
      const selectionBar = page.locator('#highlight-selection-bar');
      const notesPanel = page.locator('#notes-panel');
      await selectTextInContentFrame(page, '#opening', 0, 26);
      await expect(selectionBar).toBeVisible();

      const selectionMetrics = await measureReaderLayout(page);
      expect(selectionMetrics.scrollWidth).toBeLessThanOrEqual(360);
      expect(selectionMetrics.viewportBottom).toBeLessThanOrEqual(640);
      expect(selectionMetrics.viewportHeight).toBeGreaterThanOrEqual(140);

      // Opening #notes-panel (Highlights tab) hides the redundant #highlight-selection-bar
      await openNotesTab(page, 'highlights');
      await expect(notesPanel).toBeVisible();
      await expect(selectionBar).toBeHidden();

      const panelMetrics = await measureReaderLayout(page);
      expect(panelMetrics.scrollWidth).toBeLessThanOrEqual(360);
      expect(panelMetrics.viewportBottom).toBeLessThanOrEqual(640);
      expect(panelMetrics.viewportHeight).toBeGreaterThanOrEqual(140);
      await runAxeScan(page, testInfo, '360x640 highlights panel with active selection');

      // Closing #notes-panel restores #highlight-selection-bar since selection is still active
      await page.locator('#bottom-sheet-close').click();
      await expect(notesPanel).toBeHidden();
      await expect(selectionBar).toBeVisible();

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('360x640 fixed-layout portrait with orientation banner, zoom controls, and highlights panel keeps viewport >= 140px', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 360, height: 640 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');

      await page.locator('#epub-file-input').setInputFiles({
        name: 'atlas-landscape.epub',
        mimeType: 'application/epub+zip',
        buffer: createFixedLayoutEpub('landscape'),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'First fixed-layout plate.');
      await expect(page.locator('#orientation-hint-banner')).toBeVisible();
      await expect(page.locator('#fxl-zoom-group')).toBeVisible();

      await openNotesTab(page, 'highlights');
      await expect(page.locator('#notes-panel')).toBeVisible();

      const metrics = await measureReaderLayout(page);
      expect(metrics.scrollWidth).toBeLessThanOrEqual(360);
      expect(metrics.toolbarHeight).toBeLessThan(64);
      expect(metrics.minControlHeight).toBeGreaterThanOrEqual(44);
      expect(metrics.viewportBottom).toBeLessThanOrEqual(640);
      expect(metrics.viewportHeight).toBeGreaterThanOrEqual(140);

      await runAxeScan(page, testInfo, '360x640 fixed-layout banner + highlights panel');

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('320x568 fixed-layout portrait wraps zoom group cleanly within 320px with >= 44px touch targets', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 320, height: 568 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');

      await page.locator('#epub-file-input').setInputFiles({
        name: 'atlas-landscape.epub',
        mimeType: 'application/epub+zip',
        buffer: createFixedLayoutEpub('landscape'),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'First fixed-layout plate.');
      await expect(page.locator('#orientation-hint-banner')).toBeVisible();
      await expect(page.locator('#fxl-zoom-group')).toBeVisible();
      await expect(page.locator('#fxl-zoom-value')).toBeVisible();

      const measureZoomGroup = async () =>
        page.evaluate(() => {
          const group = document.getElementById('fxl-zoom-group');
          const value = document.getElementById('fxl-zoom-value');
          if (!group || !value) {
            throw new Error('Expected #fxl-zoom-group and #fxl-zoom-value to be present');
          }
          const groupRect = group.getBoundingClientRect();
          const valueRect = value.getBoundingClientRect();
          const buttons = Array.from(group.querySelectorAll<HTMLElement>('.reader-zoom-button')).map((btn) => {
            const rect = btn.getBoundingClientRect();
            return {
              id: btn.id,
              left: rect.left,
              right: rect.right,
              height: rect.height,
            };
          });
          return {
            groupTop: groupRect.top,
            groupLeft: groupRect.left,
            groupRight: groupRect.right,
            valueLeft: valueRect.left,
            valueRight: valueRect.right,
            buttons,
          };
        });

      const metrics = await measureReaderLayout(page);
      const defaultZoom = await measureZoomGroup();
      expect(metrics.scrollWidth).toBeLessThanOrEqual(320);
      expect(defaultZoom.groupLeft).toBeGreaterThanOrEqual(0);
      expect(defaultZoom.groupRight).toBeLessThanOrEqual(320);
      expect(defaultZoom.valueLeft).toBeGreaterThanOrEqual(0);
      expect(defaultZoom.valueRight).toBeLessThanOrEqual(320);
      expect(defaultZoom.buttons.length).toBe(4);
      for (const btn of defaultZoom.buttons) {
        expect(btn.left, `${btn.id} left edge`).toBeGreaterThanOrEqual(0);
        expect(btn.right, `${btn.id} right edge`).toBeLessThanOrEqual(320);
        expect(btn.height, `${btn.id} touch target height`).toBeGreaterThanOrEqual(44);
      }
      expect(metrics.viewportBottom).toBeLessThanOrEqual(defaultZoom.groupTop);
      expect(metrics.viewportBottom).toBeLessThanOrEqual(568);
      expect(metrics.viewportHeight).toBeGreaterThanOrEqual(80);

      // Verify longer zoom status label ("Fit width") also stays within 320px
      await page.locator('#fxl-zoom-fit-width').click();
      await expect(page.locator('#fxl-zoom-value')).toHaveText('Fit width');
      const fitWidthZoom = await measureZoomGroup();
      expect(fitWidthZoom.groupRight).toBeLessThanOrEqual(320);
      expect(fitWidthZoom.valueRight).toBeLessThanOrEqual(320);

      await runAxeScan(page, testInfo, '320x568 fixed-layout zoom group wrapping');

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('640x360 (200% zoom) keeps single-row toolbar and >= 130px reading height across default, highlights, orientation-banner, and external-link states', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 640, height: 360 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');

      await page.locator('#epub-file-input').setInputFiles({
        name: 'lantern-harbor.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableWithExternalLinkEpub(),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
      const chapterFrame = await waitForChapterFrameWithText(
        page,
        'The harbor bells rang softly across the water at dusk.',
      );

      // 1. Default state
      const defaultMetrics = await measureReaderLayout(page);
      expect(defaultMetrics.scrollWidth).toBeLessThanOrEqual(640);
      expect(defaultMetrics.toolbarHeight).toBeLessThan(64);
      expect(defaultMetrics.minControlHeight).toBeGreaterThanOrEqual(44);
      expect(defaultMetrics.viewportBottom).toBeLessThanOrEqual(360);
      expect(defaultMetrics.viewportHeight).toBeGreaterThanOrEqual(130);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: '640x360 reflowable default',
        viewport: { width: 640, height: 360 },
        colorScheme: 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });

      // 2. Notes panel (Highlights tab) open
      await openNotesTab(page, 'highlights');
      await expect(page.locator('#notes-panel')).toBeVisible();
      const highlightsMetrics = await measureReaderLayout(page);
      expect(highlightsMetrics.scrollWidth).toBeLessThanOrEqual(640);
      expect(highlightsMetrics.viewportBottom).toBeLessThanOrEqual(360);
      expect(highlightsMetrics.viewportHeight).toBeGreaterThanOrEqual(130);
      await runAxeScan(page, testInfo, '640x360 highlights panel');

      await page.locator('#bottom-sheet-close').click();
      await expect(page.locator('#notes-panel')).toBeHidden();

      // 3. External link dialog open
      await chapterFrame.locator('#ext-link').click();
      await expect(page.locator('#external-link-dialog')).toBeVisible();
      const dialogMetrics = await measureReaderLayout(page);
      expect(dialogMetrics.scrollWidth).toBeLessThanOrEqual(640);
      expect(dialogMetrics.viewportBottom).toBeLessThanOrEqual(360);
      expect(dialogMetrics.viewportHeight).toBeGreaterThanOrEqual(130);
      const extDialogGeometry = await page.evaluate(() => {
        const dialog = document.getElementById('external-link-dialog');
        const body = document.getElementById('external-link-dialog-body');
        const actions = dialog?.querySelector<HTMLElement>('.external-link-dialog-actions');
        if (!dialog || !body || !actions) {
          throw new Error('Expected external link dialog, body, and actions to be present');
        }
        const dialogRect = dialog.getBoundingClientRect();
        const bodyRect = body.getBoundingClientRect();
        const actionsRect = actions.getBoundingClientRect();
        return {
          dialogTop: dialogRect.top,
          dialogBottom: dialogRect.bottom,
          bodyHeight: bodyRect.height,
          actionsTop: actionsRect.top,
          actionsBottom: actionsRect.bottom,
        };
      });
      expect(extDialogGeometry.dialogTop).toBeGreaterThanOrEqual(0);
      expect(extDialogGeometry.dialogBottom).toBeLessThanOrEqual(360);
      expect(extDialogGeometry.actionsTop).toBeGreaterThanOrEqual(extDialogGeometry.dialogTop);
      expect(extDialogGeometry.actionsBottom).toBeLessThanOrEqual(extDialogGeometry.dialogBottom);
      expect(extDialogGeometry.actionsBottom).toBeLessThanOrEqual(360);
      expect(extDialogGeometry.bodyHeight).toBeGreaterThan(28);
      await runAxeScan(page, testInfo, '640x360 external link dialog');

      await page.locator('#external-link-cancel-button').click();
      await expect(page.locator('#external-link-dialog')).toBeHidden();

      // 3b. Footnote dialog open
      await chapterFrame.locator('#fn-ref').click();
      await expect(page.locator('#footnote-dialog')).toBeVisible();
      const footnoteMetrics = await measureReaderLayout(page);
      expect(footnoteMetrics.scrollWidth).toBeLessThanOrEqual(640);
      expect(footnoteMetrics.viewportBottom).toBeLessThanOrEqual(360);
      expect(footnoteMetrics.viewportHeight).toBeGreaterThanOrEqual(130);
      const footnoteDialogGeometry = await page.evaluate(() => {
        const dialog = document.getElementById('footnote-dialog');
        const body = document.getElementById('footnote-dialog-body');
        if (!dialog || !body) {
          throw new Error('Expected footnote dialog and body to be present');
        }
        const dialogRect = dialog.getBoundingClientRect();
        const bodyRect = body.getBoundingClientRect();
        return {
          dialogTop: dialogRect.top,
          dialogBottom: dialogRect.bottom,
          bodyHeight: bodyRect.height,
        };
      });
      expect(footnoteDialogGeometry.dialogTop).toBeGreaterThanOrEqual(0);
      expect(footnoteDialogGeometry.dialogBottom).toBeLessThanOrEqual(360);
      expect(footnoteDialogGeometry.bodyHeight).toBeGreaterThan(28);

      await page.locator('#footnote-close-button').click();
      await expect(page.locator('#footnote-dialog')).toBeHidden();

      // 4. Fixed-layout portrait EPUB in landscape 640x360 -> orientation banner + zoom controls
      await page.locator('#back-to-library').click();
      await expect(page.locator('#library-view')).toBeVisible();
      await page.locator('#epub-file-input').setInputFiles({
        name: 'atlas-portrait.epub',
        mimeType: 'application/epub+zip',
        buffer: createFixedLayoutEpub('portrait'),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'First fixed-layout plate.');
      await expect(page.locator('#orientation-hint-banner')).toBeVisible();
      await expect(page.locator('#fxl-zoom-group')).toBeVisible();

      const fxlMetrics = await measureReaderLayout(page);
      expect(fxlMetrics.scrollWidth).toBeLessThanOrEqual(640);
      expect(fxlMetrics.toolbarHeight).toBeLessThan(64);
      expect(fxlMetrics.minControlHeight).toBeGreaterThanOrEqual(44);
      expect(fxlMetrics.viewportBottom).toBeLessThanOrEqual(360);
      expect(fxlMetrics.viewportHeight).toBeGreaterThanOrEqual(130);
      await runAxeScan(page, testInfo, '640x360 fixed-layout orientation banner');

      // WCAG 2.4.3: visual left-to-right order in row 2 matches DOM and Tab/Shift+Tab order
      const row2Order = await page.evaluate(() => {
        const dismiss = document.getElementById('orientation-hint-dismiss')!;
        const toggle = document.getElementById('reader-chrome-toggle')!;
        const dismissRect = dismiss.getBoundingClientRect();
        const toggleRect = toggle.getBoundingClientRect();
        return {
          dismissRight: dismissRect.right,
          toggleLeft: toggleRect.left,
          domPrecedes: Boolean(dismiss.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING),
        };
      });
      expect(row2Order.dismissRight).toBeLessThanOrEqual(row2Order.toggleLeft + 1);
      expect(row2Order.domPrecedes).toBe(true);
      await page.locator('#orientation-hint-dismiss').focus();
      await page.keyboard.press('Tab');
      await expect(page.locator('#reader-chrome-toggle')).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(page.locator('#orientation-hint-dismiss')).toBeFocused();

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('compact viewports (320x568, 360x640, and 640x360) wrap read-aloud controls without horizontal overflow and preserve reading height', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const cases = [
      { width: 320, height: 568, minViewportHeight: 100, label: '320x568' },
      { width: 360, height: 640, minViewportHeight: 240, label: '360x640' },
      { width: 640, height: 360, minViewportHeight: 130, label: '640x360' },
    ] as const;

    for (const tc of cases) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: tc.width, height: tc.height },
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await page.addInitScript(() => {
          const voices = [
            {
              voiceURI: 'voice-en-us',
              name: 'English US',
              lang: 'en-US',
              localService: true,
              default: true,
            },
            {
              voiceURI: 'voice-long',
              name: 'Very Long Synthetic Multilingual High-Definition Narrator Voice Name For Overflow Testing',
              lang: 'en-US',
              localService: true,
              default: false,
            },
          ];
          class StubSpeechSynthesisUtterance {
            text: string;
            lang = '';
            rate = 1;
            voice: (typeof voices)[number] | null = null;
            onend: ((ev: Event) => void) | null = null;
            onerror: ((ev: Event) => void) | null = null;
            onboundary: ((ev: Event) => void) | null = null;
            constructor(text = '') {
              this.text = text;
            }
          }
          const stubSynthesis = {
            speak() {},
            pause() {},
            resume() {},
            cancel() {},
            getVoices() {
              return [...voices];
            },
            addEventListener() {},
            removeEventListener() {},
          };
          Object.defineProperty(window, 'SpeechSynthesisUtterance', {
            configurable: true,
            writable: true,
            value: StubSpeechSynthesisUtterance,
          });
          Object.defineProperty(window, 'speechSynthesis', {
            configurable: true,
            writable: true,
            value: stubSynthesis,
          });
        });

        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: 'lantern-harbor.epub',
          mimeType: 'application/epub+zip',
          buffer: createReflowableWithExternalLinkEpub(),
        });
        await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
        await waitForChapterFrameWithText(
          page,
          'The harbor bells rang softly across the water at dusk.',
        );

        await toggleReadAloud(page);
        await expect(page.locator('#read-aloud-controls')).toBeVisible();

        const metrics = await measureReaderLayout(page);
        expect(metrics.scrollWidth, `${tc.label} page scrollWidth`).toBeLessThanOrEqual(tc.width);
        expect(metrics.viewportBottom, `${tc.label} viewportBottom`).toBeLessThanOrEqual(tc.height);
        expect(metrics.viewportHeight, `${tc.label} viewportHeight`).toBeGreaterThanOrEqual(
          tc.minViewportHeight,
        );

        const barGeometry = await page.evaluate(() => {
          const bar = document.getElementById('read-aloud-controls');
          if (!bar) {
            throw new Error('Expected #read-aloud-controls to be present');
          }
          const barStyle = getComputedStyle(bar);
          const barRect = bar.getBoundingClientRect();
          const controls = Array.from(bar.querySelectorAll<HTMLElement>('button, select, input, label'));
          const clippedControls = controls
            .filter((el) => {
              const rect = el.getBoundingClientRect();
              return (
                rect.left < barRect.left - 1 ||
                rect.right > barRect.right + 1 ||
                rect.top < barRect.top - 1 ||
                rect.bottom > barRect.bottom + 1
              );
            })
            .map((el) => el.id || el.getAttribute('for') || el.tagName);
          return {
            height: barRect.height,
            scrollWidth: bar.scrollWidth,
            clientWidth: bar.clientWidth,
            flexWrap: barStyle.flexWrap,
            overflowX: barStyle.overflowX,
            controlCount: controls.length,
            clippedControls,
          };
        });

        expect(barGeometry.flexWrap, `${tc.label} bar flexWrap`).toBe('wrap');
        expect(barGeometry.overflowX, `${tc.label} bar overflowX`).toBe('visible');
        expect(barGeometry.scrollWidth, `${tc.label} bar has no horizontal overflow`).toBeLessThanOrEqual(
          barGeometry.clientWidth,
        );
        expect(barGeometry.controlCount, `${tc.label} all 11 read-aloud controls present`).toBe(11);
        expect(barGeometry.clippedControls, `${tc.label} no controls clipped outside bar bounds`).toEqual([]);

        // Selecting the long synthetic voice name keeps the bar bounded without horizontal overflow
        await page.locator('#read-aloud-voice').selectOption('voice-long');
        const longVoiceOverflow = await page.evaluate(() => {
          const bar = document.getElementById('read-aloud-controls');
          return {
            docScrollWidth: document.documentElement.scrollWidth,
            barScrollWidth: bar ? bar.scrollWidth : 0,
            barClientWidth: bar ? bar.clientWidth : 0,
          };
        });
        expect(longVoiceOverflow.docScrollWidth, `${tc.label} long voice doc scrollWidth`).toBeLessThanOrEqual(
          tc.width,
        );
        expect(longVoiceOverflow.barScrollWidth, `${tc.label} long voice bar scrollWidth`).toBeLessThanOrEqual(
          longVoiceOverflow.barClientWidth,
        );

        // Focusing the last control keeps it visible within the wrapped bar
        await page.locator('#read-aloud-announce-images').focus();
        const focusedBounds = await page.evaluate(() => {
          const bar = document.getElementById('read-aloud-controls');
          const active = document.activeElement;
          if (!bar || !(active instanceof HTMLElement)) {
            throw new Error('Expected focused control inside #read-aloud-controls');
          }
          const barRect = bar.getBoundingClientRect();
          const activeRect = active.getBoundingClientRect();
          return {
            barLeft: barRect.left,
            barRight: barRect.right,
            activeLeft: activeRect.left,
            activeRight: activeRect.right,
          };
        });
        expect(focusedBounds.activeLeft).toBeGreaterThanOrEqual(focusedBounds.barLeft - 1);
        expect(focusedBounds.activeRight).toBeLessThanOrEqual(focusedBounds.barRight + 1);

        await runAxeScan(page, testInfo, `${tc.label} read-aloud controls`);

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('does not throw when Paginator resizes while an XHTML chapter iframe is mid-load', async ({
    page,
  }) => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const paginatorCode = fs.readFileSync(
      path.resolve(process.cwd(), 'src/renderer/vendor/foliate-js/paginator.js'),
      'utf8',
    );

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.route('**/__paginator-midload-test/index.html', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><head><script type="module" src="/__paginator-midload-test/paginator.js"></script></head><body></body></html>',
      });
    });
    await page.route('**/__paginator-midload-test/paginator.js', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: paginatorCode,
      });
    });
    await page.route('**/__paginator-midload-test/chapter.xhtml', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/xhtml+xml; charset=utf-8',
        body:
          '<?xml version="1.0" encoding="UTF-8"?>' +
          '<html xmlns="http://www.w3.org/1999/xhtml">' +
          '<head><title>Mid-load</title><script>window.parent.__onHeadParsed?.(document.body === null);</script></head>' +
          '<body><p>Loaded after resize.</p></body></html>',
      });
    });

    await page.goto('/__paginator-midload-test/index.html');
    const result = await page.evaluate(async () => {
      await customElements.whenDefined('foliate-paginator');
      const paginator = document.createElement('foliate-paginator') as HTMLElement & {
        open: (book: unknown) => void;
        goTo: (target: { index: number }) => Promise<void>;
        render: () => void;
        getContents: () => Array<{ doc: Document }>;
      };
      paginator.style.display = 'block';
      paginator.style.width = '600px';
      paginator.style.height = '400px';
      document.body.append(paginator);

      let sawNullBodyOnRender = false;
      (window as Window & { __onHeadParsed?: (bodyIsNull: boolean) => void }).__onHeadParsed = (
        bodyIsNull: boolean,
      ) => {
        sawNullBodyOnRender = bodyIsNull;
        paginator.style.width = '480px';
        paginator.render();
      };

      paginator.open({
        dir: 'ltr',
        sections: [
          { load: async () => '/__paginator-midload-test/chapter.xhtml', unload: () => {}, linear: 'yes' },
        ],
      });

      await paginator.goTo({ index: 0 });
      return {
        sawNullBodyOnRender,
        text: paginator.getContents()[0]?.doc?.body?.textContent?.trim() ?? '',
      };
    });

    expect(result.sawNullBodyOnRender).toBe(true);
    expect(result.text).toBe('Loaded after resize.');
    expect(pageErrors).toEqual([]);
  });

  test("640x360 (200% zoom) and 360x640 (mobile) scroll Who's who Map and Family tabpanels without horizontal page overflow", async ({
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
    <dc:identifier id="bookid">urn:uuid:77777777-1212-4343-8565-787878787878</dc:identifier>
    <dc:title>Benbow Household</dc:title>
    <dc:creator>Robert Louis Stevenson</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: At the Benbow Inn</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: At the Bristol Docks</a></li>
      </ol>
    </nav>
  </body>
</html>`;

    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: At the Benbow Inn</title></head>
  <body>
    <h1>Chapter 1: At the Benbow Inn</h1>
    <p>Jim Hawkins, Mrs. Sarah Hawkins, and Mr. Arthur Hawkins gathered at the Benbow Inn.</p>
    <p>Jim Hawkins helped his mother, Mrs. Sarah Hawkins, lock the parlor shutters at the Benbow Inn.</p>
    <p>Mrs. Sarah Hawkins greeted her husband, Mr. Arthur Hawkins, beside the hearth.</p>
    <p>Mr. Arthur Hawkins warned Jim Hawkins and Mrs. Sarah Hawkins that rough weather was coming.</p>
    <p>"Bring me a glass of rum, Jim Hawkins," said Billy Bones.</p>
    <p>"Right away, Billy Bones," replied Jim Hawkins.</p>
    <p>Dr. Livesey rode in from the village and warned Billy Bones to keep his temper.</p>
  </body>
</html>`;

    const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: At the Bristol Docks</title></head>
  <body>
    <h1>Chapter 2: At the Bristol Docks</h1>
    <p>Morning light settled over the Bristol harbor as the crew prepared to sail.</p>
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

    const cases = [
      { width: 640, height: 360, minViewportHeight: 130 },
      { width: 360, height: 640, minViewportHeight: 140 },
    ] as const;

    const baseURL = testInfo.project.use.baseURL;

    for (const vp of cases) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: vp.width, height: vp.height },
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await page.goto('/');

        await page.locator('#epub-file-input').setInputFiles({
          name: `benbow-household-${vp.width}x${vp.height}.epub`,
          mimeType: 'application/epub+zip',
          buffer: epubBuffer,
        });
        await expect(page.getByRole('heading', { level: 1, name: 'Benbow Household' })).toBeVisible();
        await waitForChapterFrameWithText(page, 'Jim Hawkins helped his mother');
        await page.locator('#next-section').click();
        await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');

        await toggleWhosWho(page);
        await expect(page.locator('#whos-who-panel')).toBeVisible();
        await expect(page.locator('#whos-who-list li')).not.toHaveCount(0);

        const assertScrollsIntoPanelView = async (panelSelector: string, targetSelector: string) => {
          return page.evaluate(
            ({ panelSel, targetSel }) => {
              const panel = document.querySelector<HTMLElement>(panelSel);
              const target = document.querySelector<HTMLElement>(targetSel);
              if (!panel || !target) {
                throw new Error(`Missing ${panelSel} or ${targetSel}`);
              }
              target.scrollIntoView({ block: 'nearest' });
              const panelRect = panel.getBoundingClientRect();
              const targetRect = target.getBoundingClientRect();
              return {
                scrollTop: panel.scrollTop,
                scrollHeight: panel.scrollHeight,
                clientHeight: panel.clientHeight,
                panelTop: panelRect.top,
                panelBottom: panelRect.bottom,
                targetTop: targetRect.top,
                targetBottom: targetRect.bottom,
                targetHeight: targetRect.height,
              };
            },
            { panelSel: panelSelector, targetSel: targetSelector },
          );
        };

        // Map tabpanel: .bottom-sheet-content scrolls the full panel while inner tabpanel stays unconstrained
        await page.locator('#whos-who-tab-map').click();
        await expect(page.locator('#whos-who-map-svg')).toBeVisible();
        await expect(page.locator('#whos-who-map-list li')).not.toHaveCount(0);

        const mapStyle = await page.evaluate(() => {
          const sheetContent = document.querySelector<HTMLElement>('.bottom-sheet-content')!;
          const tabpanel = document.getElementById('whos-who-tabpanel-map')!;
          const sheetStyle = getComputedStyle(sheetContent);
          const tabpanelStyle = getComputedStyle(tabpanel);
          return {
            sheetOverflowY: sheetStyle.overflowY,
            sheetScrollHeight: sheetContent.scrollHeight,
            sheetClientHeight: sheetContent.clientHeight,
            tabpanelOverflowY: tabpanelStyle.overflowY,
          };
        });
        expect(mapStyle.sheetOverflowY).toBe('auto');
        expect(mapStyle.sheetScrollHeight).toBeGreaterThan(mapStyle.sheetClientHeight);
        expect(mapStyle.tabpanelOverflowY).toBe('visible');

        const mapMetrics = await measureReaderLayout(page);
        expect(mapMetrics.scrollWidth).toBeLessThanOrEqual(vp.width);
        expect(mapMetrics.viewportBottom).toBeLessThanOrEqual(vp.height);
        expect(mapMetrics.viewportHeight).toBeGreaterThanOrEqual(vp.minViewportHeight);

        for (const selector of [
          '#whos-who-map-list-heading',
          '#whos-who-map-list li.whos-who-map-list-item',
          '#whos-who-illustrations-heading',
        ]) {
          const pos = await assertScrollsIntoPanelView('.bottom-sheet-content', selector);
          expect(pos.scrollTop).toBeGreaterThan(0);
          expect(pos.targetHeight).toBeGreaterThan(0);
          expect(pos.targetTop).toBeLessThan(pos.panelBottom);
          expect(pos.targetBottom).toBeGreaterThan(pos.panelTop);
        }

        // Family tabpanel: .bottom-sheet-content scrolls the full panel while inner tabpanel stays unconstrained
        await page.locator('#whos-who-tab-family').click();
        await expect(page.locator('#whos-who-family-svg')).toBeVisible();
        await expect(page.locator('#whos-who-family-list li')).not.toHaveCount(0);

        const familyStyle = await page.evaluate(() => {
          const sheetContent = document.querySelector<HTMLElement>('.bottom-sheet-content')!;
          const tabpanel = document.getElementById('whos-who-tabpanel-family')!;
          const sheetStyle = getComputedStyle(sheetContent);
          const tabpanelStyle = getComputedStyle(tabpanel);
          return {
            sheetOverflowY: sheetStyle.overflowY,
            sheetScrollHeight: sheetContent.scrollHeight,
            sheetClientHeight: sheetContent.clientHeight,
            tabpanelOverflowY: tabpanelStyle.overflowY,
          };
        });
        expect(familyStyle.sheetOverflowY).toBe('auto');
        expect(familyStyle.sheetScrollHeight).toBeGreaterThan(familyStyle.sheetClientHeight);
        expect(familyStyle.tabpanelOverflowY).toBe('visible');

        const familyMetrics = await measureReaderLayout(page);
        expect(familyMetrics.scrollWidth).toBeLessThanOrEqual(vp.width);
        expect(familyMetrics.viewportBottom).toBeLessThanOrEqual(vp.height);
        expect(familyMetrics.viewportHeight).toBeGreaterThanOrEqual(vp.minViewportHeight);

        for (const selector of [
          '#whos-who-family-list-heading',
          '#whos-who-family-list li.whos-who-map-list-item',
        ]) {
          const pos = await assertScrollsIntoPanelView('.bottom-sheet-content', selector);
          expect(pos.scrollTop).toBeGreaterThan(0);
          expect(pos.targetHeight).toBeGreaterThan(0);
          expect(pos.targetTop).toBeLessThan(pos.panelBottom);
          expect(pos.targetBottom).toBeGreaterThan(pos.panelTop);
        }

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('reader checkboxes meet 24px minimum target size without overflow across desktop and compact viewports', async ({
    browser,
  }, testInfo) => {
    const viewports = [
      { width: 1280, height: 720, label: '1280x720' },
      { width: 360, height: 640, label: '360x640' },
      { width: 360, height: 800, label: '360x800' },
      { width: 640, height: 360, label: '640x360' },
      { width: 320, height: 568, label: '320x568' },
    ] as const;

    const baseURL = testInfo.project.use.baseURL;

    for (const vp of viewports) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: vp.width, height: vp.height },
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await page.addInitScript(() => {
          const voices = [
            {
              voiceURI: 'voice-en-us',
              name: 'English US',
              lang: 'en-US',
              localService: true,
              default: true,
            },
          ];
          class StubSpeechSynthesisUtterance {
            text: string;
            lang = '';
            rate = 1;
            voice: (typeof voices)[number] | null = null;
            onend: ((ev: Event) => void) | null = null;
            onerror: ((ev: Event) => void) | null = null;
            onboundary: ((ev: Event) => void) | null = null;
            constructor(text = '') {
              this.text = text;
            }
          }
          const stubSynthesis = {
            speak() {},
            pause() {},
            resume() {},
            cancel() {},
            getVoices() {
              return [...voices];
            },
            addEventListener() {},
            removeEventListener() {},
          };
          Object.defineProperty(window, 'SpeechSynthesisUtterance', {
            configurable: true,
            writable: true,
            value: StubSpeechSynthesisUtterance,
          });
          Object.defineProperty(window, 'speechSynthesis', {
            configurable: true,
            writable: true,
            value: stubSynthesis,
          });
        });

        await page.goto('/');

        await page.locator('#epub-file-input').setInputFiles({
          name: 'lantern-harbor.epub',
          mimeType: 'application/epub+zip',
          buffer: createReflowableWithExternalLinkEpub(),
        });
        await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
        await waitForChapterFrameWithText(
          page,
          'The harbor bells rang softly across the water at dusk.',
        );

        const assertMinimumTargetSize = async (selector: string): Promise<void> => {
          const locator = page.locator(selector);
          await locator.scrollIntoViewIfNeeded();
          await expect(locator, `${vp.label} ${selector} visible`).toBeVisible();
          const box = await locator.boundingBox();
          expect(box, `${vp.label} ${selector} boundingBox`).not.toBeNull();
          expect(box!.width, `${vp.label} ${selector} width >= 24px`).toBeGreaterThanOrEqual(24);
          expect(box!.height, `${vp.label} ${selector} height >= 24px`).toBeGreaterThanOrEqual(24);
        };

        const assertNoHorizontalOverflow = async (phase: string): Promise<void> => {
          const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
          expect(scrollWidth, `${vp.label} (${phase}) page scrollWidth`).toBeLessThanOrEqual(vp.width);
        };

        // 1. Read-aloud controls bar checkbox and label
        await toggleReadAloud(page);
        await expect(page.locator('#read-aloud-controls')).toBeVisible();

        const barMetrics = await page.locator('.read-aloud-bar').evaluate((el) => ({
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          width: el.getBoundingClientRect().width,
        }));
        expect(
          barMetrics.scrollWidth,
          `${vp.label} .read-aloud-bar scrollWidth <= clientWidth`,
        ).toBeLessThanOrEqual(barMetrics.clientWidth);
        expect(barMetrics.width, `${vp.label} .read-aloud-bar fits viewport`).toBeLessThanOrEqual(vp.width);

        await assertMinimumTargetSize('label.read-aloud-bar-checkbox');
        await assertMinimumTargetSize('input#read-aloud-announce-images');
        await assertNoHorizontalOverflow('read-aloud bar');

        // 2. Settings -> Display tab checkbox and wrapping label
        await openReadingSettings(page);
        await expect(page.locator('#typography-panel')).toBeVisible();

        await assertMinimumTargetSize('label[for="typography-keep-justified"]');
        await assertMinimumTargetSize('input#typography-keep-justified');
        await assertNoHorizontalOverflow('Display settings tab');

        // 3. Settings -> AI tab checkboxes and labels
        await page.locator('#settings-tab-ai').click();
        await expect(page.locator('#settings-tabpanel-ai')).toBeVisible();

        await assertMinimumTargetSize('label[for="ai-enabled-toggle"]');
        await assertMinimumTargetSize('input#ai-enabled-toggle');
        await assertNoHorizontalOverflow('AI settings tab');

        await page.locator('#ai-illustrations-heading').scrollIntoViewIfNeeded();
        await page.locator('#ai-illustrations-heading').click();
        await expect(page.locator('#ai-illustrations-content')).toBeVisible();

        await assertMinimumTargetSize('label[for="ai-illustrations-enabled-toggle"]');
        await assertMinimumTargetSize('input#ai-illustrations-enabled-toggle');
        await assertNoHorizontalOverflow('AI illustrations subsection');

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('720x600 keeps docked panels in side-by-side grid without vertical or horizontal overflow', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 720, height: 600 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');

      await page.locator('#epub-file-input').setInputFiles({
        name: 'lantern-harbor.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableWithExternalLinkEpub(),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
      await waitForChapterFrameWithText(
        page,
        'The harbor bells rang softly across the water at dusk.',
      );

      const bottomSheet = page.locator('#reader-bottom-sheet');
      const cramped26dvhCap = 600 * 0.26;

      const measureDockedPanel = async (panelId: string) =>
        page.evaluate((id) => {
          const panel = document.getElementById(id);
          const body = document.querySelector<HTMLElement>('.reader-body');
          if (!panel || !body) {
            throw new Error(`Expected #${id} and .reader-body to be present`);
          }
          const panelRect = panel.getBoundingClientRect();
          const bodyStyle = getComputedStyle(body);
          return {
            bodyDisplay: bodyStyle.display,
            height: panelRect.height,
            clientHeight: panel.clientHeight,
            scrollHeight: panel.scrollHeight,
            docScrollWidth: document.documentElement.scrollWidth,
          };
        }, panelId);

      // 1. Notes panel
      await toggleNotesPanel(page);
      await expect(page.locator('#notes-panel')).toBeVisible();
      await expect(bottomSheet).toBeHidden();

      const notesMetrics = await measureDockedPanel('notes-panel');
      expect(notesMetrics.bodyDisplay).toBe('grid');
      expect(notesMetrics.scrollHeight).toBeLessThanOrEqual(notesMetrics.clientHeight + 1);
      expect(notesMetrics.height).toBeGreaterThan(cramped26dvhCap);
      expect(notesMetrics.docScrollWidth).toBeLessThanOrEqual(720);
      await runAxeScan(page, testInfo, '720x600 docked notes panel');

      // 2. Reading settings (typography) panel
      await openReadingSettings(page);
      await expect(page.locator('#typography-panel')).toBeVisible();
      await expect(bottomSheet).toBeHidden();

      const typographyMetrics = await measureDockedPanel('typography-panel');
      expect(typographyMetrics.bodyDisplay).toBe('grid');
      expect(typographyMetrics.height).toBeGreaterThan(cramped26dvhCap);
      expect(typographyMetrics.docScrollWidth).toBeLessThanOrEqual(720);
      await runAxeScan(page, testInfo, '720x600 docked typography panel');

      // 3. Who's who panel
      await toggleWhosWho(page);
      await expect(page.locator('#whos-who-panel')).toBeVisible();
      await expect(bottomSheet).toBeHidden();

      const whosWhoMetrics = await measureDockedPanel('whos-who-panel');
      expect(whosWhoMetrics.bodyDisplay).toBe('grid');
      expect(whosWhoMetrics.height).toBeGreaterThan(cramped26dvhCap);
      expect(whosWhoMetrics.docScrollWidth).toBeLessThanOrEqual(720);
      await runAxeScan(page, testInfo, "720x600 docked who's who panel");

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('preserves or gracefully relocates keyboard focus across responsive breakpoint transitions', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 1280, height: 720 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');

      await page.locator('#epub-file-input').setInputFiles({
        name: 'lantern-harbor.epub',
        mimeType: 'application/epub+zip',
        buffer: createReflowableWithExternalLinkEpub(),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
      await waitForChapterFrameWithText(
        page,
        'The harbor bells rang softly across the water at dusk.',
      );

      // 1. 1280x720 -> 800x720 with #search-toggle focused: hidden into overflow -> focus moves to #more-menu-button
      await page.locator('#search-toggle').focus();
      await expect(page.locator('#search-toggle')).toBeFocused();
      await page.setViewportSize({ width: 800, height: 720 });
      await expect(page.locator('#search-toggle')).toBeHidden();
      await expect(page.locator('#more-menu-button')).toBeFocused();

      // 2. 1280x720 -> 390x844 with #toc-toggle focused: reparented into #reader-floating-bar -> stays focused
      await page.setViewportSize({ width: 1280, height: 720 });
      await expect(page.locator('#toc-toggle')).toBeVisible();
      await page.locator('#toc-toggle').focus();
      await expect(page.locator('#toc-toggle')).toBeFocused();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('#reader-floating-bar')).toBeVisible();
      await expect(page.locator('#toc-toggle')).toBeFocused();

      // 3. 1280x720 -> 390x844 with #toc-panel open and #toc-tab-contents focused: reparented into bottom sheet -> stays focused
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.locator('#toc-toggle').click();
      await expect(page.locator('#toc-panel')).toBeVisible();
      await expect(page.locator('#reader-bottom-sheet')).toBeHidden();
      await page.locator('#toc-tab-contents').focus();
      await expect(page.locator('#toc-tab-contents')).toBeFocused();

      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('#reader-bottom-sheet')).toBeVisible();
      await expect(page.locator('#toc-tab-contents')).toBeFocused();

      // 4. 390x844 -> 1280x720 with #bottom-sheet-close focused: sheet closes on widen -> focus moves into docked #toc-panel (off BODY)
      await page.locator('#bottom-sheet-close').focus();
      await expect(page.locator('#bottom-sheet-close')).toBeFocused();

      await page.setViewportSize({ width: 1280, height: 720 });
      await expect(page.locator('#reader-bottom-sheet')).toBeHidden();
      await expect(page.locator('#toc-panel')).toBeVisible();
      const activeAfterWiden = await page.evaluate(() => {
        const active = document.activeElement;
        const tocPanel = document.getElementById('toc-panel');
        return {
          tagName: active?.tagName ?? null,
          id: active?.id ?? null,
          insideTocPanel: Boolean(active && tocPanel && tocPanel.contains(active)),
        };
      });
      expect(activeAfterWiden.tagName).not.toBe('BODY');
      expect(activeAfterWiden.insideTocPanel).toBe(true);

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });
});
