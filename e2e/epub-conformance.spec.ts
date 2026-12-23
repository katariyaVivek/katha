import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { expect, test } from './fixtures';

// 1x1 solid blue PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNkYPj/AAEEAQH4eF+ZAAAAAElFTkSuQmCC',
  'base64',
);

const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

function createFallbackAndSvgDataUriEpub(): Buffer {
  const maliciousSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40" viewBox="0 0 80 40" onload="window.__kathaPwned=1"><script>window.__kathaPwned=2;</script><rect width="80" height="40" fill="#2e7d32"/></svg>';
  const svgBase64 = Buffer.from(maliciousSvg, 'utf8').toString('base64');

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:katha-conformance-fallback-1</dc:identifier>
    <dc:title>OPF Fallback and SVG Image Fixture</dc:title>
  </metadata>
  <manifest>
    <item id="foreign-spine" href="chapter1.foreign" media-type="application/x-custom+xml" fallback="ch1-xhtml"/>
    <item id="ch1-xhtml" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="foreign-img" href="photo.tif" media-type="image/tiff" fallback="fallback-png"/>
    <item id="fallback-png" href="photo.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="foreign-spine"/>
  </spine>
</package>`;

  const ch1Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Fallback Chapter</title></head>
  <body>
    <h1>Resolved Fallback Chapter</h1>
    <p>Rendered via OPF manifest fallback chain.</p>
    <img id="fallback-img" src="photo.tif" alt="Fallback PNG" width="60" height="60"/>
    <img id="svg-data-img" src="data:image/svg+xml;base64,${svgBase64}" alt="Sanitized SVG data URI" width="80" height="40"/>
    <a id="blocked-svg-link" href="data:image/svg+xml;base64,${svgBase64}">Blocked SVG link</a>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.foreign', data: '<foreign-root><note>Not XHTML</note></foreign-root>', method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1Xhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/photo.tif', data: Buffer.from([0x49, 0x49, 0x2a, 0x00]), method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/photo.png', data: TINY_PNG, method: ZIP_METHOD_DEFLATE },
  ]);
}

function createMalformedFirstSectionEpub(): Buffer {
  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:katha-malformed-1</dc:identifier>
    <dc:title>Malformed First Section</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

  const brokenXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Broken</title></head>
  <body><p>Unclosed paragraph</body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: brokenXhtml, method: ZIP_METHOD_DEFLATE },
  ]);
}

function createMalformedSecondSectionEpub(): Buffer {
  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:katha-malformed-2</dc:identifier>
    <dc:title>Malformed Second Section</dc:title>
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

  const validCh1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Valid Chapter 1</title></head>
  <body><h1>Chapter 1</h1><p>Valid XHTML content.</p></body>
</html>`;

  const brokenCh2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Broken Chapter 2</title></head>
  <body><unbound:div>Invalid XML namespace prefix</unbound:div></body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: validCh1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter2.xhtml', data: brokenCh2, method: ZIP_METHOD_DEFLATE },
  ]);
}

async function waitForBlobChapterFrame(page: Page, selector = 'h1'): Promise<Frame> {
  let chapterFrame: Frame | null = null;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          try {
            const found = await frame.evaluate((sel) => Boolean(document.querySelector(sel)), selector);
            if (found) {
              chapterFrame = frame;
              return true;
            }
          } catch {
            // Frame still loading
          }
        }
        return false;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  return chapterFrame!;
}

test.describe('EPUB 3 OPF fallbacks, malformed XHTML reporting, and sanitized SVG data URIs', () => {
  test('resolves foreign spine item and foreign image fallbacks and renders sanitized <img src="data:image/svg+xml,...">', async ({
    page,
  }) => {
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'fallback-and-svg.epub',
      mimeType: 'application/epub+zip',
      buffer: createFallbackAndSvgDataUriEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'OPF Fallback and SVG Image Fixture' })).toBeVisible();
    const frame = await waitForBlobChapterFrame(page, 'h1');

    await expect(frame.locator('h1')).toHaveText('Resolved Fallback Chapter');

    // Both the fallback PNG image and sanitized SVG data URI image must load with positive dimensions
    await expect
      .poll(async () =>
        frame.evaluate(() => {
          const fallbackImg = document.getElementById('fallback-img') as HTMLImageElement | null;
          const svgImg = document.getElementById('svg-data-img') as HTMLImageElement | null;
          return {
            fallbackLoaded: Boolean(fallbackImg?.complete && (fallbackImg?.naturalWidth ?? 0) > 0),
            svgLoaded: Boolean(svgImg?.complete && (svgImg?.naturalWidth ?? 0) > 0),
          };
        }),
      )
      .toEqual({ fallbackLoaded: true, svgLoaded: true });

    // Verify sanitized SVG data URI stripped <script> and onload while keeping <rect>, and non-<img> link href was stripped
    const domAudit = await frame.evaluate(() => {
      const svgImg = document.getElementById('svg-data-img');
      const blockedLink = document.getElementById('blocked-svg-link');
      return {
        svgSrc: svgImg?.getAttribute('src') ?? '',
        linkHref: blockedLink?.getAttribute('href'),
        pwned: (window as unknown as Record<string, unknown>).__kathaPwned ?? null,
      };
    });

    expect(domAudit.svgSrc).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    const decodedSvg = decodeURIComponent(domAudit.svgSrc.split(',')[1] ?? '');
    expect(decodedSvg).toContain('<rect');
    expect(decodedSvg).not.toContain('<script');
    expect(decodedSvg).not.toContain('onload');
    expect(domAudit.linkHref).toBeNull();
    expect(domAudit.pwned).toBeNull();
  });

  test('reports malformed XHTML in #error-region on initial open instead of downgrading to text/html', async ({
    page,
  }) => {
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'malformed-first.epub',
      mimeType: 'application/epub+zip',
      buffer: createMalformedFirstSectionEpub(),
    });

    const errorRegion = page.locator('#error-region');
    await expect(errorRegion).toBeVisible();
    await expect(errorRegion).toContainText(/Malformed XHTML/i);
  });

  test('reports malformed XHTML in #error-region when navigating to a broken later section', async ({ page }) => {
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'malformed-second.epub',
      mimeType: 'application/epub+zip',
      buffer: createMalformedSecondSectionEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Malformed Second Section' })).toBeVisible();
    const frame = await waitForBlobChapterFrame(page, 'h1');
    await expect(frame.locator('h1')).toHaveText('Chapter 1');

    await page.getByRole('button', { name: 'Next section' }).click();

    const errorRegion = page.locator('#error-region');
    await expect(errorRegion).toBeVisible();
    await expect(errorRegion).toContainText(/Malformed XHTML/i);
  });
});
