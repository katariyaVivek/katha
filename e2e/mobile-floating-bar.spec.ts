import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { checkAccessibility, runThemeMatrixAxeSweep } from './a11y';
import { expect, test } from './fixtures';
import { openMoreMenu, selectReadingLayout } from './toolbar-helpers';

function createLongMobileReadingEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:99112233-4455-4666-8777-aabbccddeeff</dc:identifier>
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
  <head><title>Contents</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: Harbor Bells</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: Stone Quay</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const paragraphs = Array.from(
    { length: 28 },
    (_, i) =>
      `<p id="p${i + 1}">Paragraph ${i + 1}: The harbor bells rang softly across the water at dusk while Clara and Thomas walked along the lantern-lit stone quay. Every skiff followed the steady amber beam home through the silver mist.</p>`,
  ).join('\n');

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Harbor Bells</title></head>
  <body>
    <h1>Chapter 1: Harbor Bells</h1>
    <p id="link-para">Read ahead to <a id="ch2-link" href="chapter2.xhtml">Chapter 2</a> if you wish.</p>
    ${paragraphs}
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: Stone Quay</title></head>
  <body>
    <h1>Chapter 2: Stone Quay</h1>
    <p id="ch2-p1">At dawn the stone quay glistened with salt spray and coiled mooring lines.</p>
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

function createFixedLayoutMobileEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:55112233-4455-4666-8777-aabbccddeeff</dc:identifier>
    <dc:title>Atlas of Lanterns</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:layout">pre-paginated</meta>
    <meta property="rendition:orientation">portrait</meta>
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
            // Frame may still be loading
          }
        }
        return false;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  return matched!;
}

async function openMobileBook(page: Page): Promise<Frame> {
  await page.goto('/');
  await page.locator('#epub-file-input').setInputFiles({
    name: 'lantern-harbor-mobile.epub',
    mimeType: 'application/epub+zip',
    buffer: createLongMobileReadingEpub(),
  });
  await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
  const frame = await waitForChapterFrame(page, 'Paragraph 1: The harbor bells');
  await expect(page.locator('#reader-floating-bar')).toBeVisible();
  return frame;
}

async function scrollPaginatorBy(page: Page, deltaY: number): Promise<void> {
  await page.evaluate((delta) => {
    const paginator = document.querySelector('foliate-paginator') as HTMLElement & {
      scrollContent?: (opts: { delta: number; instant?: boolean }) => boolean;
    };
    if (!paginator || typeof paginator.scrollContent !== 'function') {
      throw new Error('Expected foliate-paginator.scrollContent');
    }
    paginator.scrollContent({ delta, instant: true });
  }, deltaY);
}

test.describe('Mobile floating bottom bar and auto-hiding chrome', () => {
  for (const vp of [
    { name: '390x844 phone', width: 390, height: 844 },
    { name: '320x640 narrow phone', width: 320, height: 640 },
  ]) {
    test(`shows, hides on scroll/page/middle-tap, supports toolbar keyboard nav, and respects safe-area at ${vp.name}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openMobileBook(page);

      const readerView = page.locator('#reader-view');
      const topBar = page.locator('.reader-toolbar');
      const floatingBar = page.getByRole('toolbar', { name: 'Reader actions' });
      const footer = page.getByRole('navigation', { name: 'Reading navigation' });

      await expect(floatingBar).toBeVisible();
      await expect(topBar).toBeVisible();
      await expect(footer).toBeVisible();

      // Verify rounded pill styling, >= 44px hit targets, zero horizontal overflow, and no overlap with viewport or footer controls
      const initialGeometry = await page.evaluate(() => {
        const bar = document.getElementById('reader-floating-bar')!;
        const viewport = document.getElementById('reader-viewport')!;
        const footerNav = document.querySelector('.reader-nav-group')!;
        const barRect = bar.getBoundingClientRect();
        const vpRect = viewport.getBoundingClientRect();
        const footerNavRect = footerNav.getBoundingClientRect();
        const style = getComputedStyle(bar);
        const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>('button')).filter(
          (b) => !b.closest('[hidden]'),
        );
        return {
          docScrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          borderRadius: Number.parseFloat(style.borderTopLeftRadius),
          boxShadow: style.boxShadow,
          barLeft: barRect.left,
          barRight: barRect.right,
          barTop: barRect.top,
          barBottom: barRect.bottom,
          vpBottom: vpRect.bottom,
          footerNavBottom: footerNavRect.bottom,
          minBtnWidth: Math.min(...buttons.map((b) => b.getBoundingClientRect().width)),
          minBtnHeight: Math.min(...buttons.map((b) => b.getBoundingClientRect().height)),
        };
      });

      expect(initialGeometry.docScrollWidth).toBeLessThanOrEqual(vp.width);
      expect(initialGeometry.borderRadius).toBeGreaterThanOrEqual(16);
      expect(initialGeometry.boxShadow).not.toBe('none');
      expect(initialGeometry.barLeft).toBeGreaterThanOrEqual(0);
      expect(initialGeometry.barRight).toBeLessThanOrEqual(vp.width);
      expect(initialGeometry.barBottom).toBeLessThanOrEqual(vp.height);
      expect(initialGeometry.minBtnWidth).toBeGreaterThanOrEqual(44);
      expect(initialGeometry.minBtnHeight).toBeGreaterThanOrEqual(44);
      // Floating bottom bar sits below both the reading viewport and the footer prev/next row (never covers text or nav)
      expect(initialGeometry.vpBottom).toBeLessThanOrEqual(initialGeometry.barTop + 1);
      expect(initialGeometry.footerNavBottom).toBeLessThanOrEqual(initialGeometry.barTop + 1);

      // Capture status region text before hide/show to assert nothing noisy is announced
      const statusBefore = await page.locator('#status-region').textContent();

      // 1. Scroll forward -> hides top bar and floating bottom bar without noisy announcements
      await scrollPaginatorBy(page, 180);
      await expect(readerView).toHaveClass(/\bis-chrome-hidden\b/);
      await expect
        .poll(async () =>
          page.evaluate(() => ({
            topOpacity: Number.parseFloat(getComputedStyle(document.querySelector('.reader-toolbar')!).opacity),
            barOpacity: Number.parseFloat(getComputedStyle(document.getElementById('reader-floating-bar')!).opacity),
            barPointerEvents: getComputedStyle(document.getElementById('reader-floating-bar')!).pointerEvents,
          })),
        )
        .toEqual({
          topOpacity: 0,
          barOpacity: 0,
          barPointerEvents: 'none',
        });
      expect(await page.locator('#status-region').textContent()).toBe(statusBefore);

      // 2. Scroll up -> brings top bar and floating bottom bar back
      await scrollPaginatorBy(page, -100);
      await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);
      expect(await page.locator('#status-region').textContent()).toBe(statusBefore);

      // 3. Edge taps (< 25% and > 75%) do NOT toggle chrome (cooperate with tap zones)
      const vpBox = (await page.locator('#reader-viewport').boundingBox())!;
      const chapterFrame = await waitForChapterFrame(page, 'Paragraph 1: The harbor bells');
      const midY = await (async () => {
        const defaultY = vpBox.y + vpBox.height * 0.5;
        const frameRect = await chapterFrame.evaluate(() => ({
          top: window.frameElement?.getBoundingClientRect().top ?? 0,
          left: window.frameElement?.getBoundingClientRect().left ?? 0,
        }));
        for (const offset of [0, -16, 16, -32, 32, -48, 48]) {
          const candidateY = defaultY + offset;
          const isInteractive = await chapterFrame.evaluate(
            ({ x, y }) => {
              const el = document.elementFromPoint(x, y);
              return Boolean(el?.closest('a, button, [data-katha-character-name]'));
            },
            { x: vp.width * 0.5 - frameRect.left, y: candidateY - frameRect.top },
          );
          if (!isInteractive) {
            return candidateY;
          }
        }
        return defaultY;
      })();
      await page.mouse.click(vp.width * 0.12, midY);
      await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);
      await page.mouse.click(vp.width * 0.88, midY);
      await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);

      // 4. Middle tap toggles chrome hidden, then middle tap again brings it back
      await page.mouse.click(vp.width * 0.5, midY);
      await expect(readerView).toHaveClass(/\bis-chrome-hidden\b/);
      await page.mouse.click(vp.width * 0.5, midY);
      await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);

      // 5. Keyboard focus moving into hidden chrome reveals it immediately without losing focus
      await page.mouse.click(vp.width * 0.5, midY);
      await expect(readerView).toHaveClass(/\bis-chrome-hidden\b/);
      await page.locator('#toc-toggle').focus();
      await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);
      await expect(page.locator('#toc-toggle')).toBeFocused();

      // 6. Toolbar landmark roving tabindex & arrow-key navigation (ArrowRight, ArrowLeft, Home, End)
      await expect(page.locator('#toc-toggle')).toHaveAttribute('tabindex', '0');
      await expect(page.locator('#search-toggle')).toHaveAttribute('tabindex', '-1');

      await page.keyboard.press('ArrowRight');
      await expect(page.locator('#search-toggle')).toBeFocused();
      await expect(page.locator('#search-toggle')).toHaveAttribute('tabindex', '0');
      await expect(page.locator('#toc-toggle')).toHaveAttribute('tabindex', '-1');

      await page.keyboard.press('End');
      await expect(page.locator('#more-menu-button')).toBeFocused();

      await page.keyboard.press('ArrowRight');
      await expect(page.locator('#toc-toggle')).toBeFocused();

      await page.keyboard.press('ArrowLeft');
      await expect(page.locator('#more-menu-button')).toBeFocused();

      await page.keyboard.press('Home');
      await expect(page.locator('#toc-toggle')).toBeFocused();

      // 7. Paginated mode: paging forward hides chrome; keyboard shortcut (Ctrl+F) opens Search and brings chrome back
      await selectReadingLayout(page, 'paginated');
      await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');
      await page.locator('#reader-viewport').focus();
      await page.keyboard.press('ArrowRight');
      await expect(readerView).toHaveClass(/\bis-chrome-hidden\b/);

      await page.keyboard.press('Control+KeyF');
      await expect(page.locator('#search-panel')).toBeVisible();
      await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);
      await page.keyboard.press('Escape');
      await expect(page.locator('#search-panel')).toBeHidden();
      await expect(page.locator('#search-toggle')).toBeFocused();

      // ArrowRight inside floating bottom bar in paginated mode navigates toolbar, NOT book pages
      await page.keyboard.press('ArrowRight');
      await expect(page.locator('#whos-who-toggle')).toBeFocused();

      // 8. Safe-area spacing: --reader-safe-area-bottom shifts floating bar upward and expands footer padding
      const beforeSafeArea = await page.evaluate(() => ({
        barBottom: document.getElementById('reader-floating-bar')!.getBoundingClientRect().bottom,
        footerPaddingBottom: Number.parseFloat(getComputedStyle(document.querySelector('.reader-footer')!).paddingBottom),
      }));
      await page.evaluate(() => {
        document.documentElement.style.setProperty('--reader-safe-area-bottom', '34px');
      });
      const afterSafeArea = await page.evaluate(() => ({
        barBottom: document.getElementById('reader-floating-bar')!.getBoundingClientRect().bottom,
        footerPaddingBottom: Number.parseFloat(getComputedStyle(document.querySelector('.reader-footer')!).paddingBottom),
      }));
      expect(beforeSafeArea.barBottom - afterSafeArea.barBottom).toBeGreaterThanOrEqual(30);
      expect(afterSafeArea.footerPaddingBottom - beforeSafeArea.footerPaddingBottom).toBeGreaterThanOrEqual(30);
      await page.evaluate(() => {
        document.documentElement.style.removeProperty('--reader-safe-area-bottom');
      });

      // 9. Return to scrolled layout and run full keyboard tab traversal + landmark + axe check
      await selectReadingLayout(page, 'scrolled');
      await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'scrolled');
      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `mobile floating bar (${vp.name})`,
        viewport: { width: vp.width, height: vp.height },
        colorScheme: 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
    });

    test(`passes axe-core in every theme and forced-colors at ${vp.name}`, async ({ page }, testInfo) => {
      test.slow();
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openMobileBook(page);

      await runThemeMatrixAxeSweep(page, testInfo, `mobile floating bar default (${vp.name})`, {
        beforeScan: async (p) => {
          await expect(p.locator('#reader-floating-bar')).toBeVisible();
        },
      });

      await openMoreMenu(page);
      await runThemeMatrixAxeSweep(page, testInfo, `mobile floating bar More menu (${vp.name})`, {
        beforeScan: async (p) => {
          if (!(await p.locator('#reader-more-menu').isVisible())) {
            await openMoreMenu(p);
          }
          await expect(p.locator('#reader-more-menu')).toBeVisible();
        },
      });
    });
  }

  test('respects prefers-reduced-motion (no slide animation) and keeps desktop layout unchanged', async ({ page }) => {
    // 1. Reduced motion at 390x844
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 390, height: 844 });
    await openMobileBook(page);

    const visibleTransform = await page.evaluate(() => ({
      topTransform: getComputedStyle(document.querySelector('.reader-toolbar')!).transform,
      barTransform: getComputedStyle(document.getElementById('reader-floating-bar')!).transform,
    }));

    await scrollPaginatorBy(page, 180);
    await expect(page.locator('#reader-view')).toHaveClass(/\bis-chrome-hidden\b/);

    const hiddenTransform = await page.evaluate(() => ({
      topTransform: getComputedStyle(document.querySelector('.reader-toolbar')!).transform,
      barTransform: getComputedStyle(document.getElementById('reader-floating-bar')!).transform,
    }));

    expect(hiddenTransform.topTransform).toBe('none');
    expect(hiddenTransform.barTransform).toBe(visibleTransform.barTransform);

    // 2. Resizing to desktop (1280x720) restores #175 desktop layout and reveals chrome
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.locator('#reader-floating-bar')).toBeHidden();
    await expect(page.locator('#reader-view')).not.toHaveClass(/\bis-chrome-hidden\b/);
    await expect(page.locator('.reader-toolbar #toc-toggle')).toBeVisible();
    await expect(page.locator('.reader-toolbar #search-toggle')).toBeVisible();
    await expect(page.locator('.reader-toolbar #whos-who-toggle')).toBeVisible();
    await expect(page.locator('.reader-toolbar #read-aloud-toggle')).toBeVisible();
    await expect(page.locator('.reader-toolbar #notes-toggle')).toBeVisible();
    await expect(page.locator('.reader-toolbar #more-menu-button')).toBeVisible();
  });

  test('reveals auto-hidden mobile chrome on a single middle tap or Escape at 360x640 without post-reveal re-hide', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await openMobileBook(page);

    const readerView = page.locator('#reader-view');
    const mainEl = page.locator('main#app');

    // 1. Scrolled mode: forward scroll auto-hides chrome; Escape reveals it and focuses toolbar
    await scrollPaginatorBy(page, 180);
    await expect(readerView).toHaveClass(/\bis-chrome-hidden\b/);
    await page.locator('#reader-viewport').focus();
    await page.keyboard.press('Escape');
    await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);
    await expect(page.locator('#toc-toggle')).toBeFocused();

    // 2. Paginated mode: paging forward auto-hides chrome; a SINGLE middle tap reveals it and keeps it visible after 250ms
    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');
    await page.locator('#reader-viewport').focus();
    await page.keyboard.press('ArrowRight');
    await expect(readerView).toHaveClass(/\bis-chrome-hidden\b/);
    await expect(mainEl).not.toHaveClass(/\bis-chrome-hidden\b/);

    const vpBox = (await page.locator('#reader-viewport').boundingBox())!;
    await page.mouse.click(vpBox.x + vpBox.width * 0.5, vpBox.y + vpBox.height * 0.5);
    await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);
    await expect(mainEl).not.toHaveClass(/\bis-chrome-hidden\b/);

    // Chrome must stay visible after layout settle / relocate window (> 200ms)
    await page.waitForTimeout(250);
    await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);

    // 3. Explicit middle tap hides chrome (adding main.is-chrome-hidden), then middle tap reveals it and keeps it visible
    await page.mouse.click(vpBox.x + vpBox.width * 0.5, vpBox.y + vpBox.height * 0.5);
    await expect(readerView).toHaveClass(/\bis-chrome-hidden\b/);
    await expect(mainEl).toHaveClass(/\bis-chrome-hidden\b/);

    await page.mouse.click(vpBox.x + vpBox.width * 0.5, vpBox.y + vpBox.height * 0.5);
    await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);
    await expect(mainEl).not.toHaveClass(/\bis-chrome-hidden\b/);
    await page.waitForTimeout(250);
    await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);

    // 4. After suppression window expires (~300ms), intentional forward page turn auto-hides chrome again;
    //    Escape reveals auto-hidden chrome and focuses #reader-chrome-toggle
    await page.waitForTimeout(100);
    await page.locator('#reader-viewport').focus();
    await page.keyboard.press('ArrowRight');
    await expect(readerView).toHaveClass(/\bis-chrome-hidden\b/);

    await page.keyboard.press('Escape');
    await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);
    await expect(page.locator('#reader-chrome-toggle')).toBeFocused();
  });

  test('keeps floating bar clear of footer controls and responds to --visual-viewport-height at 640x360', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 640, height: 360 });
    await openMobileBook(page);

    const floatingBar = page.getByRole('toolbar', { name: 'Reader actions' });
    const footer = page.getByRole('navigation', { name: 'Reading navigation' });
    await expect(floatingBar).toBeVisible();
    await expect(footer).toBeVisible();

    // 1. Floating bar clears .reader-nav-group and .reader-viewport with zero overlap
    const geometry = await page.evaluate(() => {
      const bar = document.getElementById('reader-floating-bar')!;
      const navGroup = document.querySelector('.reader-nav-group')!;
      const viewport = document.getElementById('reader-viewport')!;
      const main = document.querySelector('main.is-reading')!;
      const barRect = bar.getBoundingClientRect();
      const navRect = navGroup.getBoundingClientRect();
      const vpRect = viewport.getBoundingClientRect();
      const mainStyle = getComputedStyle(main);
      return {
        docScrollWidth: document.documentElement.scrollWidth,
        barTop: barRect.top,
        barBottom: barRect.bottom,
        navBottom: navRect.bottom,
        vpBottom: vpRect.bottom,
        mainHeight: Number.parseFloat(mainStyle.height),
      };
    });

    expect(geometry.docScrollWidth).toBeLessThanOrEqual(640);
    expect(geometry.barBottom).toBeLessThanOrEqual(360);
    expect(geometry.barTop).toBeGreaterThanOrEqual(geometry.navBottom);
    expect(geometry.barTop).toBeGreaterThanOrEqual(geometry.vpBottom);

    // 2. Safe-area bottom inset stays additive in .reader-footer and shifts floating bar upward
    const beforeSafeArea = await page.evaluate(() => ({
      barTop: document.getElementById('reader-floating-bar')!.getBoundingClientRect().top,
      navBottom: document.querySelector('.reader-nav-group')!.getBoundingClientRect().bottom,
      footerPaddingBottom: Number.parseFloat(getComputedStyle(document.querySelector('.reader-footer')!).paddingBottom),
    }));
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--reader-safe-area-bottom', '24px');
    });
    const afterSafeArea = await page.evaluate(() => ({
      barTop: document.getElementById('reader-floating-bar')!.getBoundingClientRect().top,
      navBottom: document.querySelector('.reader-nav-group')!.getBoundingClientRect().bottom,
      footerPaddingBottom: Number.parseFloat(getComputedStyle(document.querySelector('.reader-footer')!).paddingBottom),
    }));
    expect(afterSafeArea.footerPaddingBottom - beforeSafeArea.footerPaddingBottom).toBeGreaterThanOrEqual(20);
    expect(afterSafeArea.barTop).toBeGreaterThanOrEqual(afterSafeArea.navBottom);
    await page.evaluate(() => {
      document.documentElement.style.removeProperty('--reader-safe-area-bottom');
    });

    // 3. Paginated .reader-chrome-toggle stays inside 360px height and clear of #reader-viewport, .reader-footer, and .reader-floating-bar
    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');
    const chromeToggle = page.locator('#reader-chrome-toggle');
    await expect(chromeToggle).toBeVisible();
    await expect(chromeToggle).toHaveText('Hide controls');
    const measureToggleGeometry = () =>
      page.evaluate(() => {
        const toggleRect = document.getElementById('reader-chrome-toggle')!.getBoundingClientRect();
        const viewportRect = document.getElementById('reader-viewport')!.getBoundingClientRect();
        const footerRect = document.querySelector('.reader-footer')!.getBoundingClientRect();
        const barRect = document.getElementById('reader-floating-bar')!.getBoundingClientRect();
        const intersectW = Math.max(
          0,
          Math.min(toggleRect.right, viewportRect.right) - Math.max(toggleRect.left, viewportRect.left),
        );
        const intersectH = Math.max(
          0,
          Math.min(toggleRect.bottom, viewportRect.bottom) - Math.max(toggleRect.top, viewportRect.top),
        );
        return {
          toggleTop: toggleRect.top,
          toggleBottom: toggleRect.bottom,
          viewportTop: viewportRect.top,
          footerTop: footerRect.top,
          barTop: barRect.top,
          viewportOverlapArea: intersectW * intersectH,
        };
      });
    const toggleGeometry = await measureToggleGeometry();
    expect(toggleGeometry.toggleTop).toBeGreaterThanOrEqual(0);
    expect(toggleGeometry.toggleBottom).toBeLessThanOrEqual(toggleGeometry.viewportTop + 1);
    expect(toggleGeometry.viewportOverlapArea).toBe(0);
    expect(toggleGeometry.toggleBottom).toBeLessThanOrEqual(toggleGeometry.footerTop + 1);
    expect(toggleGeometry.toggleBottom).toBeLessThanOrEqual(toggleGeometry.barTop);

    // Chrome-hidden (Show controls) also stays above #reader-viewport with zero overlap
    await chromeToggle.click();
    await expect(chromeToggle).toHaveText('Show controls');
    await expect(page.locator('main#app')).toHaveClass(/\bis-chrome-hidden\b/);
    const hiddenToggleGeometry = await measureToggleGeometry();
    expect(hiddenToggleGeometry.toggleTop).toBeGreaterThanOrEqual(0);
    expect(hiddenToggleGeometry.toggleBottom).toBeLessThanOrEqual(hiddenToggleGeometry.viewportTop + 1);
    expect(hiddenToggleGeometry.viewportOverlapArea).toBe(0);

    // Restore controls before checking .reader-more-menu
    await chromeToggle.click();
    await expect(chromeToggle).toHaveText('Hide controls');
    await expect(page.locator('main#app')).not.toHaveClass(/\bis-chrome-hidden\b/);

    // 4. .reader-more-menu fits inside 360px height without clipping or overlapping .reader-floating-bar
    await openMoreMenu(page);
    const moreMenu = page.locator('#reader-more-menu');
    await expect(moreMenu).toBeVisible();
    const menuGeometry = await page.evaluate(() => {
      const menuRect = document.getElementById('reader-more-menu')!.getBoundingClientRect();
      const barRect = document.getElementById('reader-floating-bar')!.getBoundingClientRect();
      return {
        menuTop: menuRect.top,
        menuBottom: menuRect.bottom,
        barTop: barRect.top,
      };
    });
    expect(menuGeometry.menuTop).toBeGreaterThanOrEqual(0);
    expect(menuGeometry.menuBottom).toBeLessThanOrEqual(menuGeometry.barTop);
    await page.keyboard.press('Escape');
    await expect(moreMenu).toBeHidden();

    // 5. Updating --visual-viewport-height (virtual keyboard resize) shrinks main.is-reading computed height
    const initialMainHeight = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.querySelector('main.is-reading')!).height),
    );
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--visual-viewport-height', '220px');
    });
    const shrunkMainHeight = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.querySelector('main.is-reading')!).height),
    );
    expect(shrunkMainHeight).toBeLessThan(initialMainHeight - 100);
    expect(shrunkMainHeight).toBeLessThanOrEqual(220);
    expect(shrunkMainHeight).toBeGreaterThanOrEqual(210);
    await page.evaluate(() => {
      document.documentElement.style.removeProperty('--visual-viewport-height');
    });

    // 6. Accessibility check at 640x360
    await selectReadingLayout(page, 'scrolled');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'scrolled');
    await page.mouse.click(0, 0);
    await checkAccessibility(page, testInfo, {
      name: 'mobile floating bar short viewport (640x360)',
      viewport: { width: 640, height: 360 },
      colorScheme: 'light',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });
  });

  test('keeps #reader-floating-bar free of stray #illustrate-scene-hint text while resolving aria-describedby on mobile', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openMobileBook(page);

    const floatingBarCheck = await page.evaluate(() => {
      const bar = document.getElementById('reader-floating-bar')!;
      const hint = document.getElementById('illustrate-scene-hint');
      const btn = document.getElementById('illustrate-scene-button')!;
      const describedBy = btn.getAttribute('aria-describedby');
      return {
        barContainsHint: hint ? bar.contains(hint) : false,
        barVisibleText: (bar.innerText ?? '').trim(),
        describedBy,
        resolvedHintText: describedBy ? (document.getElementById(describedBy)?.textContent ?? '') : '',
      };
    });

    expect(floatingBarCheck.barContainsHint).toBe(false);
    expect(floatingBarCheck.barVisibleText).not.toMatch(/API key|Reading settings/i);
    expect(floatingBarCheck.describedBy).toBe('illustrate-scene-hint');
    expect(floatingBarCheck.resolvedHintText).toMatch(/Add an image API key in Reading settings/i);

    // Opening More menu on mobile shows the visible inline disabled hint and tapping disabled item announces it
    await openMoreMenu(page);
    await expect(page.locator('#illustrate-scene-disabled-hint')).toBeVisible();
    await page.locator('#illustrate-scene-button').click({ force: true });
    await expect(page.locator('#reader-more-menu')).toBeVisible();
    await expect(page.locator('#status-region')).toContainText(
      /Add an image API key in Reading settings, AI tab/i,
    );
  });

  for (const vp of [
    { name: '360x640 portrait', width: 360, height: 640 },
    { name: '640x360 landscape', width: 640, height: 360 },
  ]) {
    test(`keeps mobile chrome visible when reopening a book from Library in scrolled layout at ${vp.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openMobileBook(page);

      const readerView = page.locator('#reader-view');
      const topBar = page.locator('.reader-toolbar');
      const floatingBar = page.locator('#reader-floating-bar');

      // Wait for initial relocate/position save, then return to Library
      await page.waitForTimeout(350);
      await page.getByRole('button', { name: 'Back to library' }).click();
      await expect(page.locator('#book-list')).toContainText('The Lantern Harbor');

      // Reopen the saved book and allow foliate-paginator restore events to settle
      await page.getByRole('button', { name: 'Read The Lantern Harbor' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
      await waitForChapterFrame(page, 'Paragraph 1: The harbor bells');
      await page.waitForTimeout(350);

      await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);
      await expect(topBar).toBeVisible();
      await expect(floatingBar).toBeVisible();
      const reopenedStyle = await page.evaluate(() => ({
        topOpacity: Number.parseFloat(getComputedStyle(document.querySelector('.reader-toolbar')!).opacity),
        barOpacity: Number.parseFloat(getComputedStyle(document.getElementById('reader-floating-bar')!).opacity),
        barPointerEvents: getComputedStyle(document.getElementById('reader-floating-bar')!).pointerEvents,
      }));
      expect(reopenedStyle.topOpacity).toBe(1);
      expect(reopenedStyle.barOpacity).toBe(1);
      expect(reopenedStyle.barPointerEvents).not.toBe('none');

      // Subsequent intentional downward scroll after the restore window still auto-hides chrome
      await scrollPaginatorBy(page, 180);
      await expect(readerView).toHaveClass(/\bis-chrome-hidden\b/);
    });
  }

  test('syncs #reader-chrome-toggle with paginated mobile auto-hide and restores chrome on first click', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await openMobileBook(page);

    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');

    const readerView = page.locator('#reader-view');
    const mainEl = page.locator('main#app');
    const chromeToggle = page.locator('#reader-chrome-toggle');

    const assertChromeToggleClearsViewport = async (label: string) => {
      const metrics = await page.evaluate(() => {
        const toggleRect = document.getElementById('reader-chrome-toggle')!.getBoundingClientRect();
        const viewportRect = document.getElementById('reader-viewport')!.getBoundingClientRect();
        const intersectW = Math.max(
          0,
          Math.min(toggleRect.right, viewportRect.right) - Math.max(toggleRect.left, viewportRect.left),
        );
        const intersectH = Math.max(
          0,
          Math.min(toggleRect.bottom, viewportRect.bottom) - Math.max(toggleRect.top, viewportRect.top),
        );
        return {
          toggleTop: toggleRect.top,
          toggleBottom: toggleRect.bottom,
          viewportTop: viewportRect.top,
          overlapArea: intersectW * intersectH,
        };
      });
      expect(metrics.toggleTop, `${label}: toggle top inside viewport`).toBeGreaterThanOrEqual(0);
      expect(metrics.toggleBottom, `${label}: toggle above #reader-viewport`).toBeLessThanOrEqual(
        metrics.viewportTop + 1,
      );
      expect(metrics.overlapArea, `${label}: zero overlap with #reader-viewport`).toBe(0);
    };

    await expect(chromeToggle).toBeVisible();
    await expect(chromeToggle).toHaveText('Hide controls');
    await expect(chromeToggle).toHaveAttribute('aria-pressed', 'false');
    await expect(chromeToggle).not.toHaveAttribute('aria-label', /.+/);
    await assertChromeToggleClearsViewport('360x640 chrome visible');

    // Forward page turn triggers mobile auto-hide and syncs #reader-chrome-toggle
    await page.locator('#reader-viewport').focus();
    await page.keyboard.press('ArrowRight');
    await expect(readerView).toHaveClass(/\bis-chrome-hidden\b/);
    await expect(mainEl).not.toHaveClass(/\bis-chrome-hidden\b/);
    await expect(chromeToggle).toHaveText('Show controls');
    await expect(chromeToggle).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(() => page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector('.reader-toolbar')!).opacity)))
      .toBe(0);
    await assertChromeToggleClearsViewport('360x640 chrome auto-hidden');

    // Focusing #reader-chrome-toggle keeps chrome hidden so users see accurate state before activation
    await chromeToggle.focus();
    await expect(readerView).toHaveClass(/\bis-chrome-hidden\b/);
    await expect(chromeToggle).toHaveText('Show controls');
    await expect(chromeToggle).toHaveAttribute('aria-pressed', 'true');

    // A single click restores chrome and resets #reader-chrome-toggle
    await chromeToggle.click();
    await expect(readerView).not.toHaveClass(/\bis-chrome-hidden\b/);
    await expect(mainEl).not.toHaveClass(/\bis-chrome-hidden\b/);
    await expect(chromeToggle).toHaveText('Hide controls');
    await expect(chromeToggle).toHaveAttribute('aria-pressed', 'false');
    await expect
      .poll(() => page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector('.reader-toolbar')!).opacity)))
      .toBe(1);

    // Manual Hide controls also keeps Show controls above #reader-viewport with zero overlap
    await chromeToggle.click();
    await expect(mainEl).toHaveClass(/\bis-chrome-hidden\b/);
    await expect(chromeToggle).toHaveText('Show controls');
    await assertChromeToggleClearsViewport('360x640 chrome manually hidden');
    await chromeToggle.click();
    await expect(mainEl).not.toHaveClass(/\bis-chrome-hidden\b/);
    await expect(chromeToggle).toHaveText('Hide controls');
  });

  for (const vp of [
    { name: '640x360 200% zoom', width: 640, height: 360 },
    { name: '360x640 phone', width: 360, height: 640 },
  ]) {
    test(`restores focus to #more-menu-button on Tab from #reader-more-menu without trapping at ${vp.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openMobileBook(page);

      const moreBtn = page.locator('#more-menu-button');
      const moreMenu = page.locator('#reader-more-menu');
      const menuNotesToggle = page.locator('#menu-notes-toggle');

      // Open More menu and focus #menu-notes-toggle
      await openMoreMenu(page);
      await expect(moreMenu).toBeVisible();
      await menuNotesToggle.focus();
      await expect(menuNotesToggle).toBeFocused();

      // Forward Tab closes menu and keeps focus on #more-menu-button (never drops to BODY)
      await page.keyboard.press('Tab');
      await expect(moreMenu).toBeHidden();
      await expect(moreBtn).toHaveAttribute('aria-expanded', 'false');
      await expect(moreBtn).toHaveAttribute('tabindex', '0');
      await expect(moreBtn).toBeFocused();
      const activeAfterTab = await page.evaluate(() => ({
        tagName: document.activeElement?.tagName ?? '',
        id: document.activeElement?.id ?? '',
      }));
      expect(activeAfterTab.tagName).not.toBe('BODY');
      expect(activeAfterTab.id).toBe('more-menu-button');

      // Shift+Tab from inside More menu closes menu and moves focus backward to preceding control
      await openMoreMenu(page);
      await expect(moreMenu).toBeVisible();
      await menuNotesToggle.focus();
      await expect(menuNotesToggle).toBeFocused();

      await page.keyboard.press('Shift+Tab');
      await expect(moreMenu).toBeHidden();
      const activeAfterShiftTab = await page.evaluate(() => ({
        tagName: document.activeElement?.tagName ?? '',
        id: document.activeElement?.id ?? '',
        inFloatingBar: Boolean(document.getElementById('reader-floating-bar')?.contains(document.activeElement)),
      }));
      expect(activeAfterShiftTab.tagName).not.toBe('BODY');
      expect(activeAfterShiftTab.id).not.toBe('more-menu-button');
      expect(activeAfterShiftTab.inFloatingBar).toBe(false);
    });
  }

  for (const vp of [
    { name: '360x640 phone', width: 360, height: 640 },
    { name: '320x640 narrow phone', width: 320, height: 640 },
  ]) {
    test(`keeps all #reader-floating-bar buttons within viewport at 200% text resize (32px root) on ${vp.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openMobileBook(page);

      await page.evaluate(() => {
        document.documentElement.style.fontSize = '32px';
      });

      const metrics = await page.evaluate(() => {
        const bar = document.getElementById('reader-floating-bar')!;
        const footer = document.querySelector<HTMLElement>('.reader-footer')!;
        const barRect = bar.getBoundingClientRect();
        const barButtons = Array.from(bar.querySelectorAll<HTMLButtonElement>('button'))
          .filter((b) => !b.hidden && !b.closest('[hidden]') && getComputedStyle(b).display !== 'none')
          .map((b) => {
            const r = b.getBoundingClientRect();
            return {
              id: b.id,
              left: r.left,
              right: r.right,
              top: r.top,
              bottom: r.bottom,
              width: r.width,
              height: r.height,
            };
          });
        const footerButtons = Array.from(footer.querySelectorAll<HTMLButtonElement>('button'))
          .filter((b) => !b.hidden && !b.closest('[hidden]') && getComputedStyle(b).display !== 'none')
          .map((b) => {
            const r = b.getBoundingClientRect();
            return {
              id: b.id,
              left: r.left,
              right: r.right,
              top: r.top,
              bottom: r.bottom,
            };
          });
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          barLeft: barRect.left,
          barRight: barRect.right,
          barTop: barRect.top,
          barBottom: barRect.bottom,
          barButtons,
          footerButtons,
        };
      });

      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
      expect(metrics.barLeft).toBeGreaterThanOrEqual(0);
      expect(metrics.barRight).toBeLessThanOrEqual(metrics.innerWidth);
      expect(metrics.barBottom).toBeLessThanOrEqual(metrics.innerHeight);
      expect(metrics.barButtons.length).toBeGreaterThanOrEqual(5);
      for (const btn of metrics.barButtons) {
        expect(btn.left, `${btn.id} left >= 0`).toBeGreaterThanOrEqual(0);
        expect(btn.right, `${btn.id} right <= ${metrics.innerWidth}`).toBeLessThanOrEqual(metrics.innerWidth);
        expect(btn.width, `${btn.id} width >= 44`).toBeGreaterThanOrEqual(44);
        expect(btn.height, `${btn.id} height >= 44`).toBeGreaterThanOrEqual(44);
      }
      for (const fbtn of metrics.footerButtons) {
        expect(fbtn.left, `footer ${fbtn.id} left >= 0`).toBeGreaterThanOrEqual(0);
        expect(fbtn.right, `footer ${fbtn.id} right <= ${metrics.innerWidth}`).toBeLessThanOrEqual(metrics.innerWidth);
        expect(fbtn.bottom, `footer ${fbtn.id} clears floating bar`).toBeLessThanOrEqual(metrics.barTop + 1);
      }
    });
  }

  test('wraps fixed-layout .reader-footer controls without clipping at 360x480 short viewport', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 480 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'atlas-short.epub',
      mimeType: 'application/epub+zip',
      buffer: createFixedLayoutMobileEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
    await waitForChapterFrame(page, 'First fixed-layout plate.');
    await expect(page.locator('#fxl-zoom-group')).toBeVisible();
    await expect(page.locator('#reader-floating-bar')).toBeVisible();

    const metrics = await page.evaluate(() => {
      const footer = document.querySelector<HTMLElement>('.reader-footer')!;
      const bar = document.getElementById('reader-floating-bar')!;
      const barRect = bar.getBoundingClientRect();
      const footerButtons = Array.from(footer.querySelectorAll<HTMLButtonElement>('button'))
        .filter((b) => !b.hidden && !b.closest('[hidden]') && getComputedStyle(b).display !== 'none')
        .map((b) => {
          const r = b.getBoundingClientRect();
          return {
            id: b.id,
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
          };
        });
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        barTop: barRect.top,
        barBottom: barRect.bottom,
        footerButtons,
      };
    });

    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
    expect(metrics.barBottom).toBeLessThanOrEqual(metrics.innerHeight);
    expect(metrics.footerButtons.length).toBeGreaterThanOrEqual(6);
    for (const btn of metrics.footerButtons) {
      expect(btn.left, `${btn.id} left >= 0`).toBeGreaterThanOrEqual(0);
      expect(btn.right, `${btn.id} right <= ${metrics.innerWidth}`).toBeLessThanOrEqual(metrics.innerWidth);
      expect(btn.height, `${btn.id} height >= 44`).toBeGreaterThanOrEqual(44);
      expect(btn.bottom, `${btn.id} clears floating bar`).toBeLessThanOrEqual(metrics.barTop + 1);
    }
  });
});
