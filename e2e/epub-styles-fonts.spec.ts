import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Frame, Page } from '@playwright/test';
import { packageEpubDirectory } from '../scripts/w3c-zip.mjs';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { expect, test } from './fixtures';

const W3C_TESTS_DIR = resolve(process.cwd(), '.suites/w3c-epub-tests/tests');
const HAS_W3C_SUITE = existsSync(W3C_TESTS_DIR);

function createStyledEpub(): Buffer {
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
    <dc:title>Style Cascade Fixture</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ext-css" href="ext.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

  const extCss = `
#ext-target { color: rgb(10, 20, 30); }
#inline-override { color: rgb(0, 0, 255); }
#important-author { color: rgb(0, 128, 0) !important; }
#important-inline { color: rgb(0, 128, 0) !important; }
`;

  const ch1Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <title>Style Cascade</title>
    <link rel="stylesheet" href="ext.css" />
    <style media="screen" title="DocStyles">
      #style-block-target { color: rgb(120, 40, 200); }
    </style>
  </head>
  <body>
    <h1>Style Cascade Fixture</h1>
    <p id="ext-target">External stylesheet</p>
    <p id="style-block-target">Style block</p>
    <p id="inline-override" style="color: rgb(220, 20, 60);">Inline beats author ID rule</p>
    <p id="important-author" style="color: rgb(220, 20, 60);">Author !important beats normal inline</p>
    <p id="important-inline" style="color: rgb(220, 20, 60) !important;">Inline !important beats author !important</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/ext.css', data: extCss, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/ch1.xhtml', data: ch1Xhtml, method: ZIP_METHOD_DEFLATE },
  ]);
}

async function waitForBlobChapterFrame(page: Page): Promise<Frame> {
  await expect(page.locator('#reader-view')).toBeVisible({ timeout: 10_000 });
  let chapterFrame: Frame | null = null;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          try {
            const ready = await frame.evaluate(() => document.readyState === 'complete' && Boolean(document.body));
            if (ready) {
              chapterFrame = frame;
              return true;
            }
          } catch {
            // Still loading
          }
        }
        return false;
      },
      { timeout: 10_000, message: 'Expected rendered blob: chapter iframe' },
    )
    .toBe(true);
  return chapterFrame!;
}

test.describe('EPUB blob stylesheets, inline style rewriting, and embedded fonts', () => {
  test('applies external CSS, <style> blocks, and inline style attributes via blob: links with zero CSP violations and revokes URLs on close', async ({
    page,
    offlineGuard,
  }) => {
    const cspConsoleMessages: string[] = [];
    page.on('console', (msg) => {
      if (/content security policy|csp/i.test(msg.text())) {
        cspConsoleMessages.push(msg.text());
      }
    });

    await page.addInitScript(() => {
      const createdCssUrls: string[] = [];
      const revokedUrls: string[] = [];
      const origCreate = URL.createObjectURL.bind(URL);
      const origRevoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (obj: Blob | MediaSource): string => {
        const url = origCreate(obj);
        if (obj instanceof Blob && obj.type === 'text/css') {
          createdCssUrls.push(url);
        }
        return url;
      };
      URL.revokeObjectURL = (url: string): void => {
        revokedUrls.push(url);
        origRevoke(url);
      };
      (window as unknown as Record<string, unknown>).__kathaCreatedCssUrls = createdCssUrls;
      (window as unknown as Record<string, unknown>).__kathaRevokedUrls = revokedUrls;
      const violations: string[] = [];
      (window as unknown as Record<string, unknown>).__kathaCspViolations = violations;
      document.addEventListener('securitypolicyviolation', (event) => {
        violations.push(`${event.effectiveDirective}:${event.blockedURI}`);
      });
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'styled-cascade.epub',
      mimeType: 'application/epub+zip',
      buffer: createStyledEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Style Cascade Fixture' })).toBeVisible();
    const frame = await waitForBlobChapterFrame(page);

    const check = await frame.evaluate(() => {
      const colorOf = (id: string) => {
        const el = document.getElementById(id);
        return el ? getComputedStyle(el).color : null;
      };
      const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map((l) => ({
        href: l.getAttribute('href'),
        media: l.getAttribute('media'),
        title: l.getAttribute('title'),
      }));
      return {
        extColor: colorOf('ext-target'),
        styleBlockColor: colorOf('style-block-target'),
        inlineOverrideColor: colorOf('inline-override'),
        importantAuthorColor: colorOf('important-author'),
        importantInlineColor: colorOf('important-inline'),
        styleElementCount: document.querySelectorAll('style').length,
        authoredStyleAttrCount: document.querySelectorAll('body [style]').length,
        rewrittenMarkerCount: document.querySelectorAll('body [data-katha-style]').length,
        links,
      };
    });

    expect(check.extColor).toBe('rgb(10, 20, 30)');
    expect(check.styleBlockColor).toBe('rgb(120, 40, 200)');
    expect(check.inlineOverrideColor).toBe('rgb(220, 20, 60)');
    expect(check.importantAuthorColor).toBe('rgb(0, 128, 0)');
    expect(check.importantInlineColor).toBe('rgb(220, 20, 60)');
    expect(check.styleElementCount).toBe(0);
    expect(check.authoredStyleAttrCount).toBe(0);
    expect(check.rewrittenMarkerCount).toBe(3);
    expect(check.links.some((l) => l.media === 'screen' && l.title === 'DocStyles' && l.href?.startsWith('blob:'))).toBe(
      true,
    );

    const pageViolations = await page.evaluate(
      () => (window as unknown as { __kathaCspViolations: string[] }).__kathaCspViolations,
    );
    expect(pageViolations).toEqual([]);
    expect(cspConsoleMessages).toEqual([]);
    offlineGuard.assertNoBlockedRequests();

    // Closing the BookSession ("Back to library") revokes every synthetic text/css blob URL
    const createdCssUrls = await page.evaluate(
      () => (window as unknown as { __kathaCreatedCssUrls: string[] }).__kathaCreatedCssUrls,
    );
    expect(createdCssUrls.length).toBeGreaterThanOrEqual(3);

    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.locator('#library-view')).toBeVisible();

    const revokedUrls = await page.evaluate(
      () => (window as unknown as { __kathaRevokedUrls: string[] }).__kathaRevokedUrls,
    );
    for (const cssUrl of createdCssUrls) {
      expect(revokedUrls).toContain(cssUrl);
    }
  });

  test('enforces WCAG 2.2 AA/AAA dark and dark high-contrast body and link contrast, reduced motion, adopted stylesheets, and zero CSP violations across chapters', async ({
    page,
    offlineGuard,
  }) => {
    const createAccessibleTwoChapterEpub = (): Buffer => {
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
    <dc:title>Accessible Theme Fixture</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="book-css" href="book.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;

      const bookCss = `
html { scroll-behavior: smooth; }
.book-lead { letter-spacing: 0.05em; }
@keyframes kathaPulse {
  from { opacity: 0.5; }
  to { opacity: 1; }
}
.animated-callout {
  animation-name: kathaPulse;
  animation-duration: 2s;
  animation-iteration-count: infinite;
  transition-duration: 300ms;
  scroll-behavior: smooth;
}
`;

      const ch1Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <title>Chapter 1</title>
    <link rel="stylesheet" href="book.css" />
    <style>
      .chapter-tag { font-style: italic; }
    </style>
  </head>
  <body>
    <h1>Chapter One</h1>
    <p id="body-prose" class="book-lead">Readable prose in Chapter 1 with a <a id="chapter-link" href="ch2.xhtml">link to Chapter 2</a>.</p>
    <p id="style-tag-probe" class="chapter-tag">Sanitized chapter style block.</p>
    <p id="animated-probe" class="animated-callout">Animated chapter notice.</p>
  </body>
</html>`;

      const ch2Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <title>Chapter 2</title>
    <link rel="stylesheet" href="book.css" />
    <style>
      .chapter-tag { font-style: italic; }
    </style>
  </head>
  <body>
    <h1>Chapter Two</h1>
    <p id="ch2-prose" class="book-lead">Readable prose in Chapter 2 with a <a id="ch2-link" href="ch1.xhtml">back link</a>.</p>
  </body>
</html>`;

      return buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/book.css', data: bookCss, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/ch1.xhtml', data: ch1Xhtml, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/ch2.xhtml', data: ch2Xhtml, method: ZIP_METHOD_DEFLATE },
      ]);
    };

    const parseRgb = (cssColor: string): [number, number, number] => {
      const match = cssColor.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
      if (!match) {
        throw new Error(`Unable to parse CSS color: ${cssColor}`);
      }
      return [Number(match[1]), Number(match[2]), Number(match[3])];
    };

    const relativeLuminance = ([r, g, b]: [number, number, number]): number => {
      const toLinear = (channel: number): number => {
        const s = channel / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };

    const contrastRatio = (fgCss: string, bgCss: string): number => {
      const l1 = relativeLuminance(parseRgb(fgCss));
      const l2 = relativeLuminance(parseRgb(bgCss));
      const lighter = Math.max(l1, l2);
      const darker = Math.min(l1, l2);
      return (lighter + 0.05) / (darker + 0.05);
    };

    const cspConsoleMessages: string[] = [];
    page.on('console', (msg) => {
      if (/content security policy|csp/i.test(msg.text())) {
        cspConsoleMessages.push(msg.text());
      }
    });

    await page.addInitScript(() => {
      const violations: string[] = [];
      (window as unknown as Record<string, unknown>).__kathaCspViolations = violations;
      document.addEventListener('securitypolicyviolation', (event) => {
        violations.push(`${event.effectiveDirective}:${event.blockedURI}`);
      });
    });

    // 1. Dark mode check
    await page.emulateMedia({ colorScheme: 'dark', contrast: 'no-preference', reducedMotion: 'no-preference' });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'accessible-theme.epub',
      mimeType: 'application/epub+zip',
      buffer: createAccessibleTwoChapterEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Accessible Theme Fixture' })).toBeVisible();

    const ch1Frame = await waitForBlobChapterFrame(page);
    await expect.poll(() => ch1Frame.evaluate(() => document.getElementById('body-prose')?.textContent ?? '')).toContain(
      'Chapter 1',
    );

    const darkMetrics = await ch1Frame.evaluate(() => {
      const bodyEl = document.getElementById('body-prose')!;
      const linkEl = document.getElementById('chapter-link')!;
      const styleTagEl = document.getElementById('style-tag-probe')!;
      return {
        bodyColor: getComputedStyle(bodyEl).color,
        linkColor: getComputedStyle(linkEl).color,
        leadLetterSpacing: getComputedStyle(bodyEl).letterSpacing,
        styleTagFontStyle: getComputedStyle(styleTagEl).fontStyle,
      };
    });

    expect(contrastRatio(darkMetrics.bodyColor, 'rgb(33, 29, 23)')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkMetrics.linkColor, 'rgb(33, 29, 23)')).toBeGreaterThanOrEqual(4.5);
    expect(darkMetrics.leadLetterSpacing).not.toBe('normal');
    expect(darkMetrics.styleTagFontStyle).toBe('italic');

    // 2. Dark high-contrast mode (prefers-contrast: more)
    await page.emulateMedia({ colorScheme: 'dark', contrast: 'more', reducedMotion: 'no-preference' });
    const darkHighContrastMetrics = await ch1Frame.evaluate(() => {
      const bodyEl = document.getElementById('body-prose')!;
      const linkEl = document.getElementById('chapter-link')!;
      return {
        bodyColor: getComputedStyle(bodyEl).color,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        linkColor: getComputedStyle(linkEl).color,
      };
    });

    expect(darkHighContrastMetrics.bodyBg).toBe('rgb(0, 0, 0)');
    expect(contrastRatio(darkHighContrastMetrics.bodyColor, 'rgb(0, 0, 0)')).toBeCloseTo(21, 1);
    expect(contrastRatio(darkHighContrastMetrics.linkColor, 'rgb(0, 0, 0)')).toBeGreaterThanOrEqual(7);

    // 3. Reduced motion suppression inside chapter iframe
    await page.emulateMedia({ colorScheme: 'dark', contrast: 'no-preference', reducedMotion: 'reduce' });
    const reducedMotionMetrics = await ch1Frame.evaluate(() => {
      const animatedEl = document.getElementById('animated-probe')!;
      const animatedStyle = getComputedStyle(animatedEl);
      const htmlStyle = getComputedStyle(document.documentElement);
      return {
        animationDuration: animatedStyle.animationDuration,
        transitionDuration: animatedStyle.transitionDuration,
        elementScrollBehavior: animatedStyle.scrollBehavior,
        htmlScrollBehavior: htmlStyle.scrollBehavior,
      };
    });

    const parseDurationMs = (raw: string): number => {
      const trimmed = raw.trim();
      if (trimmed.endsWith('ms')) {
        return Number.parseFloat(trimmed.slice(0, -2));
      }
      if (trimmed.endsWith('s')) {
        return Number.parseFloat(trimmed.slice(0, -1)) * 1000;
      }
      throw new Error(`Unexpected CSS duration: ${raw}`);
    };

    expect(parseDurationMs(reducedMotionMetrics.animationDuration)).toBeLessThanOrEqual(0.01);
    expect(parseDurationMs(reducedMotionMetrics.transitionDuration)).toBeLessThanOrEqual(0.01);
    expect(reducedMotionMetrics.elementScrollBehavior).toBe('auto');
    expect(reducedMotionMetrics.htmlScrollBehavior).toBe('auto');

    // 4. Paginator.setStyles adopts constructable CSSStyleSheets without inline <style> or CSP violations
    const adoptedResult = await page.evaluate(() => {
      const paginator = document.querySelector('foliate-paginator') as
        | (HTMLElement & { setStyles?: (styles: string) => void; getContents?: () => Array<{ doc: Document }> })
        | null;
      paginator?.setStyles?.('#body-prose { text-decoration-line: underline; }');
      const doc = paginator?.getContents?.()[0]?.doc;
      const prose = doc?.getElementById('body-prose');
      return {
        adoptedCount: doc?.adoptedStyleSheets?.length ?? 0,
        styleElementCount: doc?.querySelectorAll('style').length ?? -1,
        textDecorationLine: prose ? doc?.defaultView?.getComputedStyle(prose).textDecorationLine : null,
      };
    });

    expect(adoptedResult.adoptedCount).toBeGreaterThanOrEqual(2);
    expect(adoptedResult.styleElementCount).toBe(0);
    expect(adoptedResult.textDecorationLine).toBe('underline');

    // 5. Navigate to Chapter 2 and verify zero CSP violations across both chapters
    await page.getByRole('button', { name: 'Next section' }).click();
    await expect
      .poll(
        async () => {
          for (const frame of page.frames()) {
            if (!frame.url().startsWith('blob:')) continue;
            try {
              const text = await frame.evaluate(() => document.getElementById('ch2-prose')?.textContent ?? '');
              if (text.includes('Chapter 2')) return true;
            } catch {
              // Frame navigating
            }
          }
          return false;
        },
        { timeout: 10_000, message: 'Expected Chapter 2 to render' },
      )
      .toBe(true);

    const pageViolations = await page.evaluate(
      () => (window as unknown as { __kathaCspViolations: string[] }).__kathaCspViolations,
    );
    expect(pageViolations).toEqual([]);
    expect(cspConsoleMessages).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });

  if (HAS_W3C_SUITE) {
    const w3cFontTests: ReadonlyArray<{ id: string; expectLoaded: boolean }> = [
      { id: 'cnt-css-fonts_ot', expectLoaded: true },
      { id: 'cnt-css-fonts_tt', expectLoaded: true },
      { id: 'cnt-css-fonts_woff', expectLoaded: true },
      { id: 'cnt-css-fonts_woff2', expectLoaded: true },
      { id: 'ocf-font_obfuscation', expectLoaded: true },
      { id: 'ocf-font_obfuscation_bis', expectLoaded: false },
    ];

    for (const fontTest of w3cFontTests) {
      test(`W3C ${fontTest.id}: populates document.fonts with zero CSP violations`, async ({ page, offlineGuard }) => {
        const cspConsoleMessages: string[] = [];
        page.on('console', (msg) => {
          if (/content security policy|csp/i.test(msg.text())) {
            cspConsoleMessages.push(msg.text());
          }
        });

        await page.goto('/');
        const epubBuffer = packageEpubDirectory(join(W3C_TESTS_DIR, fontTest.id));
        await page.locator('#epub-file-input').setInputFiles({
          name: `${fontTest.id}.epub`,
          mimeType: 'application/epub+zip',
          buffer: epubBuffer,
        });

        const frame = await waitForBlobChapterFrame(page);
        const fonts = await frame.evaluate(async () => {
          // Ensure layout has run after #reader-view becomes visible so Chromium starts
          // loading @font-face resources before document.fonts.ready settles.
          document.body.getBoundingClientRect();
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          await document.fonts.ready;
          return [...document.fonts].map((f) => ({ family: f.family, status: f.status }));
        });

        expect(fonts.length).toBeGreaterThan(0);
        if (fontTest.expectLoaded) {
          expect(fonts.some((f) => f.status === 'loaded')).toBe(true);
        }
        expect(cspConsoleMessages).toEqual([]);
        offlineGuard.assertNoBlockedRequests();
      });
    }

    test('W3C lay-fxl-layout-pre-paginated and css-epub-text-transform apply styles with zero CSP violations', async ({
      page,
      offlineGuard,
    }) => {
      const cspConsoleMessages: string[] = [];
      page.on('console', (msg) => {
        if (/content security policy|csp/i.test(msg.text())) {
          cspConsoleMessages.push(msg.text());
        }
      });

      await page.goto('/');
      for (const testId of ['lay-fxl-layout-pre-paginated', 'css-epub-text-transform']) {
        const epubBuffer = packageEpubDirectory(join(W3C_TESTS_DIR, testId));
        await page.locator('#epub-file-input').setInputFiles({
          name: `${testId}.epub`,
          mimeType: 'application/epub+zip',
          buffer: epubBuffer,
        });

        const frame = await waitForBlobChapterFrame(page);
        const sheetCount = await frame.evaluate(() => document.styleSheets.length);
        expect(sheetCount).toBeGreaterThan(0);

        await page.getByRole('button', { name: 'Back to library' }).click();
        await expect(page.locator('#library-view')).toBeVisible();
      }

      expect(cspConsoleMessages).toEqual([]);
      offlineGuard.assertNoBlockedRequests();
    });
  }
});
