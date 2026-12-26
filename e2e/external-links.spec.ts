import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';

function createExternalLinksEpub(options?: { readonly singleLinkOnly?: boolean }): Buffer {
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
    <dc:title>External References Guide</dc:title>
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
        <li><a href="chapter1.xhtml">Chapter 1: References</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: Appendix</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const extraLinks = options?.singleLinkOnly
    ? ''
    : `
    <p>Contact the group at <a id="email-link" href="mailto:public-epub-wg@w3.org">EPUB Working Group</a>.</p>
    <p>Untrusted query <a id="xss-url-link" href="https://example.org/search?q=&lt;img%20src=x%20onerror=alert(1)&gt;">Check query</a>.</p>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: References</h1>
    <p>Read the <a id="web-link" href="https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links">EPUB 3.3 specification</a>.</p>${extraLinks}
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: Appendix</h1>
    <p>Second chapter content.</p>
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

async function waitForChapterFrame(page: Page, selector: string): Promise<Frame> {
  let matched: Frame | null = null;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          try {
            if ((await frame.locator(selector).count()) > 0) {
              matched = frame;
              return true;
            }
          } catch {
            // Frame may still be loading
          }
        }
        return false;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return matched!;
}

test.describe('External link confirmation dialog', () => {
  test('confirms https:// and mailto: links with opener isolation, focus restoration, keyboard activation, XSS safety, and session cleanup', async ({
    page,
    offlineGuard,
  }) => {
    await page.addInitScript(() => {
      const opened: Array<{ url: string; target?: string; features?: string }> = [];
      const mailtoClicks: Array<{ href: string; rel: string; connected: boolean }> = [];
      (window as unknown as Record<string, unknown>).__kathaOpenedUrls = opened;
      (window as unknown as Record<string, unknown>).__kathaMailtoClicks = mailtoClicks;

      window.open = ((url?: string | URL, target?: string, features?: string) => {
        opened.push({
          url: typeof url === 'string' ? url : String(url ?? ''),
          ...(target !== undefined ? { target } : {}),
          ...(features !== undefined ? { features } : {}),
        });
        return null;
      }) as typeof window.open;

      const originalClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
        const href = this.getAttribute('href') ?? '';
        if (href.toLowerCase().startsWith('mailto:')) {
          mailtoClicks.push({
            href,
            rel: this.getAttribute('rel') ?? '',
            connected: this.isConnected,
          });
          return;
        }
        return originalClick.call(this);
      };
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'external-links.epub',
      mimeType: 'application/epub+zip',
      buffer: createExternalLinksEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'External References Guide' })).toBeVisible();
    const chapterFrame = await waitForChapterFrame(page, '#web-link');

    const dialog = page.locator('#external-link-dialog');
    const urlText = page.locator('#external-link-dialog-url');
    const confirmButton = page.locator('#external-link-confirm-button');
    const cancelButton = page.locator('#external-link-cancel-button');

    // 1. Clicking https:// link opens dialog showing exact URL without calling window.open yet
    await chapterFrame.locator('#web-link').click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute(
      'aria-describedby',
      'external-link-dialog-description external-link-dialog-url',
    );
    const bodyPrecedesActions = await dialog.evaluate((el) => {
      const body = el.querySelector('#external-link-dialog-body');
      const actions = el.querySelector('.external-link-dialog-actions');
      if (!body || !actions) return false;
      return (body.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    });
    expect(bodyPrecedesActions).toBe(true);
    await expect(page.locator('#external-link-dialog-heading')).toHaveText('Open external link?');
    await expect(urlText).toHaveText('https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links');
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__kathaOpenedUrls)).toEqual([]);

    // 2. Pressing Escape closes dialog and restores focus to originating link
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    const focusedAfterEscape = await chapterFrame.evaluate(() => document.activeElement?.id ?? null);
    expect(focusedAfterEscape).toBe('web-link');

    // 3. Keyboard Enter on the focused link re-opens the dialog
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();

    // 4. Clicking Cancel closes dialog and restores focus without opening window
    await cancelButton.click();
    await expect(dialog).toBeHidden();
    const focusedAfterCancel = await chapterFrame.evaluate(() => document.activeElement?.id ?? null);
    expect(focusedAfterCancel).toBe('web-link');
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__kathaOpenedUrls)).toEqual([]);

    // 5. Confirming web link calls window.open(url, '_blank', 'noopener,noreferrer') and restores focus
    await chapterFrame.locator('#web-link').click();
    await expect(dialog).toBeVisible();
    await confirmButton.click();
    await expect(dialog).toBeHidden();
    const focusedAfterWebConfirm = await chapterFrame.evaluate(() => document.activeElement?.id ?? null);
    expect(focusedAfterWebConfirm).toBe('web-link');
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__kathaOpenedUrls)).toEqual([
      {
        url: 'https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links',
        target: '_blank',
        features: 'noopener,noreferrer',
      },
    ]);

    // 6. Clicking mailto: link shows email copy and exact address; confirming clicks detached anchor and restores focus
    await chapterFrame.locator('#email-link').click();
    await expect(dialog).toBeVisible();
    await expect(page.locator('#external-link-dialog-heading')).toHaveText('Open email link?');
    await expect(page.locator('#external-link-dialog-description')).toContainText('email application');
    await expect(urlText).toHaveText('mailto:public-epub-wg@w3.org');
    await confirmButton.click();
    await expect(dialog).toBeHidden();
    const focusedAfterEmailConfirm = await chapterFrame.evaluate(() => document.activeElement?.id ?? null);
    expect(focusedAfterEmailConfirm).toBe('email-link');
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__kathaMailtoClicks)).toEqual([
      {
        href: 'mailto:public-epub-wg@w3.org',
        rel: 'noopener noreferrer',
        connected: false,
      },
    ]);

    // 7. Untrusted HTML in URL renders strictly as text with zero injected DOM elements
    await chapterFrame.locator('#xss-url-link').click();
    await expect(dialog).toBeVisible();
    expect(await urlText.locator('img').count()).toBe(0);
    await expect(urlText).toHaveText('https://example.org/search?q=<img%20src=x%20onerror=alert(1)>');

    // 8. Switching chapters automatically closes the open confirmation dialog
    await page.locator('#next-section').click();
    await expect(dialog).toBeHidden();

    // 9. Returning to library automatically closes an open confirmation dialog
    await page.locator('#prev-section').click();
    const ch1Again = await waitForChapterFrame(page, '#web-link');
    await ch1Again.locator('#web-link').click();
    await expect(dialog).toBeVisible();
    await page.locator('#back-to-library').click();
    await expect(dialog).toBeHidden();

    offlineGuard.assertNoBlockedRequests();
  });

  for (const mode of A11Y_MODES) {
    test(`passes axe-core accessibility checks with external link confirmation dialog open (${mode.name})`, async ({
      browser,
    }, testInfo) => {
      const context = await browser.newContext({
        viewport: mode.viewport,
        colorScheme: mode.colorScheme,
        forcedColors: mode.forcedColors,
        reducedMotion: mode.reducedMotion,
      });
      try {
        const page = await context.newPage();
        const guard = await installOfflineGuard(context);

        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: 'external-links-a11y.epub',
          mimeType: 'application/epub+zip',
          buffer: createExternalLinksEpub({ singleLinkOnly: true }),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'External References Guide' })).toBeVisible();
        const chapterFrame = await waitForChapterFrame(page, '#web-link');
        await chapterFrame.locator('#web-link').click();
        await expect(page.locator('#external-link-dialog')).toBeVisible();

        await page.mouse.click(0, 0);
        await checkAccessibility(page, testInfo, {
          ...mode,
          name: `${mode.name} (reader with external link dialog open)`,
        });

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    });
  }
});
