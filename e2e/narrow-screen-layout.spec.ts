import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { checkAccessibility, runAxeScan } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';
import {
  closeReadingSettings,
  openReadingSettings,
  selectReadingLayout,
  toggleNotesPanel,
  toggleSearch,
  toggleWhosWho,
} from './toolbar-helpers';

interface SimpleChapter {
  readonly id: string;
  readonly href: string;
  readonly title: string;
  readonly bodyHtml: string;
}

function createSyntheticEpub(opts: {
  readonly title: string;
  readonly author: string;
  readonly language: string;
  readonly chapters: readonly SimpleChapter[];
  readonly pageList?: readonly { readonly href: string; readonly label: string }[];
}): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const manifestItems = opts.chapters
    .map((c) => `    <item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml"/>`)
    .join('\n');
  const spineItems = opts.chapters.map((c) => `    <itemref idref="${c.id}"/>`).join('\n');
  const navItems = opts.chapters.map((c) => `      <li><a href="${c.href}">${c.title}</a></li>`).join('\n');

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:narrow-${opts.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}</dc:identifier>
    <dc:title>${opts.title}</dc:title>
    <dc:creator>${opts.author}</dc:creator>
    <dc:language>${opts.language}</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
${manifestItems}
  </manifest>
  <spine>
${spineItems}
  </spine>
</package>`;

  const pageListNav =
    opts.pageList && opts.pageList.length > 0
      ? `\n    <nav epub:type="page-list">\n      <h1>Pages</h1>\n      <ol>\n${opts.pageList
          .map((p) => `        <li><a href="${p.href}">${p.label}</a></li>`)
          .join('\n')}\n      </ol>\n    </nav>`
      : '';

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${opts.language}">
  <head><title>Table of Contents</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
${navItems}
      </ol>
    </nav>${pageListNav}
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    ...opts.chapters.map((c) => ({
      name: `OEBPS/${c.href}`,
      data: `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${opts.language}">
  <head><title>${c.title}</title></head>
  <body>${c.bodyHtml}</body>
</html>`,
      method: ZIP_METHOD_DEFLATE as 8,
    })),
  ]);
}

function buildNarrowTestEpub(): Buffer {
  const longPara =
    'Extraordinary meteorological instruments clicked softly inside the maritime observatory while Clara Vance and Captain Thomas Mercer studied the tide tables beside the granite breakwater. ';
  const repeated = longPara.repeat(12);
  return createSyntheticEpub({
    title: 'The Lantern Harbor',
    author: 'Mira Solis',
    language: 'en',
    chapters: [
      {
        id: 'ch1',
        href: 'ch1.xhtml',
        title: 'Chapter 1: Fog at the Pier',
        bodyHtml: `
          <style>
            p.justified { text-align: justify; }
            p.centered { text-align: center; }
          </style>
          <h1 id="ch1-title">Chapter 1: Fog at the Pier</h1>
          <p id="p-justified" class="justified">${repeated}</p>
          <p id="p-centered" class="centered">Centered epigraph line</p>
          <p id="p-footnote-holder">See the <a id="fn-link" epub:type="noteref" href="#fn1">harbor note</a> for tide details.</p>
          <p id="p-more" class="justified">${repeated}</p>
          <aside id="fn1" epub:type="footnote"><p>Tide measurements were recorded at midnight.</p></aside>
        `,
      },
      {
        id: 'ch2',
        href: 'ch2.xhtml',
        title: 'Chapter 2: The Bell Buoy',
        bodyHtml: `
          <h1>Chapter 2: The Bell Buoy</h1>
          <p id="ch2-p1" class="justified">${repeated}</p>
        `,
      },
    ],
  });
}

async function waitForChapterFrameWithText(page: Page, expectedText: string): Promise<Frame> {
  let matchedFrame: Frame | null = null;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          if (frame === page.mainFrame()) continue;
          const text = await frame
            .locator('body')
            .innerText()
            .catch(() => '');
          if (text.includes(expectedText)) {
            matchedFrame = frame;
            return true;
          }
        }
        return false;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return matchedFrame!;
}

async function uploadAndOpenBook(page: Page, epub: Buffer, name = 'lantern-harbor.epub'): Promise<Frame> {
  await page.locator('#epub-file-input').setInputFiles({
    name,
    mimeType: 'application/epub+zip',
    buffer: epub,
  });
  await expect(page.locator('#reader-view')).toBeVisible({ timeout: 15_000 });
  return waitForChapterFrameWithText(page, 'Chapter 1: Fog at the Pier');
}

test.describe('Narrow-screen layout, modal bottom sheets, typography, and touch navigation', () => {
  test('edge-to-edge book without card border or horizontal overflow at 390x844 and 320x640', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const epub = buildNarrowTestEpub();

    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 640 },
    ]) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: vp,
      });
      const guard = await installOfflineGuard(context);
      try {
        const page = await context.newPage();
        await page.goto('/');

        // Verify viewport-fit=cover meta tag
        const viewportMeta = await page.locator('meta[name="viewport"]').getAttribute('content');
        expect(viewportMeta).toContain('viewport-fit=cover');

        await uploadAndOpenBook(page, epub);

        const metrics = await page.evaluate(() => {
          const viewportEl = document.getElementById('reader-viewport')!;
          const rect = viewportEl.getBoundingClientRect();
          const style = getComputedStyle(viewportEl);
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            left: rect.left,
            right: rect.right,
            borderLeft: style.borderLeftWidth,
            borderRight: style.borderRightWidth,
          };
        });

        expect(metrics.scrollWidth).toBeLessThanOrEqual(vp.width);
        expect(metrics.left).toBeLessThanOrEqual(1);
        expect(metrics.right).toBeGreaterThanOrEqual(vp.width - 1);
        expect(metrics.borderLeft).toBe('0px');
        expect(metrics.borderRight).toBe('0px');

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('keeps publisher fixed-width figures and their captions inside the text column on phones', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    // Many Gutenberg books give illustration blocks a fixed pixel width wider than a phone,
    // which pushed centred and right-aligned captions past the right edge of the screen.
    const epub = createSyntheticEpub({
      title: 'The Wide Plate',
      author: 'Mira Solis',
      language: 'en',
      chapters: [
        {
          id: 'ch1',
          href: 'ch1.xhtml',
          title: 'Chapter 1: The Plate',
          bodyHtml: `
            <style>
              .figcenter { width: 550px; margin: 1em auto; text-align: center; }
              .caption p.right { text-align: right; }
            </style>
            <h1>Chapter 1: The Plate</h1>
            <p>The harbour lay quiet under the morning fog while the bell buoy rang.</p>
            <div id="wide-figure" class="figcenter" role="figure" aria-labelledby="wide-caption">
              <div class="caption" id="wide-caption">
                <p>“Walked back with them”</p>
                <p id="wide-credit" class="right">[Engraved 1894 for the harbour edition of the tide tables]</p>
              </div>
            </div>
            <p>After the plate, the chapter continued with ordinary prose about the pier.</p>
          `,
        },
      ],
    });

    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 640 },
    ]) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: vp,
      });
      const guard = await installOfflineGuard(context);
      try {
        const page = await context.newPage();
        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: 'wide-plate.epub',
          mimeType: 'application/epub+zip',
          buffer: epub,
        });
        await expect(page.locator('#reader-view')).toBeVisible({ timeout: 15_000 });
        const frame = await waitForChapterFrameWithText(page, 'Chapter 1: The Plate');
        await expect(frame.locator('#wide-credit')).toBeVisible();

        const metrics = await frame.evaluate(() => {
          const body = document.body;
          const bodyRect = body.getBoundingClientRect();
          const style = getComputedStyle(body);
          const contentRight = bodyRect.right - parseFloat(style.paddingRight);
          const figure = document.getElementById('wide-figure')!.getBoundingClientRect();
          const credit = document.getElementById('wide-credit')!;
          const range = document.createRange();
          range.selectNodeContents(credit);
          const textRects = Array.from(range.getClientRects());
          return {
            contentRight,
            figureRight: figure.right,
            textRight: Math.max(...textRects.map((r) => r.right)),
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
          };
        });

        expect(metrics.figureRight).toBeLessThanOrEqual(metrics.contentRight + 1);
        expect(metrics.textRight).toBeLessThanOrEqual(metrics.contentRight + 1);
        expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('constrains padded figures, fixed-width figcaptions, and nowrap tables at 360x780 and 640x360 in paginated and scrolled modes', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const epub = createSyntheticEpub({
      title: 'The Harbor Atlas',
      author: 'Mira Solis',
      language: 'en',
      chapters: [
        {
          id: 'ch1',
          href: 'ch1.xhtml',
          title: 'Chapter 1: Charts and Tables',
          bodyHtml: `
            <style>
              figure.padded-plate {
                width: 100%;
                margin: 1rem 0;
                padding: 12px 28px;
                border: 2px solid #888;
              }
              figcaption.fixed-caption {
                width: 650px;
                padding: 4px 12px;
                margin: 0.5rem 0 0;
              }
              table.wide-schedule {
                border-collapse: collapse;
                margin: 1rem 0;
              }
              table.wide-schedule th,
              table.wide-schedule td {
                white-space: nowrap;
                padding: 4px 8px;
                border: 1px solid #888;
              }
              table.narrow-summary {
                border-collapse: collapse;
                margin: 1rem 0;
              }
              table.narrow-summary th,
              table.narrow-summary td {
                padding: 4px 8px;
                border: 1px solid #888;
              }
            </style>
            <h1>Chapter 1: Charts and Tables</h1>
            <figure id="padded-figure" class="padded-plate">
              <p>Diagram of the breakwater lighthouse and tidal basin.</p>
              <figcaption id="fixed-figcaption" class="fixed-caption">
                Plate IV — Northern Sounding Chart surveyed for the winter coastal almanac.
              </figcaption>
            </figure>
            <table id="nowrap-table" class="wide-schedule">
              <caption>Winter Ferry Schedule</caption>
              <thead>
                <tr>
                  <th>Departure Pier</th>
                  <th>Arrival Harbor</th>
                  <th>Vessel Class</th>
                  <th>Seasonal Notes</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td style="white-space: nowrap;">North Granite Breakwater</td>
                  <td>Outer Lantern Anchorage</td>
                  <td>Steam Packet</td>
                  <td>Operates daily when foghorn visibility exceeds two nautical miles</td>
                </tr>
              </tbody>
            </table>
            <table id="narrow-table" class="narrow-summary">
              <caption>Key</caption>
              <thead>
                <tr><th>Code</th><th>Flag</th></tr>
              </thead>
              <tbody>
                <tr><td>A</td><td>Clear</td></tr>
              </tbody>
            </table>
          `,
        },
      ],
    });

    for (const vp of [
      { width: 360, height: 780 },
      { width: 640, height: 360 },
    ]) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: vp,
      });
      const guard = await installOfflineGuard(context);
      try {
        const page = await context.newPage();
        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: 'harbor-atlas.epub',
          mimeType: 'application/epub+zip',
          buffer: epub,
        });
        await expect(page.locator('#reader-view')).toBeVisible({ timeout: 15_000 });

        for (const layout of ['scrolled', 'paginated'] as const) {
          await selectReadingLayout(page, layout);
          const frame = await waitForChapterFrameWithText(page, 'Chapter 1: Charts and Tables');
          await expect(frame.locator('#padded-figure')).toBeVisible();
          await expect(frame.locator('#fixed-figcaption')).toBeVisible();
          await expect(frame.locator('#nowrap-table')).toBeVisible();

          // Verify table ARIA semantics remain intact (not stripped by display: block)
          const scheduleTable = frame.getByRole('table', { name: 'Winter Ferry Schedule' });
          await expect(scheduleTable).toBeVisible();
          await expect(scheduleTable.getByRole('columnheader', { name: 'Departure Pier' })).toBeVisible();
          await expect(scheduleTable.getByRole('cell', { name: 'Steam Packet' })).toBeVisible();

          const metrics = await frame.evaluate((mode) => {
            const docEl = document.documentElement;
            const body = document.body;
            const bodyStyle = getComputedStyle(body);
            const docStyle = getComputedStyle(docEl);
            const parsedColWidth = Number.parseFloat(docStyle.columnWidth);
            const hasMultiColumn = mode === 'paginated' && Number.isFinite(parsedColWidth) && parsedColWidth > 0;
            const columnWidth = hasMultiColumn ? parsedColWidth : docEl.clientWidth;
            const maxContentWidth =
              columnWidth - Number.parseFloat(bodyStyle.paddingLeft) - Number.parseFloat(bodyStyle.paddingRight);

            const maxFragmentWidth = (el: Element): number => {
              const rects = Array.from(el.getClientRects());
              if (rects.length === 0) return el.getBoundingClientRect().width;
              return Math.max(...rects.map((r) => r.width));
            };

            const fig = document.getElementById('padded-figure')!;
            const cap = document.getElementById('fixed-figcaption')!;
            const wideTable = document.getElementById('nowrap-table')!;
            const narrowTable = document.getElementById('narrow-table')!;
            const firstWideCell = wideTable.querySelector('tbody td')!;

            return {
              scrollWidth: docEl.scrollWidth,
              clientWidth: docEl.clientWidth,
              maxContentWidth,
              figWidth: maxFragmentWidth(fig),
              capWidth: maxFragmentWidth(cap),
              wideTableWidth: maxFragmentWidth(wideTable),
              narrowTableWidth: maxFragmentWidth(narrowTable),
              wideTableDisplay: getComputedStyle(wideTable).display,
              wideCellWhiteSpace: getComputedStyle(firstWideCell).whiteSpace,
            };
          }, layout);

          if (layout === 'scrolled') {
            expect(metrics.scrollWidth, `${vp.width}x${vp.height} scrolled doc overflow`).toBeLessThanOrEqual(
              metrics.clientWidth,
            );
          }
          expect(metrics.figWidth, `${vp.width}x${vp.height} ${layout} padded figure width`).toBeLessThanOrEqual(
            metrics.maxContentWidth + 1,
          );
          expect(metrics.capWidth, `${vp.width}x${vp.height} ${layout} fixed figcaption width`).toBeLessThanOrEqual(
            metrics.maxContentWidth + 1,
          );
          expect(metrics.wideTableWidth, `${vp.width}x${vp.height} ${layout} nowrap table width`).toBeLessThanOrEqual(
            metrics.maxContentWidth + 1,
          );
          expect(metrics.wideTableDisplay).toBe('table');
          expect(metrics.wideCellWhiteSpace).toBe('normal');
          // Normal narrow table sizes to content rather than stretching to full column width
          expect(metrics.narrowTableWidth, `${vp.width}x${vp.height} ${layout} narrow table sizes to content`).toBeLessThan(
            metrics.maxContentWidth - 40,
          );
        }

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('constrains preformatted blocks with unbroken lines at 360x640 in paginated and scrolled modes', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const unbrokenToken = 'https://example.invalid/' + 'veryLongUnbrokenSegmentOfCodeIdentifier_'.repeat(6) + 'end';
    const epub = createSyntheticEpub({
      title: 'The Signal Manual',
      author: 'Arun Patel',
      language: 'en',
      chapters: [
        {
          id: 'ch1',
          href: 'ch1.xhtml',
          title: 'Chapter 1: Telemetry Listings',
          bodyHtml: `
            <style>
              pre.wide-listing {
                width: 720px;
                padding: 12px 24px;
                border: 1px solid #888;
                white-space: pre;
              }
              pre.wide-listing code {
                white-space: pre;
              }
            </style>
            <h1>Chapter 1: Telemetry Listings</h1>
            <pre id="wide-pre" class="wide-listing"><code id="wide-code">${unbrokenToken}</code></pre>
            <pre id="indented-pre">  first line\n    second line</pre>
          `,
        },
      ],
    });

    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 360, height: 640 },
    });
    const guard = await installOfflineGuard(context);
    try {
      const page = await context.newPage();
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'signal-manual.epub',
        mimeType: 'application/epub+zip',
        buffer: epub,
      });
      await expect(page.locator('#reader-view')).toBeVisible({ timeout: 15_000 });

      for (const layout of ['scrolled', 'paginated'] as const) {
        await selectReadingLayout(page, layout);
        const frame = await waitForChapterFrameWithText(page, 'Chapter 1: Telemetry Listings');
        await expect(frame.locator('#wide-pre')).toBeVisible();
        await expect(frame.locator('#wide-code')).toBeVisible();
        await expect(frame.locator('#indented-pre')).toBeVisible();

        const metrics = await frame.evaluate((mode) => {
          const docEl = document.documentElement;
          const body = document.body;
          const bodyStyle = getComputedStyle(body);
          const docStyle = getComputedStyle(docEl);
          const parsedColWidth = Number.parseFloat(docStyle.columnWidth);
          const hasMultiColumn = mode === 'paginated' && Number.isFinite(parsedColWidth) && parsedColWidth > 0;
          const columnWidth = hasMultiColumn ? parsedColWidth : docEl.clientWidth;
          const maxContentWidth =
            columnWidth - Number.parseFloat(bodyStyle.paddingLeft) - Number.parseFloat(bodyStyle.paddingRight);

          const maxFragmentWidth = (el: Element): number => {
            const rects = Array.from(el.getClientRects());
            if (rects.length === 0) return el.getBoundingClientRect().width;
            return Math.max(...rects.map((r) => r.width));
          };

          const widePre = document.getElementById('wide-pre')!;
          const wideCode = document.getElementById('wide-code')!;
          const indentedPre = document.getElementById('indented-pre')!;

          return {
            scrollWidth: docEl.scrollWidth,
            clientWidth: docEl.clientWidth,
            maxContentWidth,
            preWidth: maxFragmentWidth(widePre),
            codeWidth: maxFragmentWidth(wideCode),
            preWhiteSpace: getComputedStyle(widePre).whiteSpace,
            codeWhiteSpace: getComputedStyle(wideCode).whiteSpace,
            preOverflowWrap: getComputedStyle(widePre).overflowWrap,
            indentedWhiteSpace: getComputedStyle(indentedPre).whiteSpace,
          };
        }, layout);

        expect(metrics.scrollWidth, `360x640 ${layout} doc overflow`).toBeLessThanOrEqual(metrics.clientWidth);
        expect(metrics.preWidth, `360x640 ${layout} pre width`).toBeLessThanOrEqual(metrics.maxContentWidth + 1);
        expect(metrics.codeWidth, `360x640 ${layout} nested code width`).toBeLessThanOrEqual(
          metrics.maxContentWidth + 1,
        );
        expect(metrics.preWhiteSpace).toBe('pre-wrap');
        expect(metrics.codeWhiteSpace).toBe('pre-wrap');
        expect(metrics.preOverflowWrap).toBe('anywhere');
        expect(metrics.indentedWhiteSpace).toBe('pre-wrap');
      }

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('constrains wide block and inline MathML equations with local horizontal scroll in scrolled mode', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const epub = createSyntheticEpub({
      title: 'Harmonic Analysis Notes',
      author: 'Lin Chen',
      language: 'en',
      chapters: [
        {
          id: 'ch1',
          href: 'ch1.xhtml',
          title: 'Chapter 1: Spectral Series',
          bodyHtml: `
            <h1>Chapter 1: Spectral Series</h1>
            <p>Consider the expanded multi-term series with tall fractions and radicals:</p>
            <math id="wide-block-math" xmlns="http://www.w3.org/1998/Math/MathML" display="block">
              <mrow>
                <mi>F</mi>
                <mo>(</mo><mi>x</mi><mo>)</mo>
                <mo>=</mo>
                <munderover>
                  <mo>&#x2211;</mo>
                  <mrow><mi>k</mi><mo>=</mo><mn>1</mn></mrow>
                  <mi>&#x221E;</mi>
                </munderover>
                <mfrac>
                  <msqrt><mrow><msup><mi>&#x03B1;</mi><mrow><mn>2</mn><mi>k</mi></mrow></msup><mo>+</mo><msup><mi>&#x03B2;</mi><mrow><mn>2</mn><mi>k</mi></mrow></msup></mrow></msqrt>
                  <mrow><msup><mi>k</mi><mn>2</mn></msup><mo>+</mo><mn>1</mn></mrow>
                </mfrac>
                <mo>&#x22C5;</mo>
                <mi>cos</mi><mo>(</mo><mn>2</mn><mi>&#x03C0;</mi><mi>k</mi><mi>x</mi><mo>)</mo>
                <mo>+</mo>
                <mfrac>
                  <mrow><msub><mi>&#x03B3;</mi><mn>1</mn></msub><msup><mi>x</mi><mn>4</mn></msup><mo>+</mo><msub><mi>&#x03B3;</mi><mn>2</mn></msub><msup><mi>x</mi><mn>3</mn></msup><mo>+</mo><msub><mi>&#x03B3;</mi><mn>3</mn></msub><msup><mi>x</mi><mn>2</mn></msup><mo>+</mo><msub><mi>&#x03B3;</mi><mn>4</mn></msub><mi>x</mi><mo>+</mo><msub><mi>&#x03B3;</mi><mn>5</mn></msub></mrow>
                  <mrow><msqrt><mrow><msup><mi>x</mi><mn>2</mn></msup><mo>+</mo><mn>1</mn></mrow></msqrt><mo>+</mo><msqrt><mrow><msup><mi>x</mi><mn>2</mn></msup><mo>+</mo><mn>4</mn></mrow></msqrt></mrow>
                </mfrac>
                <mo>+</mo>
                <msubsup><mo>&#x222B;</mo><mn>0</mn><mi>x</mi></msubsup>
                <msup><mi>e</mi><mrow><mo>-</mo><msup><mi>t</mi><mn>2</mn></msup></mrow></msup>
                <mi>d</mi><mi>t</mi>
              </mrow>
            </math>
            <p>A short block identity stays unclipped without scrollbars:</p>
            <math id="short-block-math" xmlns="http://www.w3.org/1998/Math/MathML" display="block">
              <mrow>
                <mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup>
              </mrow>
            </math>
            <p>
              Inline expression:
              <math id="wide-inline-math" xmlns="http://www.w3.org/1998/Math/MathML">
                <mrow>
                  <mi>S</mi><mo>(</mo><mi>n</mi><mo>)</mo><mo>=</mo>
                  <msub><mi>a</mi><mn>1</mn></msub><msub><mi>b</mi><mn>1</mn></msub><mo>+</mo>
                  <msub><mi>a</mi><mn>2</mn></msub><msub><mi>b</mi><mn>2</mn></msub><mo>+</mo>
                  <msub><mi>a</mi><mn>3</mn></msub><msub><mi>b</mi><mn>3</mn></msub><mo>+</mo>
                  <msub><mi>a</mi><mn>4</mn></msub><msub><mi>b</mi><mn>4</mn></msub><mo>+</mo>
                  <msub><mi>a</mi><mn>5</mn></msub><msub><mi>b</mi><mn>5</mn></msub><mo>+</mo>
                  <msub><mi>a</mi><mn>6</mn></msub><msub><mi>b</mi><mn>6</mn></msub><mo>+</mo>
                  <msub><mi>a</mi><mn>7</mn></msub><msub><mi>b</mi><mn>7</mn></msub><mo>+</mo>
                  <msub><mi>a</mi><mn>8</mn></msub><msub><mi>b</mi><mn>8</mn></msub><mo>+</mo>
                  <msub><mi>a</mi><mn>9</mn></msub><msub><mi>b</mi><mn>9</mn></msub><mo>+</mo>
                  <msub><mi>a</mi><mn>10</mn></msub><msub><mi>b</mi><mn>10</mn></msub>
                </mrow>
              </math>
              continues in prose.
            </p>
          `,
        },
      ],
    });

    const cases = [
      { viewport: { width: 360, height: 640 }, fontScaleClicks: 0, expectedFontPct: '100%' },
      { viewport: { width: 640, height: 360 }, fontScaleClicks: 10, expectedFontPct: '200%' },
    ] as const;

    for (const testCase of cases) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: testCase.viewport,
      });
      const guard = await installOfflineGuard(context);
      try {
        const page = await context.newPage();
        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: 'harmonic-analysis.epub',
          mimeType: 'application/epub+zip',
          buffer: epub,
        });
        await expect(page.locator('#reader-view')).toBeVisible({ timeout: 15_000 });
        await selectReadingLayout(page, 'scrolled');

        let frame = await waitForChapterFrameWithText(page, 'Chapter 1: Spectral Series');
        await expect(frame.locator('#wide-block-math')).toBeVisible();

        if (testCase.fontScaleClicks > 0) {
          const initialFontSize = await frame.evaluate(() =>
            Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
          );
          await openReadingSettings(page);
          const increaseBtn = page.locator('#typography-font-size-increase');
          await expect(increaseBtn).toBeVisible();
          for (let i = 0; i < testCase.fontScaleClicks; i += 1) {
            await increaseBtn.click();
          }
          await expect(page.locator('#typography-font-size-value')).toHaveText(testCase.expectedFontPct);
          const sheetClose = page.locator('#bottom-sheet-close');
          if (await sheetClose.isVisible()) {
            await sheetClose.click();
            await expect(page.locator('#reader-bottom-sheet')).toBeHidden();
          } else {
            await closeReadingSettings(page);
          }
          frame = await waitForChapterFrameWithText(page, 'Chapter 1: Spectral Series');
          await expect
            .poll(async () =>
              frame.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize)),
            )
            .toBeGreaterThan(initialFontSize * 1.5);
        }

        const metrics = await frame.evaluate(() => {
          const docEl = document.documentElement;
          const body = document.body;
          const bodyStyle = getComputedStyle(body);
          const maxContentWidth =
            docEl.clientWidth - Number.parseFloat(bodyStyle.paddingLeft) - Number.parseFloat(bodyStyle.paddingRight);

          const wideBlock = document.getElementById('wide-block-math')!;
          const shortBlock = document.getElementById('short-block-math')!;
          const wideInline = document.getElementById('wide-inline-math')!;

          const wideBlockStyle = getComputedStyle(wideBlock);
          const wideInlineStyle = getComputedStyle(wideInline);

          return {
            scrollWidth: docEl.scrollWidth,
            clientWidth: docEl.clientWidth,
            maxContentWidth,
            wideBlockOverflowX: wideBlockStyle.overflowX,
            wideBlockOverflowY: wideBlockStyle.overflowY,
            wideBlockRectWidth: wideBlock.getBoundingClientRect().width,
            wideBlockScrollWidth: wideBlock.scrollWidth,
            wideBlockClientWidth: wideBlock.clientWidth,
            shortBlockScrollWidth: shortBlock.scrollWidth,
            shortBlockClientWidth: shortBlock.clientWidth,
            wideInlineOverflowX: wideInlineStyle.overflowX,
            wideInlineRectWidth: wideInline.getBoundingClientRect().width,
          };
        });

        const label = `${testCase.viewport.width}x${testCase.viewport.height} (${testCase.expectedFontPct})`;
        expect(metrics.scrollWidth, `${label} document horizontal overflow`).toBeLessThanOrEqual(metrics.clientWidth);
        expect(metrics.wideBlockOverflowX, `${label} block math overflowX`).toBe('auto');
        expect(metrics.wideBlockOverflowY, `${label} block math must not clip vertically`).not.toBe('hidden');
        expect(metrics.wideBlockRectWidth, `${label} block math width`).toBeLessThanOrEqual(
          metrics.maxContentWidth + 1,
        );
        expect(metrics.wideBlockScrollWidth, `${label} wide block math scrolls locally`).toBeGreaterThan(
          metrics.wideBlockClientWidth,
        );
        expect(metrics.shortBlockScrollWidth, `${label} short block math needs no scroll`).toBeLessThanOrEqual(
          metrics.shortBlockClientWidth + 1,
        );
        expect(metrics.wideInlineOverflowX, `${label} inline math overflowX`).toBe('auto');
        expect(metrics.wideInlineRectWidth, `${label} inline math width`).toBeLessThanOrEqual(
          metrics.maxContentWidth + 1,
        );

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('a touch swipe scrolls the Reading settings AI tab inside the bottom sheet at 390x844', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await uploadAndOpenBook(page, buildNarrowTestEpub());

      await openReadingSettings(page);
      await page.getByRole('tab', { name: 'AI' }).click();
      const content = page.locator('#reader-bottom-sheet-content');
      await expect(page.locator('#settings-tabpanel-ai')).toBeVisible();

      // The sheet must be the one scroller: no nested box may trap the swipe.
      const overflow = await content.evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(overflow).toBeGreaterThan(0);

      // Drag a finger up through the middle of the sheet with raw touch events.
      const box = (await content.boundingBox())!;
      const x = Math.round(box.x + box.width / 2);
      const startY = Math.round(box.y + box.height * 0.8);
      const endY = Math.round(box.y + box.height * 0.2);
      const cdp = await context.newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: startY }] });
      for (let y = startY - 20; y >= endY; y -= 20) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('all side panels open as modal bottom sheets with inert background, expand/close, swipe-down, and focus return', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 390, height: 844 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await uploadAndOpenBook(page, buildNarrowTestEpub());

      const sheet = page.locator('#reader-bottom-sheet');
      const handle = page.locator('.bottom-sheet-handle');
      const expandBtn = page.locator('#bottom-sheet-expand');
      const closeBtn = page.locator('#bottom-sheet-close');

      const panels = [
        {
          id: 'toc',
          open: async () => page.locator('#toc-toggle').click(),
          returnFocusSelector: '#toc-toggle',
          label: 'Table of contents',
          panel: '#toc-panel',
        },
        {
          id: 'settings',
          open: async () => openReadingSettings(page),
          returnFocusSelector: '#more-menu-button',
          label: 'Reading settings',
          panel: '#typography-panel',
        },
        {
          id: 'search',
          open: async () => toggleSearch(page),
          returnFocusSelector: '#search-toggle',
          label: 'Search in book',
          panel: '#search-panel',
        },
        {
          id: 'notes',
          open: async () => toggleNotesPanel(page),
          returnFocusSelector: '#more-menu-button',
          label: 'Notes',
          panel: '#notes-panel',
        },
        {
          id: 'whosWho',
          open: async () => toggleWhosWho(page),
          returnFocusSelector: '#whos-who-toggle',
          label: "Who's who",
          panel: '#whos-who-panel',
        },
      ];

      for (const { id, open, returnFocusSelector, label, panel } of panels) {
        await open();
        await expect(sheet).toBeVisible();
        await expect(sheet).toHaveAttribute('role', 'dialog');
        await expect(sheet).toHaveAttribute('aria-modal', 'true');
        await expect(sheet).toHaveAttribute('aria-label', label);
        await expect(handle).toBeVisible();
        await expect(page.locator(panel)).toBeVisible();

        if (id === 'settings') {
          const sheetStyles = await page.evaluate(() => {
            const sheetEl = document.getElementById('reader-bottom-sheet')!;
            const computed = getComputedStyle(sheetEl);
            const rootStyle = getComputedStyle(document.documentElement);
            return {
              topLeftRadius: computed.borderTopLeftRadius,
              topRightRadius: computed.borderTopRightRadius,
              bg: computed.backgroundColor,
              bodyBg: getComputedStyle(document.body).backgroundColor,
              shadow: computed.boxShadow,
              sheetRadiusVar: rootStyle.getPropertyValue('--sheet-radius').trim(),
            };
          });
          expect(sheetStyles.topLeftRadius).toBe('16px');
          expect(sheetStyles.topRightRadius).toBe('16px');
          expect(sheetStyles.bg).not.toBe(sheetStyles.bodyBg);
          expect(sheetStyles.shadow).not.toBe('none');
          expect(sheetStyles.sheetRadiusVar).toBe('1rem');

          // Overriding shared theme custom properties updates the bottom sheet dynamically
          const themeSurfaceBg = await page.evaluate(() => {
            const root = document.documentElement;
            root.style.setProperty('--surface', '#ebe6dc');
            const bg = getComputedStyle(document.getElementById('reader-bottom-sheet')!).backgroundColor;
            root.style.removeProperty('--surface');
            return bg;
          });
          expect(themeSurfaceBg).toBe('rgb(235, 230, 220)');
        }

        // Background toolbar and reader body are inert while sheet is open
        await expect(page.locator('.reader-toolbar')).toHaveAttribute('inert', '');
        await expect(page.locator('#reader-body')).toHaveAttribute('inert', '');

        // Focus moved inside the modal sheet
        const focusInsideSheet = await page.evaluate(() => {
          const sheetEl = document.getElementById('reader-bottom-sheet');
          return Boolean(sheetEl && sheetEl.contains(document.activeElement));
        });
        expect(focusInsideSheet).toBe(true);

        // Half-height by default, expands with Expand button
        const halfHeight = (await sheet.boundingBox())!.height;
        expect(halfHeight).toBeLessThan(844 * 0.7);
        await expandBtn.click();
        await expect(expandBtn).toHaveAttribute('aria-expanded', 'true');
        await page.waitForTimeout(220);
        const expandedHeight = (await sheet.boundingBox())!.height;
        expect(expandedHeight).toBeGreaterThan(halfHeight + 100);

        // Close via Escape and verify focus returns to trigger + inert removed
        await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
        await expect(page.locator('.reader-toolbar')).not.toHaveAttribute('inert', '');
        await expect(page.locator(returnFocusSelector)).toBeFocused();
      }

      // Close via Close button
      await openReadingSettings(page);
      await expect(sheet).toBeVisible();
      await closeBtn.click();
      await expect(sheet).toBeHidden();
      await expect(page.locator('#more-menu-button')).toBeFocused();

      // Close via swipe down on drag handle
      await toggleNotesPanel(page);
      await expect(sheet).toBeVisible();
      await page.evaluate(() => {
        const chrome = document.querySelector('.bottom-sheet-chrome')!;
        chrome.dispatchEvent(
          new PointerEvent('pointerdown', { pointerId: 7, clientY: 380, pointerType: 'touch', bubbles: true }),
        );
        chrome.dispatchEvent(
          new PointerEvent('pointermove', { pointerId: 7, clientY: 500, pointerType: 'touch', bubbles: true }),
        );
        chrome.dispatchEvent(
          new PointerEvent('pointerup', { pointerId: 7, clientY: 500, pointerType: 'touch', bubbles: true }),
        );
      });
      await expect(sheet).toBeHidden();
      await expect(page.locator('#more-menu-button')).toBeFocused();

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('keeps #status-bar and #error-region non-inert and exposes status announcements while bottom sheet is open at 360x640 and 640x360', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const epub = createSyntheticEpub({
      title: 'The Lantern Harbor',
      author: 'Mira Solis',
      language: 'en',
      chapters: [
        {
          id: 'ch1',
          href: 'ch1.xhtml',
          title: 'Chapter 1: Fog at the Pier',
          bodyHtml: `
            <span epub:type="pagebreak" id="p1" title="1"></span>
            <h1>Chapter 1: Fog at the Pier</h1>
            <p>Harbor lanterns flickered along the wet stone breakwater.</p>
            <span epub:type="pagebreak" id="p2" title="2"></span>
            <p>The tide bell rang twice across the channel.</p>
          `,
        },
        {
          id: 'ch2',
          href: 'ch2.xhtml',
          title: 'Chapter 2: The Bell Buoy',
          bodyHtml: `
            <span epub:type="pagebreak" id="p3" title="3"></span>
            <h1>Chapter 2: The Bell Buoy</h1>
            <p>A steady south wind cleared the morning mist.</p>
          `,
        },
      ],
      pageList: [
        { href: 'ch1.xhtml#p1', label: '1' },
        { href: 'ch1.xhtml#p2', label: '2' },
        { href: 'ch2.xhtml#p3', label: '3' },
      ],
    });

    for (const vp of [
      { width: 360, height: 640 },
      { width: 640, height: 360 },
    ]) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: vp,
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await page.goto('/');
        await uploadAndOpenBook(page, epub, 'lantern-harbor-pages.epub');

        await page.locator('#toc-toggle').click();
        const sheet = page.locator('#reader-bottom-sheet');
        await expect(sheet).toBeVisible();

        // Background toolbar and reader body are inert, while top-level live regions stay active
        await expect(page.locator('.reader-toolbar')).toHaveAttribute('inert', '');
        await expect(page.locator('#reader-body')).toHaveAttribute('inert', '');
        await expect(page.locator('#status-bar')).not.toHaveAttribute('inert', '');
        await expect(page.locator('#error-region')).not.toHaveAttribute('inert', '');

        const liveRegionInertState = await page.evaluate(() => ({
          statusBarInert: (document.getElementById('status-bar') as HTMLElement & { inert?: boolean })?.inert ?? null,
          errorRegionInert:
            (document.getElementById('error-region') as HTMLElement & { inert?: boolean })?.inert ?? null,
        }));
        expect(liveRegionInertState.statusBarInert, `${vp.width}x${vp.height} #status-bar inert`).toBe(false);
        expect(liveRegionInertState.errorRegionInert, `${vp.width}x${vp.height} #error-region inert`).toBe(false);

        // Switch to Pages tab inside the open bottom sheet and submit an invalid print page
        await page.getByRole('tab', { name: 'Pages' }).click();
        const pageInput = page.getByLabel('Go to print page');
        await expect(pageInput).toBeVisible();
        await pageInput.fill('999');
        await page.locator('#page-jump-submit').click();

        // Bottom sheet stays open and accessibility tree exposes the status message
        await expect(sheet).toBeVisible();
        const statusLocator = page.getByRole('status');
        await expect(statusLocator).toContainText('Print page "999" not found.');
        const statusSnapshot = await page.locator('#status-bar').ariaSnapshot();
        expect(statusSnapshot, `${vp.width}x${vp.height} status ariaSnapshot`).toContain(
          'status: Print page "999" not found.',
        );

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('switches justified text to left-aligned + hyphens: auto on narrow screens with keepJustified opt-in', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 390, height: 844 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      const frame = await uploadAndOpenBook(page, buildNarrowTestEpub());

      // Default narrow behavior: justified paragraphs become start/left + hyphens: auto, centered stays centered
      const initialStyles = await frame.evaluate(() => {
        const just = getComputedStyle(document.getElementById('p-justified')!);
        const centered = getComputedStyle(document.getElementById('p-centered')!);
        return {
          justAlign: just.textAlign,
          justHyphens: just.hyphens,
          centeredAlign: centered.textAlign,
        };
      });
      expect(['start', 'left']).toContain(initialStyles.justAlign);
      expect(initialStyles.justHyphens).toBe('auto');
      expect(initialStyles.centeredAlign).toBe('center');

      // Opt in to keep justified text
      await openReadingSettings(page);
      const checkbox = page.locator('#typography-keep-justified');
      await expect(checkbox).toBeVisible();
      await expect(checkbox).not.toBeChecked();
      await checkbox.check();
      await expect(checkbox).toBeChecked();
      await page.locator('#bottom-sheet-close').click();

      await expect
        .poll(async () => {
          return frame.evaluate(() => getComputedStyle(document.getElementById('p-justified')!).textAlign);
        })
        .toBe('justify');

      // Persists after reload
      await page.reload();
      await expect(page.locator('#reader-view')).toBeVisible({ timeout: 15_000 });
      await openReadingSettings(page);
      await expect(page.locator('#typography-keep-justified')).toBeChecked();
      await page.locator('#bottom-sheet-close').click();

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('paginated tap zones, horizontal swipes, chrome toggle, and footnote/selection guards work on phone', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 390, height: 844 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      const frame = await uploadAndOpenBook(page, buildNarrowTestEpub());

      // Switch to paginated mode
      await selectReadingLayout(page, 'paginated');
      await page.waitForTimeout(300);

      // Equivalent Hide controls button is visible in paginated mode
      const chromeToggle = page.locator('#reader-chrome-toggle');
      await expect(chromeToggle).toBeVisible();
      await expect(chromeToggle).toHaveText('Hide controls');

      // Floating controls use a soft shadow via shared tokens
      const floatingStyles = await page.evaluate(() => {
        const btn = document.getElementById('reader-chrome-toggle')!;
        const style = getComputedStyle(btn);
        return {
          shadow: style.boxShadow,
        };
      });
      expect(floatingStyles.shadow).not.toBe('none');

      // Middle-third tap hides reader controls and announces it
      const viewportBox = (await page.locator('#reader-viewport').boundingBox())!;
      const tapY = viewportBox.y + 24;
      await page.mouse.click(viewportBox.x + viewportBox.width * 0.5, tapY);
      await expect(page.locator('.reader-toolbar')).toBeHidden();
      await expect(chromeToggle).toBeVisible();
      await expect(chromeToggle).toHaveText('Show controls');

      // Activating Show controls button restores reader controls
      await chromeToggle.click();
      await expect(page.locator('.reader-toolbar')).toBeVisible();
      await expect(chromeToggle).toHaveText('Hide controls');

      // Right-third tap advances page and announces new position
      await page.mouse.click(viewportBox.x + viewportBox.width * 0.88, tapY);
      await expect(page.locator('#status-region')).toContainText(/Next page|Section/i);

      // Left-third tap goes back and announces position
      await page.mouse.click(viewportBox.x + viewportBox.width * 0.12, tapY);
      await expect(page.locator('#status-region')).toContainText(/Previous page|Section/i);

      // Horizontal swipe left advances page
      await page.evaluate(() => {
        const vp = document.getElementById('reader-viewport')!;
        vp.dispatchEvent(new PointerEvent('pointerdown', { clientX: 320, clientY: 400, pointerType: 'touch', bubbles: true }));
        vp.dispatchEvent(new PointerEvent('pointerup', { clientX: 180, clientY: 404, pointerType: 'touch', bubbles: true }));
      });
      await expect(page.locator('#status-region')).toContainText(/Next page|Section/i);

      // Footnote link tap opens footnote dialog instead of being stolen by tap zone
      const fnLink = frame.locator('#fn-link');
      if (await fnLink.isVisible().catch(() => false)) {
        await fnLink.click();
        await expect(page.locator('#footnote-dialog')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('#footnote-dialog')).toBeHidden();
      }

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('library displays one-column large cover cards and keeps Open EPUB button reachable on scroll', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 390, height: 844 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');

      // Load 3 books so the library scrolls
      for (const [idx, title] of ['The Lantern Harbor', 'The Northern Chronicles', 'Sea Glass Almanac'].entries()) {
        const epub = createSyntheticEpub({
          title,
          author: `Author ${idx + 1}`,
          language: 'en',
          chapters: [{ id: 'c1', href: 'c1.xhtml', title: 'Chapter 1', bodyHtml: `<p>${title} opening text.</p>` }],
        });
        await page.locator('#epub-file-input').setInputFiles({
          name: `book-${idx + 1}.epub`,
          mimeType: 'application/epub+zip',
          buffer: epub,
        });
        await expect(page.locator('#reader-view')).toBeVisible({ timeout: 15_000 });
        await page.locator('#back-to-library').click();
        await expect(page.locator('#library-view')).toBeVisible();
      }

      const items = page.locator('.book-item');
      await expect(items).toHaveCount(3);

      // Verify one-column layout, full-width hairline row dividers, floating sticky dropzone, and large cover cards
      const layout = await page.evaluate(() => {
        const listEl = document.getElementById('book-list')!;
        const listRect = listEl.getBoundingClientRect();
        const cardEls = Array.from(document.querySelectorAll<HTMLElement>('.book-item'));
        const cards = cardEls.map((el) => el.getBoundingClientRect());
        const firstCardStyle = getComputedStyle(cardEls[0]!);
        const covers = Array.from(document.querySelectorAll<HTMLElement>('.book-cover')).map((el) => el.getBoundingClientRect());
        const dropzoneEl = document.getElementById('epub-dropzone')!;
        const dropzoneStyle = getComputedStyle(dropzoneEl);
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          listWidth: listRect.width,
          cards,
          firstCardBorderBottom: firstCardStyle.borderBottomWidth,
          firstCardBorderLeft: firstCardStyle.borderLeftWidth,
          firstCardRadius: firstCardStyle.borderRadius,
          covers,
          dropzonePos: dropzoneStyle.position,
          dropzoneRadius: dropzoneStyle.borderRadius,
          dropzoneShadow: dropzoneStyle.boxShadow,
        };
      });
      expect(layout.scrollWidth).toBeLessThanOrEqual(390);
      expect(layout.dropzonePos).toBe('sticky');
      expect(layout.dropzoneRadius).toBe('0px');
      expect(layout.dropzoneShadow).toBe('none');
      expect(layout.cards[1]!.top).toBeGreaterThanOrEqual(layout.cards[0]!.bottom - 1);
      expect(Math.abs(layout.cards[0]!.width - layout.listWidth)).toBeLessThanOrEqual(1);
      expect(layout.firstCardBorderBottom).toBe('1px');
      expect(layout.firstCardBorderLeft).toBe('0px');
      expect(layout.firstCardRadius).toBe('0px');
      expect(layout.covers[0]!.height).toBeGreaterThanOrEqual(120);

      // Scroll down and verify Open EPUB button remains visible in viewport
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const openBtnRect = (await page.locator('#open-epub-button').boundingBox())!;
      expect(openBtnRect.y).toBeGreaterThanOrEqual(0);
      expect(openBtnRect.y + openBtnRect.height).toBeLessThanOrEqual(844);

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('library unsticks dropzone on short 640x360 viewport so focused book actions are never obscured', async ({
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

      // Load 3 books so the library scrolls well past the 360px viewport height
      for (const [idx, title] of ['The Lantern Harbor', 'The Northern Chronicles', 'Sea Glass Almanac'].entries()) {
        const epub = createSyntheticEpub({
          title,
          author: `Author ${idx + 1}`,
          language: 'en',
          chapters: [{ id: 'c1', href: 'c1.xhtml', title: 'Chapter 1', bodyHtml: `<p>${title} opening text.</p>` }],
        });
        await page.locator('#epub-file-input').setInputFiles({
          name: `short-vp-book-${idx + 1}.epub`,
          mimeType: 'application/epub+zip',
          buffer: epub,
        });
        await expect(page.locator('#reader-view')).toBeVisible({ timeout: 15_000 });
        await page.locator('#back-to-library').click();
        await expect(page.locator('#library-view')).toBeVisible();
        await expect(page.locator('.book-item')).toHaveCount(idx + 1);
      }

      // On short/zoomed viewports (max-height: 30rem), dropzone must not be sticky
      const dropzonePos = await page.evaluate(() => getComputedStyle(document.getElementById('epub-dropzone')!).position);
      expect(dropzonePos).toBe('static');

      // Drag-and-drop highlight still works when dropzone is static
      const dragOverStates = await page.evaluate(() => {
        const dropzone = document.getElementById('epub-dropzone')!;
        dropzone.dispatchEvent(new Event('dragenter', { bubbles: true, cancelable: true }));
        const duringDrag = dropzone.classList.contains('is-dragover');
        dropzone.dispatchEvent(new Event('dragleave', { bubbles: true, cancelable: true }));
        const afterLeave = dropzone.classList.contains('is-dragover');
        return { duringDrag, afterLeave };
      });
      expect(dragOverStates.duringDrag).toBe(true);
      expect(dragOverStates.afterLeave).toBe(false);

      const assertFocusedButtonUnobscured = async (expectedLabel: string): Promise<void> => {
        const metrics = await page.evaluate(() => {
          const active = document.activeElement as HTMLElement | null;
          const dropzone = document.getElementById('epub-dropzone')!;
          if (!active) return null;
          const activeRect = active.getBoundingClientRect();
          const dropzoneRect = dropzone.getBoundingClientRect();
          const overlapsDropzone =
            dropzoneRect.bottom > 0 &&
            dropzoneRect.top < window.innerHeight &&
            activeRect.top < dropzoneRect.bottom &&
            activeRect.bottom > dropzoneRect.top;
          return {
            action: active.dataset.action ?? '',
            top: activeRect.top,
            bottom: activeRect.bottom,
            viewportHeight: window.innerHeight,
            overlapsDropzone,
          };
        });
        expect(metrics, expectedLabel).not.toBeNull();
        expect(metrics!.top, `${expectedLabel}: top inside viewport`).toBeGreaterThanOrEqual(0);
        expect(metrics!.bottom, `${expectedLabel}: bottom inside viewport`).toBeLessThanOrEqual(metrics!.viewportHeight);
        expect(metrics!.overlapsDropzone, `${expectedLabel}: not overlapped by #epub-dropzone`).toBe(false);
      };

      // Scroll to the bottom of the library, then focus each Read and Remove button
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const actionButtons = page.locator('#book-list button[data-action="read"], #book-list button[data-action="remove"]');
      await expect(actionButtons).toHaveCount(6);
      const count = 6;

      for (let i = count - 1; i >= 0; i--) {
        await actionButtons.nth(i).focus();
        await assertFocusedButtonUnobscured(`direct focus button #${i}`);
      }

      // Exercise forward Tab from the first Read button through all 6 book action buttons
      await actionButtons.first().focus();
      await assertFocusedButtonUnobscured('Tab start');
      for (let i = 1; i < count; i++) {
        await page.keyboard.press('Tab');
        await assertFocusedButtonUnobscured(`Tab step ${i}`);
      }

      // Exercise backward Shift+Tab from the bottom back up through all book action buttons
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await actionButtons.last().focus();
      await assertFocusedButtonUnobscured('Shift+Tab start');
      for (let i = count - 2; i >= 0; i--) {
        await page.keyboard.press('Shift+Tab');
        await assertFocusedButtonUnobscured(`Shift+Tab step ${i}`);
      }

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('library keeps focused book actions clear of sticky dropzone during Shift+Tab on 390x844', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 390, height: 844 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');

      // Load 4 books so scrolling to the bottom moves early cards above the sticky dropzone
      for (const [idx, title] of [
        'The Lantern Harbor',
        'The Northern Chronicles',
        'Sea Glass Almanac',
        'Windward Passage',
      ].entries()) {
        const epub = createSyntheticEpub({
          title,
          author: `Author ${idx + 1}`,
          language: 'en',
          chapters: [{ id: 'c1', href: 'c1.xhtml', title: 'Chapter 1', bodyHtml: `<p>${title} opening text.</p>` }],
        });
        await page.locator('#epub-file-input').setInputFiles({
          name: `tall-vp-book-${idx + 1}.epub`,
          mimeType: 'application/epub+zip',
          buffer: epub,
        });
        await expect(page.locator('#reader-view')).toBeVisible({ timeout: 15_000 });
        await page.locator('#back-to-library').click();
        await expect(page.locator('#library-view')).toBeVisible();
        await expect(page.locator('.book-item')).toHaveCount(idx + 1);
      }

      const dropzonePos = await page.evaluate(() => getComputedStyle(document.getElementById('epub-dropzone')!).position);
      expect(dropzonePos).toBe('sticky');

      const actionButtons = page.locator('#book-list button[data-action="read"], #book-list button[data-action="remove"]');
      await expect(actionButtons).toHaveCount(8);
      const count = 8;

      // Scroll to bottom, focus last Remove button, and reverse-tab through every book action
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await actionButtons.last().focus();

      for (let step = 0; step < count; step++) {
        if (step > 0) {
          await page.keyboard.press('Shift+Tab');
        }
        const metrics = await page.evaluate(() => {
          const active = document.activeElement as HTMLElement | null;
          const dropzone = document.getElementById('epub-dropzone')!;
          if (!active) return null;
          const activeRect = active.getBoundingClientRect();
          const dropzoneRect = dropzone.getBoundingClientRect();
          return {
            top: activeRect.top,
            bottom: activeRect.bottom,
            dropzoneBottom: dropzoneRect.bottom,
            viewportHeight: window.innerHeight,
          };
        });
        expect(metrics, `Shift+Tab step ${step}`).not.toBeNull();
        expect(metrics!.top, `Shift+Tab step ${step}: clears sticky dropzone`).toBeGreaterThanOrEqual(
          metrics!.dropzoneBottom - 1,
        );
        expect(metrics!.bottom, `Shift+Tab step ${step}: inside viewport`).toBeLessThanOrEqual(
          metrics!.viewportHeight,
        );
      }

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  for (const vp of [
    { width: 390, height: 844, name: 'phone-390' },
    { width: 320, height: 640, name: 'phone-320' },
    { width: 1280, height: 720, name: 'desktop-1280' },
  ]) {
    test(`axe scans pass in every theme (light, sepia, dark, high-contrast, forced-colors) at ${vp.name}`, async ({
      browser,
    }, testInfo) => {
      const baseURL = testInfo.project.use.baseURL;
      const epub = buildNarrowTestEpub();

      const themes = [
        { theme: 'light', colorScheme: 'light' as const, forcedColors: 'none' as const },
        { theme: 'sepia', colorScheme: 'light' as const, forcedColors: 'none' as const },
        { theme: 'dark', colorScheme: 'dark' as const, forcedColors: 'none' as const },
        { theme: 'high-contrast', colorScheme: 'dark' as const, forcedColors: 'none' as const },
        { theme: 'light', colorScheme: 'light' as const, forcedColors: 'active' as const },
      ];

      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: vp.width, height: vp.height },
      });
      const guard = await installOfflineGuard(context);
      try {
        const page = await context.newPage();
        await page.goto('/');
        await uploadAndOpenBook(page, epub);

        for (const cfg of themes) {
          await page.emulateMedia({ colorScheme: cfg.colorScheme, forcedColors: cfg.forcedColors });
          await openReadingSettings(page);
          await expect(page.locator('#typography-panel')).toBeVisible();
          const themeSelect = page.locator('#typography-theme');
          await themeSelect.selectOption(cfg.theme);

          await runAxeScan(
            page,
            testInfo,
            `narrow-layout ${vp.name} settings theme=${cfg.theme} forcedColors=${cfg.forcedColors}`,
          );

          if (vp.width < 700) {
            await page.locator('#bottom-sheet-close').click();
          } else {
            await closeReadingSettings(page);
          }
          await expect(page.locator('#typography-panel')).toBeHidden();

          await runAxeScan(
            page,
            testInfo,
            `narrow-layout ${vp.name} reader theme=${cfg.theme} forcedColors=${cfg.forcedColors}`,
          );
        }

        // Full checkAccessibility (axe + keyboard + landmarks + headings) on phone library
        if (vp.width === 390) {
          await page.emulateMedia({ colorScheme: 'light', forcedColors: 'none' });
          await page.locator('#back-to-library').click();
          await expect(page.locator('#library-view')).toBeVisible();
          await checkAccessibility(page, testInfo, {
            name: 'narrow-layout phone-390 library cover cards',
            viewport: { width: 390, height: 844 },
            colorScheme: 'light',
            forcedColors: 'none',
            reducedMotion: 'no-preference',
          });
        }

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }

  test('bottom sheet handle bar meets >= 3.0:1 contrast across light, sepia, and dark themes and uses opacity 1 in forced-colors', async ({
    browser,
  }, testInfo) => {
    const parseRgba = (cssColor: string): [number, number, number, number] => {
      const match = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/.exec(cssColor);
      if (!match) {
        throw new Error(`Expected rgb()/rgba() color, got "${cssColor}"`);
      }
      return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
    };

    const compositeOver = (
      [fr, fg, fb, fa]: [number, number, number, number],
      [br, bg, bb]: [number, number, number, number],
      opacity = 1,
    ): [number, number, number] => {
      const alpha = Math.max(0, Math.min(1, fa * opacity));
      return [fr * alpha + br * (1 - alpha), fg * alpha + bg * (1 - alpha), fb * alpha + bb * (1 - alpha)];
    };

    const relativeLuminance = ([r, g, b]: [number, number, number]): number => {
      const toLinear = (channel: number): number => {
        const srgb = channel / 255;
        return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };

    const compositedContrastRatio = (fgCss: string, bgCss: string, opacity = 1): number => {
      const bg = parseRgba(bgCss);
      const fg = compositeOver(parseRgba(fgCss), bg, opacity);
      const l1 = relativeLuminance(fg);
      const l2 = relativeLuminance([bg[0], bg[1], bg[2]]);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 390, height: 844 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await uploadAndOpenBook(page, buildNarrowTestEpub());

      await openReadingSettings(page);
      const handleBar = page.locator('.bottom-sheet-handle-bar');
      await expect(handleBar).toBeVisible();

      const themes = [
        { theme: 'light', colorScheme: 'light' as const },
        { theme: 'sepia', colorScheme: 'light' as const },
        { theme: 'dark', colorScheme: 'dark' as const },
      ];

      for (const cfg of themes) {
        await page.emulateMedia({ colorScheme: cfg.colorScheme, forcedColors: 'none' });
        await page.locator('#typography-theme').selectOption(cfg.theme);

        const metrics = await page.evaluate(() => {
          const resolveToken = (token: string): string => {
            const probe = document.createElement('span');
            probe.style.color = `var(${token})`;
            document.body.appendChild(probe);
            const resolved = getComputedStyle(probe).color;
            probe.remove();
            return resolved;
          };
          const bar = document.querySelector('.bottom-sheet-handle-bar')!;
          const chrome = document.querySelector('.bottom-sheet-chrome')!;
          const barStyle = getComputedStyle(bar);
          return {
            barBg: barStyle.backgroundColor,
            barOpacity: Number.parseFloat(barStyle.opacity || '1'),
            chromeBg: getComputedStyle(chrome).backgroundColor,
            surfaceBg: resolveToken('--surface'),
            surfaceElevatedBg: resolveToken('--surface-elevated'),
          };
        });

        for (const [label, bg] of [
          ['.bottom-sheet-chrome', metrics.chromeBg],
          ['--surface', metrics.surfaceBg],
          ['--surface-elevated', metrics.surfaceElevatedBg],
        ] as const) {
          const ratio = compositedContrastRatio(metrics.barBg, bg, metrics.barOpacity);
          expect(
            ratio,
            `expected .bottom-sheet-handle-bar contrast in ${cfg.theme} (${metrics.barBg} @ opacity ${metrics.barOpacity} on ${label}=${bg}) to be >= 3.0:1`,
          ).toBeGreaterThanOrEqual(3.0);
        }
      }

      // Verify forced-colors: active renders the handle at full opacity
      await page.emulateMedia({ colorScheme: 'light', forcedColors: 'active' });
      const forcedOpacity = await handleBar.evaluate((el) => getComputedStyle(el).opacity);
      expect(forcedOpacity).toBe('1');

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test("unconstrains Who's Who panel height inside #reader-bottom-sheet at 640x360 and 360x640 so .bottom-sheet-content scrolls as one container", async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const epub = createSyntheticEpub({
      title: 'The Harbor Keepers',
      author: 'Mira Solis',
      language: 'en',
      chapters: [
        {
          id: 'ch1',
          href: 'ch1.xhtml',
          title: 'Chapter 1: Fog at the Pier',
          bodyHtml: `
            <h1>Chapter 1: Fog at the Pier</h1>
            <p>Clara Vance, her mother Elena Vance, and her brother Arthur Vance gathered at the stone breakwater.</p>
            <p>Clara Vance helped her mother, Elena Vance, light the harbor beacon before dusk.</p>
            <p>Elena Vance spoke to her son, Arthur Vance, about the coming tide.</p>
            <p>"Keep the lantern steady, Clara Vance," said Captain Thomas Mercer.</p>
            <p>"The tide is rising fast, Captain Thomas Mercer," replied Clara Vance.</p>
            <p>Harbor Pilot Nora Lindholm warned Captain Thomas Mercer and Arthur Vance to secure the moorings.</p>
            <p>"We checked every rope, Nora Lindholm," said Arthur Vance.</p>
          `,
        },
        {
          id: 'ch2',
          href: 'ch2.xhtml',
          title: 'Chapter 2: Morning Watch',
          bodyHtml: `
            <h1>Chapter 2: Morning Watch</h1>
            <p>Dawn broke over the quiet pier as the fog lifted across the bay.</p>
          `,
        },
      ],
    });

    for (const vp of [
      { width: 640, height: 360 },
      { width: 360, height: 640 },
    ]) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: vp,
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await page.goto('/');
        await uploadAndOpenBook(page, epub, `harbor-keepers-${vp.width}x${vp.height}.epub`);

        await page.locator('#next-section').click();
        await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');

        await toggleWhosWho(page);
        const sheet = page.locator('#reader-bottom-sheet');
        await expect(sheet).toBeVisible();
        await expect(page.locator('#whos-who-panel')).toBeVisible();
        await expect(page.locator('#whos-who-list li')).not.toHaveCount(0);

        const measureSheetAndElement = async (selector: string) =>
          page.evaluate((sel) => {
            const sheetEl = document.getElementById('reader-bottom-sheet')!;
            const contentEl = document.querySelector<HTMLElement>('.bottom-sheet-content')!;
            const targetEl = document.querySelector<HTMLElement | SVGElement>(sel)!;
            const contentStyle = getComputedStyle(contentEl);
            const targetRect = targetEl.getBoundingClientRect();
            contentEl.scrollTop = 0;
            contentEl.scrollTop = 80;
            const scrolledTop = contentEl.scrollTop;
            contentEl.scrollTop = 0;
            return {
              targetHeight: targetRect.height,
              contentOverflowY: contentStyle.overflowY,
              contentScrollHeight: contentEl.scrollHeight,
              contentClientHeight: contentEl.clientHeight,
              contentScrollWidth: contentEl.scrollWidth,
              contentClientWidth: contentEl.clientWidth,
              sheetScrollWidth: sheetEl.scrollWidth,
              sheetClientWidth: sheetEl.clientWidth,
              pageScrollWidth: document.documentElement.scrollWidth,
              scrolledTop,
            };
          }, selector);

        // List tab: #whos-who-list is unconstrained and .bottom-sheet-content scrolls vertically
        const listMetrics = await measureSheetAndElement('#whos-who-list');
        expect(listMetrics.targetHeight, `${vp.width}x${vp.height} #whos-who-list height`).toBeGreaterThan(120);
        expect(listMetrics.contentOverflowY).toBe('auto');
        expect(
          listMetrics.contentScrollHeight,
          `${vp.width}x${vp.height} .bottom-sheet-content scrollHeight (List)`,
        ).toBeGreaterThan(listMetrics.contentClientHeight);
        expect(listMetrics.scrolledTop, `${vp.width}x${vp.height} .bottom-sheet-content scrolls (List)`).toBeGreaterThan(0);
        expect(listMetrics.sheetScrollWidth).toBeLessThanOrEqual(listMetrics.sheetClientWidth + 1);
        expect(listMetrics.pageScrollWidth).toBeLessThanOrEqual(vp.width);

        // Map tab: #whos-who-map-svg is readable and .bottom-sheet-content scrolls without horizontal overflow
        await page.locator('#whos-who-tab-map').click();
        await expect(page.locator('#whos-who-map-svg')).toBeVisible();
        await expect(page.locator('#whos-who-map-list li')).not.toHaveCount(0);
        const mapMetrics = await measureSheetAndElement('#whos-who-map-svg');
        expect(mapMetrics.targetHeight, `${vp.width}x${vp.height} #whos-who-map-svg height`).toBeGreaterThan(100);
        expect(
          mapMetrics.contentScrollHeight,
          `${vp.width}x${vp.height} .bottom-sheet-content scrollHeight (Map)`,
        ).toBeGreaterThan(mapMetrics.contentClientHeight);
        expect(mapMetrics.scrolledTop, `${vp.width}x${vp.height} .bottom-sheet-content scrolls (Map)`).toBeGreaterThan(0);
        expect(mapMetrics.sheetScrollWidth).toBeLessThanOrEqual(mapMetrics.sheetClientWidth + 1);
        expect(mapMetrics.pageScrollWidth).toBeLessThanOrEqual(vp.width);

        // Family tab: #whos-who-family-svg is readable and .bottom-sheet-content scrolls without horizontal overflow
        await page.locator('#whos-who-tab-family').click();
        await expect(page.locator('#whos-who-family-svg')).toBeVisible();
        await expect(page.locator('#whos-who-family-list li')).not.toHaveCount(0);
        const familyMetrics = await measureSheetAndElement('#whos-who-family-svg');
        expect(familyMetrics.targetHeight, `${vp.width}x${vp.height} #whos-who-family-svg height`).toBeGreaterThan(100);
        expect(
          familyMetrics.contentScrollHeight,
          `${vp.width}x${vp.height} .bottom-sheet-content scrollHeight (Family)`,
        ).toBeGreaterThan(familyMetrics.contentClientHeight);
        expect(
          familyMetrics.scrolledTop,
          `${vp.width}x${vp.height} .bottom-sheet-content scrolls (Family)`,
        ).toBeGreaterThan(0);
        expect(familyMetrics.sheetScrollWidth).toBeLessThanOrEqual(familyMetrics.sheetClientWidth + 1);
        expect(familyMetrics.pageScrollWidth).toBeLessThanOrEqual(vp.width);

        // Timeline tab: no horizontal overflow inside #reader-bottom-sheet
        await page.locator('#whos-who-tab-timeline').click();
        await expect(page.locator('#whos-who-timeline-list')).toBeVisible();
        const timelineMetrics = await measureSheetAndElement('#whos-who-timeline-list');
        expect(timelineMetrics.targetHeight, `${vp.width}x${vp.height} #whos-who-timeline-list height`).toBeGreaterThan(80);
        expect(timelineMetrics.sheetScrollWidth).toBeLessThanOrEqual(timelineMetrics.sheetClientWidth + 1);
        expect(timelineMetrics.pageScrollWidth).toBeLessThanOrEqual(vp.width);

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test("preserves DOM order on Shift+Tab from #whos-who-heading inside #reader-bottom-sheet", async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 390, height: 844 },
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await uploadAndOpenBook(page, buildNarrowTestEpub());

      await toggleWhosWho(page);
      const sheet = page.locator('#reader-bottom-sheet');
      await expect(sheet).toBeVisible();
      await expect(page.locator('#whos-who-panel')).toBeVisible();

      const heading = page.locator('#whos-who-heading');
      await expect(heading).toBeVisible();

      // Confirm #whos-who-panel has tabbable controls after #whos-who-heading so #bottom-sheet-close is not the last focusable
      const lastFocusableId = await page.evaluate(() => {
        const sheetEl = document.getElementById('reader-bottom-sheet')!;
        const selector = [
          'a[href]',
          'button:not([disabled])',
          'input:not([disabled]):not([type="hidden"])',
          'select:not([disabled])',
          'textarea:not([disabled])',
          '[tabindex]:not([tabindex="-1"])',
        ].join(', ');
        const visible = Array.from(sheetEl.querySelectorAll<HTMLElement>(selector)).filter(
          (el) => !el.hidden && !el.closest('[hidden], [aria-hidden="true"], [inert]') && getComputedStyle(el).display !== 'none',
        );
        return visible[visible.length - 1]?.id ?? '';
      });
      expect(lastFocusableId).not.toBe('bottom-sheet-close');

      // Focus #whos-who-heading (tabindex="-1") and press Shift+Tab -> must land on #bottom-sheet-close
      await heading.focus();
      await expect(heading).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(page.locator('#bottom-sheet-close')).toBeFocused();

      // Another Shift+Tab moves to #bottom-sheet-expand, and one more wraps to the last focusable control in the sheet
      await page.keyboard.press('Shift+Tab');
      await expect(page.locator('#bottom-sheet-expand')).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      const activeAfterWrap = await page.evaluate(() => ({
        id: document.activeElement?.id ?? '',
        insideWhosWho: Boolean(document.getElementById('whos-who-panel')?.contains(document.activeElement)),
      }));
      expect(activeAfterWrap.insideWhosWho).toBe(true);
      expect(activeAfterWrap.id).not.toBe('bottom-sheet-expand');
      expect(activeAfterWrap.id).not.toBe('bottom-sheet-close');

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });
});
