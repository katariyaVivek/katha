import type { Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { checkAccessibility, runAxeScan, runThemeMatrixAxeSweep } from './a11y';
import { expect, test } from './fixtures';
import { openMoreMenu, openNotesTab } from './toolbar-helpers';

function createLanternHarborEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:88112233-4455-4666-8777-990011223344</dc:identifier>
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

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Harbor Bells</title></head>
  <body>
    <h1>Chapter 1: Harbor Bells</h1>
    <p id="p1">The harbor bells rang softly across the water at dusk while lanterns flickered along the quay.</p>
    <p id="p2">Every skiff followed the steady amber beam home through the silver mist.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: Stone Quay</title></head>
  <body>
    <h1>Chapter 2: Stone Quay</h1>
    <p id="p3">At dawn the stone quay glistened with salt spray and coiled mooring lines.</p>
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

async function openLanternHarbor(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('#epub-file-input').setInputFiles({
    name: 'lantern-harbor-toolbar.epub',
    mimeType: 'application/epub+zip',
    buffer: createLanternHarborEpub(),
  });
  await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
  await expect(page.locator('#more-menu-button')).toBeVisible();
}

test.describe('Compact reader toolbar, More menu, Notes panel, and narrow layout', () => {
  test('renders compact top bar with inline SVG icons, visible desktop labels, and slim footer below the text', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openLanternHarbor(page);

    const toolbar = page.getByRole('navigation', { name: 'Reader controls' });
    const footerNav = page.getByRole('navigation', { name: 'Reading navigation' });
    const viewport = page.locator('#reader-viewport');

    await expect(toolbar).toBeVisible();
    await expect(footerNav).toBeVisible();

    // Primary desktop controls have visible text labels and inline SVG icons
    for (const selector of [
      '#back-to-library',
      '#toc-toggle',
      '#search-toggle',
      '#read-aloud-toggle',
      '#whos-who-toggle',
      '#bookmark-toggle',
      '#notes-toggle',
      '#more-menu-button',
    ]) {
      const btn = page.locator(selector);
      await expect(btn).toBeVisible();
      await expect(btn.locator('svg[aria-hidden="true"]')).toHaveCount(1);
    }

    // Geometry: top bar above viewport, slim footer below viewport, >= 44px hit targets, zero overflow
    const geometry = await page.evaluate(() => {
      const topBar = document.querySelector('.reader-toolbar')!.getBoundingClientRect();
      const vp = document.getElementById('reader-viewport')!.getBoundingClientRect();
      const footer = document.querySelector('.reader-footer')!.getBoundingClientRect();
      const primaryLabels = [
        '#toc-toggle .toolbar-label',
        '#search-toggle .toolbar-label',
        '#read-aloud-toggle .toolbar-label',
        '#whos-who-toggle .toolbar-label',
      ].map((sel) => {
        const el = document.querySelector(sel);
        return el ? el.getBoundingClientRect().width : 0;
      });
      const buttons = Array.from(
        document.querySelectorAll<HTMLButtonElement>('.reader-toolbar button:not([hidden]), .reader-footer button:not([hidden])'),
      ).filter((el) => !el.closest('[hidden]'));
      const minTargetHeight = Math.min(...buttons.map((b) => b.getBoundingClientRect().height));
      return {
        topBarBottom: topBar.bottom,
        vpTop: vp.top,
        vpBottom: vp.bottom,
        footerTop: footer.top,
        primaryLabels,
        minTargetHeight,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });

    expect(geometry.topBarBottom).toBeLessThanOrEqual(geometry.vpTop + 2);
    expect(geometry.footerTop).toBeGreaterThanOrEqual(geometry.vpBottom - 2);
    expect(geometry.primaryLabels.every((w) => w > 10)).toBe(true);
    expect(geometry.minTargetHeight).toBeGreaterThanOrEqual(44);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.innerWidth);
    await expect(footerNav.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(viewport).toBeVisible();
  });

  test('implements WAI-ARIA menu button keyboard pattern, radio layout items, disabled items, and outside click', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openLanternHarbor(page);

    const moreBtn = page.locator('#more-menu-button');
    const moreMenu = page.getByRole('menu', { name: 'More' });
    const settingsItem = page.locator('#typography-toggle');
    const scrolledItem = page.locator('#layout-scrolled');
    const paginatedItem = page.locator('#layout-paginated');
    const illustrateItem = page.locator('#illustrate-scene-button');

    await expect(moreBtn).toHaveAttribute('aria-haspopup', 'menu');
    await expect(moreBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(moreMenu).toBeHidden();

    // ArrowDown on menu button opens menu and focuses first item
    await moreBtn.focus();
    await page.keyboard.press('ArrowDown');
    await expect(moreBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(moreMenu).toBeVisible();
    await expect(settingsItem).toBeFocused();

    // ArrowDown / ArrowUp / Home / End wrap and jump correctly
    await page.keyboard.press('End');
    await expect(illustrateItem).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(settingsItem).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(illustrateItem).toBeFocused();
    await page.keyboard.press('Home');
    await expect(settingsItem).toBeFocused();

    // First-letter navigation moves focus to matching item
    await page.keyboard.press('p');
    await expect(paginatedItem).toBeFocused();
    await page.keyboard.press('s');
    await expect(scrolledItem).toBeFocused();
    await page.keyboard.press('i');
    await expect(illustrateItem).toBeFocused();

    // Disabled item (Illustrate this scene when AI is off) stays focusable with aria-disabled="true" and does not close/activate
    await expect(illustrateItem).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter');
    await expect(moreMenu).toBeVisible();
    await expect(page.locator('#illustration-dialog')).toBeHidden();

    // Escape closes menu and returns focus to More button
    await page.keyboard.press('Escape');
    await expect(moreMenu).toBeHidden();
    await expect(moreBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(moreBtn).toBeFocused();

    // ArrowUp on menu button opens menu and focuses last item
    await page.keyboard.press('ArrowUp');
    await expect(moreMenu).toBeVisible();
    await expect(illustrateItem).toBeFocused();

    // Radio items: Scrolled is checked initially; selecting Paginated updates aria-checked and switches flow
    await expect(scrolledItem).toHaveAttribute('aria-checked', 'true');
    await expect(paginatedItem).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('ArrowUp');
    await expect(paginatedItem).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(moreMenu).toBeHidden();
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');
    await expect(scrolledItem).toHaveAttribute('aria-checked', 'false');
    await expect(paginatedItem).toHaveAttribute('aria-checked', 'true');

    // Outside click closes menu
    await moreBtn.click();
    await expect(moreMenu).toBeVisible();
    await page.locator('#page-heading').click();
    await expect(moreMenu).toBeHidden();
    await expect(moreBtn).toHaveAttribute('aria-expanded', 'false');

    // Tab closes menu
    await moreBtn.focus();
    await page.keyboard.press('Space');
    await expect(moreMenu).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(moreMenu).toBeHidden();
  });

  test('merges Bookmarks and Highlights into one Notes panel with two accessible tabs and preserves shortcuts', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openLanternHarbor(page);

    const notesBtn = page.locator('#notes-toggle');
    const notesPanel = page.getByRole('complementary', { name: 'Notes' });
    const bookmarksTab = page.getByRole('tab', { name: 'Bookmarks' });
    const highlightsTab = page.getByRole('tab', { name: 'Highlights' });

    // Open Notes via toolbar button -> Bookmarks tab active by default
    await notesBtn.click();
    await expect(notesPanel).toBeVisible();
    await expect(notesBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(bookmarksTab).toHaveAttribute('aria-selected', 'true');
    await expect(highlightsTab).toHaveAttribute('aria-selected', 'false');

    // Keyboard tab switching with ArrowRight / ArrowLeft
    await bookmarksTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(highlightsTab).toBeFocused();
    await expect(highlightsTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#notes-tabpanel-highlights')).toBeVisible();

    await page.keyboard.press('ArrowLeft');
    await expect(bookmarksTab).toBeFocused();
    await expect(bookmarksTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#notes-tabpanel-bookmarks')).toBeVisible();

    // Escape closes Notes and returns focus to Notes button
    await page.keyboard.press('Escape');
    await expect(notesPanel).toBeHidden();
    await expect(notesBtn).toBeFocused();

    // Keyboard shortcuts: Alt+B bookmarks, Alt+Shift+H opens Notes on Highlights, Alt+Shift+B switches to Bookmarks
    await page.keyboard.press('Alt+KeyB');
    await expect(page.locator('#bookmark-toggle')).toHaveAttribute('aria-pressed', 'true');

    await page.keyboard.press('Alt+Shift+KeyH');
    await expect(notesPanel).toBeVisible();
    await expect(highlightsTab).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('Alt+Shift+KeyB');
    await expect(notesPanel).toBeVisible();
    await expect(bookmarksTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#notes-tabpanel-bookmarks')).toContainText('1 bookmark');
  });

  test('collapses actions into More menu in top bar at 768px tablet width', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await openLanternHarbor(page);

    await expect(page.locator('#reader-floating-bar')).toBeHidden();
    await expect(page.locator('#search-toggle')).toBeHidden();
    await expect(page.locator('#read-aloud-toggle')).toBeHidden();
    await expect(page.locator('#whos-who-toggle')).toBeHidden();
    await expect(page.locator('#notes-toggle')).toBeHidden();

    await openMoreMenu(page);
    const moreMenu = page.getByRole('menu', { name: 'More' });
    await expect(moreMenu.getByRole('menuitem', { name: 'Search' })).toBeVisible();
    await expect(moreMenu.getByRole('menuitem', { name: 'Read aloud' })).toBeVisible();
    await expect(moreMenu.getByRole('menuitem', { name: "Who's who" })).toBeVisible();
    await expect(moreMenu.getByRole('menuitem', { name: 'Notes' })).toBeVisible();
  });

  for (const viewport of [
    { name: '320px narrow phone', width: 320, height: 568 },
    { name: '360px phone', width: 360, height: 640 },
    { name: '640x360 200% zoom', width: 640, height: 360 },
  ]) {
    test(`moves main actions into floating bottom bar and keeps overflow in More menu with zero horizontal overflow at ${viewport.name}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await openLanternHarbor(page);

      // Main actions live in the floating bottom bar; Notes stays in More menu
      const floatingBar = page.getByRole('toolbar', { name: 'Reader actions' });
      await expect(floatingBar).toBeVisible();
      await expect(floatingBar.locator('#toc-toggle')).toBeVisible();
      await expect(floatingBar.locator('#search-toggle')).toBeVisible();
      await expect(floatingBar.locator('#whos-who-toggle')).toBeVisible();
      await expect(floatingBar.locator('#read-aloud-toggle')).toBeVisible();
      await expect(floatingBar.locator('#more-menu-button')).toBeVisible();
      await expect(page.locator('#notes-toggle')).toBeHidden();

      // Core controls remain visible in top bar, floating bottom bar, and footer with >= 44px targets and zero horizontal scroll
      const layoutMetrics = await page.evaluate(() => {
        const toolbar = document.querySelector('.reader-toolbar') as HTMLElement;
        const buttons = Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            '.reader-toolbar button:not([hidden]), .reader-floating-bar > button:not([hidden]), .reader-floating-bar #more-menu-button, .reader-footer button:not([hidden])',
          ),
        ).filter((el) => !el.closest('[hidden]'));
        return {
          docScrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          toolbarScrollWidth: toolbar.scrollWidth,
          toolbarClientWidth: toolbar.clientWidth,
          minTargetWidth: Math.min(...buttons.map((b) => b.getBoundingClientRect().width)),
          minTargetHeight: Math.min(...buttons.map((b) => b.getBoundingClientRect().height)),
        };
      });

      expect(layoutMetrics.docScrollWidth).toBeLessThanOrEqual(layoutMetrics.innerWidth);
      expect(layoutMetrics.toolbarScrollWidth).toBeLessThanOrEqual(layoutMetrics.toolbarClientWidth + 1);
      expect(layoutMetrics.minTargetWidth).toBeGreaterThanOrEqual(44);
      expect(layoutMetrics.minTargetHeight).toBeGreaterThanOrEqual(44);

      // Open More menu: Notes, Reading settings, Layout, and Illustrate this scene are reachable with zero horizontal overflow
      await openMoreMenu(page);
      const moreMenu = page.getByRole('menu', { name: 'More' });
      await expect(moreMenu.getByRole('menuitem', { name: 'Notes' })).toBeVisible();
      await expect(moreMenu.getByRole('menuitem', { name: 'Reading settings' })).toBeVisible();
      await expect(moreMenu.getByRole('menuitemradio', { name: 'Scrolled' })).toBeVisible();
      await expect(moreMenu.getByRole('menuitemradio', { name: 'Paginated' })).toBeVisible();
      await expect(moreMenu.getByRole('menuitem', { name: 'Illustrate this scene' })).toBeVisible();

      const menuOverflow = await page.evaluate(() => {
        const menu = document.getElementById('reader-more-menu')!.getBoundingClientRect();
        return {
          docScrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          menuLeft: menu.left,
          menuRight: menu.right,
        };
      });
      expect(menuOverflow.docScrollWidth).toBeLessThanOrEqual(menuOverflow.innerWidth);
      expect(menuOverflow.menuLeft).toBeGreaterThanOrEqual(0);
      expect(menuOverflow.menuRight).toBeLessThanOrEqual(viewport.width + 1);

      await runAxeScan(page, testInfo, `narrow toolbar More menu open (${viewport.name})`);

      // Activate a collapsed action (Notes) from More menu
      await moreMenu.getByRole('menuitem', { name: 'Notes' }).click();
      await expect(page.getByRole('complementary', { name: 'Notes' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('complementary', { name: 'Notes' })).toBeHidden();
      await expect(page.locator('#more-menu-button')).toBeFocused();

      // Full accessibility check on narrow viewport
      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `narrow reader toolbar (${viewport.name})`,
        viewport: { width: viewport.width, height: viewport.height },
        colorScheme: 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
    });
  }

  test('passes axe-core across all themes and forced-colors with More menu and Notes panel open', async ({
    page,
  }, testInfo) => {
    test.slow();
    await page.setViewportSize({ width: 1280, height: 720 });
    await openLanternHarbor(page);

    // 1. More menu open across all 4 themes + forced-colors
    await openMoreMenu(page);
    await runThemeMatrixAxeSweep(page, testInfo, 'reader toolbar More menu', {
      beforeScan: async (p) => {
        if (!(await p.locator('#reader-more-menu').isVisible())) {
          await openMoreMenu(p);
        }
        await expect(p.locator('#reader-more-menu')).toBeVisible();
      },
    });
    await page.keyboard.press('Escape');

    // 2. Merged Notes panel (Bookmarks + Highlights tabs) across all 4 themes + forced-colors
    await page.locator('#bookmark-toggle').click();
    await openNotesTab(page, 'bookmarks');
    await runThemeMatrixAxeSweep(page, testInfo, 'merged Notes panel (Bookmarks tab)', {
      beforeScan: async (p) => {
        await expect(p.locator('#notes-panel')).toBeVisible();
      },
    });

    await openNotesTab(page, 'highlights');
    await runThemeMatrixAxeSweep(page, testInfo, 'merged Notes panel (Highlights tab)', {
      beforeScan: async (p) => {
        await expect(p.locator('#notes-panel')).toBeVisible();
      },
    });
  });

  test("focuses panel headings (including Who's who) on open and restores focus to #more-menu-button on toggle close at 1280x800", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openLanternHarbor(page);

    const moreBtn = page.locator('#more-menu-button');

    // Reading settings via More menu: open focuses heading, toggle close returns focus to #more-menu-button
    await openMoreMenu(page);
    await page.locator('#typography-toggle').click();
    await expect(page.locator('#typography-panel')).toBeVisible();
    await expect(page.locator('#typography-heading')).toBeFocused();

    await openMoreMenu(page);
    await page.locator('#typography-toggle').click();
    await expect(page.locator('#typography-panel')).toBeHidden();
    await expect(moreBtn).toBeFocused();

    // Direct toolbar triggers at desktop width: Who's who focuses heading on open and returns focus to #whos-who-toggle on close
    const whosWhoBtn = page.locator('#whos-who-toggle');
    await whosWhoBtn.click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(page.locator('#whos-who-heading')).toBeFocused();

    await whosWhoBtn.click();
    await expect(page.locator('#whos-who-panel')).toBeHidden();
    await expect(whosWhoBtn).toBeFocused();
  });

  test("moves focus into panels and restores focus to #more-menu-button when toggling panels closed at 800x700", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 700 });
    await openLanternHarbor(page);

    const moreBtn = page.locator('#more-menu-button');
    const cases = [
      {
        name: 'Reading settings',
        menuItemSelector: '#typography-toggle',
        panelSelector: '#typography-panel',
        focusTargetSelector: '#typography-heading',
      },
      {
        name: 'Notes',
        menuItemSelector: '#menu-notes-toggle',
        panelSelector: '#notes-panel',
        focusTargetSelector: '#notes-heading',
      },
      {
        name: 'Search',
        menuItemSelector: '#menu-search-toggle',
        panelSelector: '#search-panel',
        focusTargetSelector: '#search-input',
      },
      {
        name: "Who's who",
        menuItemSelector: '#menu-whos-who-toggle',
        panelSelector: '#whos-who-panel',
        focusTargetSelector: '#whos-who-heading',
      },
    ];

    for (const item of cases) {
      // Open via More menu -> focus moves into the panel
      await openMoreMenu(page);
      await page.locator(item.menuItemSelector).click();
      await expect(page.locator(item.panelSelector)).toBeVisible();
      await expect(page.locator(item.focusTargetSelector)).toBeFocused();

      // Toggle closed via More menu -> focus returns to #more-menu-button (not document.body)
      await openMoreMenu(page);
      await page.locator(item.menuItemSelector).click();
      await expect(page.locator(item.panelSelector)).toBeHidden();
      await expect(moreBtn).toBeFocused();
    }
  });

  test('keeps illustration hint hidden in closed toolbar ARIA tree while preserving aria-describedby when More menu opens', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openLanternHarbor(page);

    const hintText = 'Add an image API key in Reading settings, AI tab.';
    const toolbar = page.locator('nav.reader-toolbar');
    await expect(page.locator('#reader-more-menu')).toBeHidden();

    // Closed toolbar ARIA snapshot must not expose an orphaned hint text node
    const closedSnapshot = await toolbar.ariaSnapshot();
    expect(closedSnapshot).not.toContain(hintText);

    // Opening More menu still resolves aria-describedby to the hidden hint element
    await openMoreMenu(page);
    const illustrateButton = page.locator('#illustrate-scene-button');
    await expect(illustrateButton).toBeVisible();
    await expect(illustrateButton).toHaveAttribute('aria-disabled', 'true');
    await expect(illustrateButton).toHaveAttribute('aria-describedby', 'illustrate-scene-hint');
    await expect(illustrateButton).toHaveAccessibleDescription(hintText);
    await expect(page.locator('#illustrate-scene-disabled-hint')).toBeVisible();
  });

  for (const viewport of [
    { name: '850x720 narrow desktop', width: 850, height: 720 },
    { name: '640x360 200% zoom', width: 640, height: 360 },
  ]) {
    test(`exposes synchronized title tooltips on visible icon-only buttons at ${viewport.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await openLanternHarbor(page);

      const visibleButtons = await page.evaluate(() => {
        const selectors =
          '.reader-toolbar button, .reader-floating-bar > button, .reader-floating-bar #more-menu-button, .reader-footer button';
        return Array.from(document.querySelectorAll<HTMLButtonElement>(selectors))
          .filter((btn) => {
            if (btn.hidden || btn.closest('[hidden]')) return false;
            const rect = btn.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && btn.querySelector('.toolbar-label') !== null;
          })
          .map((btn) => {
            const labelEl = btn.querySelector('.toolbar-label');
            const labelRect = labelEl?.getBoundingClientRect();
            return {
              id: btn.id,
              title: btn.getAttribute('title'),
              ariaLabel: btn.getAttribute('aria-label'),
              labelText: labelEl?.textContent?.trim() ?? '',
              labelHiddenSrOnly: Boolean(labelRect && labelRect.width <= 1 && labelRect.height <= 1),
            };
          });
      });

      expect(visibleButtons.length).toBeGreaterThan(0);
      for (const btn of visibleButtons) {
        const expected = btn.ariaLabel ?? btn.labelText;
        expect(btn.title, `Button #${btn.id} should have a non-empty title`).toBeTruthy();
        expect(btn.title, `Button #${btn.id} title should match accessible label`).toBe(expected);
      }

      // Switching to paginated mode updates #prev-section and #next-section tooltips
      await openMoreMenu(page);
      await page.locator('#layout-paginated').click();
      await expect(page.locator('#prev-section')).toHaveAttribute('title', 'Previous page');
      await expect(page.locator('#next-section')).toHaveAttribute('title', 'Next page');

      await openMoreMenu(page);
      await page.locator('#layout-scrolled').click();
      await expect(page.locator('#prev-section')).toHaveAttribute('title', 'Previous section');
      await expect(page.locator('#next-section')).toHaveAttribute('title', 'Next section');
    });
  }
});
