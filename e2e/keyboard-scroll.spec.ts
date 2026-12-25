import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, runAxeScan } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';

function createLongChapterEpub(options: { readonly withInternalLink: boolean; readonly title?: string }): Buffer {
  const title = options.title ?? (options.withInternalLink ? 'The Long Harbor With Link' : 'The Long Linkless Harbor');

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:99999999-1111-4222-8333-444444444444</dc:identifier>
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
        <li><a href="chapter1.xhtml">Chapter 1: Long Passage</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: The Bell Tower</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const paragraphs = Array.from({ length: 30 }, (_, index) => {
    const num = index + 1;
    if (options.withInternalLink && num === 1) {
      return `<p>Paragraph ${num}: The harbor bells rang softly across the dark water. See <a id="cross-ref" href="chapter2.xhtml">Chapter 2: The Bell Tower</a> for the rest of the watch log, while the tide rose steadily against the granite seawall.</p>`;
    }
    return `<p>Paragraph ${num}: Lanterns swayed along the breakwater as the evening mist rolled through the narrow stone alleys above the quay, carrying the salt scent of the outer bay and the slow rhythm of distant buoys.</p>`;
  }).join('\n    ');

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Long Passage</title></head>
  <body>
    <h1>Chapter 1: Long Passage</h1>
    ${paragraphs}
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: The Bell Tower</title></head>
  <body>
    <h1>Chapter 2: The Bell Tower</h1>
    <p>You arrived at the bell tower above the harbor.</p>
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

async function getPaginatorScrollTop(page: Page): Promise<number> {
  return page.evaluate(() => {
    const paginator = document.querySelector('foliate-paginator') as (HTMLElement & { start?: number }) | null;
    if (!paginator || typeof paginator.start !== 'number') {
      throw new Error('foliate-paginator not found or missing start getter');
    }
    return paginator.start;
  });
}

async function getViewportOutlineMetrics(page: Page): Promise<{ outlineStyle: string; outlineWidth: number }> {
  return page.evaluate(() => {
    const viewport = document.getElementById('reader-viewport');
    if (!viewport) throw new Error('#reader-viewport not found');
    const style = getComputedStyle(viewport);
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth) || 0,
    };
  });
}

test.describe('Keyboard scrolling and focusable reader viewport', () => {
  test('scrolls a long chapter immediately after opening a book with PageDown, ArrowDown, and Space', async ({
    page,
  }) => {
    const cspErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && /content security policy|csp/i.test(msg.text())) {
        cspErrors.push(msg.text());
      }
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'long-chapter.epub',
      mimeType: 'application/epub+zip',
      buffer: createLongChapterEpub({ withInternalLink: false }),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Long Linkless Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Paragraph 30:');

    // #reader-viewport must hold focus immediately after book open with a visible focus outline
    await expect(page.locator('#reader-viewport')).toBeFocused();
    const outline = await getViewportOutlineMetrics(page);
    expect(outline.outlineStyle).not.toBe('none');
    expect(outline.outlineWidth).toBeGreaterThan(0);

    const initialScrollTop = await getPaginatorScrollTop(page);
    expect(initialScrollTop).toBe(0);

    // PageDown increases scrollTop
    await page.keyboard.press('PageDown');
    await expect
      .poll(() => getPaginatorScrollTop(page), {
        timeout: 3_000,
        message: 'Expected PageDown to scroll #container down from 0',
      })
      .toBeGreaterThan(initialScrollTop);
    const afterPageDown = await getPaginatorScrollTop(page);

    // ArrowDown increases scrollTop further
    await page.keyboard.press('ArrowDown');
    await expect
      .poll(() => getPaginatorScrollTop(page), {
        timeout: 3_000,
        message: 'Expected ArrowDown to increase #container.scrollTop further',
      })
      .toBeGreaterThan(afterPageDown);
    const afterArrowDown = await getPaginatorScrollTop(page);

    // Space increases scrollTop further
    await page.keyboard.press('Space');
    await expect
      .poll(() => getPaginatorScrollTop(page), {
        timeout: 3_000,
        message: 'Expected Space to increase #container.scrollTop further',
      })
      .toBeGreaterThan(afterArrowDown);

    // Must remain on Section 1 of 2 (no accidental chapter jump)
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    expect(cspErrors).toEqual([]);
  });

  test('does not snap PageDown scroll back to 0 when paginator re-renders during or right after scrolling', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'long-chapter-rerender.epub',
      mimeType: 'application/epub+zip',
      buffer: createLongChapterEpub({ withInternalLink: false }),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Long Linkless Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Paragraph 30:');
    await expect(page.locator('#reader-viewport')).toBeFocused();
    expect(await getPaginatorScrollTop(page)).toBe(0);

    // Press PageDown and immediately trigger paginator.render() as ResizeObserver/fonts.ready would
    await page.keyboard.press('PageDown');
    await page.evaluate(() => {
      const paginator = document.querySelector('foliate-paginator') as (HTMLElement & { render?: () => void }) | null;
      paginator?.render?.();
    });

    await expect
      .poll(() => getPaginatorScrollTop(page), {
        timeout: 3_000,
        message: 'Expected PageDown scroll to survive paginator.render() during scroll',
      })
      .toBeGreaterThan(0);

    // Trigger another render() after scroll progresses and verify it does not snap back to 0
    await page.evaluate(() => {
      const paginator = document.querySelector('foliate-paginator') as (HTMLElement & { render?: () => void }) | null;
      paginator?.render?.();
    });
    expect(await getPaginatorScrollTop(page)).toBeGreaterThan(0);
  });

  test('scrolls a long chapter while an internal chapter link has focus and still activates the link with Enter', async ({
    page,
  }) => {
    const cspErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && /content security policy|csp/i.test(msg.text())) {
        cspErrors.push(msg.text());
      }
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'long-chapter-link.epub',
      mimeType: 'application/epub+zip',
      buffer: createLongChapterEpub({ withInternalLink: true }),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'The Long Harbor With Link' })).toBeVisible();
    const ch1Frame = await waitForChapterFrameWithText(page, 'Paragraph 30:');

    // Press Tab until the internal chapter link holds focus
    let linkFocused = false;
    for (let step = 0; step < 10; step += 1) {
      await page.keyboard.press('Tab');
      linkFocused = await ch1Frame.evaluate(() => document.activeElement?.id === 'cross-ref');
      if (linkFocused) break;
    }
    expect(linkFocused, 'Expected Tab to move focus onto the internal chapter link').toBe(true);

    const initialScrollTop = await getPaginatorScrollTop(page);
    expect(initialScrollTop).toBe(0);

    // PageDown scrolls while link holds focus
    await page.keyboard.press('PageDown');
    await expect
      .poll(() => getPaginatorScrollTop(page), {
        timeout: 3_000,
        message: 'Expected PageDown to scroll while internal chapter link has focus',
      })
      .toBeGreaterThan(initialScrollTop);
    const afterPageDown = await getPaginatorScrollTop(page);

    // ArrowDown scrolls further while link holds focus
    await page.keyboard.press('ArrowDown');
    await expect
      .poll(() => getPaginatorScrollTop(page), {
        timeout: 3_000,
        message: 'Expected ArrowDown to scroll further while internal chapter link has focus',
      })
      .toBeGreaterThan(afterPageDown);
    const afterArrowDown = await getPaginatorScrollTop(page);

    // Space scrolls further while link holds focus
    await page.keyboard.press('Space');
    await expect
      .poll(() => getPaginatorScrollTop(page), {
        timeout: 3_000,
        message: 'Expected Space to scroll further while internal chapter link has focus',
      })
      .toBeGreaterThan(afterArrowDown);

    // Enter still activates the focused internal link and navigates to Chapter 2
    await page.keyboard.press('Enter');
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'You arrived at the bell tower above the harbor.');
    expect(cspErrors).toEqual([]);
  });

  const themeModes = A11Y_MODES.filter((mode) =>
    ['desktop light', 'desktop dark', 'forced-colors high contrast'].includes(mode.name),
  );

  for (const mode of themeModes) {
    test(`link-free chapter shows focus ring on #reader-viewport, scrolls with PageDown/Home/End, and avoids BODY focus drop in ${mode.name}`, async ({
      browser,
    }, testInfo) => {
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
        const cspErrors: string[] = [];
        page.on('console', (msg) => {
          if (msg.type() === 'error' && /content security policy|csp/i.test(msg.text())) {
            cspErrors.push(msg.text());
          }
        });

        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: 'link-free-long.epub',
          mimeType: 'application/epub+zip',
          buffer: createLongChapterEpub({ withInternalLink: false }),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'The Long Linkless Harbor' })).toBeVisible();
        await waitForChapterFrameWithText(page, 'Paragraph 30:');

        // Focus the last toolbar button (Next section), then Tab into #reader-viewport
        await page.getByRole('button', { name: 'Next section' }).focus();
        await page.keyboard.press('Tab');
        await expect(page.locator('#reader-viewport')).toBeFocused();

        // Assert visible non-zero focus outline on #reader-viewport
        const outline = await getViewportOutlineMetrics(page);
        expect(outline.outlineStyle, `Expected visible outlineStyle in ${mode.name}`).not.toBe('none');
        expect(outline.outlineWidth, `Expected non-zero outlineWidth in ${mode.name}`).toBeGreaterThan(0);

        // Scroll with PageDown, End, and Home
        await page.keyboard.press('PageDown');
        await expect
          .poll(() => getPaginatorScrollTop(page), {
            timeout: 3_000,
            message: `Expected PageDown to scroll in ${mode.name}`,
          })
          .toBeGreaterThan(0);
        const afterPageDown = await getPaginatorScrollTop(page);

        await page.keyboard.press('End');
        await expect
          .poll(() => getPaginatorScrollTop(page), {
            timeout: 3_000,
            message: `Expected End to scroll toward bottom in ${mode.name}`,
          })
          .toBeGreaterThan(afterPageDown);

        await page.keyboard.press('Home');
        await expect
          .poll(() => getPaginatorScrollTop(page), {
            timeout: 3_000,
            message: `Expected Home to return scrollTop to 0 in ${mode.name}`,
          })
          .toBe(0);

        // Verify Tab traversal from toolbar through #reader-viewport does not drop focus to BODY mid-region
        // nor land on an unstyled shadow host (foliate-paginator)
        await page.getByRole('button', { name: 'Back to library' }).focus();
        const visited: string[] = [];
        for (let step = 0; step < 11; step += 1) {
          await page.keyboard.press('Tab');
          const activeTag = await page.evaluate(() => {
            const el = document.activeElement;
            if (!el) return 'NULL';
            return el.id ? `#${el.id}` : el.tagName;
          });
          visited.push(activeTag);
          if (activeTag === '#reader-viewport') {
            break;
          }
        }
        expect(visited).toContain('#reader-viewport');
        expect(visited).not.toContain('BODY');
        expect(visited).not.toContain('FOLIATE-PAGINATOR');

        // Zero axe-core violations and zero CSP errors
        await runAxeScan(page, testInfo, `${mode.name} (keyboard-scroll reader)`);
        expect(cspErrors).toEqual([]);
        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }
});
