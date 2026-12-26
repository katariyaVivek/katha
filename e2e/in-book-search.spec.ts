import type { Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility, runAxeScan } from './a11y';
import { expect, test } from './fixtures';

function createSearchableEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee</dc:identifier>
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

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Loomings</title></head>
  <body>
    <h1>Chapter 1: Loomings</h1>
    <p>Call me Ishmael. Some years ago I thought I would sail about a little and see the watery part of the world.</p>
    <p>Chief among these motives was the overwhelming idea of the great <em>whale</em> himself. Such a portentous monster roused all my curiosity.</p>
    <p>Two and two there floated into my inmost soul endless processions of the <a href="#phantom-note">whale</a>, one grand hooded phantom.</p>
    <p id="phantom-note">A passing reference to the white leviathan.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: The Spouter-Inn</title></head>
  <body>
    <h1>Chapter 2: The Spouter-Inn</h1>
    <p>Entering that gable-ended Spouter-Inn, you found yourself in a wide, low, straggling entry.</p>
    <p>It was a boggy, soggy, squitchy picture truly, enough to drive a whale out of his senses.</p>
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

function createFixedLayoutSearchEpub(): Buffer {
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
    <dc:title>Fixed Atlas</dc:title>
    <dc:creator>Cartographer</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:layout">pre-paginated</meta>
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

  const p1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Plate 1</title>
    <meta name="viewport" content="width=600, height=800"/>
  </head>
  <body><h1>Plate 1: Northern Coast</h1><p>Calm waters near the harbor.</p></body>
</html>`;

  const p2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Plate 2</title>
    <meta name="viewport" content="width=600, height=800"/>
  </head>
  <body><h1>Plate 2: Deep Trench</h1><p>Charted compass bearing toward the lantern reef.</p></body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page1.xhtml', data: p1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page2.xhtml', data: p2, method: ZIP_METHOD_DEFLATE },
  ]);
}

function createHostileNonContentEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:66666666-7777-4888-8999-000000000000</dc:identifier>
    <dc:title>Hostile Non-Content Book</dc:title>
    <dc:creator>Tester</dc:creator>
    <dc:language>en</dc:language>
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
  <head>
    <title>canarytoken in head title</title>
    <style>.canarytoken { color: red; }</style>
  </head>
  <body>
    <script>window.__searchXss = "canarytoken";</script>
    <noscript>canarytoken inside noscript</noscript>
    <template><p>canarytoken inside template</p></template>
    <p>Only this visible canarytoken paragraph should appear in results.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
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
  await expect(page.locator('#section-indicator')).toBeVisible();
}

async function countOverlayerHighlightRects(page: Page): Promise<number> {
  return page.evaluate(() => {
    const paginator = document.querySelector('foliate-paginator') as
      | (Element & { getContents?: () => Array<{ overlayer?: { element?: SVGElement } }> })
      | null;
    const contents = paginator?.getContents?.() ?? [];
    let total = 0;
    for (const item of contents) {
      total += item?.overlayer?.element?.querySelectorAll('rect').length ?? 0;
    }
    return total;
  });
}

async function inspectSearchHighlightOverlay(page: Page): Promise<{
  readonly groupCount: number;
  readonly fill: string | null;
  readonly fillOpacity: string | null;
  readonly strokeAttr: string | null;
  readonly strokeWidth: string | null;
  readonly computedStroke: string | null;
  readonly forcedColorAdjust: string;
} | null> {
  return page.evaluate(() => {
    const paginator = document.querySelector('foliate-paginator') as
      | (Element & { getContents?: () => Array<{ overlayer?: { element?: SVGElement } }> })
      | null;
    const contents = paginator?.getContents?.() ?? [];
    for (const item of contents) {
      const svg = item?.overlayer?.element;
      if (!svg) continue;
      const groups = svg.querySelectorAll('g[data-katha-search-highlight="true"]');
      if (groups.length === 0) continue;
      const g = groups[0] as SVGGElement;
      const fillRect = g.querySelector('[data-katha-search-part="fill"]');
      const underline = g.querySelector('[data-katha-search-part="underline"]');
      const computedStroke = underline ? getComputedStyle(underline).stroke : null;
      return {
        groupCount: groups.length,
        fill: fillRect?.getAttribute('fill') ?? null,
        fillOpacity: fillRect?.getAttribute('fill-opacity') ?? null,
        strokeAttr: underline?.getAttribute('stroke') ?? null,
        strokeWidth: underline?.getAttribute('stroke-width') ?? null,
        computedStroke,
        forcedColorAdjust: g.style.getPropertyValue('forced-color-adjust'),
      };
    }
    return null;
  });
}

test.describe('In-book docked search side panel', () => {
  test('searches across chapters, announces counts, highlights active match, and handles keyboard/panel rules offline', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await openEpubBuffer(page, createSearchableEpub(), 'moby-dick.epub');

    // Track any requests during search (must be zero)
    const searchRequests: string[] = [];
    page.on('request', (req) => {
      if (!req.url().startsWith('blob:') && !req.url().startsWith('data:')) {
        searchRequests.push(req.url());
      }
    });

    // Switch to paginated mode so we can also verify arrow-key guard
    await page.locator('#reading-mode').selectOption('paginated');

    const searchToggle = page.locator('#search-toggle');
    const searchPanel = page.locator('#search-panel');
    const searchInput = page.locator('#search-input');
    const searchStatus = page.locator('#search-status');
    const resultButtons = page.locator('#search-results .search-result-button');

    await expect(searchToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(searchToggle).toHaveAttribute('aria-controls', 'search-panel');
    await expect(searchPanel).toBeHidden();

    // Open search panel from toolbar button
    await searchToggle.click();
    await expect(searchPanel).toBeVisible();
    await expect(searchToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(searchInput).toBeFocused();

    // Submit query and verify live region + snippets
    await searchInput.fill('whale');
    await page.locator('#search-submit').click();

    await expect(searchStatus).toHaveText('3 results for "whale"');
    await expect(resultButtons).toHaveCount(3);
    await expect(resultButtons.nth(0).locator('.search-result-chapter')).toHaveText('Chapter 1: Loomings');
    await expect(resultButtons.nth(0).locator('mark')).toHaveText('whale');
    await expect(resultButtons.nth(2).locator('.search-result-chapter')).toHaveText('Chapter 2: The Spouter-Inn');

    // Arrow keys inside search panel must not turn pages
    const indicatorBefore = await page.locator('#section-indicator').textContent();
    await searchInput.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('PageDown');
    await expect(page.locator('#section-indicator')).toHaveText(indicatorBefore ?? 'Section 1 of 2');

    // Activate result in Chapter 2 -> navigates across chapters and highlights match
    await resultButtons.nth(2).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await expect(resultButtons.nth(2)).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('#reader-viewport')).toBeFocused();
    await expect.poll(() => countOverlayerHighlightRects(page)).toBeGreaterThan(0);

    // Zero results announcement
    await searchInput.fill('xyzzy');
    await page.locator('#search-submit').click();
    await expect(searchStatus).toHaveText('No results for "xyzzy"');
    await expect(resultButtons).toHaveCount(0);

    // Re-search and activate a match, then press Escape -> closes panel, clears highlights, focuses #search-toggle
    await searchInput.fill('whale');
    await page.locator('#search-submit').click();
    await expect(resultButtons).toHaveCount(3);
    await resultButtons.nth(0).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect.poll(() => countOverlayerHighlightRects(page)).toBeGreaterThan(0);

    await page.keyboard.press('Escape');
    await expect(searchPanel).toBeHidden();
    await expect(searchToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(searchToggle).toBeFocused();
    await expect.poll(() => countOverlayerHighlightRects(page)).toBe(0);

    // Ctrl+F re-opens search panel and focuses input
    await page.keyboard.press('Control+f');
    await expect(searchPanel).toBeVisible();
    await expect(searchInput).toBeFocused();

    // Mutual exclusion: opening TOC closes Search
    await page.locator('#toc-toggle').click();
    await expect(page.locator('#toc-panel')).toBeVisible();
    await expect(searchPanel).toBeHidden();
    await expect(searchToggle).toHaveAttribute('aria-expanded', 'false');

    // Mutual exclusion: opening Search closes TOC, then opening Reading settings closes Search
    await searchToggle.click();
    await expect(searchPanel).toBeVisible();
    await expect(page.locator('#toc-panel')).toBeHidden();

    await page.locator('#typography-toggle').click();
    await expect(page.locator('#typography-panel')).toBeVisible();
    await expect(searchPanel).toBeHidden();

    expect(searchRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('navigates cleanly on fixed-layout EPUBs without overlay errors', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await openEpubBuffer(page, createFixedLayoutSearchEpub(), 'fixed-atlas.epub');

    await page.locator('#search-toggle').click();
    await page.locator('#search-input').fill('lantern reef');
    await page.locator('#search-submit').click();

    await expect(page.locator('#search-status')).toHaveText('1 result for "lantern reef"');
    await page.locator('#search-results .search-result-button').first().click();

    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    expect(pageErrors).toEqual([]);
  });

  test('excludes head, script, style, noscript, and template text from search results', async ({ page }) => {
    await openEpubBuffer(page, createHostileNonContentEpub(), 'hostile-search.epub');

    await page.locator('#search-toggle').click();
    await page.locator('#search-input').fill('canarytoken');
    await page.locator('#search-submit').click();

    await expect(page.locator('#search-status')).toHaveText('1 result for "canarytoken"');
    const results = page.locator('#search-results .search-result-button');
    await expect(results).toHaveCount(1);
    await expect(results.first()).toContainText('Only this visible canarytoken paragraph');

    const xssTriggered = await page.evaluate(() => (window as { __searchXss?: unknown }).__searchXss ?? null);
    expect(xssTriggered).toBeNull();
  });

  for (const mode of A11Y_MODES) {
    test(`passes accessibility checks with search panel open in ${mode.name}`, async ({ page }, testInfo) => {
      await page.setViewportSize(mode.viewport);
      await page.emulateMedia({
        colorScheme: mode.colorScheme,
        forcedColors: mode.forcedColors,
        reducedMotion: mode.reducedMotion,
      });

      await openEpubBuffer(page, createSearchableEpub(), 'moby-a11y.epub');
      await page.locator('#search-toggle').click();
      await page.locator('#search-input').fill('whale');
      await page.locator('#search-submit').click();
      await expect(page.locator('#search-results .search-result-button')).toHaveCount(3);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, mode);
    });
  }

  for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
    test(`passes axe-core checks with search panel open in ${theme} theme`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await openEpubBuffer(page, createSearchableEpub(), `moby-${theme}.epub`);

      await page.locator('#typography-toggle').click();
      await page.locator('#typography-theme').selectOption(theme);

      await page.locator('#search-toggle').click();
      await page.locator('#search-input').fill('whale');
      await page.locator('#search-submit').click();
      await expect(page.locator('#search-results .search-result-button')).toHaveCount(3);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `search ${theme} theme`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
    });
  }

  test('renders theme-aware search highlights with solid underline on text and links and redraws live on media/layout changes', async ({
    page,
  }, testInfo) => {
    const expectedPalettes = {
      light: { fill: '#f59e0b', fillOpacity: '0.24', stroke: '#92400e' },
      sepia: { fill: '#f59e0b', fillOpacity: '0.22', stroke: '#78350f' },
      dark: { fill: '#fbbf24', fillOpacity: '0.24', stroke: '#fcd34d' },
      'high-contrast': { fill: '#fde047', fillOpacity: '0.20', stroke: '#ffffff' },
    } as const;

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createSearchableEpub(), 'moby-theme-highlights.epub');

    for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
      await page.locator('#typography-toggle').click();
      await page.locator('#typography-theme').selectOption(theme);

      await page.locator('#search-toggle').click();
      await page.locator('#search-input').fill('whale');
      await page.locator('#search-submit').click();
      const results = page.locator('#search-results .search-result-button');
      await expect(results).toHaveCount(3);

      const expected = expectedPalettes[theme];

      // Activate match on normal text (index 0) and then on link (index 1)
      for (const matchIndex of [0, 1]) {
        await results.nth(matchIndex).click();
        await expect.poll(() => inspectSearchHighlightOverlay(page)).toMatchObject({
          groupCount: 1,
          fill: expected.fill,
          fillOpacity: expected.fillOpacity,
          strokeAttr: expected.stroke,
          strokeWidth: '2',
        });
        const overlay = await inspectSearchHighlightOverlay(page);
        expect(overlay?.computedStroke).not.toBeNull();
        expect(overlay?.computedStroke).not.toBe('none');
      }

      await runAxeScan(page, testInfo, `active search highlight on link (${theme})`);
    }

    // Live redraw on forced-colors media query toggle without re-clicking the search result
    await page.emulateMedia({ forcedColors: 'active', colorScheme: 'dark' });
    await expect.poll(() => inspectSearchHighlightOverlay(page)).toMatchObject({
      groupCount: 1,
      fill: 'Mark',
      fillOpacity: '0.20',
      strokeAttr: 'Highlight',
      strokeWidth: '2',
      forcedColorAdjust: 'none',
    });

    await page.emulateMedia({ forcedColors: 'none', colorScheme: 'dark' });
    await expect.poll(() => inspectSearchHighlightOverlay(page)).toMatchObject({
      groupCount: 1,
      fill: expectedPalettes['high-contrast'].fill,
      fillOpacity: expectedPalettes['high-contrast'].fillOpacity,
      strokeAttr: expectedPalettes['high-contrast'].stroke,
      strokeWidth: '2',
      forcedColorAdjust: '',
    });

    // Live redraw on layout switch (scrolled -> paginated) preserves themed highlight
    await page.locator('#reading-mode').selectOption('paginated');
    await expect.poll(() => inspectSearchHighlightOverlay(page)).toMatchObject({
      groupCount: 1,
      fill: expectedPalettes['high-contrast'].fill,
      fillOpacity: expectedPalettes['high-contrast'].fillOpacity,
      strokeAttr: expectedPalettes['high-contrast'].stroke,
      strokeWidth: '2',
    });
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`uses system colors and non-none stroke for active search highlight under forced-colors (${colorScheme})`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.emulateMedia({
        colorScheme,
        forcedColors: 'active',
        reducedMotion: 'no-preference',
      });

      await openEpubBuffer(page, createSearchableEpub(), `moby-fc-${colorScheme}.epub`);
      await page.locator('#search-toggle').click();
      await page.locator('#search-input').fill('whale');
      await page.locator('#search-submit').click();
      const results = page.locator('#search-results .search-result-button');
      await expect(results).toHaveCount(3);

      // Activate search match inside link
      await results.nth(1).click();
      await expect.poll(() => inspectSearchHighlightOverlay(page)).toMatchObject({
        groupCount: 1,
        fill: 'Mark',
        fillOpacity: '0.20',
        strokeAttr: 'Highlight',
        strokeWidth: '2',
        forcedColorAdjust: 'none',
      });

      const overlay = await inspectSearchHighlightOverlay(page);
      expect(overlay?.fill).not.toBe('#f59e0b');
      expect(overlay?.strokeAttr).not.toBe('#f59e0b');
      expect(overlay?.computedStroke).not.toBeNull();
      expect(overlay?.computedStroke).not.toBe('none');

      await runAxeScan(page, testInfo, `active search highlight forced-colors (${colorScheme})`);
    });
  }
});
