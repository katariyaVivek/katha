import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { applyThemeMatrixMode, runAxeScan, THEME_MATRIX_MODES } from './a11y';
import { expect, test } from './fixtures';
import { openReadingSettings } from './toolbar-helpers';

function createSampleEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:aaaa1111-2222-4333-8444-555566667777</dc:identifier>
    <dc:title>The Paper Garden</dc:title>
    <dc:creator>Elena Vance</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: Morning Light</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Morning Light</h1>
    <p id="book-prose">Quiet pages open smoothly without distracting chrome.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
  ]);
}

async function waitForChapterFrame(page: Page, expectedText: string): Promise<Frame> {
  let matched: Frame | null = null;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          try {
            const text = await frame.evaluate(() => document.body?.textContent ?? '');
            if (text.includes(expectedText)) {
              matched = frame;
              return true;
            }
          } catch {
            // Frame may still be navigating
          }
        }
        return false;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  return matched!;
}

const RESPONSIVE_VIEWPORTS = [
  { name: 'desktop 1280x720', width: 1280, height: 720 },
  { name: 'phone 390x844', width: 390, height: 844 },
  { name: 'narrow phone 320x640', width: 320, height: 640 },
] as const;

test.describe('Katha calm reading design tokens and typography', () => {
  test('applies soft-contrast palette, calm controls, system UI type, gentle serif headings, and preserves book font choices', async ({
    page,
    offlineGuard,
  }) => {
    const cspViolations: string[] = [];
    await page.addInitScript(() => {
      const list: string[] = [];
      (window as unknown as Record<string, unknown>).__designCspViolations = list;
      document.addEventListener('securitypolicyviolation', (ev) => {
        list.push(`${ev.effectiveDirective}:${ev.blockedURI}`);
      });
    });

    await page.goto('/');

    // Warm off-white page, warm dark-grey text, system UI body, gentle serif heading, calm controls
    const uiStyles = await page.evaluate(() => {
      const rootStyle = getComputedStyle(document.documentElement);
      const h1Style = getComputedStyle(document.querySelector('h1')!);
      const primaryBtn = document.getElementById('open-epub-button')!;
      const primaryBtnStyle = getComputedStyle(primaryBtn);
      const dropzoneStyle = getComputedStyle(document.getElementById('epub-dropzone')!);
      return {
        bg: rootStyle.backgroundColor,
        fg: rootStyle.color,
        bodyFont: rootStyle.fontFamily,
        h1Font: h1Style.fontFamily,
        h1Weight: h1Style.fontWeight,
        primaryBg: primaryBtnStyle.backgroundColor,
        primaryFg: primaryBtnStyle.color,
        primaryRadius: Number.parseFloat(primaryBtnStyle.borderRadius),
        primaryShadow: primaryBtnStyle.boxShadow,
        primaryHeight: primaryBtn.getBoundingClientRect().height,
        dropzoneBg: dropzoneStyle.backgroundColor,
        dropzoneRadius: Number.parseFloat(dropzoneStyle.borderRadius),
      };
    });

    expect(uiStyles.bg).toBe('rgb(249, 246, 240)');
    expect(uiStyles.fg).toBe('rgb(44, 40, 36)');
    expect(uiStyles.bodyFont).toContain('system-ui');
    expect(uiStyles.h1Font).toContain('Georgia');
    expect(uiStyles.h1Weight).toBe('400');
    expect(uiStyles.primaryBg).toBe('rgb(44, 40, 36)');
    expect(uiStyles.primaryFg).toBe('rgb(249, 246, 240)');
    expect(uiStyles.primaryRadius).toBeGreaterThanOrEqual(6);
    expect(uiStyles.primaryRadius).toBeLessThanOrEqual(8);
    expect(uiStyles.primaryShadow).toBe('none');
    expect(uiStyles.primaryHeight).toBeGreaterThanOrEqual(44);
    expect(uiStyles.dropzoneBg).toBe('rgb(242, 237, 228)');
    expect(uiStyles.dropzoneRadius).toBeGreaterThanOrEqual(6);
    expect(uiStyles.dropzoneRadius).toBeLessThanOrEqual(8);

    // Open a book and confirm book content retains reader's Publisher font
    await page.locator('#epub-file-input').setInputFiles({
      name: 'paper-garden.epub',
      mimeType: 'application/epub+zip',
      buffer: createSampleEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Paper Garden' })).toBeVisible();
    const chapterFrame = await waitForChapterFrame(page, 'Quiet pages open smoothly');

    const bookFontFamily = await chapterFrame.evaluate(
      () => getComputedStyle(document.getElementById('book-prose')!).fontFamily,
    );
    expect(bookFontFamily).toContain('Georgia');

    // Quiet secondary button: transparent bg, no shadow, 6-8px radius, >= 44px height
    const secondaryBtnStyle = await page.evaluate(() => {
      const btn = document.getElementById('back-to-library')!;
      const style = getComputedStyle(btn);
      return {
        bg: style.backgroundColor,
        shadow: style.boxShadow,
        radius: Number.parseFloat(style.borderRadius),
        height: btn.getBoundingClientRect().height,
      };
    });
    expect(secondaryBtnStyle.bg).toBe('rgb(249, 246, 240)');
    expect(secondaryBtnStyle.shadow).toBe('none');
    expect(secondaryBtnStyle.radius).toBeGreaterThanOrEqual(6);
    expect(secondaryBtnStyle.radius).toBeLessThanOrEqual(8);
    expect(secondaryBtnStyle.height).toBeGreaterThanOrEqual(44);

    // Settings labels use normal case interface sans-serif (no uppercase, no monospace)
    await openReadingSettings(page);
    const labelStyle = await page.evaluate(() => {
      const label = document.querySelector<HTMLElement>('.typography-label')!;
      const style = getComputedStyle(label);
      return {
        fontFamily: style.fontFamily,
        textTransform: style.textTransform,
      };
    });
    expect(labelStyle.fontFamily).toContain('system-ui');
    expect(labelStyle.textTransform).toBe('none');

    const themeOptions = await page
      .locator('#typography-theme option')
      .evaluateAll((opts) => opts.map((o) => ({ value: (o as HTMLOptionElement).value, label: o.textContent })));
    expect(themeOptions).toEqual([
      { value: 'light', label: 'Light' },
      { value: 'sepia', label: 'Sepia' },
      { value: 'dark', label: 'Dark' },
      { value: 'high-contrast', label: 'High contrast' },
    ]);

    const violations = await page.evaluate(
      () => (window as unknown as { __designCspViolations: string[] }).__designCspViolations,
    );
    expect([...cspViolations, ...violations]).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });

  for (const viewport of RESPONSIVE_VIEWPORTS) {
    test(`library passes axe-core and has zero horizontal overflow across all five theme modes at ${viewport.name}`, async ({
      page,
      offlineGuard,
    }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/');

      await page.locator('#epub-file-input').setInputFiles({
        name: `paper-garden-${viewport.width}.epub`,
        mimeType: 'application/epub+zip',
        buffer: createSampleEpub(),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Paper Garden' })).toBeVisible();
      await waitForChapterFrame(page, 'Quiet pages open smoothly');
      await page.getByRole('button', { name: 'Back to library' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
      await expect(page.locator('#book-list .book-item')).toHaveCount(1);

      for (const mode of THEME_MATRIX_MODES) {
        await applyThemeMatrixMode(page, mode);
        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        expect(
          overflow.scrollWidth,
          `no horizontal overflow at ${viewport.name} in ${mode.name}`,
        ).toBeLessThanOrEqual(overflow.innerWidth);

        await runAxeScan(page, testInfo, `design-tokens library ${viewport.name} (${mode.name})`);
      }

      offlineGuard.assertNoBlockedRequests();
    });

    test(`reader passes axe-core and has zero horizontal overflow across all five theme modes at ${viewport.name}`, async ({
      page,
      offlineGuard,
    }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/');

      await page.locator('#epub-file-input').setInputFiles({
        name: `paper-garden-reader-${viewport.width}.epub`,
        mimeType: 'application/epub+zip',
        buffer: createSampleEpub(),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Paper Garden' })).toBeVisible();
      await waitForChapterFrame(page, 'Quiet pages open smoothly');

      for (const mode of THEME_MATRIX_MODES) {
        await applyThemeMatrixMode(page, mode);
        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        expect(
          overflow.scrollWidth,
          `no horizontal overflow at ${viewport.name} in ${mode.name}`,
        ).toBeLessThanOrEqual(overflow.innerWidth);

        await runAxeScan(page, testInfo, `design-tokens reader ${viewport.name} (${mode.name})`);
      }

      offlineGuard.assertNoBlockedRequests();
    });
  }
});
